import type { CustomModel } from "./index.ts";

const DECISION = /(^|[/_-])(jev|kev)([-_.:]|$)/i;
const MEMORY = /embed|(^|[/_-])(bge|e5|gte)[-_]/i;

/**
 * A model of a player's own provider from its id alone: what it's for by the
 * usual names, and `my-org/qwen3-32b-awq` called `qwen3-32b-awq`. `type` is
 * what the server says it is, where it does.
 */
export function customModel(id: string, type = ""): CustomModel {
  return {
    id,
    name: (id.slice(id.lastIndexOf("/") + 1) || id).slice(0, 100),
    use: DECISION.test(id)
      ? "decision"
      : MEMORY.test(id) || MEMORY.test(type)
        ? "memory"
        : "chat",
  };
}
