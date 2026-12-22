import type { ThinkingLevel, VoiceWhen } from "@kazusa/client";
import {
  KeyedAsyncQueue,
  type OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import { cachedStore, type StateStore } from "../state.ts";

/**
 * Every model choice, sparse, for the world or one agent: chat model and
 * reasoning (agents inherit the world's, then OpenClaw's defaults), and the
 * world's decision, memory search and picture models.
 *
 * This lives in plugin state rather than `openclaw.json` because OpenClaw
 * reloads every plugin (Kazusa included) on a change to a configured model, the
 * decision model and a provider's key reference among them: live, a switch
 * force-retired Kazusa mid-call. See `backend-contract.md`, "Built: models".
 */
export interface ModelSelection {
  /** Chat, `provider/model`. */
  readonly model?: string;
  readonly thinking?: ThinkingLevel;
  /** World only: `provider/model` from `decisions/catalog.ts`. */
  readonly decision?: string;
  /** World only: `provider/model` from `memory/embedding-models.ts`. */
  readonly embedding?: string;
  /**
   * World only: `provider/model` that goes over the day at night, or `off` for
   * their own (`memory/night-http.ts`).
   */
  readonly night?: string;
  /** World only: `provider/model` that describes sent pictures. */
  readonly picture?: string;
  /** World only: `<provider>/<model>` that speaks lines, or `off`. */
  readonly voice?: string;
  /** World only: the chat model that translates lines before they're spoken. */
  readonly translation?: string;
  /** World only: when lines are made into voices; unset, `players`. */
  readonly voiceWhen?: VoiceWhen;
  /** World only: the language lines are translated into before speaking. */
  readonly voiceLanguage?: string;
  /**
   * World only: where a provider Kazusa speaks to itself runs (speech.cpp), by
   * provider id. OpenClaw's own providers keep theirs in `openclaw.json`.
   */
  readonly addresses?: Readonly<Record<string, string>>;
}

/** What a pick says when it says nothing: cleared fields are left out. */
const said = (value: unknown): boolean =>
  value !== undefined &&
  value !== "" &&
  value !== false &&
  !(
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).length === 0
  );

const WORLD_KEY = "world";
const scopeKey = (agentId?: string): string =>
  agentId === undefined ? WORLD_KEY : `agent:${agentId}`;

// Plugin registrations share the retained store, so serialize their patches too.
const QUEUE = Symbol.for("kazusa.models.serial");
function sharedQueue(): KeyedAsyncQueue {
  const scope = globalThis as { [QUEUE]?: KeyedAsyncQueue };
  return (scope[QUEUE] ??= new KeyedAsyncQueue());
}

export interface ModelSelectionStore {
  readonly read: (agentId?: string) => Promise<ModelSelection>;
  /** This agent's explicit choices, without inherited world values. */
  readonly overrides: (agentId: string) => Promise<ModelSelection>;
  /** Merges `patch`; an `undefined` field goes back to its fallback. */
  readonly update: (
    patch: ModelSelection,
    agentId?: string,
  ) => Promise<ModelSelection>;
}

export function createModelSelection(
  store: StateStore<ModelSelection>,
): ModelSelectionStore {
  const own = async (agentId?: string): Promise<ModelSelection> =>
    (await store.lookup(scopeKey(agentId))) ?? {};
  const read = async (agentId?: string): Promise<ModelSelection> => {
    const world = await own();
    return agentId === undefined
      ? world
      : { ...world, ...(await own(agentId)) };
  };
  return {
    read,
    overrides: own,
    update: (patch, agentId) =>
      sharedQueue().enqueue(scopeKey(agentId), async () => {
        const merged = { ...(await own(agentId)), ...patch };
        // Drop cleared fields so the record says only what was chosen.
        const next = Object.fromEntries(
          Object.entries(merged).filter(([, value]) => said(value)),
        ) as ModelSelection;
        await store.register(scopeKey(agentId), next);
        return next;
      }),
  };
}

/** The one retained store, from any module. Never read it during registration. */
export function modelSelection(api: OpenClawPluginApi): ModelSelectionStore {
  return createModelSelection(openModelStore(api));
}

/**
 * The world's and each character's model picks, kept in memory: read for every
 * turn, decision and embedding, written only through a store from here. Picks
 * are read-only and replaced whole, so reads share the kept object.
 */
export function openModelStore(
  api: OpenClawPluginApi,
): StateStore<ModelSelection> {
  return cachedStore(
    "models",
    api.runtime.state.openKeyedStore<ModelSelection>({
      namespace: "models",
      retention: "retained",
    }),
  );
}

/** The providers of every model picked, for the world or a character. */
export async function pickedProviders(
  store: Pick<StateStore<ModelSelection>, "entries">,
): Promise<ReadonlySet<string>> {
  return new Set(
    (await store.entries())
      .flatMap(({ value }) => [
        value.model,
        value.decision,
        value.embedding,
        value.picture,
        value.translation,
      ])
      .flatMap((ref) => splitModelRef(ref ?? "")?.provider ?? []),
  );
}

/** `venice/qwen3-235b` → `{ provider: "venice", model: "qwen3-235b" }`. */
export function splitModelRef(
  ref: string,
): { readonly provider: string; readonly model: string } | undefined {
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) return undefined;
  return { provider: ref.slice(0, slash), model: ref.slice(slash + 1) };
}
