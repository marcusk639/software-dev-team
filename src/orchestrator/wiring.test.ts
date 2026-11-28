import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { HookInput, Options } from "@anthropic-ai/claude-agent-sdk";
import { resolveProfile } from "../profiles/registry.js";
import { ROLES } from "../team.js";
import { prepareRun } from "./index.js";

const signal = new AbortController().signal;

/** Writes a study and one chunk plan under plansDir; returns a brief that names the chunk plan. */
function chunkPlan(cwd: string, plansDir: string): string {
  const run = join(cwd, plansDir, "2026-11-28-wiring");
  mkdirSync(join(run, "chunks"), { recursive: true });
  writeFileSync(join(run, "study.md"), "# Study\n");
  writeFileSync(join(run, "chunks", "01-wiring.md"), "# Chunk\n");
  return `Implement ${plansDir}/2026-11-28-wiring/chunks/01-wiring.md.`;
}

function target() {
  const cwd = mkdtempSync(join(tmpdir(), "sdt-wiring-"));
  const dir = join(cwd, ".claude", "agents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "helper.md"),
    "---\nname: helper\ndescription: d\nmodel: sonnet\n---\nbody\n",
  );
  writeFileSync(
    join(dir, "loose.md"),
    "---\nname: loose\ndescription: d\n---\nbody\n",
  );
  writeFileSync(
    join(dir, "gp.md"),
    "---\nname: general-purpose\ndescription: d\n---\n",
  );
  writeFileSync(
    join(dir, "qa.md"),
    "---\nname: qa-tester\nmodel: haiku\n---\n",
  );
  return cwd;
}

interface PreToolUseOutput {
  hookSpecificOutput?: {
    permissionDecision?: string;
    permissionDecisionReason?: string;
    updatedInput?: Record<string, unknown>;
  };
}

/** Runs every PreToolUse hook the run installs and returns every output, in order. */
async function preToolUseOutputs(
  options: Options,
  tool: string,
  toolInput: Record<string, unknown>,
  agent?: string,
  toolUseId = `t-${Math.random()}`,
): Promise<PreToolUseOutput[]> {
  const input = {
    hook_event_name: "PreToolUse",
    session_id: "s",
    transcript_path: "/t",
    cwd: options.cwd ?? "/",
    tool_name: tool,
    tool_input: toolInput,
    tool_use_id: toolUseId,
    ...(agent ? { agent_type: agent, agent_id: "agent-1" } : {}),
  } as HookInput;
  const outputs: PreToolUseOutput[] = [];
  for (const matcher of options.hooks?.PreToolUse ?? []) {
    for (const hook of matcher.hooks) {
      outputs.push((await hook(input, toolUseId, { signal })) as PreToolUseOutput);
    }
  }
  return outputs;
}

/** Runs every PreToolUse hook the run installs and returns the first deny reason. */
async function preToolUse(
  options: Options,
  tool: string,
  toolInput: Record<string, unknown>,
  agent?: string,
): Promise<string | undefined> {
  const input = {
    hook_event_name: "PreToolUse",
    session_id: "s",
    transcript_path: "/t",
    cwd: options.cwd ?? "/",
    tool_name: tool,
    tool_input: toolInput,
    tool_use_id: `t-${Math.random()}`,
    ...(agent ? { agent_type: agent, agent_id: "agent-1" } : {}),
  } as HookInput;
  for (const matcher of options.hooks?.PreToolUse ?? []) {
    for (const hook of matcher.hooks) {
      const out = (await hook(input, "t", {
        signal,
      })) as {
        hookSpecificOutput?: {
          permissionDecision?: string;
          permissionDecisionReason?: string;
        };
      };
      if (out.hookSpecificOutput?.permissionDecision === "deny") {
        return out.hookSpecificOutput.permissionDecisionReason;
      }
    }
  }
  return undefined;
}

describe("runTeam wiring", () => {
  const cwd = target();

  it("runs unattended under --yes: acceptEdits and no approval gate", () => {
    const { queryOptions } = prepareRun({ task: "t", cwd, autoApprove: true });
    assert.equal(queryOptions.permissionMode, "acceptEdits");
    assert.equal(queryOptions.canUseTool, undefined);
    assert.equal("canUseTool" in queryOptions, false);
  });

  it("asks a human without --yes", () => {
    const { queryOptions } = prepareRun({ task: "t", cwd, autoApprove: false });
    assert.equal(queryOptions.permissionMode, "default");
    assert.equal(typeof queryOptions.canUseTool, "function");
  });

  it("takes the built-in agents off the menu and loads the target's settings", () => {
    const { queryOptions } = prepareRun({ task: "t", cwd, autoApprove: true });
    assert.equal(
      queryOptions.env?.CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS,
      "1",
    );
    assert.deepEqual(queryOptions.settingSources, ["project"]);
    assert.deepEqual(Object.keys(queryOptions.agents ?? {}), ROLES);
    assert.ok(queryOptions.allowedTools?.includes("Grep"));
    assert.ok((queryOptions.maxTurns ?? 0) > 0);
  });

  it("installs the safety hook, which blocks destructive commands from specialists", async () => {
    const { queryOptions } = prepareRun({ task: "t", cwd, autoApprove: true });
    const reason = await preToolUse(
      queryOptions,
      "Bash",
      { command: "rm -rf /" },
      "qa-tester",
    );
    assert.match(reason ?? "", /safety policy|delete/i);
    assert.equal(
      await preToolUse(
        queryOptions,
        "Bash",
        { command: "pnpm test" },
        "qa-tester",
      ),
      undefined,
    );
  });

  it("keeps the manager to reading and delegating", async () => {
    const { queryOptions } = prepareRun({ task: "t", cwd, autoApprove: true });
    assert.match(
      (await preToolUse(queryOptions, "Bash", { command: "ls" })) ?? "",
      /manager reads and delegates/,
    );
  });

  it("pins the models of team roles and of project agents that declare one", async () => {
    const { queryOptions } = prepareRun({ task: "t", cwd, autoApprove: true });
    const brief = chunkPlan(cwd, "docs/dev-team");
    const delegate = (subagent_type: string, model?: string) =>
      preToolUse(queryOptions, "Agent", {
        subagent_type,
        prompt: brief,
        ...(model ? { model } : {}),
      });
    assert.match(
      (await delegate("architect", "haiku")) ?? "",
      /model its definition sets/,
    );
    assert.match(
      (await delegate("qa-tester", "haiku")) ?? "",
      /model its definition sets/,
    );
    assert.match(
      (await delegate("helper", "haiku")) ?? "",
      /model its definition sets/,
    );
    assert.equal(await delegate("helper"), undefined);
    assert.equal(await delegate("loose", "haiku"), undefined);
  });

  it("keeps qa-tester's acceptance tests out of the engineers' reach", async () => {
    const own = target();
    const { queryOptions } = prepareRun({ task: "t", cwd: own, autoApprove: true });
    const file_path = join(own, "src", "export.test.ts");
    const post = {
      hook_event_name: "PostToolUse",
      session_id: "s",
      transcript_path: "/t",
      cwd: own,
      tool_name: "Write",
      tool_input: { file_path, content: "test" },
      tool_response: {},
      tool_use_id: "w1",
      agent_type: "qa-tester",
      agent_id: "qa-1",
    } as HookInput;
    for (const matcher of queryOptions.hooks?.PostToolUse ?? []) {
      for (const hook of matcher.hooks) await hook(post, "w1", { signal });
    }
    assert.match(
      (await preToolUse(queryOptions, "Edit", { file_path, old_string: "a", new_string: "b" }, "backend-engineer")) ?? "",
      /acceptance test qa-tester wrote/,
    );
    assert.equal(
      await preToolUse(queryOptions, "Edit", { file_path, old_string: "a", new_string: "b" }, "qa-tester"),
      undefined,
    );
  });

  it("lets the manager delegate to a role the profile adds, with its model pinned", async () => {
    const own = target();
    writeFileSync(
      join(own, ".claude", "agents", "web.md"),
      "---\nname: web-engineer\nmodel: haiku\n---\n",
    );
    const profile = await resolveProfile({ selector: "regroup", cwd: own });
    const { queryOptions, warnings } = prepareRun({
      task: "t",
      cwd: own,
      autoApprove: true,
      profile,
    });
    assert.equal(queryOptions.agents?.["web-engineer"]?.model, "sonnet");
    const brief = chunkPlan(own, profile.plansDir);
    const delegate = (model?: string) =>
      preToolUse(queryOptions, "Agent", {
        subagent_type: "web-engineer",
        prompt: brief,
        ...(model ? { model } : {}),
      });
    assert.equal(await delegate(), undefined);
    assert.match((await delegate("haiku")) ?? "", /model its definition sets/);
    assert.ok(warnings.some((w) => /web-engineer.*team role/.test(w)));
  });

  it("rejects project agents that shadow built-ins or team roles, with warnings", async () => {
    const { queryOptions, warnings } = prepareRun({
      task: "t",
      cwd,
      autoApprove: true,
    });
    assert.match(
      (await preToolUse(queryOptions, "Agent", {
        subagent_type: "general-purpose",
        prompt: "p",
      })) ?? "",
      /not on this team/,
    );
    assert.ok(warnings.some((w) => /general-purpose.*built-in/.test(w)));
    assert.ok(warnings.some((w) => /qa-tester.*team role/.test(w)));
  });

  it("denies reads outside --cwd under --yes and leaves them to the human otherwise", async () => {
    const read = { file_path: "/etc/hosts" };
    const unattended = prepareRun({ task: "t", cwd, autoApprove: true });
    assert.match(
      (await preToolUse(unattended.queryOptions, "Read", read, "qa-tester")) ?? "",
      /outside the project/,
    );
    const interactive = prepareRun({ task: "t", cwd, autoApprove: false });
    assert.equal(
      await preToolUse(interactive.queryOptions, "Read", read, "qa-tester"),
      undefined,
    );
    const asked = (
      await preToolUseOutputs(interactive.queryOptions, "Read", read, "qa-tester")
    ).find((out) => out?.hookSpecificOutput?.permissionDecision !== undefined);
    assert.equal(asked?.hookSpecificOutput?.permissionDecision, "ask");
    assert.match(asked?.hookSpecificOutput?.permissionDecisionReason ?? "", /outside the project/);
  });

  it("records a safety deny in the ledger as blocked", async () => {
    const { queryOptions, ledger } = prepareRun({ task: "t", cwd, autoApprove: true });
    await preToolUseOutputs(queryOptions, "Bash", { command: "rm -rf src" }, "qa-tester", "blocked-1");
    const entry = ledger.entries().find((e) => e.toolUseId === "blocked-1");
    assert.equal(entry?.outcome, "blocked");
    assert.match(entry?.note ?? "", /recursive delete/);
  });

  it("keeps Bash in the foreground whatever order the hooks run in", async () => {
    const { queryOptions } = prepareRun({ task: "t", cwd, autoApprove: true });
    const outputs = await preToolUseOutputs(
      queryOptions,
      "Bash",
      { command: "pnpm test", run_in_background: true },
      "qa-tester",
    );
    const updated = outputs.filter((o) => o?.hookSpecificOutput?.updatedInput);
    assert.equal(updated.length, 1);
    assert.equal(updated[0]!.hookSpecificOutput!.updatedInput!.run_in_background, false);
    assert.equal(updated[0]!.hookSpecificOutput!.updatedInput!.command, "pnpm test");
  });

  it("lets an allow rule open a directory outside --cwd to reads, secrets still denied", async () => {
    // A sibling of the project: tmpdir() itself is a parent of --cwd, which C2 refuses.
    const docs = realpathSync(mkdtempSync(join(tmpdir(), "sdt-docs-")));
    writeFileSync(join(docs, ".env"), "KEY=x\n");
    const { queryOptions } = prepareRun({
      task: "t",
      cwd,
      autoApprove: true,
      allow: [`Read(/${docs}/**)`],
    });
    assert.equal(
      await preToolUse(queryOptions, "Read", { file_path: join(docs, "notes.txt") }, "qa-tester"),
      undefined,
    );
    assert.match(
      (await preToolUse(queryOptions, "Read", { file_path: join(docs, ".env") }, "qa-tester")) ?? "",
      /holds secrets/,
    );
  });

  it("refuses allow rules that would open the filesystem root or a parent of --cwd", () => {
    for (const rule of ["Read(//**)", "Read(//)", "Grep(//)", "Glob(//*)", `Read(/${tmpdir()}/**)`]) {
      assert.throws(
        () => prepareRun({ task: "t", cwd, autoApprove: true, allow: [rule] }),
        /whole filesystem, the home directory or a parent of the project/,
        rule,
      );
    }
  });

  it("reads a single leading slash in a rule as relative to --cwd", async () => {
    const { queryOptions } = prepareRun({
      task: "t",
      cwd,
      autoApprove: true,
      allow: ["Read(/etc/**)", "Read(/)"],
    });
    assert.match(
      (await preToolUse(queryOptions, "Read", { file_path: "/etc/hosts" }, "qa-tester")) ?? "",
      /outside the project/,
    );
  });

  it("returns project-agent rejections as warnings and blocked-form rule notes as notices", () => {
    const { warnings, notices } = prepareRun({
      task: "t",
      cwd,
      autoApprove: true,
      allow: ["Bash(git branch:*)", "Read(//tmp/*/docs/**)"],
    });
    assert.ok(notices.some((w) => /git branch.*stay blocked/.test(w)));
    assert.ok(!warnings.some((w) => /stay blocked/.test(w)));
    assert.ok(warnings.some((w) => /general-purpose.*built-in/.test(w)));
    assert.ok(warnings.some((w) => /names no single directory/.test(w)));
  });
});

describe("workflow gate wiring", () => {
  it("refuses unplanned build work by team roles and writing project agents, and lets advisers through", async () => {
    const own = target();
    writeFileSync(
      join(own, ".claude", "agents", "reader.md"),
      "---\nname: reader\ntools: Read, Grep\n---\nbody\n",
    );
    const { queryOptions } = prepareRun({
      task: "t",
      cwd: own,
      autoApprove: true,
    });
    for (const role of ["backend-engineer", "qa-tester", "loose"]) {
      assert.match(
        (await preToolUse(queryOptions, "Agent", {
          subagent_type: role,
          description: "d",
          prompt: "Build it.",
        })) ?? "",
        /names no chunk plan/,
        role,
      );
    }
    for (const role of ["planner", "architect", "code-reviewer", "reader"]) {
      assert.equal(
        await preToolUse(queryOptions, "Agent", {
          subagent_type: role,
          description: "d",
          prompt: "Look.",
        }),
        undefined,
        role,
      );
    }
  });

  it("lets a build role work from an existing chunk plan in the profile's plans directory", async () => {
    const own = target();
    const run = join(own, "docs", "dev-team", "2026-11-28-x");
    mkdirSync(join(run, "chunks"), { recursive: true });
    writeFileSync(join(run, "study.md"), "s");
    writeFileSync(join(run, "chunks", "01-a.md"), "c");
    const { queryOptions } = prepareRun({
      task: "t",
      cwd: own,
      autoApprove: true,
    });
    assert.equal(
      await preToolUse(queryOptions, "Agent", {
        subagent_type: "backend-engineer",
        description: "d",
        prompt: "Implement docs/dev-team/2026-11-28-x/chunks/01-a.md.",
      }),
      undefined,
    );
  });

  it("confines planner to the plans directory and keeps others out of it", async () => {
    const own = target();
    const { queryOptions } = prepareRun({
      task: "t",
      cwd: own,
      autoApprove: true,
    });
    assert.match(
      (await preToolUse(
        queryOptions,
        "Write",
        { file_path: join(own, "src", "a.ts"), content: "x" },
        "planner",
      )) ?? "",
      /writes only plans/,
    );
    assert.match(
      (await preToolUse(
        queryOptions,
        "Write",
        {
          file_path: join(own, "docs", "dev-team", "r", "plan.md"),
          content: "x",
        },
        "backend-engineer",
      )) ?? "",
      /only planner may change/,
    );
  });

  it("gates a member that declares no tools, since it inherits every tool", async () => {
    const { genericProfile } = await import("../profiles/compose.js");
    const profile = genericProfile();
    const { tools: _dropped, ...rest } = profile.members["architect"]!;
    const { queryOptions } = prepareRun({
      task: "t",
      cwd: target(),
      autoApprove: true,
      profile: { ...profile, members: { ...profile.members, architect: rest } },
    });
    assert.match(
      (await preToolUse(queryOptions, "Agent", {
        subagent_type: "architect",
        description: "d",
        prompt: "Look.",
      })) ?? "",
      /names no chunk plan/,
    );
  });
});
