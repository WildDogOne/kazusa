import { createHash, randomInt } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { z } from "zod";
import {
  hasPermission,
  MODEL_OFF,
  PROVIDERS,
  VoiceDescribePayloadSchema,
  VoiceModelSelectPayloadSchema,
  VoicePickPayloadSchema,
  VoiceRemovePayloadSchema,
  RECORDING,
  VoiceSettingsPayloadSchema,
  VoiceSpeakPayloadSchema,
  VoiceStylePayloadSchema,
  VOICE_MAX_BYTES,
  type CharacterVoice,
  type VoiceCastResponse,
  type VoiceModelOption,
  type VoiceModelsResponse,
  type VoiceOption,
  type VoiceResponse,
  type Role,
  type VoiceSettings,
  type VoiceSpeakPayload,
} from "@kazusa/client";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { getSpeechProvider } from "openclaw/plugin-sdk/speech";
import { synthesizeSpeech } from "openclaw/plugin-sdk/tts-runtime";
import { currentConfig } from "../current-config.ts";
import { writeWhole } from "../editor/files.ts";
import {
  createRouteRegistrar,
  readBytes,
  readJsonBody,
  sendJson,
} from "../http/helpers.ts";
import type {
  ModelSelection,
  ModelSelectionStore,
} from "../models/selection.ts";
import { LOCAL_KEY } from "../providers/http.ts";
import { authProfileKeys, providerKeyConfigured } from "../providers/keys.ts";
import { readPortraits } from "../scene/portraits.ts";
import type { ChatKind } from "../messaging/conversations.ts";
import type { MessagingEvent } from "../messaging/messaging.ts";
import { pluginSkillText, type SkillText } from "../skill-text.ts";
import { resolveStateDir } from "../state-dir.ts";
import {
  deleteRecording,
  forgetVoice,
  removeVoice,
  isWave,
  pickVoice,
  CLONE_PREFIX,
  readVoiceProfile,
  saveRecording,
  saveVoiceStyle,
  speakingCue,
  voiceFor,
  waveSeconds,
  type VoiceProfile,
} from "./profiles.ts";
import {
  ELEVENLABS,
  elevenLabsModels,
  elevenLabsVoice,
  LIBRARY_URL,
  searchElevenLabs,
  voiceIdIn,
} from "./elevenlabs.ts";
import {
  libraryOf,
  OPENRP,
  openRpSpeechModels,
  openRpVoice,
  type ListedSpeechModel,
} from "./openrp.ts";
import {
  addVoice,
  loadModel,
  normalizeAddress,
  readSpeechCpp,
  takenOptions,
  type HeldModel,
  type SpeechCppReading,
} from "./speech-cpp.ts";

/** Kazusa's own voice provider: `speech serve`, at its address. */
export const SPEECH_CPP = "speechcpp";
/**
 * OpenClaw's speech providers among Kazusa's providers: those whose key the
 * Providers panel keeps. Their models and voices are what each declares.
 */
const HOSTED = PROVIDERS.filter((provider) => provider.plugin !== "kazusa").map(
  (provider) => provider.id,
);
const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language" });
/** Said by a voice made from words, so it has a recording to be heard in. */
const DEFAULT_SAMPLE =
  "こんにちは。今日はいい天気ですね。少しお話ししてもいいですか？";
/** One seed for every line: the same line is the same speech, and is kept. */
const LINE_SEED = 1;
const SERVER_READ_MS = 15_000;
/** `plugins.entries.kazusa.config.voices`. */
const VOICES_CONFIG = z.strictObject({
  /** Who sends voice messages, by id; left out, everyone with a voice. */
  messages: z.array(z.string().min(1)).optional(),
});
/** How long the model in force is taken as read, for who may send their voice. */
const IN_FORCE_MS = 60_000;
const VOICE_LIST_MS = 10 * 60_000;
const SYNTHESIS_MS = 60_000;
const TRANSLATION_MS = 60_000;

const TOOL_PARAMS = z.object({
  action: z.enum(["show", "search", "describe", "pick", "style", "remove"]),
  character: z.string().min(1),
  description: z.string().max(500).optional(),
  voice: z.string().max(200).optional(),
  style: z.string().max(500).optional(),
  query: z.string().max(200).optional(),
});

const queryId = (url: string | undefined): string =>
  new URL(url ?? "/", "http://localhost").searchParams.get("id") ?? "";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  opus: "audio/ogg",
  ogg: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
};

const clipsDir = (): string =>
  path.join(resolveStateDir(), "kazusa", "voice-clips");

/**
 * `make`'s answer per key, kept `ms`; asked again when `fresh` or once it
 * fails.
 */
function keptFor<T>(ms: number) {
  const kept = new Map<string, { at: number; value: Promise<T> }>();
  return (key: string, make: () => Promise<T>, fresh = false): Promise<T> => {
    const known = kept.get(key);
    if (!fresh && known && Date.now() - known.at < ms) return known.value;
    const value = make();
    kept.set(key, { at: Date.now(), value });
    value.catch(() => {
      if (kept.get(key)?.value === value) kept.delete(key);
    });
    return value;
  };
}

/** Where speech.cpp runs, and the key it was connected with, if any. */
interface Server {
  readonly address: string;
  readonly key?: string;
}

/** A model that speaks lines, as Kazusa reaches it. */
interface VoiceModel {
  readonly option: VoiceModelOption;
  /** Its id at its provider, or its name in speech.cpp's catalog. */
  readonly model: string;
  readonly server?: Server;
}

/** Where a character's voice on `model` is kept: by provider, or by maker. */
const keptAs = ({ option }: VoiceModel): string =>
  option.keptAs ?? option.provider;

/** Their voice on `model`: the one picked where it's kept, else a recording. */
const voiceOn = (model: VoiceModel, profile: VoiceProfile, id: string) =>
  voiceFor(profile, keptAs(model), model.option.clone, id);

/** What one speech call is given besides its line. */
interface Call {
  readonly held?: HeldModel;
  readonly voice?: string;
  /** Options asked for, given only where the model takes them. */
  readonly asked?: Readonly<Record<string, unknown>>;
  /** Their recording, sent with the line to a hosted model that clones. */
  readonly recording?: Buffer;
}

/**
 * Why speech.cpp can't be used at `address`, for the Providers check; undefined
 * when it can.
 */
export async function speechCppProblem(
  address: string,
  key: string,
): Promise<string | undefined> {
  const at = normalizeAddress(address);
  const shown = at.replace(/^https?:\/\//, "");
  try {
    const { models } = await readSpeechCpp(
      at,
      key === LOCAL_KEY ? undefined : key,
    );
    return models.length > 0
      ? undefined
      : `speech.cpp at ${shown} has no model that speaks.`;
  } catch {
    return `Nothing answers at ${shown}. Is speech.cpp running there?`;
  }
}

/**
 * The language lines are spoken in: the one they are translated into, else the
 * model's own when it speaks only one.
 */
function spokenLanguage(
  selection: Pick<ModelSelection, "voiceLanguage">,
  option: Pick<VoiceModelOption, "languages">,
): string | undefined {
  if (selection.voiceLanguage) return selection.voiceLanguage;
  return option.languages?.length === 1 ? option.languages[0] : undefined;
}

interface Clip {
  readonly audio: Buffer;
  readonly format: string;
}

/** What the voices follow to make every line's voice as it is said. */
interface SpokenLines {
  readonly onAnyEvent: (
    listener: (event: MessagingEvent) => void,
  ) => () => void;
  readonly kindOf: (chatId: string) => Promise<ChatKind | undefined>;
}

/** A line said face to face by a character, to make into their voice. */
interface SpokenLine {
  readonly sender: string;
  readonly text: string;
  readonly face?: string;
}

/**
 * Makes each line a character says face to face, as it is said, while `always`
 * holds: one at a time, in order. Players' own lines, actions, stickers and
 * pictures are left out. Returns the way to stop.
 */
export function followLines(
  lines: SpokenLines,
  always: () => Promise<boolean>,
  make: (line: SpokenLine) => Promise<unknown>,
  failed: (error: unknown) => void,
): () => void {
  let queue: Promise<unknown> = Promise.resolve();
  return lines.onAnyEvent((event) => {
    if (event.type !== "message") return;
    const { delivery } = event;
    if (delivery.byPlayer || (delivery.params.type ?? "speech") !== "speech")
      return;
    queue = queue
      .then(async () => {
        if (!(await always())) return;
        if ((await lines.kindOf(delivery.chatId)) !== "huddle") return;
        await make({
          sender: delivery.sender,
          text: delivery.params.text,
          ...(delivery.params.face ? { face: delivery.params.face.name } : {}),
        });
      })
      .catch(failed);
  });
}

/**
 * What a voice model is told it can be directed with: the `voice-acting`
 * section its name starts with, the longest (`eleven_v` for `eleven_v4_turbo`).
 * None for a model no section names.
 */
export function actingDirections(
  text: Pick<SkillText, "maybe">,
  ref: string,
): string | undefined {
  const name = ref.slice(ref.lastIndexOf("/") + 1).toLowerCase();
  for (let end = name.length; end > 0; end -= 1) {
    const found = text.maybe(`voice-acting#${name.slice(0, end)}`);
    if (found) return found;
  }
  return undefined;
}

/**
 * A line put into another language, or a voice message into the script it is
 * performed from; nothing when the model says nothing. A failed call throws, so
 * that line can be asked for again later.
 */
export async function reworkLine(
  complete: OpenClawPluginApi["runtime"]["llm"]["complete"],
  request: {
    readonly line: string;
    readonly model?: string;
    readonly systemPrompt: string;
  },
): Promise<string | undefined> {
  try {
    const result = await complete({
      ...(request.model ? { model: request.model } : {}),
      systemPrompt: request.systemPrompt,
      messages: [{ role: "user", content: request.line }],
      purpose: "Prepare a character's line to be spoken",
      maxTokens: 4_000,
      // Without this, OpenClaw may load every plugin again for one line.
      execution: {
        mode: "isolated-agent-runtime",
        timeoutMs: TRANSLATION_MS,
      },
    });
    return result.text.trim() || undefined;
  } catch (error) {
    // This mode throws on an empty reply. Its code covers failed calls too, so
    // only the message tells them apart.
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "LLM_COMPLETION_OUTPUT_REJECTED" &&
      error.message.includes("empty output")
    )
      return undefined;
    throw error;
  }
}

/**
 * Characters' voices, heard in the scenes whoever plays watches, through
 * OpenClaw's speech providers: a hosted one with the key from Providers, or
 * speech.cpp, reached as OpenAI's speech API at its address. Kazusa starts no
 * server, and every call hands OpenClaw its settings, so nothing is written to
 * `openclaw.json`. A line may be translated first (`voice-translation`), and a
 * voice message is acted (`voice-acting`). Spoken lines are kept under `.state`
 * by what made them.
 */
export function registerVoices(
  api: OpenClawPluginApi,
  deps: { readonly selection: ModelSelectionStore },
): {
  readonly follow: (lines: SpokenLines) => void;
  /**
   * Whether a character sends voice messages: they have a voice on the model in
   * force, and the world leaves it to everyone or names them.
   */
  readonly voiced: (id: string) => Promise<boolean>;
} {
  const route = createRouteRegistrar(api);
  const text = pluginSkillText(api);
  const log = (message: string) =>
    api.logger?.warn?.(message) ?? console.warn(message);

  const workspaceOf = (id: string): string | undefined => {
    const config = currentConfig(api);
    return id && listAgentIds(config).includes(id)
      ? api.runtime.agent.resolveAgentWorkspaceDir(config, id)
      : undefined;
  };
  const pathOf = (id: string, res: ServerResponse): string | undefined => {
    const workspace = workspaceOf(id);
    if (workspace === undefined)
      sendJson(res, 404, { error: `Character not found: ${id}` });
    return workspace;
  };

  /** Speech.cpp, once connected under Providers. */
  const server = async (): Promise<Server | undefined> => {
    const key = authProfileKeys.read(SPEECH_CPP);
    if (key === undefined) return undefined;
    const address =
      (await deps.selection.read()).addresses?.[SPEECH_CPP] ??
      PROVIDERS.find((entry) => entry.id === SPEECH_CPP)?.address;
    if (!address) return undefined;
    return {
      address: normalizeAddress(address),
      ...(key !== LOCAL_KEY ? { key } : {}),
    };
  };

  /** A provider's key wherever it is kept: Providers, `openclaw.json` or env. */
  const keyFor = async (provider: string): Promise<string | undefined> =>
    authProfileKeys.read(provider) ??
    (await api.runtime.modelAuth.resolveApiKeyForProvider({ provider }).then(
      (resolved) => resolved?.apiKey,
      () => undefined,
    ));

  const readings = keptFor<SpeechCppReading>(SERVER_READ_MS);
  const read = (at: Server, fresh = false) =>
    readings(at.address, () => readSpeechCpp(at.address, at.key), fresh);
  const liveModels = keptFor<ListedSpeechModel[]>(VOICE_LIST_MS);
  const voiceLists = keptFor<VoiceOption[]>(VOICE_LIST_MS);

  // OpenClaw loads its provider plugins anew on every lookup, on the main
  // thread. A visitor's page and every voiced line ask who can speak, so the
  // answer is kept: what a provider offers only changes with the plugins.
  const providers = new Map<
    string,
    { at: number; provider: ReturnType<typeof getSpeechProvider> }
  >();
  const speechProvider = (id: string, fresh = false) => {
    const known = providers.get(id);
    if (!fresh && known && Date.now() - known.at < VOICE_LIST_MS)
      return known.provider;
    const provider = getSpeechProvider(id, currentConfig(api));
    providers.set(id, { at: Date.now(), provider });
    return provider;
  };

  const hostedModels = async (
    fresh = false,
    providers: readonly string[] = HOSTED,
  ): Promise<VoiceModel[]> =>
    (
      await Promise.all(
        providers.map(async (id): Promise<VoiceModel[]> => {
          const provider = speechProvider(id, fresh);
          if (!provider) return [];
          const available = providerKeyConfigured(api, id);
          const key = await keyFor(id);
          // Their plugins list a fixed few; ElevenLabs and OpenRP say what they
          // have now, with names.
          const list =
            id === ELEVENLABS && key
              ? () => elevenLabsModels(key)
              : id === OPENRP
                ? openRpSpeechModels
                : undefined;
          const live = list
            ? await liveModels(id, list).catch(() => undefined)
            : undefined;
          const models: readonly ListedSpeechModel[] =
            live ??
            (provider.models?.length
              ? provider.models
              : [provider.defaultModel ?? "default"]
            ).map((model) => ({ id: model, name: model, languages: [] }));
          return models.map((model) => {
            const maker = model.id.split("/")[0];
            const library =
              id === ELEVENLABS
                ? LIBRARY_URL
                : id === OPENRP
                  ? libraryOf(model.id)
                  : undefined;
            return {
              model: model.id,
              option: {
                ref: `${id}/${model.id}`,
                provider: id,
                name: model.name,
                available,
                ...(available
                  ? {}
                  : { unavailableReason: "missing-auth" as const }),
                ...(model.languages.length
                  ? { languages: [...model.languages] }
                  : {}),
                presets: true,
                clone: model.clone ?? false,
                describe: false,
                ...(library ? { library } : {}),
                // OpenRP's models are other providers', each with its own voices.
                ...(id === OPENRP && maker ? { keptAs: `${id}/${maker}` } : {}),
              },
            };
          });
        }),
      )
    ).flat();

  /** Speech.cpp's catalog; `down` is its address when it doesn't answer. */
  const speechModels = async (
    fresh = false,
  ): Promise<{ models: VoiceModel[]; down?: string }> => {
    const at = await server();
    if (!at) return { models: [] };
    try {
      const { models, held } = await read(at, fresh);
      return {
        models: models.map((model) => {
          const own = held?.name === model.name ? held : undefined;
          const languages = own?.languages ?? model.languages;
          return {
            model: model.name,
            server: at,
            option: {
              ref: `${SPEECH_CPP}/${model.name}`,
              provider: SPEECH_CPP,
              name: model.name,
              available: true,
              ...(languages.length ? { languages: [...languages] } : {}),
              presets: (own?.voices.length ?? 0) > 0,
              clone: own?.clone ?? model.clone,
              describe: own?.options.includes("voice_caption") === true,
            },
          };
        }),
      };
    } catch {
      return { models: [], down: at.address };
    }
  };

  const allModels = async (fresh = false) => {
    const local = await speechModels(fresh);
    return {
      ...local,
      models: [...local.models, ...(await hostedModels(fresh))],
    };
  };

  const pickedRef = async (): Promise<string | undefined> => {
    const { voice } = await deps.selection.read();
    return voice && voice !== MODEL_OFF ? voice : undefined;
  };

  /** The model in force: picked and reachable, else nobody is heard. */
  const current = async (): Promise<VoiceModel | undefined> => {
    const picked = await pickedRef();
    if (!picked) return undefined;
    // Asked on characters' turns: only the picked model's provider is looked up.
    const provider = picked.split("/", 1)[0];
    const models =
      provider === SPEECH_CPP
        ? (await speechModels()).models
        : await hostedModels(
            false,
            HOSTED.filter((id) => id === provider),
          );
    return models.find(
      (model) => model.option.ref === picked && model.option.available,
    );
  };

  /**
   * What speech.cpp holds once it holds `model`: loaded on first use, which may
   * fetch it first, one load at a time. Recordings it had are gone after.
   */
  const loads = new Map<string, Promise<HeldModel>>();
  const hold = async (model: VoiceModel, fresh = false): Promise<HeldModel> => {
    const at = model.server;
    if (!at) throw new Error(`${model.option.name} isn't speech.cpp's.`);
    const { held } = await read(at, fresh);
    if (held?.name === model.model) return held;
    const known = loads.get(at.address);
    if (known) {
      const loaded = await known;
      if (loaded.name === model.model) return loaded;
    }
    const work = (async () => {
      await loadModel(at.address, model.model, at.key);
      forget(at.address);
      const after = (await read(at, true)).held;
      if (after?.name !== model.model)
        throw new Error(`speech.cpp didn't load ${model.model}.`);
      return after;
    })();
    loads.set(at.address, work);
    try {
      return await work;
    } finally {
      if (loads.get(at.address) === work) loads.delete(at.address);
    }
  };

  /**
   * OpenClaw's speech settings for one call, laid over the world's config and
   * never saved: speech.cpp is OpenAI's provider at another address. Each
   * provider reads `voice` and `model` or `voiceId` and `modelId`.
   */
  const settingsFor = (
    model: VoiceModel,
    { held, voice, asked = {}, recording }: Call = {},
  ): Record<string, unknown> => {
    const { option, server: at } = model;
    const provider = at ? "openai" : option.provider;
    const key = at ? undefined : authProfileKeys.read(provider);
    const taken = held ? takenOptions(held, asked) : {};
    const settings = at
      ? {
          baseUrl: `${at.address}/v1`,
          // OpenClaw sends a key regardless.
          apiKey: at.key ?? LOCAL_KEY,
          model: held?.id ?? model.model,
          responseFormat: "wav",
          // speech.cpp refuses an option its model doesn't take.
          ...(Object.keys(taken).length > 0 ? { extraBody: taken } : {}),
        }
      : {
          ...(key ? { apiKey: key } : {}),
          model: model.model,
          modelId: model.model,
          ...(recording
            ? {
                inputReferences: [
                  {
                    type: "input_audio",
                    input_audio: { data: recording.toString("base64") },
                  },
                ],
              }
            : {}),
        };
    return {
      ...currentConfig(api),
      tts: {
        provider,
        providers: {
          [provider]: {
            ...settings,
            ...(voice ? { voice, voiceId: voice } : {}),
          },
        },
      },
    };
  };

  const voicesOf = async (model: VoiceModel): Promise<VoiceOption[]> => {
    if (model.server) {
      const { held } = await read(model.server).catch(() => ({
        held: undefined,
      }));
      // Kazusa's recordings are held as voices too: those aren't its own.
      return held?.name === model.model
        ? held.voices.filter((voice) => !voice.id.startsWith(CLONE_PREFIX))
        : [];
    }
    const provider = model.option.provider;
    // By model: OpenRP's each have their own.
    const voices = await voiceLists(model.option.ref, async () =>
      (
        await api.runtime.tts.listVoices({ provider, cfg: settingsFor(model) })
      ).map((voice) => ({
        id: voice.id,
        name: voice.name ?? voice.id,
        ...(voice.locale ? { language: voice.locale } : {}),
        ...(voice.description ? { description: voice.description } : {}),
      })),
    ).catch(() => []);
    return voices.length > 0
      ? voices
      : (speechProvider(provider)?.voices ?? []).map((id) => ({
          id,
          name: id,
        }));
  };

  /** A line reworked by the translation model, else the world's. */
  const rework = async (line: string, systemPrompt: string) => {
    const { translation, model } = await deps.selection.read();
    return await reworkLine((call) => api.runtime.llm.complete(call), {
      line,
      model: translation ?? model,
      systemPrompt,
    });
  };

  const synthesize = async (
    model: VoiceModel,
    line: string,
    call: Omit<Call, "held">,
    fresh = false,
  ): Promise<Clip> => {
    const held = model.server ? await hold(model, fresh) : undefined;
    const cfg = settingsFor(model, { ...call, held });
    const result = await synthesizeSpeech({
      text: line,
      cfg,
      prefsPath: path.join(resolveStateDir(), "kazusa", "speech-prefs.json"),
      overrides: { provider: (cfg.tts as { provider: string }).provider },
      disableFallback: true,
      timeoutMs: SYNTHESIS_MS,
    });
    if (!result.success || !result.audioBuffer)
      throw new Error(
        result.attempts?.find((attempt) => attempt.error)?.error ??
          result.error ??
          "The voice model said nothing.",
      );
    // ElevenLabs' `outputFormat` is `mp3_44100_128`: the extension says less.
    const format = (
      result.fileExtension?.replace(/^\./, "") ??
      result.outputFormat?.split("_")[0] ??
      "wav"
    ).toLowerCase();
    return { audio: result.audioBuffer, format };
  };

  /** Recordings speech.cpp holds now, so each is given once per model held. */
  const given = new Set<string>();
  const forget = (address: string) => {
    for (const key of given)
      if (key.startsWith(`${address}\0`)) given.delete(key);
  };
  const giveRecording = async (
    model: VoiceModel,
    voice: CharacterVoice,
    profile: VoiceProfile,
    again = false,
  ): Promise<void> => {
    const at = model.server;
    if (!at || voice.source === "preset" || !profile.recording) return;
    const held = await hold(model, again);
    const key = `${at.address}\0${voice.id}`;
    if (!again && held.voices.some((one) => one.id === voice.id))
      given.add(key);
    if (given.has(key) && !again) return;
    await addVoice(
      at.address,
      voice.id,
      readFileSync(profile.recording.file),
      at.key,
    );
    given.add(key);
  };

  const speaking = new Map<string, Promise<Clip | undefined>>();
  /** Each kept clip's format by key: the folder is read once, not per line. */
  let clipFormats: Map<string, string> | undefined;
  const keptFormat = (key: string): string | undefined => {
    clipFormats ??= new Map(
      (existsSync(clipsDir()) ? readdirSync(clipsDir()) : []).map((name) => {
        const dot = name.indexOf(".");
        return [name.slice(0, dot), name.slice(dot + 1)];
      }),
    );
    return clipFormats.get(key);
  };
  const speak = async (
    id: string,
    workspace: string,
    line: string,
    {
      face,
      mood: asked,
      message = false,
    }: Omit<VoiceSpeakPayload, "id" | "text"> = {},
  ): Promise<Clip | undefined> => {
    const model = await current();
    if (!model) return undefined;
    const profile = readVoiceProfile(workspace);
    const voice = voiceOn(model, profile, id);
    if (!voice) return undefined;
    // The portrait's mood, never its name: `swimsuit-shy` is said `shy`.
    const mood = face
      ? readPortraits(workspace).portraits.get(face)?.mood
      : asked;
    const input = line.trim();
    const cue = speakingCue(
      profile.style,
      voice,
      mood,
      /gemini/i.test(model.option.ref),
    );
    const settings = await deps.selection.read();
    const language = spokenLanguage(settings, model.option);
    const into = settings.voiceLanguage;
    const directions = message
      ? actingDirections(text, model.option.ref)
      : undefined;
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          model.option.ref,
          voice.id,
          input,
          cue ?? "",
          into ?? "",
          ...(directions ? ["acted"] : []),
        ]),
      )
      .digest("hex");
    const kept = keptFormat(key);
    if (kept)
      return {
        audio: readFileSync(path.join(clipsDir(), `${key}.${kept}`)),
        format: kept,
      };
    const known = speaking.get(key);
    if (known) return await known;
    const work = (async () => {
      const opened = (words: string, how = cue) =>
        how ? `${how} ${words}` : words;
      const name = into && (LANGUAGES.of(into) ?? into);
      // A voice message is acted, and translated by the same call.
      const reworked = directions
        ? await rework(
            opened(input, speakingCue(undefined, voice, mood)),
            [
              text("voice-acting#prompt"),
              name
                ? text("voice-acting#into", { name })
                : text("voice-acting#as-written"),
              ...(voice.source === "preset" && profile.style
                ? [text("voice-acting#always", { style: profile.style })]
                : []),
              text("voice-acting#directing"),
              directions,
              text("voice-acting#answer"),
            ].join("\n\n"),
          ).catch((error: unknown) => {
            if (name) throw error;
            return undefined;
          })
        : name &&
          (await rework(
            input,
            text("voice-translation#prompt", { language: name }),
          ));
      if (message && name && !reworked)
        throw new Error("The translation model said nothing.");
      const said =
        directions && reworked ? reworked : opened(reworked || input);
      const extras = {
        seed: LINE_SEED,
        // Only a language the model says it speaks: it refuses others.
        ...(language && model.option.languages?.includes(language)
          ? { language }
          : {}),
      };
      await giveRecording(model, voice, profile);
      // A hosted model takes the recording with the line; speech.cpp holds it.
      const call =
        !model.server && voice.source !== "preset" && profile.recording
          ? { asked: extras, recording: readFileSync(profile.recording.file) }
          : { asked: extras, voice: voice.id };
      const clip = await synthesize(model, said, call).catch(
        async (error: unknown) => {
          // speech.cpp forgets recordings when it stops or loads another
          // model: look again, give it again, once.
          if (!model.server) throw error;
          await giveRecording(model, voice, profile, true);
          return await synthesize(model, said, call, true);
        },
      );
      // Heard unacted or untranslated for once: the next play asks again.
      if ((directions || name) && !reworked) return clip;
      writeWhole(path.join(clipsDir(), `${key}.${clip.format}`), clip.audio);
      clipFormats?.set(key, clip.format);
      return clip;
    })();
    speaking.set(key, work);
    try {
      return await work;
    } finally {
      speaking.delete(key);
    }
  };

  const voiceOf = async (
    id: string,
    workspace: string,
  ): Promise<VoiceResponse> => {
    const profile = readVoiceProfile(workspace);
    const model = await current();
    const voice = model ? voiceOn(model, profile, id) : undefined;
    const voices = model ? await voicesOf(model) : [];
    const name = voice
      ? (voice.name ?? voices.find((one) => one.id === voice.id)?.name)
      : undefined;
    return {
      ...(model ? { model: model.option } : {}),
      ...(voice ? { voice: { ...voice, ...(name ? { name } : {}) } } : {}),
      voices,
      ...(profile.recording
        ? {
            recording: {
              source: profile.recording.source,
              ...(profile.recording.description
                ? { description: profile.recording.description }
                : {}),
              ...(profile.recording.uploaded
                ? { file: profile.recording.uploaded }
                : {}),
              seconds:
                Math.round(
                  waveSeconds(readFileSync(profile.recording.file)) * 10,
                ) / 10,
              saved: profile.recording.saved.toISOString(),
            },
          }
        : {}),
      ...(profile.style ? { style: profile.style } : {}),
      picks: Object.entries(profile.voices).map(([kept, voice]) => ({
        kept,
        voice,
      })),
    };
  };

  /** A voice made from words, kept as their recording. */
  const makeVoice = async (
    model: VoiceModel,
    workspace: string,
    description: string,
    sample?: string,
  ): Promise<void> => {
    if (!model.server || !model.option.describe)
      throw new Error(
        `${model.option.name} can't make a voice from words. Give a recording, or pick one of its voices.`,
      );
    const clip = await synthesize(model, sample || DEFAULT_SAMPLE, {
      voice: "none",
      // Each try is a new voice; the one kept is its recording.
      asked: { voice_caption: description, seed: randomInt(2 ** 31) },
    });
    if (clip.format !== "wav")
      throw new Error("speech.cpp didn't answer with a WAVE recording.");
    saveRecording(workspace, clip.audio, {
      source: "description",
      description,
    });
  };

  /** Why the pick can't speak now; undefined when it can, or none is picked. */
  const problemOf = (
    picked: string,
    all: Awaited<ReturnType<typeof allModels>>,
  ): string | undefined => {
    const found = all.models.find((model) => model.option.ref === picked);
    if (found?.option.available) return undefined;
    const provider = picked.slice(0, picked.indexOf("/"));
    const entry = PROVIDERS.find((one) => one.id === provider);
    if (provider === SPEECH_CPP) {
      if (all.down)
        return `speech.cpp isn't answering at ${all.down.replace(/^https?:\/\//, "")}. Start it again and voices come back.`;
      if (authProfileKeys.read(SPEECH_CPP) === undefined)
        return "speech.cpp isn't connected. Connect it under Providers.";
    } else if (entry && !providerKeyConfigured(api, provider))
      return `Add a key for ${entry.label} under Providers to hear it.`;
    return `${picked} isn't offered any more. Pick another voice model.`;
  };

  const everyone = () => {
    const config = currentConfig(api);
    return listAgentIds(config).map((id) => ({
      id,
      profile: readVoiceProfile(
        api.runtime.agent.resolveAgentWorkspaceDir(config, id),
      ),
    }));
  };

  const models = async (fresh = false): Promise<VoiceModelsResponse> => {
    const all = await allModels(fresh);
    const picked = await pickedRef();
    const profiles = everyone();
    const voiced = Object.fromEntries(
      all.models.map((model) => [
        model.option.ref,
        profiles.filter(({ id, profile }) => voiceOn(model, profile, id))
          .length,
      ]),
    );
    const problem = picked ? problemOf(picked, all) : undefined;
    return {
      ...(picked && !problem ? { current: picked } : {}),
      ...(picked ? { picked } : {}),
      ...(problem ? { problem } : {}),
      options: all.models.map((model) => model.option),
      voiced,
      withVoice: profiles.filter(
        ({ profile }) =>
          profile.recording || Object.keys(profile.voices).length > 0,
      ).length,
    };
  };

  const needModel = async (): Promise<VoiceModel> => {
    const model = await current();
    if (!model)
      throw new Error(
        "No voice model can be heard right now. Settings → Voice says why.",
      );
    return model;
  };

  const settingsOf = async (): Promise<VoiceSettings> => {
    const selection = await deps.selection.read();
    return {
      when: selection.voiceWhen ?? "players",
      ...(selection.voiceLanguage ? { language: selection.voiceLanguage } : {}),
      ...(selection.translation
        ? { translationModel: selection.translation }
        : {}),
    };
  };

  route("models/voice", "GET", async (_req, res) => {
    sendJson(res, 200, await models(true));
  });

  route("models/voice/select", "POST", async (req, res) => {
    const { ref } = VoiceModelSelectPayloadSchema.parse(
      await readJsonBody(req),
    );
    if (ref !== MODEL_OFF) {
      const model = (await allModels()).models.find(
        (one) => one.option.ref === ref,
      );
      if (!model) {
        sendJson(res, 404, { error: `${ref} isn't offered here.` });
        return;
      }
      if (!model.option.available) {
        sendJson(res, 409, {
          error: `${model.option.name} through ${model.option.provider} needs its key first.`,
        });
        return;
      }
      // Loaded now, not on the first line.
      if (model.server)
        void hold(model).catch((error: unknown) =>
          log(`speech.cpp couldn't load ${model.model}: ${String(error)}`),
        );
    }
    await deps.selection.update({ voice: ref });
    sendJson(res, 200, await models());
  });

  route("voice/settings", "GET", async (_req, res) => {
    sendJson(res, 200, await settingsOf());
  });

  route("voice/settings/save", "POST", async (req, res) => {
    const patch = VoiceSettingsPayloadSchema.parse(await readJsonBody(req));
    await deps.selection.update({
      // `players` is the default, so it is kept as unset.
      ...(patch.when !== undefined
        ? { voiceWhen: patch.when === "players" ? undefined : patch.when }
        : {}),
      ...(patch.language !== undefined
        ? { voiceLanguage: patch.language || undefined }
        : {}),
      ...(patch.translationModel !== undefined
        ? { translation: patch.translationModel || undefined }
        : {}),
    });
    sendJson(res, 200, await settingsOf());
  });

  route("voice", "GET", async (req, res) => {
    const id = queryId(req.url);
    const workspace = pathOf(id, res);
    if (workspace === undefined) return;
    sendJson(res, 200, await voiceOf(id, workspace));
  });

  /**
   * Gives a character `pasted`: one of the model's voices by id, or, where the
   * model has a library, a library voice by its id or a link to it.
   */
  const pickFor = async (workspace: string, pasted: string): Promise<void> => {
    const model = await needModel();
    const voices = await voicesOf(model);
    const own = voices.find((one) => one.id === pasted.trim());
    const key = await keyFor(model.option.provider);
    const id = own ? undefined : voiceIdIn(pasted);
    // ElevenLabs says if an id is wrong; OpenRP only names those it knows,
    // and the provider says if one is wrong when it speaks.
    const asked = model.option.provider === ELEVENLABS;
    const found =
      own ??
      (!id
        ? undefined
        : asked && key
          ? await elevenLabsVoice(key, id)
          : model.option.provider === OPENRP
            ? await openRpVoice(model.model, id).catch(() => undefined)
            : undefined);
    if (!found && (model.option.library ? asked || !id : voices.length > 0))
      throw new Error(
        model.option.library
          ? `No ${model.option.name} voice has the id in "${pasted.trim()}". Copy a voice's id from the Voice Library.`
          : `${model.option.name} has no voice ${pasted.trim()}.`,
      );
    pickVoice(workspace, keptAs(model), {
      id: found?.id ?? id ?? pasted.trim(),
      ...(found ? { name: found.name } : {}),
      source: "preset",
    });
  };

  route("voice/pick", "POST", async (req, res) => {
    const { id, voice } = VoicePickPayloadSchema.parse(await readJsonBody(req));
    const workspace = pathOf(id, res);
    if (workspace === undefined) return;
    await pickFor(workspace, voice);
    sendJson(res, 200, await voiceOf(id, workspace));
  });

  route("voice/record", "POST", async (req, res) => {
    const id = queryId(req.url);
    const workspace = pathOf(id, res);
    if (workspace === undefined) return;
    const bytes = await readBytes(req, VOICE_MAX_BYTES).catch(() => {
      throw new Error("That recording is longer than a minute.");
    });
    if (!isWave(bytes)) {
      sendJson(res, 415, { error: "That isn't a WAVE recording." });
      return;
    }
    const file = new URL(req.url ?? "/", "http://localhost").searchParams.get(
      "file",
    );
    saveRecording(workspace, bytes, {
      source: "recording",
      ...(file ? { file: file.slice(0, 200) } : {}),
    });
    sendJson(res, 200, await voiceOf(id, workspace));
  });

  route("voice/describe", "POST", async (req, res) => {
    const { id, description, sample } = VoiceDescribePayloadSchema.parse(
      await readJsonBody(req),
    );
    const workspace = pathOf(id, res);
    if (workspace === undefined) return;
    await makeVoice(await needModel(), workspace, description, sample);
    sendJson(res, 200, await voiceOf(id, workspace));
  });

  route("voice/style", "POST", async (req, res) => {
    const { id, style } = VoiceStylePayloadSchema.parse(
      await readJsonBody(req),
    );
    const workspace = pathOf(id, res);
    if (workspace === undefined) return;
    saveVoiceStyle(workspace, style);
    sendJson(res, 200, await voiceOf(id, workspace));
  });

  route("voice/delete", "POST", async (req, res) => {
    const { id, remove } = VoiceRemovePayloadSchema.parse(
      await readJsonBody(req),
    );
    const workspace = pathOf(id, res);
    if (workspace === undefined) return;
    if (remove === RECORDING) deleteRecording(workspace);
    else forgetVoice(workspace, remove);
    sendJson(res, 200, await voiceOf(id, workspace));
  });

  /** Whether `role` may hear lines, and has new ones heard unasked. */
  const hearing = async (role: Role) => {
    const when = (await deps.selection.read()).voiceWhen ?? "players";
    const plays = hasPermission(role, "play");
    const may = plays || when === "anyone" || when === "always";
    return { may, auto: may && when !== "asked" };
  };

  route("voice/cast", "GET", async (_req, res, viewer) => {
    const { may, auto } = await hearing(viewer.role);
    if (!may) {
      sendJson(res, 200, { ids: [], auto: false } satisfies VoiceCastResponse);
      return;
    }
    const model = await current();
    const ids = model
      ? everyone()
          .filter(({ id, profile }) => voiceOn(model, profile, id))
          .map(({ id }) => id)
      : [];
    sendJson(res, 200, { ids, auto } satisfies VoiceCastResponse);
  });

  route("voice/speak", "POST", async (req, res, viewer) => {
    if (!(await hearing(viewer.role)).may) {
      sendJson(res, 403, { error: "Only players hear voices here." });
      return;
    }
    const { id, text, ...how } = VoiceSpeakPayloadSchema.parse(
      await readJsonBody(req),
    );
    const workspace = pathOf(id, res);
    if (workspace === undefined) return;
    const clip = await speak(id, workspace, text, how);
    if (!clip) {
      res.writeHead(204).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": CONTENT_TYPES[clip.format] ?? "application/octet-stream",
      "Content-Length": clip.audio.length,
      "Cache-Control": "private, max-age=86400",
    });
    res.end(clip.audio);
  });

  const textResult = (value: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 1) }],
    details: value,
  });

  api.registerTool({
    name: "character_voice",
    label: "Character Voice",
    description:
      "How a character sounds when their lines are heard in scenes, on the voice model in force (Settings → Voice). A voice is a provider's voice (by id, good on all its models; on OpenRP, on all of one maker's), their recording (on models that clone) or one made from words (which becomes their recording). `show`: the model, what it speaks and can do, their voice on it, and the first of its `voices`. `search`: on ElevenLabs' own models, its Voice Library's most used voices matching `query` (English words of a voice's name or description, such as 'cute anime girl' or 'calm deep'), in the language lines are spoken in. `pick`: a voice by `voice` id, one of the model's `voices`, one `search` found, or an id from its `library` site. `describe`: a new voice from `description`, only where the model can (`describe: true`), replacing their recording; write it in the model's language, about the voice itself (age, pitch, texture). `style`: how they speak, a few English words ('cheerful, energetic') that open every line as a cue with the face's mood, which the voice follows without saying, only with a provider's voice: a recording already sounds like them and is given the mood alone; empty clears it. `remove`: their voice on the model in force only: the one picked there, else, on a model that clones, their recording (which every model that clones uses). Recordings are given by the user on the Voice tab.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["show", "search", "describe", "pick", "style", "remove"],
        },
        character: { type: "string" },
        description: { type: "string" },
        voice: { type: "string" },
        style: { type: "string" },
        query: { type: "string" },
      },
      required: ["action", "character"],
      additionalProperties: false,
    },
    async execute(_id: string, input: unknown) {
      const params = TOOL_PARAMS.parse(input);
      const workspace = workspaceOf(params.character);
      if (workspace === undefined)
        throw new Error(`No character ${params.character}.`);
      if (params.action === "describe") {
        if (!params.description?.trim())
          throw new Error("`describe` needs a `description`.");
        await makeVoice(
          await needModel(),
          workspace,
          params.description.trim(),
        );
      } else if (params.action === "pick") {
        if (!params.voice) throw new Error("`pick` needs a `voice` id.");
        await pickFor(workspace, params.voice);
      } else if (params.action === "search") {
        const model = await needModel();
        const key = await keyFor(model.option.provider);
        if (model.option.provider !== ELEVENLABS || !key)
          throw new Error(
            `${model.option.name} has no library to search: pick from \`voices\` in \`show\`.`,
          );
        const language = spokenLanguage(
          await deps.selection.read(),
          model.option,
        );
        return textResult({
          voices: await searchElevenLabs(key, params.query ?? "", language),
          note: "The most used library voices that match, in the language lines are spoken in. Give one to the character with `pick` and its `id`.",
        });
      } else if (params.action === "style") {
        saveVoiceStyle(workspace, params.style ?? "");
      } else if (params.action === "remove") {
        const model = await needModel();
        removeVoice(workspace, keptAs(model), model.option.clone);
      }
      const shown = await voiceOf(params.character, workspace);
      return textResult({
        ...shown,
        voices: shown.voices.slice(0, 80),
        ...(shown.voices.length > 80
          ? { moreVoices: shown.voices.length - 80 }
          : {}),
      });
    },
  });

  // Asked on every character's turn, so not looked up at the providers each time.
  const { messages } = VOICES_CONFIG.parse(api.pluginConfig?.voices ?? {});
  const inForce = keptFor<VoiceModel | undefined>(IN_FORCE_MS);

  return {
    async voiced(id) {
      const workspace = workspaceOf(id);
      const model = await inForce("", current).catch(() => undefined);
      return (
        workspace !== undefined &&
        model !== undefined &&
        (messages?.includes(id) ?? true) &&
        voiceOn(model, readVoiceProfile(workspace), id) !== undefined
      );
    },
    /**
     * With `always`, every line said face to face is made into its voice as it
     * is said, one at a time, so whoever looks later hears it at once.
     */
    follow(lines) {
      const stop = followLines(
        lines,
        async () => (await deps.selection.read()).voiceWhen === "always",
        async (line) => {
          const workspace = workspaceOf(line.sender);
          if (workspace !== undefined)
            await speak(line.sender, workspace, line.text, {
              face: line.face,
            });
        },
        (error) => log(`Couldn't make a line's voice: ${String(error)}`),
      );
      api.lifecycle.onDispose?.(stop);
    },
  };
}
