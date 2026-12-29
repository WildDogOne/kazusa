import type {
  Included,
  OverLimit,
} from "../../../kazusa/plugins/kazusa/src/world/release-files.ts";
import type {
  PublishError,
  PublishProblem,
} from "../../../kazusa/plugins/kazusa/src/world/publish.ts";

export type PublishTrouble = PublishError["about"];

/** Why something failed: `about`, where the page has words for it. */
export interface PublishFailure {
  readonly error: string;
  readonly about?: PublishTrouble;
}

/** What publishing the world would send (`scripts/world.mjs publish-check`). */
export interface PublishCheck {
  /** Why it can't be published as it is, if it can't. */
  readonly problem: Exclude<PublishProblem, "changed" | "too-low"> | null;
  /** What it's `too-big` for. */
  readonly limit: OverLimit | null;
  readonly name: string;
  readonly description: string;
  /** Its page at the registry, once it has been published: this is an update. */
  readonly page: string | null;
  /** Its newest version there, as far as this copy knows. */
  readonly version: string | null;
  /** The version it would go out as, worked out from what changed. */
  readonly next: string;
  /**
   * The repository it came from, before it was published here; empty when its
   * address is of no use to others.
   */
  readonly from: string | null;
  /** That newest version, while the world is `behind` it. */
  readonly behind: {
    readonly commit: string;
    /** How many files it changed, once it's downloaded. */
    readonly changed: number | null;
  } | null;
  readonly characters: number;
  readonly pages: number;
  readonly pictures: number;
  readonly voices: number;
  /** What goes that acts on its own, which people are warned of. */
  readonly includes: readonly Included[];
  /** Whether anyone has learned something by playing: they slept. */
  readonly slept: boolean;
  /** The names of characters who go out with no memories. */
  readonly blank: readonly string[];
  /** Files of the world that can't be published. */
  readonly skipped: readonly string[];
}

export type PublishAnswer =
  | PublishCheck
  /** Nowhere takes worlds, or it can't be reached. */
  | { readonly problem: "unavailable" };

/** How publishing is going (`GET /publish`). */
export interface PublishState {
  readonly publishing: {
    readonly stage: "starting" | "confirming" | "sending" | "checking";
    readonly percent: number;
    /** While `confirming`: the registry's page for it, which gives a code. */
    readonly url?: string;
    /** Whether the code just given was wrong. */
    readonly wrong?: boolean;
  } | null;
  /** How the last one ended, until the next starts. */
  readonly last:
    | {
        readonly ok: true;
        readonly version: string;
        /** Whether others can start it now, or a person looks at it first. */
        readonly listed: boolean;
        /** Its page there. */
        readonly page: string;
      }
    | ({ readonly ok: false } & PublishFailure)
    | null;
}

async function ask<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body = (await response.json().catch(() => ({}))) as T &
    Partial<PublishFailure>;
  if (!response.ok) throw new Error(body.error ?? response.statusText);
  return body;
}

export const PUBLISH_KEY = "/publish";
export const PUBLISH_CHECK_KEY = "/publish?check=1";

export const fetchPublish = (url: string) => ask<PublishState>(url);
export const fetchPublishCheck = (url: string) => ask<PublishAnswer>(url);

const send = (method: string, body: object) =>
  ask(PUBLISH_KEY, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/**
 * As `version`, or one worked out from what changed. `over` is the commit of a
 * newer version, to publish without its changes. With `current`, characters go
 * with what they know now, playing included.
 */
export const startPublish = (how: {
  version?: string;
  over?: string;
  current?: boolean;
}) => send("POST", how);

export const sendCode = (code: string) => send("PUT", { code });

export const cancelPublish = () => ask(PUBLISH_KEY, { method: "DELETE" });
