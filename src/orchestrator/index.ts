import { fileURLToPath } from "node:url";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { DEFAULT_ALLOWED_TOOLS, prepareAllowRules } from "../allowlist.js";
import { createLedger, type LedgerEntry } from "../ledger.js";
import {
  createPermissionGate,
  createPolicy,
  createSafetyHooks,
} from "../permissions.js";
import { loadProjectAgents } from "../project-agents.js";
import { createTestAuthorship } from "../test-authorship.js";
import { isOneOf, WRITE_TOOLS } from "../tools.js";
import { createWorkflowGate, PLANNER } from "../workflow-gate.js";
import {
  EMPTY_SUMMARY,
  finishSummary,
  foldFailure,
  foldMessage,
  type Summary,
} from "./summary.js";
import {
  customizeBody,
  loadCustomizations,
  loadPrompt,
  type PromptCustomization,
  renderPrompt,
  withAppended,
} from "../prompts.js";
import { genericProfile, type ResolvedProfile } from "../profiles/compose.js";
import { loadTeam, TEAM_CONVENTIONS, TEAM_PLUGIN_DIR } from "../team.js";

/** The name a project uses to customize the manager's prompt. */
export const ORCHESTRATOR = "orchestrator";

/** Every prompt a project may customize for a run with this profile. */
export function promptNames(
  profile: ResolvedProfile = genericProfile(),
): string[] {
  return [ORCHESTRATOR, TEAM_CONVENTIONS, ...Object.keys(profile.members)];
}

const ROSTER = "{{roster}}";
/** The profile's plans directory, where the manager tells planner to write each run's folder. */
const PLANS_DIR = "{{plans_dir}}";

/**
 * The profile's project context and routing rules for the manager, as
 * sections after its general ones; empty for a profile with neither.
 */
function projectSections(profile: ResolvedProfile): string {
  const blocks: string[] = [];
  if (profile.context) {
    blocks.push(
      `<project>\n## Project: ${profile.profile.name}\n\nEvery specialist already receives this context in its own instructions.\n\n${profile.context}\n</project>`,
    );
  }
  if (profile.routing.length) {
    blocks.push(
      `<project_routing>\nWhere these conflict with the general routing above, these win.\n\n${profile.routing.map((rule) => `- ${rule}`).join("\n")}\n</project_routing>`,
    );
  }
  return blocks.join("\n\n");
}

/**
 * Rendered per run so edits to prompt.md take effect on the next run. The
 * built-in prompt, or a project's replacement of it, is rendered strictly, so
 * a stray `{{` there is an error. A section override only has {{roster}}
 * filled and keeps any other braces as literal text, as appended text does.
 * The profile's <project> and <project_routing> sections follow the built-in
 * prompt, where a section override can replace them; a replacement of the
 * whole prompt replaces them too.
 */
export function loadOrchestratorPrompt(
  customizations: ReadonlyMap<string, PromptCustomization> = new Map(),
  profile: ResolvedProfile = genericProfile(),
): string {
  const roster = Object.entries(profile.members)
    .map(([role, member]) => `- ${role}: ${member.description}`)
    .join("\n");
  const custom = customizations.get(ORCHESTRATOR);
  const base =
    custom?.replace ?? loadPrompt(new URL("./prompt.md", import.meta.url));
  const placed =
    base.includes(ROSTER) ||
    Object.values(custom?.sections ?? {}).some((text) => text.includes(ROSTER));
  const sections =
    custom?.sections &&
    Object.fromEntries(
      Object.entries(custom.sections).map(([name, text]) => [
        name,
        text.split(ROSTER).join(roster).split(PLANS_DIR).join(profile.plansDir),
      ]),
    );
  const rendered = renderPrompt(base, { roster, plans_dir: profile.plansDir });
  const project = custom?.replace ? "" : projectSections(profile);
  const body = customizeBody(
    project ? `${rendered}\n\n${project}` : rendered,
    sections && { sections },
    "The orchestrator prompt",
  );
  // Without the roster the manager cannot know which specialists exist; a
  // project replacing <team> or the whole prompt must keep the placeholder.
  if (!placed || !body.includes(roster)) {
    throw new Error(
      "The orchestrator prompt must include {{roster}}, which lists the team. Keep it in any replacement of the prompt or of its <team> section.",
    );
  }
  return withAppended(body, custom?.append);
}

/** Default turn ceiling for the manager on every run; override with --max-turns. */
const DEFAULT_MAX_TURNS = 60;

export interface RunOptions {
  task: string;
  cwd: string;
  /** The project profile the team is composed from; defaults to the generic team. */
  profile?: ResolvedProfile | undefined;
  autoApprove: boolean;
  /** Extra permission rules from --allow, on top of allowlist.ts. */
  allow?: readonly string[] | undefined;
  /** Session to continue; `task` is then the next user message. */
  resume?: string | undefined;
  maxTurns?: number | undefined;
  /** Stops the run once its estimated cost passes this many dollars. */
  maxBudgetUsd?: number | undefined;
  model?: string | undefined;
  onMessage?: ((message: SDKMessage) => void) | undefined;
  /** Configuration problems that do not stop the run, e.g. a rejected project agent. Defaults to console.warn. */
  onWarning?: ((warning: string) => void) | undefined;
}

export interface RunSummary extends Summary {
  /** What each role actually ran, recorded by the harness. */
  ledger: readonly Readonly<LedgerEntry>[];
  ledgerText: string;
  /**
   * Hook events or stream messages the ledger failed to record. Non-zero
   * means the ledger is incomplete; runOutcome treats it as needing a check.
   */
  ledgerFaults: number;
  /** The configuration warnings the run started with (also sent to onWarning). */
  warnings: readonly string[];
  /** Informational notes the run started with (also sent to onWarning); not counted by --strict. */
  notices: readonly string[];
  /** The test files qa-tester wrote: the run's acceptance tests, which no other role could edit. */
  acceptanceTests: readonly string[];
  /** The study and plan files planner wrote, which no other role could edit. */
  plans: readonly string[];
}

/**
 * Everything runTeam hands to query(), built without starting a run so the
 * wiring (hooks, permission mode, approval gate, pinned models, environment)
 * can be tested.
 */
export function prepareRun(options: RunOptions): {
  queryOptions: Options;
  ledger: ReturnType<typeof createLedger>;
  authorship: ReturnType<typeof createTestAuthorship>;
  /** The study → plan → chunk gate (workflow-gate.ts). */
  workflow: ReturnType<typeof createWorkflowGate>;
  /** Configuration problems that change what the team can do; --strict counts them. */
  warnings: string[];
  /** Information only (see AllowRules.notices); --strict ignores these. */
  notices: string[];
} {
  const profile = options.profile ?? genericProfile();
  const roles = Object.keys(profile.members);
  const project = loadProjectAgents(
    options.cwd,
    roles,
    profile.shadowedProjectAgents,
  );
  // Validated once; the read roots come from the same validated list.
  const rules = prepareAllowRules(
    [...DEFAULT_ALLOWED_TOOLS, ...profile.allow],
    options.allow ?? [],
    { cwd: options.cwd },
  );
  const policy = createPolicy({
    cwd: options.cwd,
    agents: [...roles, ...project.agents.map((agent) => agent.name)],
    // A project agent that declares a model gets the same protection as a
    // team role: the manager may not swap it for a cheaper or other model.
    pinnedModels: [
      ...roles.filter((role) => profile.members[role]!.model !== undefined),
      ...project.agents.flatMap((agent) =>
        agent.model === undefined ? [] : [agent.name],
      ),
    ],
    readRoots: rules.readRoots,
    // Without --yes a human answers prompts, so a read outside --cwd is put
    // to them; unattended, it is denied.
    interactive: !options.autoApprove,
  });
  const ledger = createLedger({
    cwd: policy.cwd,
    secretValues: policy.secretValues,
  });
  const safety = createSafetyHooks(policy, ledger.block);
  const authorship = createTestAuthorship({
    cwd: policy.cwd,
    onDeny: ledger.block,
  });
  // A build role is anyone who can write files, bar planner: their
  // delegations need a study and a chunk plan (workflow-gate.ts).
  // composeProfile refuses a profile without planner, so the gate is always on.
  const workflow = createWorkflowGate({
    cwd: policy.cwd,
    plansDir: profile.plansDir,
    buildRoles: [
      ...roles.filter(
        (role) =>
          role !== PLANNER &&
          (profile.members[role]!.tools?.some((tool) =>
            isOneOf(WRITE_TOOLS, tool),
          ) ??
            true),
      ),
      ...project.agents
        .filter((agent) => agent.readOnly !== true)
        .map((agent) => agent.name),
    ],
    onDeny: ledger.block,
  });
  const customizations = loadCustomizations(options.cwd, promptNames(profile));

  const queryOptions: Options = {
    agents: loadTeam(customizations, profile),
    cwd: options.cwd,
    // The preset carries Claude Code's tool instructions; `append` layers the
    // manager role on top rather than replacing them.
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: loadOrchestratorPrompt(customizations, profile),
    },
    tools: { type: "preset", preset: "claude_code" },
    allowedTools: [...rules.allowedTools],
    permissionMode: options.autoApprove ? "acceptEdits" : "default",
    hooks: {
      // Enforced in every mode, including --yes, and inside subagents.
      PreToolUse: [
        ...ledger.hooks.PreToolUse,
        ...safety.PreToolUse,
        ...authorship.hooks.PreToolUse,
        ...(workflow.hooks.PreToolUse ?? []),
      ],
      PostToolUse: [
        ...ledger.hooks.PostToolUse,
        ...authorship.hooks.PostToolUse,
        ...(workflow.hooks.PostToolUse ?? []),
      ],
      PostToolUseFailure: ledger.hooks.PostToolUseFailure,
    },
    // Installed only for interactive runs. Under --yes, a call that acceptEdits
    // and allowedTools don't approve is refused.
    ...(options.autoApprove
      ? {}
      : { canUseTool: createPermissionGate(policy) }),
    // Loads the target checkout's .claude tree (needed for its CLAUDE.md and
    // agents). That makes --cwd a trust boundary: a repo's own settings.json
    // hooks and .mcp.json servers load with it. Its permissions.allow rules
    // cannot weaken createSafetyHooks() — a PreToolUse deny is authoritative,
    // verified against a target declaring allow:["Bash"] — but its hooks are
    // its own code. Point --cwd at repos you trust.
    settingSources: ["project"],
    // The team plugin carries the skills roles preload (e.g. code-review).
    plugins: [{ type: "local", path: fileURLToPath(TEAM_PLUGIN_DIR) }],
    // Takes general-purpose, Explore, Plan and the other built-in agents off
    // the manager's menu while keeping the team and the target's own agents.
    // Undocumented in sdk.d.ts; verified against 0.3.283. The delegation rule
    // in the safety hook is the enforcement either way.
    env: { ...process.env, CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: "1" },
    // Every run gets a ceiling; an unattended one has no other brake.
    maxTurns: options.maxTurns ?? DEFAULT_MAX_TURNS,
    ...(options.maxBudgetUsd === undefined
      ? {}
      : { maxBudgetUsd: options.maxBudgetUsd }),
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.resume === undefined ? {} : { resume: options.resume }),
  };

  return {
    queryOptions,
    ledger,
    authorship,
    workflow,
    warnings: [...project.warnings, ...rules.warnings],
    notices: [...project.notices, ...rules.notices],
  };
}

export async function runTeam(options: RunOptions): Promise<RunSummary> {
  const { queryOptions, ledger, authorship, workflow, warnings, notices } =
    prepareRun(options);
  for (const warning of [...warnings, ...notices]) {
    (options.onWarning ?? console.warn)(warning);
  }

  const stream = query({ prompt: options.task, options: queryOptions });

  let summary: Summary = EMPTY_SUMMARY;
  try {
    for await (const message of stream) {
      // The result is folded first, so a fault in the side effects below
      // cannot lose it, and neither of them may end a run that is working.
      summary = foldMessage(summary, message);
      sideEffect("renderer", () => options.onMessage?.(message));
      // The ledger counts its own faults (ledger.faults()).
      ledger.observe(message);
    }
  } catch (error) {
    // The ledger is the evidence of what already ran; a failed stream must not lose it.
    summary = foldFailure(summary, error);
  }

  return {
    ...finishSummary(summary),
    ledger: ledger.entries(),
    ledgerText: ledger.format(),
    ledgerFaults: ledger.faults(),
    warnings: Object.freeze([...warnings]),
    notices: Object.freeze([...notices]),
    acceptanceTests: Object.freeze(authorship.files()),
    plans: Object.freeze(workflow.files()),
  };
}

function sideEffect(name: string, run: () => void): void {
  try {
    run();
  } catch (error) {
    console.error(
      `The ${name} failed on a message and skipped it: ${(error as Error)?.message ?? String(error)}`,
    );
  }
}
