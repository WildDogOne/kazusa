"use client";

import { CheckIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { useAppearance } from "@/features/shell/use-palette";
import { withTransition } from "@/features/wiki/motion";
import { useSetupDownload } from "@/hooks/use-setup-download";
import type { SetupStatus, WorldOption } from "@/lib/setup/setup";
import { chatsKey } from "@/lib/source/chats/cache";
import { fetchChats } from "@/lib/source/chats/http";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import { AlertDialog, AlertPanel } from "@/ui/dialog";
import { PasswordField } from "@/ui/field";
import { GlyphField } from "@/ui/glyph-field";
import { ProviderLogo } from "@/ui/provider-logo";
import { RadioList, RadioOption } from "@/ui/radio-list";
import { Callout } from "@/ui/settings";
import { CastPicker } from "./cast-picker";
import { CastReveal } from "./cast-reveal";
import { Intro } from "./intro";
import { OBSERVER, PlayAsPicker } from "./play-as-picker";
import {
  COVER_TRANSITION,
  REPO,
  STORY_TITLE,
  WorldPicker,
} from "./world-picker";

/** How long the picked cover fills the screen before the next step. */
const REVEAL_MS = 2200;
/** A first start usually takes about two minutes; past this, say so. */
const SLOW_START_MS = 300_000;
/**
 * How long to wait for a welcome once the Gateway answers: a world may have
 * none.
 */
const WELCOME_WAIT_MS = 5_000;
const START_POLL_MS = 1_000;

type StepId = "world" | "cast" | "play" | "keys";

interface StepMeta {
  readonly id: StepId;
  readonly short: string;
}

/**
 * Starting with no key is allowed: the world is there to look at, and any
 * provider can be connected from Settings later. What doesn't work until then
 * is said plainly.
 */
function NoKeyWarning() {
  return (
    <Callout
      tone="info"
      icon={<TriangleAlertIcon />}
      title="Characters can't think yet"
    >
      <div className="flex flex-col gap-2">
        <p>
          Until a provider has a key, nobody can reply or act, the admin
          included. You&apos;ll land in Settings, under Models: paste a key for
          any provider there, and its models are ready at once.
        </p>
        <p>
          Decisions and memory search use whichever of your providers offers
          them, such as OpenRP or OpenRouter. Without one, characters react to
          everything (slower, and it costs more) and remember by keywords only.
        </p>
      </div>
    </Callout>
  );
}

/**
 * Lands in the system agent's chat. The welcome opens that chat as the Gateway
 * starts, so wait for it: a chat opened first would be an empty draft beside
 * it. Without a key nobody could answer there, so it lands where keys go.
 */
function Starting({
  paused,
  systemAgent,
  keyless,
}: {
  paused: boolean;
  systemAgent: string;
  keyless: boolean;
}) {
  const [slow, setSlow] = useState(false);
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const { data } = useSWR(chatsKey(), fetchChats, {
    refreshInterval: START_POLL_MS,
    errorRetryInterval: START_POLL_MS,
    dedupingInterval: START_POLL_MS,
    revalidateOnFocus: false,
  });
  const answered = Boolean(data);
  const chatId = data?.chats.find(
    ({ type, members }) => type === "direct" && members.includes(systemAgent),
  )?.id;

  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_START_MS);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!answered) return;
    if (keyless) {
      window.location.assign("/?view=settings&settings.tab=models");
      return;
    }
    if (chatId) {
      window.location.assign(
        `/?view=chats&chats.id=${encodeURIComponent(chatId)}`,
      );
      return;
    }
    const timer = window.setTimeout(() => {
      window.location.assign(
        `/?view=chats&chats.dm=${encodeURIComponent(systemAgent)}`,
      );
    }, WELCOME_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [answered, chatId, keyless, systemAgent]);

  return (
    <main
      role="status"
      aria-busy="true"
      onPointerMove={(event) => {
        if (event.pointerType !== "touch")
          setSpot({ x: event.clientX, y: event.clientY });
      }}
      onPointerLeave={() => setSpot(null)}
      className="fixed inset-0 z-10 grid place-items-center overflow-hidden bg-ui-ground text-center motion-safe:animate-ui-iris-in"
    >
      <GlyphField glitch className="absolute inset-0 text-ui-soft" />
      {spot ? (
        // Her face in brighter letters, wherever the pointer goes.
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-ui-ground mask-no-repeat"
          style={{
            maskImage: "url(/logo.png)",
            maskSize: "9rem",
            maskPosition: `${spot.x - 72}px ${spot.y - 72}px`,
          }}
        >
          <GlyphField glitch bright className="text-ui-ink" />
        </div>
      ) : null}
      <div className="relative flex flex-col items-center gap-2 bg-ui-ground px-8 py-5">
        <h1 className="flex items-center gap-4 font-mono text-sm font-bold tracking-[0.5em] text-ui-ink lowercase">
          Start building your world
          <span aria-hidden className="relative size-2.5">
            <span className="absolute inset-0 rounded-full border-2 border-ui-primary motion-safe:animate-ui-ping" />
            <span className="absolute inset-0 rounded-full border-2 border-ui-primary [animation-delay:1.2s] motion-safe:animate-ui-ping" />
          </span>
        </h1>
        <p className="max-w-sm text-xs leading-relaxed text-pretty text-ui-soft">
          {slow
            ? "This is taking longer than it should. Check Kazusa's terminal window."
            : `This usually takes about 2 minutes.${paused ? " Time starts paused, so nothing is spent until you press play." : ""}`}
        </p>
      </div>
    </main>
  );
}

/** What a proxy in front answers when it gives up on a request itself. */
const CUT_OFF = new Set([502, 503, 504, 520, 522, 524]);

/**
 * Asks for a world's download and waits for it. A tunnel or router in front
 * cuts a request off after a minute or two while the download goes on, so a
 * request cut off is asked again, which waits on the same download.
 */
async function downloadWorld(
  id: string,
  signal: AbortSignal,
): Promise<Response | null> {
  for (let tries = 0; ; tries++) {
    const response = await fetch("/setup/world", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
      signal,
    }).catch(() => null);
    const cut =
      !response ||
      (CUT_OFF.has(response.status) &&
        !response.headers.get("content-type")?.includes("json"));
    if (!cut || signal.aborted || tries >= 30) return response;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

/**
 * The first thing a new player sees. It only ever asks what's still missing, so
 * reloading or restarting partway is harmless (`lib/setup/setup.ts`).
 */
export function SetupGuide({
  status,
  intro = true,
}: {
  status: SetupStatus;
  /** The cat and her three lines first; tests go straight to the guide. */
  intro?: boolean;
}) {
  useAppearance();
  const [introDone, setIntroDone] = useState(!intro);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const revealTimer = useRef(0);
  const [worldId, setWorldId] = useState<string | null>(null);
  const [cast, setCast] = useState<ReadonlySet<string>>(new Set());
  const [playAs, setPlayAs] = useState(OBSERVER);
  // Offered in `models.providers` order (`apps/kazusa/base.json`).
  const [providerId, setProviderId] = useState(status.providers[0]?.id ?? "");
  const provider = status.providers.find(({ id }) => id === providerId);
  const [key, setKey] = useState("");
  const [skipKey, setSkipKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [starting, setStarting] = useState(false);

  // A world is downloaded when picked, which fills in its cast.
  const [worlds, setWorlds] = useState(status.worlds);
  const [downloading, setDownloading] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const [worldError, setWorldError] = useState<string | null>(null);
  const downloadAbort = useRef<AbortController | null>(null);
  const downloadProgress = useSetupDownload(downloading);
  const world = worlds.find(({ id }) => id === worldId);
  const switchingTo = worlds.find(({ id }) => id === pendingSwitch);
  const pickingCast = Boolean(world?.characters.length);

  const steps = useMemo<readonly StepMeta[]>(
    () => [
      { id: "world", short: "World" },
      ...(pickingCast
        ? ([
            { id: "cast", short: "Characters" },
            { id: "play", short: "Your role" },
          ] as const)
        : []),
      // A key saved already, by an earlier run or given with a container
      // (`scripts/provider-key.mjs`), leaves nothing to ask.
      ...(status.savedKey ? [] : ([{ id: "keys", short: "Model" }] as const)),
    ],
    [pickingCast, status.savedKey],
  );

  useEffect(
    () => () => {
      downloadAbort.current?.abort();
      window.clearTimeout(revealTimer.current);
    },
    [],
  );

  const [activeStep, setActiveStep] = useState<StepId>("world");
  const stepIndex = Math.max(
    0,
    steps.findIndex((s) => s.id === activeStep),
  );
  const prevStepIndex = useRef(stepIndex);
  const direction =
    stepIndex > prevStepIndex.current
      ? "forward"
      : stepIndex < prevStepIndex.current
        ? "back"
        : "none";
  useEffect(() => {
    prevStepIndex.current = stepIndex;
  }, [stepIndex]);

  // Where the owner is, for whoever hosts the world (`/setup/step`). One at a
  // time, so the server keeps the step they moved to last; one that hangs is
  // given up after ten seconds, so the next still goes.
  const reported = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (!introDone || starting) return;
    reported.current = reported.current.then(() =>
      fetch("/setup/step", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: activeStep }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null),
    );
  }, [introDone, starting, activeStep]);

  const isFirst = stepIndex === 0;
  const isLast = stepIndex === steps.length - 1;
  const canAdvance = Boolean(world?.downloaded) && !downloading && !revealing;

  const startWorld = async (option: WorldOption) => {
    setWorldId(option.id);
    setCast(new Set(option.defaultCast));
    setPlayAs(option.defaultUserCharacter ?? OBSERVER);
    setWorldError(null);
    if (option.downloaded) return;
    downloadAbort.current?.abort();
    const controller = new AbortController();
    downloadAbort.current = controller;
    setDownloading(true);
    const response = await downloadWorld(option.id, controller.signal);
    if (downloadAbort.current === controller) {
      downloadAbort.current = null;
      setDownloading(false);
    }
    if (controller.signal.aborted) return;
    const body = (await response?.json().catch(() => null)) as
      (WorldOption & { error?: undefined }) | { error: string } | null;
    if (response?.ok && body && !body.error) {
      const downloaded = body as WorldOption;
      setWorlds((current) => {
        const next = current.map((entry) =>
          entry.id === downloaded.id
            ? { ...entry, ...downloaded }
            : entry.bundled || entry.id === "starter"
              ? entry
              : {
                  ...entry,
                  downloaded: false,
                  characters: [],
                  groups: [],
                  defaultCast: [],
                },
        );
        // One the list left out (it couldn't be reached then) joins it now.
        return current.some(({ id }) => id === downloaded.id)
          ? next
          : [...next, downloaded];
      });
      // A pasted URL may be a listed world's: it goes by that world's id.
      setWorldId(downloaded.id);
      setCast(new Set(downloaded.defaultCast));
      setPlayAs(downloaded.defaultUserCharacter ?? OBSERVER);
    } else
      setWorldError(
        body?.error ?? `Couldn't download ${option.title}. Check the terminal.`,
      );
  };

  const chooseWorld = (id: string) => {
    if (id === REPO) {
      if (!downloading) setWorldId(REPO);
      return;
    }
    const option = worlds.find((entry) => entry.id === id);
    if (!option || id === worldId) return;
    if (downloading) {
      setPendingSwitch(id);
      return;
    }
    void startWorld(option);
  };

  /** A world nobody listed: a card for it while it downloads, kept if it does. */
  const fromRepo = async (url: string) => {
    const option: WorldOption = {
      id: url,
      downloaded: false,
      title: url,
      description: "",
      systemAgent: "",
      characters: [],
      groups: [],
      defaultCast: [],
    };
    setWorlds((current) => [...current.filter(({ id }) => id !== url), option]);
    await startWorld(option);
    setWorlds((current) =>
      current.filter(({ id, downloaded }) => id !== url || downloaded),
    );
  };

  // A world picked before the guide opens on its own, downloading while the
  // intro plays.
  useEffect(() => {
    const id = status.preset;
    if (!id) return;
    const listed = status.worlds.find((entry) => entry.id === id);
    if (listed) void startWorld(listed);
    else if (/^https:\/\/\S+$/.test(id)) void fromRepo(id);
    // Once a mount, on the status the page was served with. A development
    // build mounts twice, and the second start replaces the first.
  }, []);

  const confirmSwitch = async () => {
    const nextId = pendingSwitch;
    setPendingSwitch(null);
    const option = nextId ? worlds.find((entry) => entry.id === nextId) : null;
    if (!option) return;
    downloadAbort.current?.abort();
    downloadAbort.current = null;
    setDownloading(false);
    await fetch("/setup/world", { method: "DELETE" }).catch(() => null);
    await startWorld(option);
  };

  const goTo = (id: StepId) => {
    setError(null);
    setActiveStep(id);
  };

  const goBack = () => {
    const prev = steps[stepIndex - 1];
    if (prev) goTo(prev.id);
  };

  const goNext = () => {
    if (!canAdvance) return;
    const next = steps[stepIndex + 1];
    if (!next) return;
    // The picked world's cover flies from its card to fill the screen, holds,
    // then dissolves into the next step.
    if (
      activeStep !== "world" ||
      !world?.cover ||
      !document.startViewTransition ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      goTo(next.id);
      return;
    }
    withTransition(() => setRevealing(true));
    revealTimer.current = window.setTimeout(
      () =>
        withTransition(() => {
          setRevealing(false);
          goTo(next.id);
        }),
      REVEAL_MS,
    );
  };

  const submit = async () => {
    if (!world || submitting) return;
    const typed = provider && !skipKey ? key.trim() : "";
    if (!status.savedKey && !skipKey && !typed) {
      setError("Paste a key, or skip this for now.");
      return;
    }
    setError(null);
    setSubmitting(true);
    const response = await fetch("/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        world: world.id,
        cast: [...cast],
        ...(pickingCast && playAs !== OBSERVER ? { play: playAs } : {}),
        ...(provider && typed
          ? { key: { provider: provider.id, value: typed } }
          : {}),
      }),
    }).catch(() => null);
    setSubmitting(false);
    if (response?.ok) setStarting(true);
    else
      setError(
        (
          (await response?.json().catch(() => null)) as {
            error?: string;
          } | null
        )?.error ?? "Setup failed. Check the terminal.",
      );
  };

  const stepMotion =
    direction === "forward"
      ? "motion-safe:animate-ui-step-forward"
      : direction === "back"
        ? "motion-safe:animate-ui-step-back"
        : "";

  if (!introDone)
    return <Intro onDone={() => withTransition(() => setIntroDone(true))} />;

  if (starting && world)
    return (
      <Starting
        paused={pickingCast}
        systemAgent={world.systemAgent}
        keyless={!status.savedKey && skipKey}
      />
    );

  return (
    <main className="relative flex min-h-dvh flex-col bg-ui-ground text-ui-ink">
      {revealing && world?.cover ? (
        // The picked cover, flown from its card to fill the screen.
        <img
          src={world.cover}
          alt=""
          style={COVER_TRANSITION}
          className="fixed inset-0 z-5 size-full object-cover"
        />
      ) : null}
      <nav
        aria-label="Setup steps"
        className="sticky top-0 z-10 grid auto-cols-fr grid-flow-col gap-3 bg-ui-ground px-4 pt-4 pb-2 sm:gap-6 sm:px-8 sm:pt-5"
      >
        {steps.map((step, index) => {
          const current = index === stepIndex;
          const done = index < stepIndex;
          const reachable = done && !downloading && !submitting;
          return (
            <Button
              key={step.id}
              tone="ghost"
              disabled={!reachable && !current}
              aria-current={current ? "step" : undefined}
              data-on={current || done || undefined}
              onClick={() => {
                if (reachable) goTo(step.id);
              }}
              className={cx(
                "h-auto min-w-0 flex-col gap-2 rounded-none bg-transparent px-0 font-mono text-xs font-medium text-ui-soft/60 before:h-0.5 before:w-full before:rounded-full before:bg-ui-line before:transition-colors hover:bg-transparent active:scale-100 data-[disabled]:opacity-100 data-[on]:text-ui-ink data-[on]:before:bg-ui-primary sm:text-sm",
                current && "text-ui-primary data-[on]:text-ui-primary",
              )}
            >
              <span className="flex items-center gap-1">
                {done ? (
                  <CheckIcon aria-hidden className="size-3" strokeWidth={3} />
                ) : null}
                {step.short}
              </span>
            </Button>
          );
        })}
      </nav>
      <div
        key={activeStep}
        className={cx(
          "flex min-h-0 flex-1 flex-col gap-5 px-4 py-6 sm:px-12 sm:py-10",
          stepMotion,
        )}
      >
        {activeStep === "world" && !revealing ? (
          <>
            <WorldPicker
              worlds={worlds}
              value={worldId}
              onValueChange={chooseWorld}
              onRepo={(url) => void fromRepo(url)}
              disabled={submitting}
              download={
                downloading && world
                  ? { title: world.title, progress: downloadProgress }
                  : undefined
              }
            />
            {worldError ? (
              <div className="mx-auto w-full max-w-md">
                <Callout tone="danger" title="Download failed">
                  {worldError}
                </Callout>
              </div>
            ) : null}
            <AlertDialog
              open={Boolean(switchingTo)}
              onOpenChange={(open) => {
                if (!open) setPendingSwitch(null);
              }}
            >
              <AlertPanel
                title="Switch world?"
                description={
                  world && switchingTo
                    ? `Downloading ${world.title} will stop, and we'll switch to ${switchingTo.title}.`
                    : "Current download will stop."
                }
                onConfirm={() => void confirmSwitch()}
              />
            </AlertDialog>
          </>
        ) : null}

        {activeStep === "cast" && world && pickingCast ? (
          <div className="relative isolate mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col gap-4">
            {revealed !== world.id ? (
              <CastReveal
                cast={world.characters.filter(({ id }) => cast.has(id))}
                onDone={() => setRevealed(world.id)}
              />
            ) : null}
            <header className="flex shrink-0 flex-col gap-2">
              <h1 className={STORY_TITLE}>Who starts active?</h1>
              <p className="text-center text-sm text-ui-soft">
                You can customize the cast later in Settings.
              </p>
            </header>
            <div className="flex h-[min(58dvh,38rem)] min-h-80 flex-col">
              <CastPicker
                characters={world.characters}
                groupNames={world.groupNames ?? {}}
                recommended={world.defaultCast}
                locked={
                  world.characters.some(({ id }) => id === world.systemAgent)
                    ? [world.systemAgent]
                    : []
                }
                cast={cast}
                onChange={setCast}
              />
            </div>
          </div>
        ) : null}

        {activeStep === "play" && world && pickingCast ? (
          <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col gap-4">
            <h1 className={STORY_TITLE}>Choose your role</h1>
            <div className="flex h-[min(58dvh,38rem)] min-h-80 flex-col">
              <PlayAsPicker world={world} value={playAs} onChange={setPlayAs} />
            </div>
          </div>
        ) : null}

        {activeStep === "keys" ? (
          <div className="m-auto flex w-full max-w-xl flex-col gap-5">
            <h1 className={STORY_TITLE}>Connect a model provider</h1>
            <div className="flex flex-col gap-3">
              {skipKey || !provider ? null : (
                <>
                  <RadioList
                    label="Model provider"
                    className="sm:grid sm:grid-cols-2"
                    value={providerId}
                    onValueChange={(next) => {
                      setProviderId(next);
                      setError(null);
                    }}
                  >
                    {status.providers.map((option) => (
                      <RadioOption
                        key={option.id}
                        className="inset-ring inset-ring-ui-line"
                        value={option.id}
                        label={option.label}
                        leading={
                          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-ui-surface text-ui-ink inset-ring inset-ring-ui-line">
                            <ProviderLogo
                              provider={option.id}
                              className="size-4"
                            />
                          </span>
                        }
                      />
                    ))}
                  </RadioList>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submit();
                    }}
                  >
                    <PasswordField
                      label={`${provider.label} API key`}
                      placeholder="Paste your key"
                      value={key}
                      error={error ?? undefined}
                      onValueChange={(next) => {
                        setKey(next);
                        setError(null);
                      }}
                      description={
                        provider.keysUrl ? (
                          <a
                            className="font-semibold text-ui-primary underline underline-offset-2"
                            href={provider.keysUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Get your {provider.label} key
                          </a>
                        ) : undefined
                      }
                    />
                  </form>
                </>
              )}
              {skipKey ? <NoKeyWarning /> : null}
              {skipKey && error ? (
                <Callout tone="danger">{error}</Callout>
              ) : null}
              <div className="flex justify-center pt-1">
                <Button
                  tone="link"
                  onClick={() => {
                    setSkipKey(!skipKey);
                    setError(null);
                  }}
                >
                  {skipKey ? "Add a key instead" : "Skip for now"}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <footer className="sticky bottom-0 flex flex-col items-center gap-2 bg-ui-ground px-4 pt-3 pb-6 sm:pb-8">
        {activeStep === "cast" && pickingCast ? (
          <span className="text-sm text-ui-soft tabular-nums">
            {`${cast.size} characters selected`}
          </span>
        ) : null}
        {/* With a key saved already, Start is on a step that shows no error of
            its own. */}
        {isLast && activeStep !== "keys" && error ? (
          <Callout tone="danger">{error}</Callout>
        ) : null}
        <div className="flex items-center gap-3">
          {!isFirst ? (
            <Button tone="ghost" disabled={submitting} onClick={goBack}>
              <span aria-hidden>←</span> Back
            </Button>
          ) : null}
          {!isLast ? (
            <Button
              tone="primary"
              disabled={!canAdvance}
              pending={downloading}
              onClick={goNext}
              className="min-w-40"
            >
              Continue <span aria-hidden>→</span>
            </Button>
          ) : (
            <Button
              tone="primary"
              disabled={!canAdvance}
              pending={submitting}
              onClick={() => void submit()}
              className="min-w-40"
            >
              Start
            </Button>
          )}
        </div>
      </footer>
    </main>
  );
}
