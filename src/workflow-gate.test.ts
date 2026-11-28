import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { createWorkflowGate } from "./workflow-gate.js";

const signal = new AbortController().signal;
const PLANS = "docs/dev-team";
const RUN = `${PLANS}/2026-11-28-add-export`;
const CHUNK = `${RUN}/chunks/01-export-endpoint.md`;

function project({ study = true, chunk = true } = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "sdt-gate-")));
  mkdirSync(join(cwd, RUN, "chunks"), { recursive: true });
  mkdirSync(join(cwd, "src"), { recursive: true });
  if (study) writeFileSync(join(cwd, RUN, "study.md"), "# Study\n");
  if (chunk) writeFileSync(join(cwd, CHUNK), "# Chunk 1\n");
  return cwd;
}

function gate(cwd: string, denials: string[] = []) {
  return createWorkflowGate({
    cwd,
    plansDir: PLANS,
    buildRoles: ["backend-engineer", "qa-tester", "target-writer"],
    onDeny: (_id, reason) => denials.push(reason),
  });
}

type Event = "PreToolUse" | "PostToolUse";

async function fire(
  g: ReturnType<typeof createWorkflowGate>,
  event: Event,
  agent: string | undefined,
  tool: string,
  input: unknown,
) {
  const id = `t-${Math.random()}`;
  const hookInput = {
    hook_event_name: event,
    session_id: "s",
    transcript_path: "/t",
    cwd: "/",
    tool_name: tool,
    tool_input: input,
    tool_use_id: id,
    ...(event === "PostToolUse" ? { tool_response: { ok: true } } : {}),
    ...(agent ? { agent_type: agent, agent_id: `${agent}-1` } : {}),
  } as HookInput;
  const outputs = [];
  for (const matcher of g.hooks[event]) {
    for (const hook of matcher.hooks)
      outputs.push(await hook(hookInput, id, { signal }));
  }
  const denied = outputs.find(
    (o) =>
      (o as { hookSpecificOutput?: { permissionDecision?: string } })
        .hookSpecificOutput?.permissionDecision === "deny",
  ) as { hookSpecificOutput: { permissionDecisionReason: string } } | undefined;
  return denied?.hookSpecificOutput.permissionDecisionReason;
}

const delegate = (
  g: ReturnType<typeof createWorkflowGate>,
  to: string,
  prompt: string,
) =>
  fire(g, "PreToolUse", undefined, "Agent", {
    subagent_type: to,
    description: "d",
    prompt,
  });

describe("workflow gate G1: a build role works only from a chunk plan", () => {
  it("refuses a delegation whose brief names no chunk plan, and says what to do", async () => {
    const denials: string[] = [];
    const g = gate(project(), denials);
    const why = await delegate(
      g,
      "backend-engineer",
      "Add the export endpoint.",
    );
    assert.match(why ?? "", /planner/);
    assert.match(why ?? "", /docs\/dev-team\/<YYYY-MM-DD>-<slug>\/chunks\//);
    assert.equal(denials.length, 1);
  });

  it("refuses a chunk plan that doesn't exist", async () => {
    const why = await delegate(
      gate(project({ chunk: false })),
      "backend-engineer",
      `Follow ${CHUNK}.`,
    );
    assert.match(why ?? "", /does not exist/);
  });

  it("refuses when the run folder has no study", async () => {
    const why = await delegate(
      gate(project({ study: false })),
      "qa-tester",
      `Follow ${CHUNK}.`,
    );
    assert.match(why ?? "", /study\.md/);
  });

  it("refuses a path that only looks like a chunk plan", async () => {
    const cwd = project();
    writeFileSync(join(cwd, RUN, "plan.md"), "# Plan\n");
    writeFileSync(join(cwd, RUN, "chunks", "notes.txt"), "x");
    const g = gate(cwd);
    for (const path of [
      `${RUN}/plan.md`,
      `${RUN}/chunks/notes.txt`,
      `${RUN}/chunks/../study.md`,
      `elsewhere/${CHUNK}`,
    ]) {
      assert.ok(await delegate(g, "backend-engineer", `Follow ${path}.`), path);
    }
  });

  it("refuses a chunk plan reached through a symlink out of the plans directory", async () => {
    const cwd = project({ chunk: false });
    mkdirSync(join(cwd, "outside"));
    writeFileSync(join(cwd, "outside", "01-x.md"), "# fake\n");
    symlinkSync(
      join(cwd, "outside", "01-x.md"),
      join(cwd, RUN, "chunks", "01-x.md"),
    );
    assert.ok(
      await delegate(
        gate(cwd),
        "backend-engineer",
        `Follow ${RUN}/chunks/01-x.md.`,
      ),
    );
  });

  it("allows a brief that names an existing chunk plan, relative or absolute", async () => {
    const cwd = project();
    const g = gate(cwd);
    assert.equal(
      await delegate(
        g,
        "backend-engineer",
        `Implement \`${CHUNK}\` (study: ${RUN}/study.md).`,
      ),
      undefined,
    );
    assert.equal(
      await delegate(g, "qa-tester", `Write the tests in ${join(cwd, CHUNK)}`),
      undefined,
    );
    assert.equal(
      await delegate(g, "target-writer", `Plan: ${CHUNK}`),
      undefined,
    );
  });

  it("never gates planner, advisers, reviewers or the manager's other tools", async () => {
    const g = gate(project({ study: false, chunk: false }));
    for (const role of [
      "planner",
      "architect",
      "product-manager",
      "code-reviewer",
      "read-only-helper",
    ]) {
      assert.equal(await delegate(g, role, "Study the repo."), undefined, role);
    }
    assert.equal(
      await fire(g, "PreToolUse", undefined, "Read", { file_path: "src/a.ts" }),
      undefined,
    );
  });

  it("checks the Task spelling of a delegation too", async () => {
    const why = await fire(gate(project()), "PreToolUse", undefined, "Task", {
      subagent_type: "backend-engineer",
      prompt: "go",
    });
    assert.ok(why);
  });
});

describe("workflow gate G2: planner writes only plans", () => {
  it("allows planner's writes inside the plans directory and refuses them elsewhere", async () => {
    const cwd = project();
    const g = gate(cwd);
    assert.equal(
      await fire(g, "PreToolUse", "planner", "Write", {
        file_path: join(cwd, RUN, "plan.md"),
      }),
      undefined,
    );
    assert.equal(
      await fire(g, "PreToolUse", "planner", "Edit", {
        file_path: `${RUN}/study.md`,
      }),
      undefined,
    );
    const why = await fire(g, "PreToolUse", "planner", "Write", {
      file_path: join(cwd, "src/a.ts"),
    });
    assert.match(why ?? "", /docs\/dev-team/);
    assert.ok(
      await fire(g, "PreToolUse", "planner", "Write", {
        file_path: `${PLANS}/../../escape.md`,
      }),
    );
    assert.ok(
      await fire(g, "PreToolUse", "planner", "NotebookEdit", {
        notebook_path: "src/n.ipynb",
      }),
    );
  });

  it("refuses planner's write through a symlink that leaves the plans directory", async () => {
    const cwd = project();
    mkdirSync(join(cwd, "outside"));
    symlinkSync(join(cwd, "outside"), join(cwd, RUN, "out"));
    assert.ok(
      await fire(gate(cwd), "PreToolUse", "planner", "Write", {
        file_path: `${RUN}/out/x.md`,
      }),
    );
  });
});

describe("workflow gate G3: nobody else rewrites a plan", () => {
  it("refuses another role's file-tool write inside the plans directory, and leaves other writes alone", async () => {
    const cwd = project();
    const g = gate(cwd);
    const why = await fire(g, "PreToolUse", "backend-engineer", "Edit", {
      file_path: CHUNK,
    });
    assert.match(why ?? "", /planner/);
    assert.ok(
      await fire(g, "PreToolUse", "qa-tester", "Write", {
        file_path: join(cwd, RUN, "study.md"),
      }),
    );
    assert.equal(
      await fire(g, "PreToolUse", "backend-engineer", "Write", {
        file_path: "src/a.ts",
      }),
      undefined,
    );
  });
});

describe("workflow gate evidence", () => {
  it("lists the files planner wrote, relative and sorted, and only those", async () => {
    const cwd = project();
    const g = gate(cwd);
    await fire(g, "PostToolUse", "planner", "Write", {
      file_path: join(cwd, CHUNK),
    });
    await fire(g, "PostToolUse", "planner", "Write", {
      file_path: `${RUN}/study.md`,
    });
    await fire(g, "PostToolUse", "backend-engineer", "Write", {
      file_path: "src/a.ts",
    });
    assert.deepEqual(g.files(), [CHUNK, `${RUN}/study.md`]);
  });

  it("denies the call when its input can't be checked", async () => {
    const g = gate(project());
    assert.ok(await fire(g, "PreToolUse", undefined, "Agent", "not an object"));
    assert.ok(
      await fire(g, "PreToolUse", "planner", "Write", { file_path: 42 }),
    );
  });
});

describe("workflow gate review fixes", () => {
  it("finds a chunk plan path however the brief formats it", async () => {
    const cwd = project();
    const g = gate(cwd);
    for (const brief of [
      `**${CHUNK}**`,
      `_${CHUNK}_`,
      `*${CHUNK}*`,
      `@${CHUNK}`,
      `plan:${CHUNK}`,
      `file://${join(cwd, CHUNK)}`,
      `- [chunk](${CHUNK})`,
    ]) {
      assert.equal(
        await delegate(g, "backend-engineer", `Implement ${brief} now.`),
        undefined,
        brief,
      );
    }
    assert.ok(
      await delegate(g, "backend-engineer", `Implement elsewhere/${CHUNK}.`),
    );
  });

  it("names the near-miss paths it saw when it refuses", async () => {
    const why = await delegate(
      gate(project()),
      "backend-engineer",
      `Follow ${RUN}/chunks/99-missing.md.`,
    );
    assert.match(why ?? "", /99-missing\.md/);
  });

  it("matches the plans directory in any case the filesystem treats as the same", async (t) => {
    const cwd = project();
    const upper = join(cwd, "DOCS", "DEV-TEAM");
    const { existsSync } = await import("node:fs");
    if (!existsSync(upper)) return t.skip("case-sensitive filesystem");
    const g = gate(cwd);
    assert.ok(
      await fire(g, "PreToolUse", "backend-engineer", "Edit", {
        file_path: "DOCS/DEV-TEAM/2026-11-28-add-export/study.md",
      }),
    );
    assert.ok(
      await fire(g, "PreToolUse", "backend-engineer", "Write", {
        file_path: "Docs/Dev-Team/2026-11-28-new/study.md",
      }),
    );
  });

  it("checks every path field a write tool could act on", async () => {
    const cwd = project();
    const g = gate(cwd);
    assert.ok(
      await fire(g, "PreToolUse", "planner", "NotebookEdit", {
        file_path: `${RUN}/a.md`,
        notebook_path: "src/x.ipynb",
      }),
    );
    assert.ok(
      await fire(g, "PreToolUse", "backend-engineer", "NotebookEdit", {
        file_path: "src/x",
        notebook_path: `${RUN}/n.ipynb`,
      }),
    );
  });

  it("refuses a plans directory that resolves to the project root or outside it", () => {
    const cwd = project();
    symlinkSync(cwd, join(cwd, "loop"));
    symlinkSync(tmpdir(), join(cwd, "out"));
    for (const plansDir of ["loop", "out/plans"]) {
      assert.throws(
        () => createWorkflowGate({ cwd, plansDir, buildRoles: [] }),
        /plansDir/,
        plansDir,
      );
    }
  });
});
