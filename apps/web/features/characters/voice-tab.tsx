"use client";

import {
  RECORDING,
  type CharacterSummary,
  type VoiceResponse,
} from "@kazusa/client";
import {
  ArrowUpRightIcon,
  CircleStopIcon,
  XIcon,
  MicIcon,
  PlayIcon,
  SparklesIcon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useLocale, useTranslations } from "use-intl";
import { useProviderLabel } from "@/hooks/use-providers";
import { usePortraits } from "@/hooks/use-scene";
import { shortName } from "@/lib/format";
import {
  deleteVoice,
  describeVoice,
  fetchVoice,
  pickVoice,
  recordVoice,
  saveVoiceStyle,
  speakLine,
  VOICE_CAST_KEY,
  VOICE_KEY,
} from "@/lib/source/voice/http";
import { playVoice, stopVoice } from "@/lib/voice/player";
import { MAX_RECORDING_SECONDS, toWav } from "@/lib/voice/wav";
import { Button, buttonClass, IconButton } from "@/ui/button";
import { cx } from "@/ui/cx";
import { TextareaField, TextField } from "@/ui/field";
import { FileDrop, FileDropTrigger } from "@/ui/file-drop";
import { Note } from "@/ui/note";
import {
  Combobox,
  COMBOBOX_ITEM,
  ComboboxCreate,
  ComboboxInput,
  ComboboxOption,
  ComboboxPopup,
} from "@/ui/combobox";
import { AlertDialog, AlertPanel } from "@/ui/dialog";
import { ProviderLogo } from "@/ui/provider-logo";
import { toast } from "@/ui/toast";

const ACCEPT = ["audio/*", ".wav", ".mp3", ".m4a", ".ogg", ".webm"];
/** The moods offered to test with: enough to hear the range. */
const MAX_MOODS = 8;
/** Offered when they have no faces yet. */
const DEFAULT_MOODS = ["happy", "sad", "angry", "shy", "surprised"] as const;

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Records the microphone until stopped, then hands the recording on. */
function useRecorder(onDone: (recording: Blob) => void) {
  const t = useTranslations("characters.voice");
  const recorder = useRef<MediaRecorder | undefined>(undefined);
  const [seconds, setSeconds] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (seconds === undefined) return;
    if (seconds >= MAX_RECORDING_SECONDS) {
      recorder.current?.stop();
      return;
    }
    const timer = setTimeout(() => setSeconds(seconds + 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);

  // Asking for the microphone: one ask at a time, and none kept once gone.
  const asking = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      recorder.current?.stop();
    };
  }, []);

  const start = async () => {
    if (asking.current || recorder.current) return;
    asking.current = true;
    const stream = await navigator.mediaDevices
      .getUserMedia({ audio: true })
      .finally(() => {
        asking.current = false;
      });
    if (gone.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    const chunks: Blob[] = [];
    const next = new MediaRecorder(stream);
    next.addEventListener("dataavailable", (event) => chunks.push(event.data));
    next.addEventListener("stop", () => {
      for (const track of stream.getTracks()) track.stop();
      recorder.current = undefined;
      setSeconds(undefined);
      onDone(new Blob(chunks, { type: next.mimeType }));
    });
    recorder.current = next;
    next.start();
    setSeconds(0);
  };

  return {
    seconds,
    start: () =>
      start().catch((error: unknown) =>
        toast.error(t("microphoneError"), {
          description: describe(error),
        }),
      ),
    stop: () => recorder.current?.stop(),
  };
}

/**
 * One field for both ways to choose a voice: type to find one of the model's,
 * or, where the model has a library, paste an id or link from it.
 */
function VoicePicker({
  voices,
  value,
  library,
  disabled,
  onPick,
}: {
  voices: readonly { readonly id: string; readonly name: string }[];
  value: string | undefined;
  library: boolean;
  disabled: boolean;
  onPick: (id: string) => Promise<boolean>;
}) {
  const t = useTranslations("characters.voice");
  const nameOf = (id: string | null | undefined) =>
    voices.find((one) => one.id === id)?.name ?? id ?? "";
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const shown = chosen ?? value;
  const [query, setQuery] = useState(nameOf(shown));
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!typing) setQuery(nameOf(chosen ?? value));
  }, [chosen, value, typing]);
  const needle = typing ? query.trim().toLowerCase() : "";
  const matching = voices
    .filter((one) => !needle || one.name.toLowerCase().includes(needle))
    .slice(0, 50);
  const pick = (id: string) => {
    setChosen(id);
    setTyping(false);
    void onPick(id).then(() => setChosen(undefined));
  };
  return (
    <Combobox<string>
      value={shown ?? null}
      query={query}
      disabled={disabled}
      onQueryChange={(next, details) => {
        setQuery(next);
        setTyping(details.reason !== "item-press");
      }}
      onValueChange={(next) => {
        if (next && next !== shown) pick(next);
      }}
      onOpenChange={(open) => {
        if (!open) setTyping(false);
      }}
      itemToLabel={nameOf}
      filter={false}
      autoHighlight
    >
      <div className="relative">
        <ComboboxInput
          aria-label={t("voiceLabel")}
          placeholder={library ? t("searchOrPasteId") : t("searchVoices")}
          className="h-10 w-full rounded-[0.875rem] bg-ui-ground px-3.5 text-sm font-semibold text-ui-ink inset-ring inset-ring-ui-line outline-none placeholder:font-normal placeholder:text-ui-soft focus-visible:inset-ring-2 focus-visible:inset-ring-ui-primary"
        />
      </div>
      <ComboboxPopup emptyText={library ? t("emptyLibrary") : t("emptyVoices")}>
        {matching.map((one) => (
          <ComboboxOption key={one.id} value={one.id} label={one.name}>
            {one.name}
          </ComboboxOption>
        ))}
        {library ? (
          <ComboboxCreate
            minLength={10}
            className={COMBOBOX_ITEM}
            onCreate={async (pasted: string) => {
              await onPick(pasted.trim());
              setTyping(false);
            }}
          >
            {(state: { pending: boolean; query: string }) =>
              t("useId", { id: state.query.trim() })
            }
          </ComboboxCreate>
        ) : null}
      </ComboboxPopup>
    </Combobox>
  );
}

/** One of their voices: what it is, whether the model in force uses it. */
function VoiceRow({
  icon,
  title,
  detail,
  inUse,
  onRemove,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  inUse: boolean;
  onRemove: () => void;
}) {
  const t = useTranslations("characters.voice");
  return (
    <li className="flex items-center gap-3 py-2 ps-3.5 pe-1.5">
      <span
        aria-hidden
        className="grid size-5 shrink-0 place-items-center text-ui-soft [&_svg]:size-4"
      >
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-semibold text-ui-ink">
          {title}
        </span>
        <span className="truncate text-xs text-ui-soft">{detail}</span>
      </div>
      {inUse ? (
        <span className="shrink-0 text-xs font-semibold text-ui-primary">
          {t("inUse")}
        </span>
      ) : null}
      <IconButton
        label={t("removeVoice", { title })}
        size="md"
        onClick={onRemove}
      >
        <XIcon aria-hidden />
      </IconButton>
    </li>
  );
}

/**
 * How a character sounds, on the voice model in force (Settings → Voice): their
 * voice first, with a button to hear it; then the ways to give one (one of the
 * model's voices or an id from its library, a recording, words); then how they
 * speak, and a line to test with a mood.
 */
export function VoiceTab({ character }: { character: CharacterSummary }) {
  const t = useTranslations("characters.voice");
  const locale = useLocale();
  const called = shortName(character);
  const { data, error, mutate } = useSWR<VoiceResponse, Error>(
    [VOICE_KEY, character.id] as const,
    ([, id]: readonly [string, string]) => fetchVoice(id),
    { revalidateOnFocus: false },
  );
  const { data: portraits } = usePortraits(character.id);
  const { mutate: refresh } = useSWRConfig();
  const providerLabel = useProviderLabel();
  // `openrp/fish-audio` reads "OpenRP · Fish Audio".
  const keptLabel = (kept: string) =>
    kept
      .split("/")
      .map((part) =>
        providerLabel(part) === part
          ? part.replace(/(^|-)\w/g, (head) =>
              head.replace("-", " ").toUpperCase(),
            )
          : providerLabel(part),
      )
      .join(" · ");
  // Who is heard changes with their voice: lines everywhere follow it.
  const changed = () => void refresh([VOICE_CAST_KEY]);
  const model = data?.model;

  const [line, setLine] = useState<string | undefined>(undefined);
  const [describing, setDescribing] = useState(false);
  const [description, setDescription] = useState("");
  const [style, setStyle] = useState<string | undefined>(undefined);
  const [making, setMaking] = useState(false);
  /** The voice being asked about removing: where it's kept, or `RECORDING`. */
  const [removing, setRemoving] = useState<string | undefined>(undefined);
  /** The mood being heard now: `""` for none. */
  const [hearing, setHearing] = useState<string | undefined>(undefined);

  // Only the last line asked for plays, and none once the tab is gone.
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current++;
      stopVoice();
    },
    [],
  );

  const said = line ?? "";
  const hear = async (mood = "") => {
    const asked = ++latest.current;
    setHearing(mood);
    try {
      const clip = await speakLine({
        id: character.id,
        text: said,
        ...(mood ? { mood } : {}),
      });
      if (clip && asked === latest.current) await playVoice(clip);
    } catch (failure) {
      if (asked !== latest.current) return;
      toast.error(t("hearError", { name: called }), {
        description: describe(failure),
      });
    } finally {
      setHearing(undefined);
    }
  };

  const make = async (work: () => Promise<VoiceResponse>) => {
    setMaking(true);
    try {
      await mutate(work(), { revalidate: false });
      changed();
      setDescribing(false);
      return true;
    } catch (failure) {
      toast.error(t("assignError", { name: called }), {
        description: describe(failure),
      });
      return false;
    } finally {
      setMaking(false);
    }
  };

  const recorder = useRecorder(
    (recording) =>
      void make(async () => recordVoice(character.id, await toWav(recording))),
  );

  if (error && !data) return <Note>{t("readError")}</Note>;
  if (!data) return <Note>{t("loading", { name: called })}</Note>;
  if (!model) return <Note>{t("noModel")}</Note>;

  const voice = data.voice;
  const recording = recorder.seconds !== undefined;
  const busy = making || recording;
  const moods = [
    ...new Set(
      (portraits?.portraits ?? [])
        .filter((portrait) => portrait.outfit === undefined)
        .map((portrait) => portrait.mood),
    ),
  ].slice(0, MAX_MOODS);
  const moodButtons = [
    { key: "plain", mood: "", label: t("plainMood") },
    ...(moods.length
      ? moods.map((mood) => ({ key: mood, mood, label: mood }))
      : DEFAULT_MOODS.map((mood) => ({
          key: mood,
          mood,
          label: t(`defaultMoods.${mood}`),
        }))),
  ];
  // A voice from the library is the model's too, though not listed yet.
  const voices =
    voice?.source === "preset" &&
    !data.voices.some((one) => one.id === voice.id)
      ? [...data.voices, { id: voice.id, name: voice.name ?? voice.id }]
      : data.voices;
  const pickable = model.presets;
  const saveStyle = () => {
    if (style === undefined || style === (data.style ?? "")) return;
    void mutate(saveVoiceStyle(character.id, style), { revalidate: false })
      .then(() => setStyle(undefined))
      .catch((failure: unknown) =>
        toast.error(t("saveStyleError"), {
          description: describe(failure),
        }),
      );
  };
  const remove = (which: string) =>
    void mutate(deleteVoice(character.id, which), { revalidate: false })
      .then(changed)
      .catch((failure: unknown) =>
        toast.error(t("removeError"), {
          description: describe(failure),
        }),
      );

  const kept = data.recording;
  // The model in force hears them in its provider's pick, else the recording.
  const inUse =
    voice?.source === "preset"
      ? (model.keptAs ?? model.provider)
      : voice
        ? RECORDING
        : undefined;
  const removingPick = data.picks.find((one) => one.kept === removing);

  return (
    <div className="flex max-w-xl flex-col gap-8">
      <section aria-labelledby="voice-heading" className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <h3 id="voice-heading" className="text-sm font-bold text-ui-ink">
            {t("voiceLabel")}
          </h3>
          <span className="truncate text-xs text-ui-soft">{model.name}</span>
        </div>

        {data.picks.length > 0 || kept ? (
          <ul
            aria-label={t("voicesListLabel", { name: called })}
            className="flex flex-col divide-y divide-ui-line overflow-hidden rounded-2xl bg-ui-ground inset-ring inset-ring-ui-line"
          >
            {data.picks.map((one) => (
              <VoiceRow
                key={one.kept}
                icon={<ProviderLogo provider={one.kept.split("/")[0] ?? ""} />}
                title={one.voice.name ?? one.voice.id}
                detail={keptLabel(one.kept)}
                inUse={inUse === one.kept}
                onRemove={() => setRemoving(one.kept)}
              />
            ))}
            {kept ? (
              <VoiceRow
                icon={
                  kept.source === "description" ? (
                    <SparklesIcon aria-hidden />
                  ) : (
                    <MicIcon aria-hidden />
                  )
                }
                title={
                  kept.source === "description"
                    ? (kept.description ?? t("designedVoice"))
                    : (kept.file ?? t("recording"))
                }
                detail={[
                  kept.source === "description"
                    ? t("designed")
                    : t("recording"),
                  t("seconds", { seconds: kept.seconds }),
                  new Date(kept.saved).toLocaleDateString(locale, {
                    month: "short",
                    day: "numeric",
                  }),
                ].join(" · ")}
                inUse={inUse === RECORDING}
                onRemove={() => setRemoving(RECORDING)}
              />
            ) : null}
          </ul>
        ) : (
          <p className="text-sm text-ui-soft">{t("noVoiceYet")}</p>
        )}

        {pickable ? (
          <div className="flex flex-col gap-1.5">
            <VoicePicker
              voices={voices}
              value={voice?.source === "preset" ? voice.id : undefined}
              library={Boolean(model.library)}
              disabled={busy}
              onPick={(id) => make(() => pickVoice(character.id, id))}
            />
            {model.library ? (
              <p className="text-xs text-ui-soft">
                {t.rich("libraryHint", {
                  link: (chunks) => (
                    <a
                      href={model.library}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 font-semibold text-ui-ink underline-offset-4 hover:underline"
                    >
                      {chunks}
                      <ArrowUpRightIcon aria-hidden className="size-3" />
                    </a>
                  ),
                })}
              </p>
            ) : null}
          </div>
        ) : null}

        {model.clone ? (
          <FileDrop
            accept={ACCEPT}
            disabled={busy}
            onFile={(file) =>
              void make(async () =>
                recordVoice(character.id, await toWav(file), file.name),
              )
            }
            onReject={() =>
              toast.error(t("notRecordingTitle"), {
                description: t("notRecordingDescription"),
              })
            }
          >
            {({ dragging }) => (
              <div
                className={cx(
                  "flex flex-wrap items-center gap-2 rounded-[1rem] border-2 border-dashed border-ui-line p-3 transition-colors",
                  dragging && "border-ui-primary bg-ui-tint",
                )}
              >
                {recording ? (
                  <Button
                    tone="primary"
                    icon={<CircleStopIcon aria-hidden />}
                    onClick={recorder.stop}
                  >
                    {t("stopRecording", { seconds: recorder.seconds ?? 0 })}
                  </Button>
                ) : (
                  <Button
                    tone={voice || pickable ? "soft" : "primary"}
                    icon={<MicIcon aria-hidden />}
                    pending={making}
                    disabled={busy}
                    onClick={() => void recorder.start()}
                  >
                    {kept ? t("recordAgain") : t("record")}
                  </Button>
                )}
                <FileDropTrigger
                  disabled={busy}
                  className={buttonClass({ tone: "soft" })}
                >
                  <UploadIcon aria-hidden />
                  {t("upload")}
                </FileDropTrigger>
                <span className="text-xs text-ui-soft">
                  {t("recordingLengthHint")}
                </span>
              </div>
            )}
          </FileDrop>
        ) : null}

        {model.describe ? (
          describing ? (
            <form
              className="flex flex-col items-start gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void make(() =>
                  describeVoice({
                    id: character.id,
                    description,
                    sample: said,
                  }),
                );
              }}
            >
              <TextareaField
                label={t("describeLabel")}
                placeholder={t("describePlaceholder")}
                value={description}
                onValueChange={setDescription}
                autoFocus
                className="w-full"
              />
              <div className="flex gap-2">
                <Button
                  type="submit"
                  tone="primary"
                  icon={<SparklesIcon aria-hidden />}
                  pending={making}
                  disabled={!description.trim()}
                >
                  {t("makeVoice")}
                </Button>
                <Button tone="ghost" onClick={() => setDescribing(false)}>
                  {t("cancel")}
                </Button>
              </div>
            </form>
          ) : (
            <Button
              tone="soft"
              icon={<SparklesIcon aria-hidden />}
              disabled={busy}
              className="self-start"
              onClick={() => setDescribing(true)}
            >
              {t("designVoice")}
            </Button>
          )
        ) : null}

        {!pickable && !model.clone && !model.describe ? (
          <Note>{t("modelOffersNoVoices", { model: model.name })}</Note>
        ) : null}
      </section>

      {voice ? (
        <>
          <TextField
            label={t("speakingStyleLabel")}
            placeholder={t("speakingStylePlaceholder")}
            // A recording already sounds like them: it's given the mood alone.
            description={
              voice.source === "preset"
                ? t("speakingStylePresetHint")
                : voice.source === "description"
                  ? t("speakingStyleDesignedHint", { name: called })
                  : t("speakingStyleRecordingHint", { name: called })
            }
            value={style ?? data.style ?? ""}
            onValueChange={setStyle}
            onBlur={saveStyle}
            onKeyDown={(event) => {
              if (event.key === "Enter") saveStyle();
            }}
          />

          <div className="flex flex-col gap-3">
            <TextField
              label={t("testVoiceLabel")}
              placeholder={t("testVoicePlaceholder")}
              description={t("testVoiceDescription")}
              value={said}
              onValueChange={setLine}
            />
            <div className="flex flex-wrap gap-2">
              {moodButtons.map(({ key, mood, label }) => (
                <Button
                  key={key}
                  size="sm"
                  tone="soft"
                  icon={<PlayIcon aria-hidden />}
                  pending={hearing === mood}
                  disabled={!said.trim() || busy || hearing !== undefined}
                  onClick={() => void hear(mood)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
        </>
      ) : null}

      <AlertDialog
        open={removing !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemoving(undefined);
        }}
      >
        <AlertPanel
          danger
          title={
            removingPick
              ? t("removePickTitle", {
                  name: called,
                  provider: keptLabel(removingPick.kept),
                })
              : t("deleteRecordingTitle", { name: called })
          }
          description={
            removingPick
              ? t("removePickDescription", {
                  provider: keptLabel(removingPick.kept),
                })
              : t("deleteRecordingDescription")
          }
          agentConfirm={
            removingPick
              ? t("removePickConfirm", {
                  name: called,
                  provider: keptLabel(removingPick.kept),
                })
              : t("deleteRecordingConfirm", { name: called })
          }
          onConfirm={() => {
            if (removing) remove(removing);
            setRemoving(undefined);
          }}
        />
      </AlertDialog>
    </div>
  );
}
