import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { CharacterVoice } from "@kazusa/client";
import { writeWhole } from "../editor/files.ts";

/**
 * A character's voice lives in their workspace's `voice/`, and a model takes
 * what it can: a voice picked by id, kept by provider (or by maker on OpenRP)
 * since all that one's models share it (`voices`); or a recording of them,
 * `reference.wav`, which any model that clones takes, and which a model that
 * designs voices makes from words.
 */
const VOICE_DIR = "voice";
const REFERENCE = "reference.wav";
const SETTINGS = "voice.json";

const VOICE = z.object({
  id: z.string(),
  name: z.string().optional(),
  source: z.enum(["preset", "recording", "description"]),
  description: z.string().optional(),
});

const FILE = z.object({
  /** How they speak, given with every line where the model takes words. */
  style: z.string().optional().catch(undefined),
  /** How `reference.wav` was made. */
  recording: z
    .object({
      source: z.enum(["recording", "description"]),
      description: z.string().optional(),
      file: z.string().optional(),
    })
    .optional()
    .catch(undefined),
  voices: z.record(z.string(), VOICE).catch({}),
});
type VoiceFile = z.infer<typeof FILE>;

export interface Recording {
  readonly file: string;
  readonly source: "recording" | "description";
  readonly description?: string;
  /** The name of the file it was uploaded as. */
  readonly uploaded?: string;
  readonly saved: Date;
  /** Changes with the recording, so a server is given each one once. */
  readonly version: string;
}

/** How long a WAVE file plays: its data over its byte rate. */
export function waveSeconds(bytes: Buffer): number {
  const rate = bytes.length >= 32 ? bytes.readUInt32LE(28) : 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const size = bytes.readUInt32LE(offset + 4);
    if (bytes.toString("ascii", offset, offset + 4) === "data")
      return rate ? Math.min(size, bytes.length - offset - 8) / rate : 0;
    offset += 8 + size + (size % 2);
  }
  return 0;
}

export interface VoiceProfile {
  readonly style?: string;
  readonly recording?: Recording;
  /** Picked voices, by where each is kept. */
  readonly voices: Readonly<Record<string, CharacterVoice>>;
}

const referenceFile = (workspace: string): string =>
  path.join(workspace, VOICE_DIR, REFERENCE);

const settingsFile = (workspace: string): string =>
  path.join(workspace, VOICE_DIR, SETTINGS);

function readFile(workspace: string): VoiceFile {
  try {
    return FILE.parse(
      JSON.parse(readFileSync(settingsFile(workspace), "utf8")),
    );
  } catch {
    return { voices: {} };
  }
}

function writeFile(workspace: string, file: VoiceFile): void {
  const { voices } = file;
  writeWhole(
    settingsFile(workspace),
    `${JSON.stringify(
      {
        ...(file.style ? { style: file.style } : {}),
        ...(file.recording ? { recording: file.recording } : {}),
        voices,
      },
      null,
      2,
    )}\n`,
  );
}

export function readVoiceProfile(workspace: string): VoiceProfile {
  const file = readFile(workspace);
  const reference = referenceFile(workspace);
  const made = existsSync(reference) ? statSync(reference) : undefined;
  const recording = made
    ? {
        file: reference,
        source: file.recording?.source ?? "recording",
        ...(file.recording?.description
          ? { description: file.recording.description }
          : {}),
        ...(file.recording?.file ? { uploaded: file.recording.file } : {}),
        saved: made.mtime,
        version: made.mtimeMs.toString(36).replace(".", ""),
      }
    : undefined;
  return {
    ...(file.style ? { style: file.style } : {}),
    ...(recording ? { recording } : {}),
    voices: file.voices,
  };
}

/**
 * Their voice on a model whose voices are kept as `kept`: the one picked there,
 * else their recording when the model clones.
 */
export function voiceFor(
  profile: VoiceProfile,
  kept: string,
  clone: boolean,
  characterId: string,
): CharacterVoice | undefined {
  const own = profile.voices[kept];
  if (own) return own;
  if (!clone || !profile.recording) return undefined;
  return {
    id: cloneName(characterId, profile.recording.version),
    source: profile.recording.source,
    ...(profile.recording.description
      ? { description: profile.recording.description }
      : {}),
  };
}

/** The name a recording goes by on a server: a new recording, a new name. */
export const CLONE_PREFIX = "kazusa-";
export const cloneName = (characterId: string, version: string): string =>
  `${CLONE_PREFIX}${characterId}-${version}`;

/** Replaces their recording: each model that clones takes the new one next. */
export function saveRecording(
  workspace: string,
  wav: Buffer,
  made: VoiceFile["recording"] & object,
): void {
  writeWhole(referenceFile(workspace), wav);
  writeFile(workspace, { ...readFile(workspace), recording: made });
}

/** Picks a voice for them, on every model whose voices are kept as `kept`. */
export function pickVoice(
  workspace: string,
  kept: string,
  voice: CharacterVoice,
): void {
  const file = readFile(workspace);
  writeFile(workspace, { ...file, voices: { ...file.voices, [kept]: voice } });
}

/** Back to their recording on those models, or silent without one. */
export function forgetVoice(workspace: string, kept: string): void {
  const file = readFile(workspace);
  const { [kept]: _gone, ...voices } = file.voices;
  writeFile(workspace, { ...file, voices });
}

export function saveVoiceStyle(workspace: string, style: string): void {
  const file = readFile(workspace);
  writeFile(workspace, { ...file, style: style.trim() || undefined });
}

/** Deletes their recording; picks stay. */
export function deleteRecording(workspace: string): void {
  rmSync(referenceFile(workspace), { force: true });
  writeFile(workspace, { ...readFile(workspace), recording: undefined });
}

/**
 * Takes away the voice a model hears them in, and only that: the one picked
 * where its voices are kept, else, on a model that clones, their recording.
 */
export function removeVoice(
  workspace: string,
  kept: string,
  clone: boolean,
): void {
  if (readFile(workspace).voices[kept]) forgetVoice(workspace, kept);
  else if (clone) deleteRecording(workspace);
}

/**
 * How a line is to be said, as a cue it opens with: how they speak, and the
 * mood of the face it is said with, `[cheerful, shy]`. Expressive models read a
 * short English cue in square brackets at the start of a line and don't say it
 * (ElevenLabs v3 and v4, Irodori v5, Fish); Gemini's are in angle brackets.
 * `mood` is a portrait's mood, never its name, which may carry an outfit.
 *
 * How they speak goes only with a provider's voice, which it was written to
 * steer. A recording, or a voice made from words, already sounds like them:
 * words about the voice (`low`, `husky`) fight it, and on a short line can turn
 * it into someone else's, so it opens with the mood alone.
 */
export function speakingCue(
  style: string | undefined,
  voice: Pick<CharacterVoice, "source">,
  mood: string | undefined,
  angle = false,
): string | undefined {
  const words = [
    voice.source === "preset" ? style : undefined,
    mood?.replace(/[-_]+/g, " "),
  ]
    .map((part) => part?.replace(/[[\]<>]/g, "").trim())
    .filter(Boolean)
    .join(", ");
  if (!words) return undefined;
  return angle ? `<${words}>` : `[${words}]`;
}

/** Is a WAVE file: RIFF, WAVE, and some samples. */
export function isWave(bytes: Buffer): boolean {
  return (
    bytes.length > 44 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WAVE"
  );
}
