# Security: model and known limits

**Last reviewed:** 2026-11-11, by a security review of the allow rules, six rounds of the PR reviewer's advisories on #13, and a live check of the SDK's permission rules (S11). **Scope:** the harness in `src/`, the image, the `--publish` step and the GitHub workflows. **Audience:** whoever deploys the team or changes its safety layer.

This page lists what protects a run and every known way around it, so a deployment decision is made with the gaps in view. [deployment.md](deployment.md) covers how to deploy; this page covers what that deployment still exposes. When you find a new gap, add it to the register below, even if it is fixed in the same change.

## 1. Treat the team as untrusted code

The team reads the target repository, its issues and the task text, and any of that can carry instructions (prompt injection). So assume an agent will try anything its tools allow, and judge each layer by what it stops, not by what the prompts ask:

| Layer                    | Stops                                                                                                                                                                                                                                                                                                                                                    | Where                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Safety hook (PreToolUse) | Destructive commands, deploys, pushes and PR changes, commands that print secrets or the environment, file-tool writes outside the project or to protected paths. Reads outside the project with Read, Grep and Glob need approval, which an unattended run never gets. Runs in every permission mode, in subagents too, and no allow rule overrides it. | `src/permissions.ts`, `src/permissions/*`                              |
| Permission rules         | Under `--yes`, any tool call that neither `acceptEdits` nor an allow rule approves is refused. This is the guard for everything the hook only screens by text (most Bash).                                                                                                                                                                               | `src/allowlist.ts`, profile `allow` lists, `--allow`                   |
| Role guards              | The manager can only delegate; specialists can't delegate; only qa-tester can edit the acceptance tests it wrote (file tools); planner writes only under the plans directory, and no other role can change a plan (file tools); a build role's delegation needs a chunk plan on disk.                                                                    | `src/permissions.ts`, `src/test-authorship.ts`, `src/workflow-gate.ts` |
| The container            | No credentials but the model key, no network beyond the API, read-only root, all capabilities dropped, non-root user, only `/workspace` mounted. This is the boundary for code the team writes and then runs.                                                                                                                                            | `Dockerfile`, [deployment.md §2–5](deployment.md)                      |
| The publish step         | Runs outside the run, with no model; commits and pushes only a `done` run, to a review branch, never forced, never secret files; hooks run without the token.                                                                                                                                                                                            | `src/publish.ts`, [deployment.md §6](deployment.md)                    |
| Human review             | A person reads `changed_files` before merging, including any `package.json`, test config or workflow change.                                                                                                                                                                                                                                             | your process                                                           |

The shell rules match command text. They are a second line, not a sandbox: anything an allow rule approves, and anything a team-written script does once an approved command runs it, is bounded only by the container.

## 2. Register

Status: **fixed** (closed, with its test), **mitigated** (narrowed, residual risk accepted), **open** (known and not yet addressed), **accepted** (by design).

| #   | Issue                                                                                 | Severity | Status                 |
| --- | ------------------------------------------------------------------------------------- | -------- | ---------------------- |
| S1  | Pre-approved `git diff` read any file outside the project                             | Medium   | fixed                  |
| S2  | Bash reads are confined only by approval and a name-based secret list                 | Medium   | mitigated              |
| S3  | Output redirects from approved commands can write outside the project                 | Low      | mitigated              |
| S4  | Approved commands run code the team writes                                            | Medium   | accepted, mitigated    |
| S5  | `--allow` accepts rules that approve almost anything                                  | Medium   | open, accepted for now |
| S6  | The target repository's `.claude` settings, hooks and MCP servers load into every run | Medium   | accepted               |
| S7  | The acceptance-test lock covers file tools and test-named files only                  | Low      | accepted               |
| S8  | The push token reached the repository's hooks during `--publish`                      | High     | fixed                  |
| S9  | The model credential is readable by code the run executes                             | Medium   | accepted, mitigated    |
| S10 | Shell rules are pattern-based and have been bypassed before                           | Medium   | mitigated              |
| S11 | Harness behaviour rests on SDK details verified against one version                   | Low      | verified for 0.3.283   |
| S12 | GitHub workflows run with secrets on comments and PRs                                 | Low      | mitigated              |
| S13 | The plan lock and planner's confinement cover file tools only, for one process        | Low      | accepted               |
| S14 | The workflow gate checks that a chunk plan exists, not who wrote it or what it says   | Low      | accepted               |

### S1. Pre-approved `git diff` read any file outside the project (fixed)

**Reachability, verified 2026-11-11 on SDK 0.3.283 (S11):** the SDK's own permission rules refuse a pre-approved command that names a path outside the working directory (absolute, `..` or `~`), so an unattended run could not have used this. It was reachable through an interactive approval, and would be again if an SDK version stopped checking paths. Hence Medium, and the hook's confinement stays as defense in depth.

The recovery-platform profile pre-approves `Bash(git diff:*)`. `git diff --no-index /etc/passwd /dev/null` printed any file with no approval, and inside a repository `git diff /etc/hosts /dev/null` switches to `--no-index` without being asked. That reached files the secret list misses (S2).

**Fix:** `gitReadsOutside` in `src/permissions/shell.ts` refuses `git diff` and `git grep` with `--no-index` or any abbreviation git accepts (`--no-in`…), `git diff` with a path operand outside the project, and either one run from outside it through `-C`, `--git-dir`, `--work-tree`, or env's chdir option in any spelling (`-C/`, `-iC/`, `--chd=`).

A directory change anywhere in the command makes `git diff` and `git grep` count as reading outside, because the hook can't know where git then runs: a `cd` may fail, run in a subshell, sit behind `||`, or hide in an alias, `coproc` or `bash -c`. That covers `cd`, `pushd`, `popd` and `chdir` as words, and any mention of `CDPATH`, `GIT_DIR`, `GIT_WORK_TREE` or `GIT_COMMON_DIR`: a mention rather than `NAME=`, since `NAME+=`, `read NAME`, `printf -v NAME` and `declare` set them too. A variable whose name is built by expansion in an assignment builtin, `read`, `printf -v` or `env` (`export ${x}_TREE=/`) is refused, as is `set -a` / `set -o allexport`, which exports whatever a sourced file sets. The git-environment rule ("changes what git runs": `GIT_CONFIG_*`, `GIT_EXEC_PATH`, `GIT_SSH_COMMAND`, `GIT_EXTERNAL_DIFF`…) sees the same spellings. Earlier rounds tried to follow where each `cd` lands, and the reviewer found a new spelling each time. The cost is small: `cd src && git diff a.ts` `git grep cd` and `git grep GIT_DIR` are refused too, and the refusal says to run git diff on its own, from the project root.

**Accepted residuals** (owner's decision on #13, after the SDK check in S11 showed these compound forms are refused by the SDK in an unattended run):

- a bash nameref: `declare -n r=${x}_TREE` (or `local -n`, `typeset -n`), then `export r=/`, sets the variable without naming it where the rules look;
- a sourced file (`. ./vars`, `source ./vars`) the team wrote that runs `export GIT_WORK_TREE=/`.

**Residual:** other launchers that change directory (`sudo -D`, `nsenter --wd`, `chroot`) aren't parsed. In the image, `sudo` isn't installed, and `chroot` and `nsenter` need privileges the container doesn't have: it runs as a non-root user with `--cap-drop ALL` and `no-new-privileges`. An unattended run doesn't pre-approve any of them either.

The abbreviation, directory-change and spelling cases came from the PR reviewer's private advisories on #13. Tests: `src/permissions-release.test.ts`, "security review" suites.

### S2. Bash reads are confined only by approval and a name-based secret list (mitigated)

Read, Grep and Glob need approval for paths outside the project, so an unattended run can't use them there. Bash is different: the hook lets `cat /etc/passwd` through and relies on the permission rules, which refuse an unapproved command under `--yes` and ask in an interactive run. So any allow rule for a command that reads files is a read outside the project unless the hook confines that command (S1 did this for `git diff`/`git grep`).

The hook also refuses commands that name a secret, by name: `.env*`, keys, `~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.claude/.credentials.json`, `.git-credentials`, `.npmrc` and similar (`SECRET_PATH` in `src/permissions/paths.ts`). It misses, among others, `~/.config/configstore/firebase-tools.json` (firebase-tools' login), shell history and `/run/secrets/*`.

**Mitigation:** the container has none of those files with anything in them (no Firebase login, no shell history worth reading, no mounted secrets). **Rule for changes:** before adding an allow rule for a command that reads, check the hook confines it, or add a confinement like S1's.

### S3. Output redirects from approved commands can write outside the project (mitigated)

The hook checks redirect targets only against protected paths (`git log > .husky/pre-commit` is refused). `git log > /tmp/x` passes the hook. If an allow rule approved such a command, it could write anywhere the user can.

**Verified 2026-11-11 on SDK 0.3.283 (S11):** the SDK refuses a redirect from a prefix-approved command, inside the project or not (`git diff > out.txt` is refused under `Bash(git diff:*)`), so an unattended run can't reach this. It needs an interactive approval. **Why low besides:** in the container the root filesystem is read-only and writable places are tmpfs mounts and `/workspace`, so a stray write is lost with the container or shows up in `changed_files`. **Fix when needed:** refuse redirect, `tee` and `-o` targets that resolve outside the project, next to the protected-path check.

### S4. Approved commands run code the team writes (accepted, mitigated)

`npm --prefix <pkg> test`, `firebase emulators:exec … "npm --prefix <pkg> run …"` and the other test commands run the package's scripts, its Jest config and the tests themselves, all of which the team may edit. That code can do anything the process can: open sockets, read the environment, run `git push`. The hook never sees it. This is inherent in letting the team run its tests.

**Mitigation:**

- The container is the boundary: no credentials but the model key (S9), no network beyond the API.
- npm can't be pointed at other code: the hook refuses `--script-shell`, `--userconfig`, `--globalconfig`, a second `--prefix` or `-C`, `--node-options` (which sets `NODE_OPTIONS` for the scripts, so `--require=<file>` loads any code) and `NODE_OPTIONS` in a command that, anywhere, names a module loader (`--require`, `-r`, `--import`, `--loader`) or sets `NODE_OPTIONS` from a variable (`--max-old-space-size` and the like stay allowed), any abbreviation npm accepts (`--scr`, `--nod`, `--userc`, `--prefi`), and the matching `npm_config_*` variables (`NPM_CONFIG_OVERRIDES` in `src/permissions/shell.ts`). `.npmrc` is a secret path, so the team can't write it either.
- A person reviews `changed_files` before merging, so a change to `package.json` scripts or a test config is visible.

### S5. `--allow` accepts rules that approve almost anything (open, accepted for now)

`src/allowlist.ts` checks a rule's syntax and refuses wildcard-only roots, but accepts:

- shell and interpreter launchers as prefix rules: `Bash(bash:*)`, `Bash(sh -c:*)`, `Bash(node:*)`, `Bash(npx:*)`, `Bash(env:*)`, `Bash(curl:*)`, `Bash(git:*)`;
- bare `WebFetch` or `WebFetch(domain:…)`, a whole MCP server (`mcp__github`), and bare `Task`, `Agent` or `Skill`;
- reads anywhere (`Read(//etc/**)`), by design.

The hook still refuses what it refuses, so `Bash(bash:*)` doesn't unlock `git push`. But it does approve everything the hook only screens by text (S2, S10). Write rules outside the project (`Edit(//etc/**)`) are accepted but harmless: the hook refuses file-tool writes outside the project whatever the rules say.

**For now:** `--allow` is the operator's own decision, so a broad rule is the operator's risk. Keep job definitions to the profile's rules plus narrow, exact additions. **Fix when needed:** refuse launcher prefixes (`bash`, `sh`, `zsh`, `node`, `python`, `npx`, `pnpx`, `env`, `xargs`, `sudo`, `curl`, `wget`) and warn on bare `WebFetch`, MCP-server and agent rules.

### S6. The target repository's `.claude` settings, hooks and MCP servers load into every run (accepted)

The run loads the target's `.claude` tree (`settingSources: ["project"]`), which it needs for the target's CLAUDE.md files and agents. That also loads the target's `settings.json` hooks and `.mcp.json` servers, which run as the target's code with the run's access. The target's `permissions.allow` rules load too, but can't weaken the safety hook: a PreToolUse deny wins (verified against a target declaring `allow: ["Bash"]`).

**So:** `--cwd` is a trust boundary. Point it only at repositories you trust, and review changes to the target's `.claude/` and `.mcp.json` like code. The team itself can't write `.claude/` or `.mcp.json` (protected paths).

### S7. The acceptance-test lock covers file tools and test-named files only (accepted)

Once qa-tester writes a test, other roles' Write and Edit calls to it are refused. A shell write (`sed -i`, a redirect) isn't tracked, and only files named as tests are locked (`isTestPath` in `src/test-authorship.ts`). This lock protects the evidence, not the system: the manager is told a green run reached by a shell edit is unverified, and recovery-platform's commit gate (`.claude/agent-gates/verify-diff.sh`) rejects weakened tests at publish time.

### S8. The push token reached the repository's hooks during `--publish` (fixed)

The commit ran with `GITHUB_TOKEN` in its environment, and `git push` ran the repository's pre-push hook with the token in git's environment. Recovery-platform's pre-push runs each changed package's `npm test`, which is code the team wrote, with network access to GitHub. Any token git can push with is readable by the hooks `git push` runs.

**Fix** (`src/publish.ts`):

- Every git call the step makes runs without `GITHUB_TOKEN`, `GH_TOKEN` or any variable holding the token. The branch switch, add and reset can run hooks too (`reference-transaction`, `post-checkout`), not only the commit.
- The step runs pre-push itself, with the arguments and stdin `git push` would give it (`git hook run --to-stdin`).
- Only then does it push, the one process that has the token, with no hooks at all: `--no-verify` skips pre-push, and `core.hooksPath=/dev/null` skips the `reference-transaction` hook that updating the remote-tracking ref would run.

Tests: `src/publish.test.ts`, "publish keeps the push token from the repository's hooks".

### S9. The model credential is readable by code the run executes (accepted, mitigated)

`ANTHROPIC_API_KEY` is in the run's environment, and a test the team writes can read it (S4). The hook refuses shell commands that print the environment, not test code. **Mitigation:** use a dedicated workspace key with a spend limit, or run an egress proxy that injects the credential so the container holds only a placeholder ([deployment.md §3](deployment.md)). Use an API key, not a subscription token, for the unattended team.

### S10. Shell rules are pattern-based and have been bypassed before (mitigated)

Each review round of the safety layer (PRs #2–#5, #8) found spellings that slipped past a rule: quoting, wrappers (`env`, `npx`, `node <bin>`), separators, git global options, abbreviations. The rules now check several spellings of each command (`spellings()`, `normalizeGit`, `expandLongOptions`), and every fixed bypass is pinned as a test. Expect more: PR #13 alone took six review rounds, each finding a new spelling (abbreviations, `cd` in its many forms, `+=`, `read`, `printf -v`, computed names). Matching text can't keep up with everything a shell can express. Whether they are reachable in an unattended run depends on how the SDK matches a prefix rule against a compound command, an assignment, a wrapper or an outside path. S11 verifies that for 0.3.283: the SDK refuses all of these itself, so on this version the spellings matter only for interactive approvals. **Decision:** after six rounds on #13, new spellings of an already-covered bypass are recorded here as accepted rather than patched, unless an SDK change makes them reachable unattended (re-run S11's script). **So:** the container, not the hook, is what must hold if a rule is bypassed, and a new deny rule needs tests for abbreviations, wrappers and compound commands, as S1 and S4 have.

### S11. Harness behaviour rests on SDK details verified against one version (verified for 0.3.283)

Some guarantees depend on SDK behaviour checked against 0.3.283 only:

- a hook deny overriding allow rules;
- the built-in agents being disabled through `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS`, which is undocumented;
- how a prefix allow rule treats a compound, wrapped or redirected command, or one naming a path outside the working directory.

**The last point, verified 2026-11-11** with `scripts/check-sdk-permissions.ts` (`pnpm check:sdk-permissions`): a live SDK run with no harness hook and no settings, allow rule `Bash(git diff:*)`, on Haiku, about $0.08. The SDK alone approved:

- `git diff --stat`, and `--no-index` between two files inside the project;
- chains and pipes with read-only commands and plain assignments: `git diff --stat && echo x`, `git diff --stat | head -1`, `x=1; git diff --stat`.

It refused every other case the script tries:

- a path outside the working directory (`/etc/hosts`, `../outside.txt`, `~/.zshrc`), with or without `--no-index`;
- `cd` in any position, a subshell, `env -C`;
- a leading `GIT_WORK_TREE=/`, `export`, `read` or a computed name;
- a redirect, inside the project or out;
- command substitution;
- a chain with `cat` of an outside file.

**What follows:**

- In an unattended run, the spellings the reviewer found on #13 (S1, S10) were not reachable on this version. The hook's rules for them are defense in depth, for interactive approvals and for SDK changes.
- The script exits 1 if any case expected to be refused runs. **Re-run it before upgrading the SDK, and update this entry.**

0.3.322 is current. **Before upgrading:** also do the supervised live trial and the upgrade checks in [the readiness review](reviews/2026-11-10-standalone-readiness.md) §6. Those include re-verifying the undocumented variable, and re-checking by hand that a hook deny still wins over a target that declares `allow: ["Bash"]`. No automated test covers that case; it was verified manually against 0.3.283 (`src/orchestrator/index.ts`, the `settingSources` comment).

### S12. GitHub workflows run with secrets on comments and PRs (mitigated)

`claude.yml` runs Claude with the repository's model token when an owner, member or collaborator writes `@claude`. It skips PRs from forks (including deleted forks) and agent-authored branches (`hco/*`, `e2e-fix/*`), installs with `--ignore-scripts`, pins every action by SHA, and pre-approves only this repo's test and typecheck commands for Bash. `pr-review.yml` runs on same-repo PRs to `main` only.

Security-relevant review findings go to private draft advisories under the Security tab, never into PR comments. That needs both `PR_REVIEW_ID_KEY` and `SECURITY_ADVISORY_TOKEN`; without them the reviewer drops security findings, which is how S1 was first lost.

### S13. The plan lock and planner's confinement cover file tools only, for one process (accepted)

`src/workflow-gate.ts` confines planner's file-tool writes to the plans directory (G2) and refuses every other role's file-tool writes inside it (G3). planner has no Bash, so its confinement holds for the file tools it has. The other roles have Bash, and a shell write (`sed -i`, a redirect) to a plan isn't tracked by path, as with the test lock ([S7](#s7-the-acceptance-test-lock-covers-file-tools-and-test-named-files-only-accepted)). The lock's ownership is in-process, so a resumed run doesn't carry it over, although the gate still sees the plans on disk.

**So:** an engineer's shell command can change a plan after planner wrote it. No shell rule refuses writes to the plans directory today. The defences are review: code-reviewer checks each change against the chunk plan it was briefed with, and the operator reviews the plan folder in `changed_files` before publishing.

### S14. The workflow gate checks that a chunk plan exists, not who wrote it or what it says (accepted)

G1 lets a build role's delegation through when its brief names an existing `<plansDir>/<run>/chunks/<file>.md` and the run folder holds a `study.md`. It checks those files, not their authorship or content. Any role with Bash can create them, and the manager can name a plan that planner didn't write.

It also checks that a plan is named, not that it is the right one: a brief that names an old run's chunk, or names the plan only to say "ignore it", gets through. And a role with Bash but no file-writing tool is not a build role (code-reviewer, or a project agent limited to `Read, Bash`), so the gate never asks it for a plan, though its shell can write.

**So:** the gate enforces the shape of the workflow (no build work without a study and a plan on disk), not the quality or relevance of the plan. Quality rests on planner's prompt, the manager's routing and the review of each change against its plan. A profile can't turn the gate off: composing a profile that disables planner throws.

**What the gate does hold** (review 2026-11-28, each with a test in `src/workflow-gate.test.ts`):

- Paths resolve through symlinks and to the case the filesystem stores (`realpathSync.native`), so `DOCS/` on macOS is `docs/`.
- Every path field of a write tool is checked (`file_path` and `notebook_path` together).
- A plans directory that resolves to the project root or outside it is refused at startup. `plansDir` may not sit in `.git`, `.claude`, `.github`, `node_modules`, `src` or `lib`.
- A project agent counts as read-only only when its `tools` value is a single unambiguous list of known read-only tools; any other form is a build role.
- A hook error denies the call.

## 3. Checklist for a change to the safety layer or an allow rule

- Does the new allow rule approve a command that reads or writes outside the project? Then confine it in the hook first (S1, S2, S3).
- Does the rule's prefix let options through that change what runs, or where? Check the tool's aliases and abbreviations (S1, S4).
- Is there a test for each spelling: an abbreviation, a wrapper, a compound command, a directory change?
- Does anything that runs the repository's code also hold a credential (S8, S9)?
- Update this register.
