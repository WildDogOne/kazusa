"use client";

import { parseAsString, useQueryStates } from "nuqs";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useTranslations } from "use-intl";
import type { WorldMeta } from "@kazusa/client";
import type { WorldDownload } from "@/lib/run-script";
import { shortVersion } from "@/lib/format";
import { useAccess } from "@/hooks/use-access";
import { useCharacters } from "@/hooks/use-characters";
import { useSaves } from "@/hooks/use-saves";
import { chatsKey } from "@/lib/source/chats/cache";
import { sendMessage } from "@/lib/source/chats/http";
import { useSources } from "@/lib/source/provider";
import { CONSOLE_DM } from "@/features/chats/search-params";
import { newerKazusa } from "../../kazusa/plugins/kazusa/src/world/versions.ts";

/**
 * A newer version of the world's template, downloaded by Kazusa on start, and
 * asking the system agent to bring it in. Updating is theirs (`world_update`
 * and the `world-update` skill): it settles choices with the player and
 * resolves what doesn't merge, so the client only starts the conversation.
 */
export function useWorldUpdate(): {
  readonly update: WorldMeta["update"];
  /** The system agent's name, as the roster shows it. */
  readonly admin: string;
  /** Whether the system agent's name has loaded. */
  readonly known: boolean;
  readonly canAsk: boolean;
  readonly asking: boolean;
  readonly ask: () => Promise<void>;
} {
  const t = useTranslations("hooks.worldUpdate");
  const { world, operator } = useSources();
  const update = world?.update;
  const systemAgent = world?.console?.member;
  const { byId } = useCharacters();
  const character = systemAgent ? byId.get(systemAgent) : undefined;
  const admin = character?.name ?? t("fallbackAdmin");
  const { canManage } = useAccess();
  const { mutate } = useSWRConfig();
  const [, setParams] = useQueryStates({
    view: parseAsString,
    "chats.dm": parseAsString,
  });
  const [asking, setAsking] = useState(false);

  async function ask() {
    if (!update || !systemAgent) return;
    setAsking(true);
    try {
      await sendMessage({
        requestId: crypto.randomUUID(),
        // Named: from you at the console, never as who you play.
        members: [operator.id, systemAgent],
        text: `${world?.package?.name ?? "Our world"} ${update.version ?? "has a new version"}${update.version ? " is" : ","} downloaded. Could you update our world to it?`,
      });
      await mutate(chatsKey());
      await setParams({ view: "chats", "chats.dm": CONSOLE_DM });
    } finally {
      setAsking(false);
    }
  }

  return {
    update,
    admin,
    // Wearing nobody, the console has no name to wait for.
    known: Boolean(character) || systemAgent === world?.console?.agent,
    // Whoever may change this machine, as for Kazusa's own updates.
    canAsk: canManage,
    asking,
    ask,
  };
}

/** A version of the world, as the client shows it. */
export interface WorldCommit {
  /** The creator's commit. */
  readonly commit: string;
  /** The release's version (its tag); null when it isn't on one. */
  readonly version?: string | null;
  /** The creator's notes for it (its tag's message), once it's downloaded. */
  readonly notes?: string | null;
  readonly date?: string | null;
  /** The release's page, for its notes in full. */
  readonly url?: string | null;
  /** The Kazusa it was published with, when it says. */
  readonly madeWith?: string;
}

/** What to call a version: its number, else its commit's short id. */
export function versionLabel(
  version: {
    readonly commit?: string | null;
    readonly version?: string | null;
  },
  unknown: string,
): string {
  return version.version
    ? shortVersion(version.version)
    : (version.commit?.slice(0, 7) ?? unknown);
}

/** The first line of a release's notes: the reason to take it. */
export function reasonOf(version: {
  readonly notes?: string | null;
}): string | null {
  const line =
    version.notes
      ?.split("\n")
      .map((text) => text.replace(/^[#*\-\s]+/, "").trim())
      .find(Boolean) ?? null;
  // A sentence, so it reads before the next one.
  return line && !/[.!?…]$/.test(line) ? `${line}.` : line;
}

/**
 * What `GET /update/world` answers: the release the world stands on, the newest
 * one, and how a download is going.
 */
export interface WorldCheck {
  /** When it was checked, in real time. */
  readonly at?: number;
  readonly checked?: boolean;
  readonly current?: WorldCommit | null;
  readonly latest?: WorldCommit | null;
  readonly newer?: boolean;
  /** Bytes to download, from GitHub; absent when it can't say. */
  readonly size?: number;
  /** Fetched already, ready for the system agent. */
  readonly downloaded?: boolean;
  readonly downloading?: boolean;
  /** Git's own progress while it downloads. */
  readonly progress?: WorldDownload;
  readonly lastDownload?: { at: number; error?: string };
}

/**
 * The Kazusa the world's new version was made with, when it's newer than this
 * one: of the version downloaded, or else of the one to download.
 */
export function useNewerKazusa(): string | null {
  const { world } = useSources();
  const { result } = useWorldCheck();
  const { current } = useSaves();
  const next = world?.update ?? (offered(result) ? result?.latest : undefined);
  return newerKazusa(next?.madeWith, current?.kazusaVersion);
}

/** A new version the player could download. */
export function offered(check: WorldCheck | undefined): boolean {
  return Boolean(check?.newer && !check.downloaded);
}

const WORLD_CHECK_KEY = "update/world";
/** Like Kazusa's own releases (`useAnnouncedRelease`). */
const BACKGROUND_CHECK_MS = 60 * 60_000;
const DOWNLOADING_CHECK_MS = 1_000;

async function fetchWorldCheck(
  fresh: boolean,
  fallbackError: string,
): Promise<WorldCheck> {
  const response = await fetch(
    fresh ? "/update/world?fresh=1" : "/update/world",
    { cache: "no-store" },
  );
  const body = (await response.json().catch(() => ({}))) as WorldCheck & {
    error?: string;
  };
  if (!response.ok) throw new Error(body.error ?? fallbackError);
  return body;
}

/**
 * Checks again, past the server's two-minute cache, wherever the check runs
 * (the local owner's client): after a world update, "Your world" and what's
 * offered change.
 */
export function recheckWorld({
  cache,
  mutate,
}: Pick<ReturnType<typeof useSWRConfig>, "cache" | "mutate">): void {
  if (cache.get(WORLD_CHECK_KEY) === undefined) return;
  void mutate(WORLD_CHECK_KEY, fetchWorldCheck(true, ""), {
    revalidate: false,
  }).catch(() => undefined);
}

/**
 * Whether the world in play has a newer release, what it changes and how big it
 * is, checked hourly like Kazusa's own and nothing downloaded; then the
 * download, once the player says so. Only for whoever may change this machine
 * (the local owner): nobody else is asked or told.
 */
export function useWorldCheck() {
  const t = useTranslations("hooks.worldUpdate");
  const { canManage } = useAccess();
  const { world, worldResource } = useSources();
  const enabled = canManage && Boolean(world?.package);
  const resource = useSWR<WorldCheck, Error>(
    enabled ? WORLD_CHECK_KEY : null,
    () => fetchWorldCheck(false, t("checkError")),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      shouldRetryOnError: false,
      refreshInterval: (latest) =>
        latest?.downloading ? DOWNLOADING_CHECK_MS : BACKGROUND_CHECK_MS,
      // Downloaded: the world says so too, and offers the system agent.
      onSuccess: (result) => {
        if (result.downloaded) void worldResource.mutate();
      },
    },
  );
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    try {
      await resource.mutate(fetchWorldCheck(true, t("checkError")), {
        revalidate: false,
      });
    } finally {
      setChecking(false);
    }
  }

  async function download() {
    const response = await fetch("/update/world", { method: "POST" });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      throw new Error(body.error ?? t("downloadError"));
    }
    await resource.mutate();
  }

  return {
    enabled,
    result: resource.data,
    error: resource.error,
    checking,
    check,
    download,
  };
}
