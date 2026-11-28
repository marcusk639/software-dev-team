import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { describe, it } from "node:test";
import { loadOrchestratorPrompt } from "./orchestrator/index.js";
import { resolveProfile } from "./profiles/registry.js";
import { promptSections } from "./prompts.js";
import { loadTeam, ROLES } from "./team.js";

const section = (prompt: string, name: string) =>
  new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(prompt)?.[1] ?? "";

/** Asserts the patterns appear in this order in the text. */
function inOrder(text: string, patterns: RegExp[]) {
  let from = 0;
  for (const pattern of patterns) {
    const at = text.slice(from).search(pattern);
    assert.ok(at >= 0, `${pattern} missing after offset ${from}`);
    from += at + 1;
  }
}

describe("the manager's workflow: study, decide, plan, then chunk by chunk", () => {
  const prompt = loadOrchestratorPrompt();
  const workflow = section(prompt, "workflow");

  it("studies the codebase, settles decisions, plans in chunks, then builds each chunk tests-first", () => {
    inOrder(workflow, [
      /planner[^.]*study/i,
      /product-manager/,
      /planner[^.]*chunk/i,
      /qa-tester[^.]*failing/i,
      /engineer/,
      /code-reviewer/,
    ]);
  });

  it("names the run folder under the profile's plans directory", async () => {
    assert.match(workflow, /docs\/dev-team\/<YYYY-MM-DD>-<slug>\//);
    const regroup = loadOrchestratorPrompt(
      new Map(),
      await resolveProfile({ selector: "regroup", cwd: tmpdir() }),
    );
    assert.match(
      section(regroup, "workflow"),
      /regroup\/docs\/superpowers\/plans\/dev-team\/<YYYY-MM-DD>-<slug>\//,
    );
    assert.doesNotMatch(regroup, /\{\{/);
  });

  it("briefs every build role with the study and its chunk plan, and checks the plan was followed", () => {
    assert.match(
      section(prompt, "delegation_brief"),
      /study\.md[\s\S]*chunks\//,
    );
    assert.match(section(prompt, "quality_bar"), /deviation/i);
    assert.match(section(prompt, "verification"), /chunk plan/i);
  });

  it("sends a wrong plan back to planner instead of improvising", () => {
    assert.match(workflow, /plan gap[^.]*planner|planner[^.]*plan gap/i);
  });
});

describe("every specialist studies first and follows the plan strictly", () => {
  for (const selector of ["generic", "regroup"]) {
    it(`in the ${selector} team, including roles whose profile core replaces <workflow>`, async () => {
      const team = loadTeam(
        new Map(),
        await resolveProfile({ selector, cwd: tmpdir() }),
      );
      for (const role of Object.keys(team)) {
        const text = section(team[role]!.prompt, "study_and_plan");
        assert.ok(
          promptSections(team[role]!.prompt).includes("study_and_plan"),
          `${role} lacks <study_and_plan>`,
        );
        assert.match(text, /study\.md/, role);
        assert.match(text, /strictly/, role);
        assert.match(text, /plan gap/, role);
      }
    });
  }

  it("has qa-tester take the acceptance tests from the chunk plan", () => {
    assert.match(
      section(loadTeam()["qa-tester"].prompt, "test_first_brief"),
      /chunk plan/i,
    );
  });

  it("starts each generic engineer's workflow from the study and the chunk plan", () => {
    const team = loadTeam();
    for (const role of [
      "backend-engineer",
      "frontend-engineer",
      "mobile-developer",
      "database-specialist",
    ] as const) {
      assert.match(
        section(team[role].prompt, "workflow").split("\n")[0] ?? "",
        /study[\s\S]*chunk plan/i,
        role,
      );
    }
    assert.ok(ROLES.includes("planner"));
  });
});

describe("{{plans_dir}} in a project's section override", () => {
  it("is filled like {{roster}}", () => {
    const prompt = loadOrchestratorPrompt(
      new Map([
        [
          "orchestrator",
          { sections: { workflow: "Write plans under {{plans_dir}}/x." } },
        ],
      ]),
    );
    assert.match(
      section(prompt, "workflow"),
      /^Write plans under docs\/dev-team\/x\.$/,
    );
  });
});
