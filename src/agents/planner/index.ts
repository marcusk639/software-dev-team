import { planner, type AgentSpec } from "../shared.js";

export const agent: AgentSpec = {
  description:
    "Studies the codebase before any work: its conventions, patterns, rules and commands, written up as study.md. Then breaks the task into small chunks, in plan.md, and writes one detailed implementation plan per chunk. Use FIRST in every run, and again whenever a plan turns out wrong.",
  // Frontier tier: every engineer works from these plans, so a planning
  // error is paid for in every chunk that follows it.
  model: "opus",
  ...planner(),
  promptFile: new URL("./prompt.md", import.meta.url),
};
