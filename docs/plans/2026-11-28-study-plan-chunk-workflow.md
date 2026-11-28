# Study → plan → chunk workflow, with harness gates

**Date:** 2026-11-28 · **Branch:** `feat/study-plan-chunk-workflow` · **Status:** implemented; reviewed (code + security), findings fixed

## Goal

The owner's direction (2026-11-28):

- The team works test-driven.
- Before working on any codebase, it explores and learns the codebase's conventions, patterns and rules, and then follows them strictly.
- Every task is planned thoroughly before implementation and broken into small, manageable chunks.
- Each chunk has its own detailed implementation plan, which the team uses to guide its work.

Owner decisions (2026-11-28):

1. **Plan storage:** plans are files in the target repository, in a plans directory that each profile can configure. They are left uncommitted with the rest of the change.
2. **Enforcement:** prompts plus harness gates, as the acceptance-test lock already does.
3. **Roles:** a new `planner` role (opus) does the codebase study and writes the chunked plan and each chunk's implementation plan. Architect keeps structural decisions.

## What exists today

- **TDD.** The manager's `<workflow>` step 4 has qa-tester write failing acceptance tests before any engineer starts. The team's `<test_first>` makes every coding role work test-first. `src/test-authorship.ts` locks qa-tester's tests from other roles' file tools. `<quality_bar>` requires red-then-green evidence in the ledger.
- **Exploration.** One line in `<repository>` ("Follow the conventions the repository already uses"), plus each engineer's "read the surrounding code". No stage produces a conventions brief, and specialists see only their brief.
- **Planning.** "Plan first … state the plan briefly." There is no chunking, no per-chunk plan, and nothing ties an engineer to a plan.

## Design

### The run folder

Everything the planner writes for a run lives in one folder:

```
<plansDir>/<YYYY-MM-DD>-<slug>/
  study.md                  # the codebase study: conventions, patterns, rules, commands, cited path:line
  plan.md                   # the task's chunked plan: chunks, order, dependencies, acceptance criteria per chunk
  chunks/NN-<name>.md       # one detailed implementation plan per chunk
```

`plansDir` is a new profile field, relative to the project root. The default is `docs/dev-team`; Regroup's is `regroup/docs/superpowers/plans/dev-team`.

### Workflow (manager)

1. **Study.** planner reads the repository's instruction files, rules, nearby code, tests and commands, and writes `study.md`. Every study claim cites `path:line`. On a resumed run, an existing study for the same run folder is reused.
2. **Decisions.** product-manager, architect and ux-designer work as today, each briefed with the study.
3. **Plan.** planner writes `plan.md` and one `chunks/NN-<name>.md` per chunk, from the study and the decisions.
   - A chunk is one testable behaviour, a few files, and reviewable on its own. Independent chunks are marked as able to run in parallel.
   - Each chunk plan holds: goal, files, ordered steps, the failing tests to write first (and their level), the conventions that apply (citing the study), verification commands, done criteria, and what is out of scope.
4. **Per chunk**, in dependency order:
   1. qa-tester writes that chunk's acceptance tests and quotes them failing.
   2. The engineer implements against the chunk plan: steps in order, and any deviation reported with its reason. A wrong plan is reported as a plan gap, and the manager routes it back to planner.
   3. code-reviewer and qa-tester verify, then the review cycles run as today.
5. **Report.** The final message lists the run folder.

### Harness gates (new `src/workflow-gate.ts`, modelled on `test-authorship.ts`)

- **G1, delegation gate.** A delegation to a _build role_ is refused unless both of these hold:
  - its brief names a chunk plan, `<plansDir>/<run>/chunks/<file>.md`, that exists on disk;
  - `study.md` exists in the same run folder.

  A build role is any team member or project agent whose tools include a file-writing tool (Write, Edit, MultiEdit or NotebookEdit), other than planner. Advisory roles, code-reviewer and planner are never gated. The refusal tells the manager to have planner write the study and chunk plan first.

- **G2, planner confinement.** planner's file-tool writes outside `<plansDir>` are refused. planner has no Bash.
- **G3, plan lock.** Other roles' file-tool writes inside `<plansDir>` are refused, so nobody can rewrite a plan to match what they built. A wrong plan goes back to planner.
- **Evidence.** The files planner wrote are reported like the acceptance tests: `team.plans` in JSON, and "Plans the planner wrote" in text.
- **Resume.** G1 checks the files on disk, so a resumed run can use plans from before. G3's ownership is in-process, like the test lock, so it covers only the current process; document this alongside the test lock's limit.

### Prompts

- **planner** (new): `<role>`, `<study>` (what to read and how to cite), `<planning>` (chunk sizing and the chunk plan template), `<output_format>` (paths written and a summary), `<verification>`.
- **orchestrator** `<workflow>`, `<delegation_brief>`, `<quality_bar>`, `<verification>`: the steps above. The brief to a build role names the study and chunk plan paths. The quality bar checks that the plan was followed or deviations were reported.
- **team** (shared, so it survives a profile's `core` replacing `<workflow>`): a new `<study_and_plan>` section. Before anything else, read the study and the chunk plan the brief names. Follow the repository's conventions and the plan strictly. Report adherence step by step, report deviations with reasons, and report a wrong plan as a plan gap instead of improvising.
- **qa-tester** `<test_first_brief>`: the acceptance tests come from the chunk plan's done criteria and test list.
- The generic implementers' `<workflow>` step 1 points at the study and the chunk plan.

### Out of scope

- The safety hook's false positives on harmless greps (seen in M5 runs 1 and 2). That is a separate fix.
- Live end-to-end runs against a real project, beyond one optional smoke run when the spend limit allows.

## Chunks

Each chunk is TDD: the failing test first, quoted red, then the code. Each ends with `npx tsc --noEmit -p .` and `pnpm test` green.

### Chunk 1: `plansDir` profile field

- **Files:** `src/profiles/types.ts`, `src/profiles/compose.ts`, `src/profiles/profiles.test.ts`, `src/profiles/recovery-platform.ts` or `src/profiles/regroup/index.ts`.
- **Tests first** (`profiles.test.ts`):
  - the generic profile resolves `plansDir` to `docs/dev-team`;
  - a child's `plansDir` overrides its parent's;
  - regroup resolves to `regroup/docs/superpowers/plans/dev-team`;
  - an absolute path, `..`, or an empty value is rejected at composition with a clear error.
- **Steps:**
  1. Add `plansDir?: string` to `ProjectProfile` with a doc comment.
  2. Compose it child-wins in `compose.ts`, with the default, and validate it (relative, normalized, inside the root).
  3. Set it for regroup.
- **Done:** the tests pass, and every existing test passes.

### Chunk 2: planner role

- **Files:** `src/agents/planner/index.ts`, `src/agents/planner/prompt.md`, `src/agents/index.ts`, `src/agents/shared.ts` (a `planner()` preset: READ_ONLY plus Write and Edit, no Bash, 60 turns (studying a codebase takes many reads)), and the tests in `src/team.test.ts` and `src/tdd-prompts.test.ts`.
- **Tests first:**
  - planner is in `ROLES`, and first in the roster;
  - its tools include Write and Edit but not Bash;
  - its model is opus;
  - its prompt has `<study>`, `<planning>` and `<output_format>`, and the chunk template names goal, files, steps, tests first, conventions, verification, done criteria and out of scope;
  - the generic team's "exactly built in" test still holds.
- **Steps:**
  1. Write the prompt.
  2. Add the role definition.
  3. Register it in `AGENTS` (first).
  4. Check `--roles` renders it.
- **Done:** the tests pass, and `pnpm start --roles` lists planner.

### Chunk 3: the workflow gate (G1–G3) and evidence

- **Files:** `src/workflow-gate.ts` (new), `src/workflow-gate.test.ts` (new), `src/orchestrator/index.ts` (wiring), `src/orchestrator/wiring.test.ts`, `src/report.ts`, `src/index.ts`, and their tests.
- **Tests first** (`workflow-gate.test.ts`, on a temporary project directory):
  - **G1** refuses a build-role delegation in each of these cases:
    - the brief names no chunk plan;
    - the brief names a chunk plan that doesn't exist;
    - the run folder has no `study.md`;
    - the path is outside `plansDir`;
    - the path escapes through `..` or a symlink.
  - **G1** allows the delegation when the chunk plan and study exist.
  - **G1** never gates advisory roles, code-reviewer or planner.
  - **G1** gates a project agent that has write tools.
  - **G2** refuses planner writes outside `plansDir` and allows them inside.
  - **G3** refuses another role's Write or Edit inside `plansDir`, and doesn't touch writes elsewhere.
  - `files()` lists planner's writes, relative and sorted.
  - A hook that throws denies the call.
  - **Wiring:** the gate's hooks are in `prepareRun`'s PreToolUse and PostToolUse, its denials reach `ledger.block`, and `buildJsonResult` carries `team.plans`.
- **Steps:**
  1. Write the module, modelled on `createTestAuthorship`: a canonical root, `actorOf`, `deny`, and the subagent type from `tool_input`.
  2. Compute the build roles from the profile's members and project agents in `prepareRun`.
  3. Wire it in.
  4. Add `team.plans` and the text block.
- **Done:** the tests pass, and the denial messages tell the manager exactly what to do next.

### Chunk 4: workflow prompts

- **Files:** `src/orchestrator/prompt.md`, `src/agents/team/prompt.md`, `src/agents/qa-tester/prompt.md`, and the generic engineers' `prompt.md` `<workflow>` step 1 (backend, frontend, mobile, database). Tests in `src/tdd-prompts.test.ts`, plus a new `src/workflow-prompts.test.ts` if that is clearer.
- **Tests first:**
  - **The manager's workflow:** study, then decisions, then plan, then per chunk tests-first, implement and review, in that order.
  - **Briefs** to build roles name the study and chunk plan paths.
  - **The quality bar** checks plan adherence.
  - **The team's `<study_and_plan>`** is present in the generic team and still present when a profile's `core` replaces a role's `<workflow>` (like the existing test-first test).
  - **qa-tester's test-first brief** derives the tests from the chunk plan.
- **Steps:** edit the prompts. Keep `prompt.md` files out of Prettier, as today.
- **Done:** the tests pass, and the prompts render through `--roles`.

### Chunk 5: docs

- **Files:**
  - `docs/architecture.md`: §2 hooks, §3 source map, §4 team and workflow, and §8 evidence, adding the plan lock and `team.plans`;
  - `docs/usage.md`: what a run prints, the run folder, and `plansDir`;
  - `docs/extending.md`: `plansDir` in profiles, and the planner role;
  - `docs/deployment.md` §6: the result contract gains `team.plans`;
  - `docs/security.md`: the plan lock and planner confinement as controls;
  - `README.md`: the roster.
- **Done:** the docs match the code, and the links check passes.

### Chunk 6: verification and review

1. Run `npx tsc --noEmit -p .`, `pnpm test` and `pnpm start --roles` for generic and regroup.
2. Have code-reviewer and security-reviewer independently review the full diff, each given the code and this plan. Fix the CRITICAL and HIGH findings.
3. Optional smoke run, if the spend limit allows: a tiny task on a scratch repository, to confirm the gate refuses an unplanned delegation and the run folder appears.
4. Commit and open a PR, with the owner's OK to push.

## Risks

- **Cost per run rises.** The study and plans are extra delegations. They're mitigated by reusing the study on resume and keeping chunk plans tight.
- **A gate that's too strict blocks a trivial change** (a typo fix). The owner said every task is planned, so a one-chunk plan is the minimum. The refusal message says so.
- **Plan files in the target repository** show up in `changed_files`. That is intended: the operator reviews and commits them, or deletes them.

## Review outcome (2026-11-28)

A code review and an adversarial security review ran on the finished change. Every finding below was fixed test-first.

- **G1 path matching.** A chunk path in bold, italics, `@path`, `plan:path`, `file://` or a Markdown link is found. A refusal lists the paths the gate saw.
- **Case-insensitive filesystems.** The gate resolves paths with `realpathSync.native`, so on macOS `DOCS/` can't sidestep the plan lock.
- **Write paths.** Every path field of a write tool is checked (`file_path` and `notebook_path`).
- **`plansDir` guards.**
  - Composition rejects a `plansDir` in `.git`, `.claude`, `.github`, `node_modules`, `src` or `lib`.
  - The gate refuses, at startup, a plans directory that resolves to the root or outside the project.
- **Project agents.** `tools` parsing fails closed. An agent is read-only only when it has one unambiguous list of known read-only tools.
- **planner is mandatory.** The owner's rule is that every task is planned, so a profile that disables planner is rejected at composition. This replaces "gate off with a warning", which left the manager's workflow naming a role that wasn't there.
- **Test gaps.** New tests pin two behaviours no test covered: a member with no tools is gated, and `{{plans_dir}}` is filled in section overrides.
- **Accepted and documented** (`docs/security.md` S13, S14):
  - Bash-only roles and shell writes aren't tracked by path.
  - G1 checks that a plan is named, not that it is the right one.

Follow-ups, not done here:

- `.pr-review/contract-map.md` needs entries for `plansDir`, `{{plans_dir}}`, planner and `<study_and_plan>`. That is reviewer config, which the owner decides on.
- recovery-platform's project agents `documentation-architect`, `monetization-architect` and `product-strategy-advisor` have no `tools` line, so they count as build roles. That is correct: they write documentation, payment code and their own memory files, so they stay gated. No change was made.
