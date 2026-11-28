import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import { realpathSync, statSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { actorOf } from "./permissions.js";
import { DELEGATION_TOOLS, isOneOf, isRecord, WRITE_TOOLS } from "./tools.js";

/** The role that studies the codebase and writes the plans. */
export const PLANNER = "planner";

/**
 * The path a file would have once every symlink is resolved, so `a/../x`,
 * `./x` and a symlinked directory all name the same file. A file that does
 * not exist yet resolves through its nearest existing parent.
 */
function canonical(path: string): string {
  try {
    // native: the case the filesystem stores, so `DOCS/` and `docs/` compare
    // equal on a case-insensitive disk (macOS) and the plan lock can't be
    // sidestepped by retyping the path in another case.
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(canonical(parent), basename(path));
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isInside(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return (
    rel === "" ||
    (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
  );
}

const deny = (reason: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason: reason,
  },
});

/**
 * Anything in a brief that could name a chunk plan file. Markdown and prose
 * around a path (`**x**`, `_x_`, `[t](x)`, `plan:x`, `@x`, `file://x`) are
 * delimiters or stripped, so a real plan isn't refused for its formatting.
 */
const CANDIDATE =
  /[^\s`'"()<>[\]{},;*:]*chunks\/[^\s`'"()<>[\]{},;*:]*?\.md(?![A-Za-z0-9-])/g;
const LEADING_MARKUP = /^[@_]+/;

/**
 * Enforces the team's study → plan → chunk workflow, the way the test lock
 * enforces test-first:
 *
 * - G1: a delegation to a build role (one that can write files, other than
 *   planner) is refused unless its brief names a chunk plan,
 *   `<plansDir>/<run>/chunks/<file>.md`, that exists, in a run folder that
 *   also holds `study.md`. Nobody changes code without a study and a plan.
 * - G2: planner's file-tool writes outside `plansDir` are refused.
 * - G3: every other role's file-tool writes inside `plansDir` are refused, so
 *   a plan can't be rewritten to match what was built; a wrong plan goes back
 *   to planner.
 *
 * G1 checks the files on disk, so a resumed run can work from plans an
 * earlier process wrote. Shell writes aren't tracked by path (planner has no
 * Bash); like the test lock, this is a guard on the file tools, and the
 * operator reviews the plans with the rest of the change.
 */
export function createWorkflowGate(options: {
  cwd: string;
  /** Relative to the project root, as the composed profile normalized it. */
  plansDir: string;
  /** Roles and project agents whose delegations need a chunk plan. */
  buildRoles: Iterable<string>;
  onDeny?: (toolUseId: string, reason: string) => void;
}): {
  hooks: Record<"PreToolUse" | "PostToolUse", HookCallbackMatcher[]>;
  /** The files planner wrote in this process, relative to the project, sorted. */
  files: () => string[];
} {
  const root = canonical(resolve(options.cwd));
  const plans = canonical(resolve(root, options.plansDir));
  // A symlinked plans directory that lands on the root or outside it would
  // hand planner the whole project, or a directory the project doesn't own.
  if (plans === root || !isInside(plans, root)) {
    throw new Error(
      `The plansDir ${JSON.stringify(options.plansDir)} resolves to ${plans}, which is not a subdirectory of the project (${root}).`,
    );
  }
  const shownPlans = options.plansDir;
  const buildRoles = new Set(options.buildRoles);
  const written = new Set<string>();

  /** Every path a write tool could act on, resolved; a second field must not smuggle one past the check. */
  const pathsOf = (input: Record<string, unknown>): string[] =>
    [input.file_path, input.notebook_path]
      .filter((path): path is string => typeof path === "string" && path !== "")
      .map((path) => canonical(resolve(root, path)));

  /** Why this brief may not start build work, or null when it may. */
  const briefProblem = (role: string, brief: string): string | null => {
    const seen = (brief.match(CANDIDATE) ?? []).map((c) =>
      c.replace(LEADING_MARKUP, ""),
    );
    let problem = `The brief names no chunk plan the gate can find under ${shownPlans}/${seen.length > 0 ? ` (it saw ${seen.map((c) => JSON.stringify(c)).join(", ")})` : ""}. Every change is planned first: have ${PLANNER} write the study (${shownPlans}/<YYYY-MM-DD>-<slug>/study.md) and the chunk plans (${shownPlans}/<YYYY-MM-DD>-<slug>/chunks/NN-<name>.md), then brief ${role} with the chunk plan's path. A trivial change is still one chunk.`;
    for (const candidate of seen) {
      const path = canonical(resolve(root, candidate));
      if (!isInside(path, plans)) continue;
      const parts = relative(plans, path).split(sep);
      if (
        parts.length !== 3 ||
        parts[1] !== "chunks" ||
        !parts[2]!.endsWith(".md")
      ) {
        continue;
      }
      if (!isFile(path)) {
        problem = `The chunk plan ${relative(root, path)} does not exist. Have ${PLANNER} write it first, then brief ${role} with its path.`;
        continue;
      }
      if (!isFile(join(plans, parts[0]!, "study.md"))) {
        problem = `The run folder ${relative(root, join(plans, parts[0]!))} has no study.md. Have ${PLANNER} study the codebase and write it before any build work.`;
        continue;
      }
      return null;
    }
    return problem;
  };

  return {
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async (input) => {
              try {
                if (input.hook_event_name !== "PreToolUse") {
                  return { continue: true };
                }
                const isDelegation = isOneOf(DELEGATION_TOOLS, input.tool_name);
                const isWrite = isOneOf(WRITE_TOOLS, input.tool_name);
                if (!isDelegation && !isWrite) return { continue: true };
                const toolInput = input.tool_input;
                const actor = actorOf(input);
                let why: string | null = null;

                if (!isRecord(toolInput)) {
                  why = `The ${input.tool_name} call's input is not an object, so the workflow gate cannot check it.`;
                } else if (isDelegation) {
                  const role = toolInput.subagent_type;
                  if (typeof role === "string" && buildRoles.has(role)) {
                    const brief =
                      typeof toolInput.prompt === "string"
                        ? toolInput.prompt
                        : "";
                    why = briefProblem(role, brief);
                  }
                } else if (actor.kind === "agent") {
                  const paths = pathsOf(toolInput);
                  const outside = paths.find((path) => !isInside(path, plans));
                  const inside = paths.find((path) => isInside(path, plans));
                  if (actor.type === PLANNER) {
                    if (paths.length === 0) {
                      why = `The ${input.tool_name} call names no file, so the workflow gate cannot check it.`;
                    } else if (outside !== undefined) {
                      why = `${PLANNER} writes only plans, under ${shownPlans}/. ${relative(root, outside)} is outside it; the engineers change code from your chunk plans.`;
                    }
                  } else if (inside !== undefined) {
                    const path = inside;
                    why = `${relative(root, path)} is a plan; only ${PLANNER} may change files under ${shownPlans}/. Follow the plan, and if it is wrong, stop and report it as a plan gap; the manager routes it back to ${PLANNER}.`;
                  }
                }

                if (why === null) return { continue: true };
                options.onDeny?.(input.tool_use_id, why);
                return deny(why);
              } catch (error) {
                return deny(
                  `The workflow gate failed (${(error as Error)?.message ?? String(error)}), so this call is blocked.`,
                );
              }
            },
          ],
        },
      ],
      PostToolUse: [
        {
          hooks: [
            async (input) => {
              if (
                input.hook_event_name === "PostToolUse" &&
                isOneOf(WRITE_TOOLS, input.tool_name) &&
                actorOf(input).kind === "agent" &&
                input.agent_type === PLANNER &&
                isRecord(input.tool_input)
              ) {
                for (const path of pathsOf(input.tool_input)) {
                  if (isInside(path, plans)) written.add(path);
                }
              }
              return { continue: true };
            },
          ],
        },
      ],
    },
    files: () => [...written].map((path) => relative(root, path)).sort(),
  };
}
