/**
 * World registries: sites that list worlds and take new ones, each found by the
 * address of its host alone. The protocol is the kazusa skill's
 * `references/registry.md`. `apps/kazusa/world-sources.json` names the ones
 * this copy asks, or `KAZUSA_REGISTRIES`, separated by commas.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { RELEASE_LIMITS } from "../apps/kazusa/plugins/kazusa/src/world/release-files.ts";
import { WORLD_VERSION } from "../apps/kazusa/plugins/kazusa/src/world/versions.ts";

/** Whether it leads to this machine. */
const isLocal = (url) =>
  /^(.+\.)?localhost\.?$|^127(\.\d+){3}$|^0\.0\.0\.0$|^\[::(1|ffff:7f.*)?\]$/.test(
    URL.parse(url)?.hostname ?? "",
  );
/** Http only on this machine, for a registry being built. */
export const isAddress = (url) =>
  URL.canParse(url) &&
  (/^https:\/\/\S+$/.test(url) || (/^http:\/\/\S+$/.test(url) && isLocal(url)));

/** Where one at `origin` may lead: elsewhere, never to this machine. */
const leadsFrom = (origin) => (url) =>
  isAddress(url) && (isLocal(origin) || !isLocal(url));

const RegistrySchema = z.object({
  name: z.string().trim().min(1).max(60),
  "worlds.v1": z.string().optional(),
  "publish.v1": z.string().optional(),
  // Without them, or in a way this Kazusa doesn't know, it refuses by itself.
  limits: RELEASE_LIMITS.catch({}),
});

/** A world's or a publish's ID: it goes in addresses and in git's config. */
const Id = z
  .string()
  .max(100)
  .regex(/^[\w-]+$/);

const Commit = z.string().regex(/^[0-9a-f]{40}$/);
const Version = z.string().regex(WORLD_VERSION);

/** What a registry answers with, its addresses ones that `allowed` takes. */
function answers(allowed) {
  const Address = z.string().max(2000).refine(allowed);
  return {
    World: z.object({
      id: Id,
      name: z.string().trim().min(1),
      description: z.string().default(""),
      cover: Address.nullish(),
      page: Address,
      repository: Address,
      version: Version,
      commit: Commit,
      madeWith: Version.nullish().catch(null),
      // What of it acts on its own. Any other word is from a later Kazusa.
      includes: z
        .array(z.string())
        .default([])
        .transform((all) =>
          ["code", "skills"].filter((one) => all.includes(one)),
        ),
      // Where people read what that does, once an AI has reviewed it.
      explained: Address.nullish().catch(null),
    }),
    Upload: z.object({
      world: Id,
      repository: Address,
      key: z.string().regex(/^[\x21-\x7e]+$/),
      package: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/),
      last: Version.nullable(),
      parent: Commit.nullable(),
    }),
    Start: z.object({
      id: Id,
      secret: z.string().regex(/^[\x21-\x7e]+$/),
      page: Address,
    }),
    Result: z.object({
      status: z.enum(["released", "reviewing"]),
      page: Address,
    }),
  };
}

/** How often a site may send on who asks whether it's a registry. */
const MAX_REDIRECTS = 3;

/** Waits between tries when a registry can't be reached. */
const RETRY_MS = [1000, 5000, 15_000];

async function request(url, { secret, body, signal, timeout }) {
  let response;
  let answer;
  try {
    response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(secret ? { authorization: `Bearer ${secret}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      // Its address is the registry's own to give, so it has no need to.
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout(timeout),
        ...(signal ? [signal] : []),
      ]),
    });
    answer = await response.json();
  } catch (error) {
    if (signal?.aborted) throw new Error("Cancelled.");
    // With its status: plain files have a page, not JSON, for one that's gone.
    throw Object.assign(
      new Error("Couldn't connect. Check your connection.", { cause: error }),
      { status: response?.status },
    );
  }
  if (response.ok) return answer?.data;
  throw Object.assign(
    new Error(answer?.error?.message ?? "The server refused it."),
    { code: answer?.error?.code ?? "unknown", status: response.status },
  );
}

/** An address without a slash at its end. */
const trim = (url) => url.replace(/\/$/, "");

/**
 * Which of `worlds` is at `address`: the one whose page it is, or else the only
 * one, when the address ends in its ID. A registry may answer with worlds that
 * aren't there, such as its whole list when it can't look one up.
 */
export function worldAt(worlds, address) {
  const { href, origin, pathname, search } = new URL(address);
  const at = (url) => worlds.find(({ page }) => trim(page) === trim(url));
  const last = trim(pathname).split("/").at(-1).toLowerCase();
  return (
    at(href) ??
    at(origin + pathname + search) ??
    at(origin + pathname) ??
    (worlds.length === 1 && worlds[0].id.toLowerCase() === last
      ? worlds[0]
      : undefined)
  );
}

/**
 * The registry at `origin`: whether it takes worlds (`publishes`), and what it
 * can be asked. Undefined when that site isn't one. A registry answers the same
 * when asked again, so a lost answer is no loss.
 */
export async function findRegistry(origin, signal) {
  // One elsewhere has no business with what runs on this machine.
  const allowed = leadsFrom(origin);
  const within = AbortSignal.any([
    AbortSignal.timeout(10_000),
    ...(signal ? [signal] : []),
  ]);
  let found;
  try {
    let url = new URL("/.well-known/kazusa-registry.json", origin).href;
    let response;
    for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
      response = await fetch(url, { signal: within, redirect: "manual" });
      const next = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || !next) break;
      url = new URL(next, url).href;
      if (!allowed(url)) return undefined;
    }
    found = RegistrySchema.safeParse(await response.json()).data;
  } catch {
    // No such file, no JSON, or nobody there.
  }
  if (!found) return undefined;
  const { World, Upload, Start, Result } = answers(allowed);
  const at = (service) => {
    const url = service && URL.parse(service, origin)?.href;
    return url && allowed(url) ? url : undefined;
  };
  const worlds = at(found["worlds.v1"]);
  const publish = at(found["publish.v1"]);

  const ask = async (schema, url, options = {}) => {
    for (let tries = 0; ; tries++)
      try {
        const answer = schema.safeParse(
          await request(url, { timeout: 60_000, ...options }),
        );
        if (answer.success) return answer.data;
        throw Object.assign(
          new Error("The server answered in a way this Kazusa doesn't know."),
          { code: "unknown" },
        );
      } catch (error) {
        if (
          error.code ||
          options.signal?.aborted ||
          tries === RETRY_MS.length ||
          options.once
        )
          throw error;
        await sleep(RETRY_MS[tries], undefined, {
          signal: options.signal,
        }).catch(() => {});
      }
  };

  return {
    // As a page there has it, however it was written.
    origin: new URL(origin).origin,
    publishes: publish !== undefined,
    /** How much a world may have for it to be taken. */
    limits: found.limits,
    /** The worlds it offers, in its own order. */
    list: async () =>
      worlds
        ? ask(z.array(World), worlds, { timeout: 10_000, once: true, signal })
        : [],
    /** The one at an address (`worldAt`). */
    at: async (page) =>
      worlds
        ? worldAt(
            await ask(
              z.array(World),
              `${worlds}?${new URLSearchParams({ page })}`,
              { signal },
            ),
            page,
          )
        : undefined,
    /** One by its ID; undefined when it's no longer there. */
    world: async (id) => {
      if (!worlds) return undefined;
      try {
        return await ask(World, `${trim(worlds)}/${encodeURIComponent(id)}`, {
          timeout: 20_000,
          once: true,
        });
      } catch (error) {
        if (error.status === 404) return undefined;
        throw error;
      }
    },
    /** Starts publishing a world: a page to confirm on, and what follows. */
    publish: async (body) => {
      const { id, secret, page } = await ask(Start, publish, {
        body,
        signal,
      });
      return {
        page,
        upload: (code) =>
          ask(Upload, `${publish}/${id}/upload`, {
            secret,
            body: { code },
            signal,
          }),
        finish: (commit, version) =>
          ask(Result, `${publish}/${id}/finish`, {
            secret,
            body: { commit, version },
            signal,
          }),
      };
    },
  };
}
