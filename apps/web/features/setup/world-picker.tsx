"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { WorldDownload } from "@/lib/run-script";
import type { WorldOption } from "@/lib/setup/setup";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import { TextField } from "@/ui/field";
import { GlyphField } from "@/ui/glyph-field";
import { RadioCard, RadioList } from "@/ui/radio-list";
import { Callout } from "@/ui/settings";
import { useTypewriter } from "@/hooks/use-typewriter";
import { DownloadProgress } from "./download-progress";

/** The picker's own choice: a world nobody listed, by its address. */
export const REPO = "repo";
/** The intro's last line, which glides into the picker's heading. */
export const TITLE_TRANSITION = { viewTransitionName: "setup-title" } as const;
/** The picked world's cover, which flies from its card to fill the screen. */
export const COVER_TRANSITION = { viewTransitionName: "world-cover" } as const;
/** Every setup step's heading: monospace, centred. */
export const STORY_TITLE =
  "text-center font-mono text-2xl/8 font-normal tracking-tight text-balance text-ui-ink sm:text-[2rem]/10";

/** A card with no art: glyph waves, with what it does on a band across them. */
function Glyphs({ action, still }: { action?: string; still: boolean }) {
  return (
    <>
      <GlyphField paused={still} className="text-ui-primary" />
      {action ? (
        <span className="absolute inset-0 grid place-items-center">
          <span className="max-w-[80%] truncate bg-ui-tint px-2 font-mono text-lg text-ui-ink sm:text-2xl">
            {action}
          </span>
        </span>
      ) : null}
    </>
  );
}

/** A world's cover, or glyph waves without one or when it won't load. */
function Art({
  option,
  picked,
  still,
  action,
}: {
  option: WorldOption;
  picked: boolean;
  still: boolean;
  action?: string;
}) {
  /** A registry's covers come from wherever it keeps them. */
  const [missing, setMissing] = useState<string>();
  return option.cover && option.cover !== missing ? (
    <img
      src={option.cover}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setMissing(option.cover)}
      style={picked ? COVER_TRANSITION : undefined}
      className="size-full object-cover"
    />
  ) : (
    <Glyphs action={action} still={still} />
  );
}

/** The heading, typing itself out on from the intro's last line. */
function Heading({ text }: { text: string }) {
  const t = useTranslations("setup.worldPicker");
  const { shown } = useTypewriter(text, t("headingDefault"));
  return (
    <h1
      aria-label={text}
      style={TITLE_TRANSITION}
      className={cx(STORY_TITLE, "min-h-[2lh] sm:min-h-0")}
    >
      <span aria-hidden>
        {shown}
        <span className="text-ui-primary motion-safe:animate-ui-blink">_</span>
      </span>
    </h1>
  );
}

/** A running download, over the foot of the picked world's art. */
function Downloading({ progress }: { progress: WorldDownload | undefined }) {
  return (
    <span className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/80 to-transparent px-4 pt-14 pb-4">
      <DownloadProgress
        download={progress}
        // White on any art: what's left has to look emptier than what's done.
        className="**:text-white **:data-[slot=progress-indicator]:bg-white **:data-[slot=progress-track]:bg-white/30 max-sm:**:flex-wrap"
      />
    </span>
  );
}

/**
 * The world picked before the guide opened, alone: it isn't asked about again.
 * The heading says which, and where it was picked said what it's about, so
 * nothing else here repeats either.
 */
export function PickedWorld({
  world,
  download,
  failure,
}: {
  world: WorldOption;
  /** Its download, while it runs. */
  download?: { progress: WorldDownload | undefined };
  /** It couldn't be downloaded, and why, where that's known. */
  failure?: { reason: string };
}) {
  const t = useTranslations("setup.worldPicker");
  const { title } = world;
  return (
    <div className="my-auto flex flex-col items-center gap-6 sm:gap-8">
      <Heading
        text={
          failure
            ? title
              ? t("headingFailed", { title })
              : t("headingFailedUnnamed")
            : title
              ? t("headingWorld", { title })
              : t("headingDefault")
        }
      />
      {failure && !world.cover ? null : (
        <div
          className={cx(
            "relative isolate aspect-4/3 w-full max-w-xl overflow-hidden rounded-[1.625rem] bg-ui-tint sm:aspect-video",
            !failure && "shadow-[0_0_90px_-12px_var(--ui-primary)]",
          )}
        >
          <Art option={world} picked still={false} />
          {download ? <Downloading progress={download.progress} /> : null}
        </div>
      )}
      {failure?.reason ? (
        <Callout tone="danger">{failure.reason}</Callout>
      ) : null}
    </div>
  );
}

/** On a phone the address field opens below the fold, under the last card. */
const showForm = (form: HTMLFormElement | null) =>
  form?.scrollIntoView({ block: "center" });

/** On a phone the footer grows over the last row once one there is picked. */
const showPicked = (card: HTMLElement | null) =>
  card?.scrollIntoView({ block: "nearest" });

/**
 * Worlds as portrait cards in a row (two to a row on a phone). The one hovered
 * or picked grows wide over a glow; once one is picked the rest dim, and its
 * download runs inside its card. The heading types out the name of the one in
 * view, and its description fades in a word at a time.
 */
export function WorldPicker({
  worlds,
  value,
  onValueChange,
  onRepo,
  disabled,
  download,
}: {
  worlds: readonly WorldOption[];
  value: string | null;
  onValueChange: (id: string) => void;
  onRepo: (url: string) => void;
  disabled: boolean;
  /** The picked world's download, while it runs. */
  download?: { progress: WorldDownload | undefined };
}) {
  const t = useTranslations("setup.worldPicker");
  const [hovered, setHovered] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const inView = hovered ?? value;
  const world = worlds.find(({ id }) => id === inView);
  const heading = world?.title
    ? t("headingWorld", { title: world.title })
    : inView === REPO || world
      ? t("headingRepo")
      : t("headingDefault");
  const description =
    world?.description ?? (inView === REPO ? t("repoDescription") : "");

  // Two notices come up under the cards on a phone, which leaves less room.
  const isTight = worlds.some(
    ({ includes, newerKazusa }) => includes.length && newerKazusa,
  );

  const card = (
    id: string,
    label: string,
    art: ReactNode,
    badge?: ReactNode,
  ) => {
    const open = inView === id;
    return (
      <RadioCard
        key={id}
        value={id}
        label={label}
        badge={badge}
        disabled={disabled}
        onPointerEnter={() => setHovered(id)}
        onPointerLeave={() => setHovered(null)}
        data-open={open || undefined}
        className={cx(
          "motion-reduce:transition-none sm:h-full sm:grow sm:basis-0 sm:transition-[flex-grow] sm:duration-500 sm:ease-[cubic-bezier(0.2,0.9,0.3,1)] sm:data-open:grow-3 sm:motion-reduce:transition-none",
          isTight ? "max-sm:aspect-square" : "max-sm:aspect-5/6",
        )}
        frameClassName="shadow-[0_0_90px_-12px_transparent] transition-shadow duration-500 motion-reduce:transition-none group-data-[open]/card:shadow-[0_0_90px_-12px_var(--ui-primary)]"
      >
        <span
          ref={value === id ? showPicked : undefined}
          className={cx(
            "absolute inset-0 scroll-mb-64 transition-opacity duration-300 motion-reduce:transition-none sm:scroll-mb-0",
            value && value !== id && !open && "opacity-20",
          )}
        >
          {art}
        </span>
        {download && value === id ? (
          <Downloading progress={download.progress} />
        ) : null}
      </RadioCard>
    );
  };

  return (
    <div className="my-auto flex flex-col items-center gap-6 sm:gap-8">
      <Heading text={heading} />
      <div
        style={{ "--n": worlds.length + 1 } as CSSProperties}
        className="w-full sm:h-80 sm:w-[min(100%,calc(var(--n)*15rem+(var(--n)-1)*1.5rem))]"
      >
        <RadioList
          label={t("listLabel")}
          value={value}
          onValueChange={onValueChange}
          className="grid h-full grid-cols-2 gap-4 sm:flex sm:flex-row sm:gap-6"
        >
          {worlds.map((option) =>
            card(
              option.id,
              option.title || t("unnamed"),
              <Art
                option={option}
                picked={option.id === value}
                still={inView !== option.id}
                action={option.bundled ? t("newGlyph") : undefined}
              />,
              option.downloaded && !option.bundled ? (
                <span className="rounded-full bg-ui-accent-tint px-2.5 py-0.5 font-mono text-xs font-semibold text-ui-accent-ink">
                  {t("ready")}
                </span>
              ) : undefined,
            ),
          )}
          {card(
            REPO,
            t("repoLabel"),
            <Glyphs action={t("repoGlyph")} still={inView !== REPO} />,
          )}
        </RadioList>
      </div>
      <p
        key={description}
        className="min-h-[3lh] max-w-md text-center text-[0.9375rem] leading-relaxed text-pretty text-ui-ink"
      >
        {description.split(" ").map((word, index) => (
          <span
            // Words can repeat; their place can't.
            key={index}
            style={{ animationDelay: `${index * 35}ms` }}
            className="motion-safe:animate-ui-fade-in"
          >
            {word}{" "}
          </span>
        ))}
      </p>
      {value === REPO ? (
        <form
          ref={showForm}
          className="flex w-full max-w-md items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (url.trim()) onRepo(url.trim());
          }}
        >
          <TextField
            label={t("repoUrlLabel")}
            placeholder={t("repoUrlPlaceholder")}
            value={url}
            onValueChange={setUrl}
            className="flex-1"
            mono
          />
          <Button
            type="submit"
            disabled={disabled || !/^https:\/\/\S+$/.test(url.trim())}
          >
            {t("download")}
          </Button>
        </form>
      ) : null}
    </div>
  );
}
