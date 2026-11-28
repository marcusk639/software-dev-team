import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { ROLES } from "./agents/index.js";

/**
 * Agent types Claude Code ships with (SDK 0.3.283). A project agent with one
 * of these names would put a built-in back on the manager's menu under the
 * policy's project-agent allowance, so it is rejected. Compared ignoring case.
 */
export const BUILT_IN_AGENTS: readonly string[] = [
  "general-purpose",
  "Explore",
  "Plan",
  "statusline-setup",
  "output-style-setup",
  "claude-code-guide",
  "claude",
  "fork",
  "verification",
  "comment-thread-analyst",
];

/** Role names the ledger writes itself (see ledger.ts), compared ignoring case. */
export const RESERVED_NAMES: readonly string[] = ["manager", "unknown"];

/** An agent the target repo defines in `.claude/agents`. */
export interface ProjectAgent {
  readonly name: string;
  /** The model its frontmatter sets; the manager may not override it. */
  readonly model?: string | undefined;
  /**
   * Set when its `tools` list names no file-writing tool. An agent with no
   * `tools` line inherits every tool, so it can write; the workflow gate
   * treats any agent without this flag as a build role.
   */
  readonly readOnly?: true;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;
/**
 * Tools that read, search or run shell commands but have no file-writing
 * path of their own. Bash can write through the shell; like the reviewer
 * role, an agent limited to these is not a build role (the workflow gate and
 * the test lock guard the file tools, see docs/security.md).
 */
const READ_ONLY_TOOLS = new Set([
  "Read",
  "Grep",
  "Glob",
  "LS",
  "WebSearch",
  "WebFetch",
  "Bash",
  "BashOutput",
  "TodoWrite",
  "NotebookRead",
]);
const TOP_LEVEL_KEY = /^[A-Za-z_][\w-]*\s*:/;
const unquote = (name: string) => name.trim().replace(/^(["'])(.*)\1$/, "$2");

/**
 * True only when the `tools` value is unambiguous and names read-only tools
 * alone: one `tools:` key, either inline on its line (`Read, Grep` or
 * `[Read, Grep]`) or a contiguous `- X` list right under it, followed by the
 * next key or the end. Anything else (a wrapped or multi-line value, a
 * comment or blank line inside the list, an escape, an unknown tool, a
 * duplicate key) counts as able to write: the safe answer for a gate.
 */
function isReadOnly(frontmatter: string): boolean {
  const lines = frontmatter.split(/\r?\n/);
  const keys = lines.flatMap((line, i) => (/^tools\s*:/.test(line) ? [i] : []));
  if (keys.length !== 1) return false;
  const at = keys[0]!;
  const inline = lines[at]!.replace(/^tools\s*:/, "")
    .replace(/\s+#.*$/, "")
    .trim();
  let names: string[];
  let next = at + 1;
  if (inline !== "") {
    const items = inline.replace(/^\[(.*)\]$/, "$1");
    if (/[[\]]/.test(items)) return false;
    names = items.split(",");
  } else {
    names = [];
    while (next < lines.length && /^\s*-\s/.test(lines[next]!)) {
      names.push(lines[next]!.replace(/^\s*-\s*/, "").replace(/\s+#.*$/, ""));
      next++;
    }
  }
  if (next < lines.length && !TOP_LEVEL_KEY.test(lines[next]!)) return false;
  return (
    names.length > 0 &&
    names.every((name) => READ_ONLY_TOOLS.has(unquote(name)))
  );
}
const field = (name: string) =>
  new RegExp(`^${name}:\\s*["']?([^"'\\r\\n#]+?)["']?\\s*(#.*)?$`, "m");
const NAME = field("name");
const MODEL = field("model");
const VALID_NAME = /^[A-Za-z0-9][\w-]*$/;

/**
 * The agents the target repo defines in `.claude/agents`. They load with
 * settingSources: ["project"], and the team may delegate to them; the
 * built-in agents stay off limits. A file is skipped, with a warning, when
 * it has no frontmatter name, when its name is a built-in agent, a team
 * role or reserved, when it repeats another file's name, when it cannot be
 * read, or when it is a symlink that leaves `.claude/agents` or cannot be
 * resolved.
 */
export function loadProjectAgents(
  cwd: string,
  /** The team the run uses, whose role names project agents may not take. */
  teamRoles: readonly string[] = ROLES,
  /**
   * Names the project is known to use for its own agent and the team for a
   * role (ProjectProfile.shadowedProjectAgents). Still rejected, but expected,
   * so reported as a notice that --strict does not count.
   */
  knownShadows: readonly string[] = [],
): {
  agents: ProjectAgent[];
  warnings: string[];
  /** Expected rejections, for information only. */
  notices: string[];
} {
  const dir = join(cwd, ".claude", "agents");
  let entries;
  try {
    entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { agents: [], warnings: [], notices: [] };
    }
    throw error;
  }
  const realDir = realpathSync(dir);
  const builtIns = new Set(BUILT_IN_AGENTS.map((n) => n.toLowerCase()));
  const roles = new Set<string>(teamRoles.map((n) => n.toLowerCase()));
  const agents: ProjectAgent[] = [];
  const warnings: string[] = [];
  const notices: string[] = [];
  const expected = new Set(knownShadows.map((n) => n.toLowerCase()));
  const seen = new Set<string>();

  const paths = entries
    .filter((entry) => entry.name.endsWith(".md"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  for (const path of paths) {
    const skip = (why: string) =>
      warnings.push(`Project agent ${relative(cwd, path)} is ignored: ${why}`);

    let file: string;
    try {
      file = realpathSync(path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      skip(`it cannot be resolved (${code ?? (error as Error).message}).`);
      continue;
    }
    if (!file.startsWith(realDir + sep)) {
      skip("it is a symlink to a file outside .claude/agents.");
      continue;
    }
    let text: string;
    try {
      // A directory named like an agent file.
      if (!statSync(file).isFile()) continue;
      text = readFileSync(file, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      skip(`it cannot be read (${code ?? (error as Error).message}).`);
      continue;
    }

    const frontmatter = FRONTMATTER.exec(text)?.[1];
    if (frontmatter === undefined) {
      skip("it has no frontmatter (--- name: … ---).");
      continue;
    }
    const name = NAME.exec(frontmatter)?.[1]?.trim();
    if (!name) {
      skip("its frontmatter has no name.");
      continue;
    }
    if (!VALID_NAME.test(name)) {
      skip(`its name "${name}" is not a valid agent name.`);
      continue;
    }
    const key = name.toLowerCase();
    if (builtIns.has(key)) {
      skip(`"${name}" is a built-in agent, which the team does not use.`);
      continue;
    }
    if (RESERVED_NAMES.includes(key)) {
      skip(
        `"${name}" is reserved: the ledger uses it for the manager's own calls and for calls it never saw start.`,
      );
      continue;
    }
    if (roles.has(key)) {
      const why = `"${name}" is a team role; the team's own definition is used.`;
      if (expected.has(key)) {
        notices.push(`Project agent ${relative(cwd, path)} is ignored: ${why}`);
      } else {
        skip(why);
      }
      continue;
    }
    if (seen.has(key)) {
      skip(`another file already defines "${name}".`);
      continue;
    }
    seen.add(key);
    const model = MODEL.exec(frontmatter)?.[1]?.trim();
    agents.push({
      name,
      ...(model ? { model } : {}),
      ...(isReadOnly(frontmatter) ? { readOnly: true as const } : {}),
    });
  }
  return { agents, warnings, notices };
}
