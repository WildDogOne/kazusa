import { mkdtempSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { Socket, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cloneName,
  deleteRecording,
  removeVoice,
  waveSeconds,
  isWave,
  pickVoice,
  readVoiceProfile,
  saveRecording,
  saveVoiceStyle,
  speakingCue,
  voiceFor,
} from "./profiles.ts";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { authProfileKeys } from "../providers/keys.ts";
import {
  actingDirections,
  followLines,
  registerVoices,
  reworkLine,
} from "./register.ts";
import { bundledSkillText } from "../skill-text.ts";
import { synthesizeSpeech } from "openclaw/plugin-sdk/tts-runtime";
import {
  elevenLabsModels,
  elevenLabsVoice,
  searchElevenLabs,
  voiceIdIn,
} from "./elevenlabs.ts";
import {
  addVoice,
  loadModel,
  normalizeAddress,
  readSpeechCpp,
  takenOptions,
} from "./speech-cpp.ts";
import { libraryOf, openRpSpeechModels, openRpVoice } from "./openrp.ts";

vi.mock("openclaw/plugin-sdk/speech", async (original) => ({
  ...(await original<typeof import("openclaw/plugin-sdk/speech")>()),
  getSpeechProvider: () => undefined,
}));
vi.mock("openclaw/plugin-sdk/tts-runtime", () => ({
  synthesizeSpeech: vi.fn(async () => ({
    success: true,
    audioBuffer: Buffer.from("audio"),
    fileExtension: ".wav",
  })),
}));

const temp = () => mkdtempSync(path.join(os.tmpdir(), "kazusa-voice-"));

function wav(samples = 480): Buffer {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.write("WAVE", 8);
  return Buffer.concat([head, Buffer.alloc(samples * 2)]);
}

describe("voice profiles", () => {
  it("is heard on every model of a provider whose voice is picked, else in their recording where the model clones", () => {
    const workspace = temp();
    const empty = readVoiceProfile(workspace);
    expect(voiceFor(empty, "openai", false, "akane")).toBeUndefined();

    pickVoice(workspace, "openai", { id: "coral", source: "preset" });
    saveRecording(workspace, wav(), { source: "recording" });
    const profile = readVoiceProfile(workspace);
    expect(voiceFor(profile, "openai", false, "akane")).toEqual({
      id: "coral",
      source: "preset",
    });
    expect(voiceFor(profile, "google", false, "akane")).toBeUndefined();
    expect(voiceFor(profile, "speechcpp", true, "akane")).toEqual({
      id: cloneName("akane", profile.recording!.version),
      source: "recording",
    });
  });

  it("keeps picked voices and how they speak when the recording changes", () => {
    const workspace = temp();
    pickVoice(workspace, "openai", { id: "coral", source: "preset" });
    saveVoiceStyle(workspace, " brightly ");
    saveRecording(workspace, wav(), {
      source: "description",
      description: "a calm voice",
    });
    const profile = readVoiceProfile(workspace);
    expect(Object.keys(profile.voices)).toEqual(["openai"]);
    expect(profile.style).toBe("brightly");
    expect(profile.recording).toMatchObject({
      source: "description",
      description: "a calm voice",
    });
  });

  it("removes only the voice on the model in force", () => {
    const workspace = temp();
    saveRecording(workspace, wav(), { source: "recording" });
    pickVoice(workspace, "openai", { id: "coral", source: "preset" });
    pickVoice(workspace, "elevenlabs", {
      id: "moe",
      source: "preset",
    });

    removeVoice(workspace, "elevenlabs", false);
    let profile = readVoiceProfile(workspace);
    expect(Object.keys(profile.voices)).toEqual(["openai"]);
    expect(profile.recording).toBeDefined();

    // On a model that clones, their voice there is the recording.
    removeVoice(workspace, "speechcpp", true);
    profile = readVoiceProfile(workspace);
    expect(profile.recording).toBeUndefined();
    expect(Object.keys(profile.voices)).toEqual(["openai"]);
  });
});

describe("what is said", () => {
  it("opens a line with how they speak and the face's mood, as a cue", () => {
    const preset = { source: "preset" } as const;
    expect(speakingCue(" cheerful ", preset, "soft-smile")).toBe(
      "[cheerful, soft smile]",
    );
    expect(speakingCue(undefined, preset, "shy")).toBe("[shy]");
    expect(speakingCue("calm", preset, "shy", true)).toBe("<calm, shy>");
    expect(speakingCue("[loud]", preset, undefined)).toBe("[loud]");
    expect(speakingCue("", preset, undefined)).toBe(undefined);
  });

  it("gives a recording the mood alone: it already sounds like them", () => {
    for (const source of ["recording", "description"] as const) {
      expect(speakingCue("calm, low, flat", { source }, "annoyed")).toBe(
        "[annoyed]",
      );
      expect(speakingCue("calm, low, flat", { source }, undefined)).toBe(
        undefined,
      );
    }
  });

  it("takes only WAVE files", () => {
    expect(isWave(wav())).toBe(true);
    expect(isWave(Buffer.from("OggS".padEnd(60, "x")))).toBe(false);
  });
});

describe("speech.cpp", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  /** A server answering by path; requests it got are kept. */
  async function fake(
    routes: Record<string, (body: string) => unknown>,
  ): Promise<{ url: string; got: { path: string; body: string }[] }> {
    const got: { path: string; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString("latin1")));
      req.on("end", () => {
        const path = req.url ?? "";
        got.push({ path, body });
        const answer = routes[`${req.method} ${path}`];
        if (!answer) {
          res.writeHead(404).end("{}");
          return;
        }
        const value = answer(body);
        if (typeof value === "string") {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.end(value);
          return;
        }
        const { status = 200, ...json } = value as { status?: number };
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(json));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    return { url: `http://127.0.0.1:${port}`, got };
  }

  const IRODORI = {
    name: "Irodori-TTS-v5-Small-MF",
    languages: ["ja"],
    voice_recordings: true,
    voices: [{ name: "none" }, { name: "girl" }],
    options: [{ name: "voice" }, { name: "instructions" }],
  };

  it("reads an address with or without its /v1", () => {
    expect(normalizeAddress("127.0.0.1:8090")).toBe("http://127.0.0.1:8090");
    expect(normalizeAddress("http://localhost:8088/v1/")).toBe(
      "http://localhost:8088",
    );
  });

  it("offers the models of its catalog it has fetched, and the one it holds", async () => {
    const { url } = await fake({
      "GET /speech/models": () => ({
        catalog: {
          models: [
            {
              name: "irodori-tts-v5-mf",
              task: "synthesis",
              languages: ["ja"],
              voice_files: true,
              type: "q8_0",
              files: [{ type: "q8_0", size: 1_100, fetched: true }],
            },
            {
              name: "qwen3-tts-0.6b",
              task: "synthesis",
              languages: ["en", "ja"],
              voice_files: false,
              type: "q8_0",
              files: [
                { type: "q8_0", size: 1_200, fetched: false },
                { type: "q4_k", size: 700, fetched: false },
              ],
            },
            { name: "qwen3-asr", task: "recognition", files: [] },
          ],
        },
        synthesis: { held: { name: "irodori-tts-v5-mf", model: IRODORI } },
      }),
    });
    expect(await readSpeechCpp(url)).toEqual({
      models: [{ name: "irodori-tts-v5-mf", languages: ["ja"], clone: true }],
      held: {
        name: "irodori-tts-v5-mf",
        id: "Irodori-TTS-v5-Small-MF",
        languages: ["ja"],
        voices: [{ id: "girl", name: "girl" }],
        clone: true,
        options: ["voice", "instructions"],
      },
    });
  });

  it("leaves voice messages to everyone with a voice, or to those the world names", async () => {
    const { url } = await fake({
      "GET /v1/models": () => ({
        data: [{ id: IRODORI.name, speech: { ...IRODORI, task: "synthesis" } }],
      }),
    });
    vi.spyOn(authProfileKeys, "read").mockReturnValue("key");
    const workspaces: Record<string, string> = {
      akane: temp(),
      hina: temp(),
      silent: temp(),
    };
    for (const id of ["akane", "hina"])
      saveRecording(workspaces[id], wav(), { source: "recording" });
    const senders = async (pluginConfig: object) => {
      const voices = registerVoices(
        {
          pluginConfig,
          registerHttpRoute: vi.fn(),
          registerTool: vi.fn(),
          lifecycle: {},
          logger: {},
          runtime: {
            config: {
              current: () => ({
                agents: { list: Object.keys(workspaces).map((id) => ({ id })) },
              }),
            },
            agent: {
              resolveAgentWorkspaceDir: (_: unknown, id: string) =>
                workspaces[id],
            },
          },
        } as unknown as OpenClawPluginApi,
        {
          selection: {
            read: async () => ({
              voice: `speechcpp/${IRODORI.name}`,
              addresses: { speechcpp: url },
            }),
          } as never,
        },
      );
      const heard = [];
      for (const id of Object.keys(workspaces)) {
        if (await voices.voiced(id)) heard.push(id);
      }
      return heard;
    };
    expect(await senders({})).toEqual(["akane", "hina"]);
    expect(await senders({ voices: { messages: ["hina", "silent"] } })).toEqual(
      ["hina"],
    );
    vi.restoreAllMocks();
  });

  it("offers only what it holds when it keeps its catalog to itself", async () => {
    const { url } = await fake({
      "GET /v1/models": () => ({
        data: [
          { id: "qwen3-asr", speech: { task: "recognition" } },
          {
            id: "Irodori-TTS-v5-Small-MF",
            speech: { ...IRODORI, task: "synthesis" },
          },
        ],
      }),
    });
    const reading = await readSpeechCpp(url);
    expect(reading.models).toEqual([
      { name: "Irodori-TTS-v5-Small-MF", languages: ["ja"], clone: true },
    ]);
    expect(reading.held?.id).toBe("Irodori-TTS-v5-Small-MF");
  });

  it("loads a model, waiting for it, and gives it a recording", async () => {
    const { url, got } = await fake({
      "POST /speech/load": () =>
        'data: {"type":"fetch","done":1,"total":2}\n\ndata: {"type":"load"}\n\ndata: {"type":"loaded","task":"synthesis"}\n\n',
      "POST /speech/voices": () => ({ held: {} }),
    });
    await loadModel(url, "qwen3-tts-0.6b", "secret");
    expect(got[0]).toEqual({
      path: "/speech/load",
      body: JSON.stringify({ model: "qwen3-tts-0.6b" }),
    });
    await addVoice(url, "kazusa-akane-1", wav());
    const upload = got.find((one) => one.path === "/speech/voices");
    expect(upload?.body).toContain('name="name"');
    expect(upload?.body).toContain("kazusa-akane-1");
    expect(upload?.body).toContain('name="file"');
  });

  it("takes a recording it already holds as given, and refuses others", async () => {
    let answer: object = {
      status: 400,
      error: { message: "kazusa-akane-1 is already a voice of Irodori" },
    };
    const { url } = await fake({ "POST /speech/voices": () => answer });
    await addVoice(url, "kazusa-akane-1", wav());
    answer = { status: 400, error: { message: "not a WAVE file" } };
    await expect(addVoice(url, "kazusa-akane-2", wav())).rejects.toThrow(
      /not a WAVE file/,
    );
  });

  it("says why a model didn't load", async () => {
    const { url } = await fake({
      "POST /speech/load": () =>
        'data: {"type":"error","error":{"message":"no space"}}\n\n',
    });
    await expect(loadModel(url, "drama-3")).rejects.toThrow(/no space/);
  });

  it("sends a model only the options it says it takes", () => {
    const model = { options: ["seed", "instructions"] };
    expect(
      takenOptions(model, {
        instructions: "(shy)",
        seed: 1,
        voice_caption: "x",
      }),
    ).toEqual({ instructions: "(shy)", seed: 1 });
    expect(takenOptions(model, { instructions: undefined, seed: 1 })).toEqual({
      seed: 1,
    });
  });

  it("fails when nothing answers", async () => {
    await expect(readSpeechCpp("http://127.0.0.1:9")).rejects.toThrow();
  });
});

describe("ElevenLabs", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** ElevenLabs answering by path, the key kept. */
  function stub(routes: Record<string, unknown>): string[] {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const { pathname, search } = new URL(url);
      asked.push(pathname + search);
      const body = routes[pathname];
      return body === undefined
        ? new Response("{}", { status: 400 })
        : Response.json(body);
    });
    return asked;
  }

  it("reads a voice id from the id itself or a link to it", () => {
    expect(voiceIdIn(" B8gJV1IhpuegLxdpXFOE ")).toBe("B8gJV1IhpuegLxdpXFOE");
    expect(
      voiceIdIn(
        "https://elevenlabs.io/app/voice-library?voiceId=B8gJV1IhpuegLxdpXFOE",
      ),
    ).toBe("B8gJV1IhpuegLxdpXFOE");
    expect(
      voiceIdIn("https://fish.audio/m/46745543e52548238593a3962be77e3a/"),
    ).toBe("46745543e52548238593a3962be77e3a");
    expect(voiceIdIn("46745543e52548238593a3962be77e3a")).toBe(
      "46745543e52548238593a3962be77e3a",
    );
    expect(voiceIdIn("Kuon")).toBeUndefined();
  });

  it("lists the models that speak, with their languages", async () => {
    stub({
      "/v1/models": [
        {
          model_id: "eleven_v4",
          name: "Eleven v4",
          can_do_text_to_speech: true,
          languages: [{ language_id: "ja" }, { language_id: "en" }],
        },
        { model_id: "eleven_english_sts_v2", can_do_text_to_speech: false },
      ],
    });
    expect(await elevenLabsModels("key")).toEqual([
      { id: "eleven_v4", name: "Eleven v4", languages: ["ja", "en"] },
    ]);
  });

  it("finds a library voice not yet used here by searching for its id", async () => {
    const asked = stub({
      "/v1/shared-voices": {
        voices: [
          { voice_id: "other00000000000000x", name: "Other" },
          {
            voice_id: "UaXiTEXS9QWSPpiBdiUW",
            name: "Kenji",
            language: "ja",
            gender: "male",
            age: "young",
            descriptive: "calm",
            use_case: "narrative_story",
          },
        ],
      },
    });
    expect(await elevenLabsVoice("key", "UaXiTEXS9QWSPpiBdiUW")).toEqual({
      id: "UaXiTEXS9QWSPpiBdiUW",
      name: "Kenji",
      language: "ja",
      description: "calm. narrative story",
      gender: "male",
      age: "young",
    });
    expect(asked[0]).toBe("/v1/voices/UaXiTEXS9QWSPpiBdiUW");
  });

  it("searches one page of the library in the spoken language", async () => {
    const asked = stub({ "/v1/shared-voices": { voices: [] } });
    await searchElevenLabs("key", "cute anime", "ja-JP");
    const params = new URL(`https://x${asked[0]}`).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      page_size: "15",
      sort: "cloned_by_count",
      search: "cute anime",
      language: "ja",
    });
  });
});

describe("OpenRP", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists the models that put out audio, by name; those taking audio clone", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        data: [
          {
            id: "zai/glm-5.3-flash",
            name: "GLM",
            context_length: 1_000_000,
            architecture: {
              input_modalities: ["text", "image"],
              output_modalities: ["text"],
            },
          },
          {
            id: "elevenlabs/eleven_v4",
            name: "Eleven v4",
            architecture: {
              input_modalities: ["text"],
              output_modalities: ["audio"],
            },
          },
          {
            id: "fish-audio/drama-3",
            name: "Fish Audio Drama 3",
            architecture: {
              input_modalities: ["text", "audio"],
              output_modalities: ["audio"],
            },
          },
        ],
      }),
    );
    expect(await openRpSpeechModels()).toEqual([
      {
        id: "elevenlabs/eleven_v4",
        name: "Eleven v4",
        languages: [],
        clone: false,
      },
      {
        id: "fish-audio/drama-3",
        name: "Fish Audio Drama 3",
        languages: [],
        clone: true,
      },
    ]);
  });

  it("names a pasted voice OpenRP knows, and leaves others unnamed", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      return url.includes("WQz3clzUdMqvBf0jswZQ")
        ? Response.json({ id: "WQz3clzUdMqvBf0jswZQ", name: "Shizuka" })
        : Response.json(
            { error: { code: "voice_not_found" } },
            { status: 404 },
          );
    });
    expect(
      await openRpVoice("elevenlabs/eleven_v4", "WQz3clzUdMqvBf0jswZQ"),
    ).toEqual({ id: "WQz3clzUdMqvBf0jswZQ", name: "Shizuka" });
    expect(asked[0]).toBe(
      "https://openrp.ai/api/v1/audio/voices/WQz3clzUdMqvBf0jswZQ?model=elevenlabs%2Feleven_v4",
    );
    expect(
      await openRpVoice(
        "fish-audio/drama-3",
        "46745543e52548238593a3962be77e3a",
      ),
    ).toBeUndefined();
  });

  it("knows where each maker's voices are found", () => {
    expect(libraryOf("elevenlabs/eleven_v4")).toBe(
      "https://elevenlabs.io/app/voice-library",
    );
    expect(libraryOf("fish-audio/drama-3")).toBe(
      "https://fish.audio/discovery/",
    );
    expect(libraryOf("openai/gpt-4o-mini-tts")).toBeUndefined();
  });
});

describe("recordings", () => {
  it("says how long a WAVE recording plays", () => {
    const head = Buffer.alloc(44);
    head.write("RIFF", 0);
    head.write("WAVE", 8);
    head.write("fmt ", 12);
    head.writeUInt32LE(16, 16);
    head.writeUInt32LE(48_000 * 2, 28);
    head.write("data", 36);
    head.writeUInt32LE(48_000 * 2 * 3, 40);
    expect(
      waveSeconds(Buffer.concat([head, Buffer.alloc(48_000 * 2 * 3)])),
    ).toBe(3);
    expect(waveSeconds(Buffer.alloc(10))).toBe(0);
  });

  it("deletes the recording and keeps every pick", () => {
    const workspace = temp();
    saveRecording(workspace, wav(), {
      source: "recording",
      file: "kazusa.mp3",
    });
    pickVoice(workspace, "elevenlabs", { id: "moe", source: "preset" });
    expect(readVoiceProfile(workspace).recording).toMatchObject({
      uploaded: "kazusa.mp3",
    });
    deleteRecording(workspace);
    const profile = readVoiceProfile(workspace);
    expect(profile.recording).toBeUndefined();
    expect(Object.keys(profile.voices)).toEqual(["elevenlabs"]);
  });
});

describe("reworking a line before it is spoken", () => {
  const request = { line: "Hello", model: "a/b", systemPrompt: "Translate" };
  const rejected = (message: string) =>
    Object.assign(new Error(message), {
      code: "LLM_COMPLETION_OUTPUT_REJECTED",
    });

  it("asks for a call that loads no plugins, with a minute to answer", async () => {
    const complete = vi.fn(async () => ({ text: " こんにちは " }));
    expect(await reworkLine(complete as never, request)).toBe("こんにちは");
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "a/b",
        messages: [{ role: "user", content: "Hello" }],
        execution: { mode: "isolated-agent-runtime", timeoutMs: 60_000 },
      }),
    );
  });

  it("gives nothing when the model says nothing, and fails when the call does", async () => {
    const failing = (message: string) => async () => {
      throw rejected(message);
    };
    expect(
      await reworkLine(
        failing("Isolated completion returned empty output.") as never,
        request,
      ),
    ).toBeUndefined();
    await expect(
      reworkLine(
        failing("Isolated completion failed with stop reason error.") as never,
        request,
      ),
    ).rejects.toThrow("stop reason error");
  });
});

describe("acting a voice message", () => {
  const text = bundledSkillText();

  it("directs each model in what it understands, by its name", () => {
    const irodori = actingDirections(text, "speechcpp/irodori-tts-v5-mf");
    expect(irodori).toContain("[soft breathy giggle]");
    expect(actingDirections(text, "speechcpp/Irodori-TTS-v5-Small-MF")).toBe(
      irodori,
    );
    const eleven = actingDirections(text, "elevenlabs/eleven_v3");
    expect(eleven).toContain("CAPITALS");
    expect(actingDirections(text, "openrp/elevenlabs/eleven_v4_turbo")).toBe(
      eleven,
    );
    expect(actingDirections(text, "openrp/fish-audio/drama-3")).toBeDefined();
    // These say directions aloud.
    expect(
      actingDirections(text, "elevenlabs/eleven_multilingual_v2"),
    ).toBeUndefined();
    expect(actingDirections(text, "openai/gpt-4o-mini-tts")).toBeUndefined();
  });

  /** What the voice model was given for one request, and what was asked. */
  const spoken = async (
    selection: object,
    payload: object,
    complete = vi.fn(async (_: { systemPrompt: string }) => ({
      text: "[amused, breathless]着いた![breathy laugh]",
    })),
    plays = 1,
    style?: string,
    model = "irodori-tts-v5-mf",
  ) => {
    vi.stubEnv("OPENCLAW_STATE_DIR", temp());
    vi.spyOn(authProfileKeys, "read").mockReturnValue("key");
    vi.stubGlobal("fetch", async (url: string | URL) =>
      String(url).endsWith("/v1/models")
        ? Response.json({
            data: [
              {
                id: model,
                speech: {
                  name: model,
                  task: "synthesis",
                  languages: ["ja"],
                  voice_recordings: true,
                  voices: [],
                  options: [{ name: "voice" }],
                },
              },
            ],
          })
        : Response.json(
            {},
            { status: String(url).endsWith("/speech/voices") ? 200 : 404 },
          ),
    );
    const workspace = temp();
    saveRecording(workspace, wav(), { source: "recording" });
    if (style) {
      pickVoice(workspace, "speechcpp", { id: "girl", source: "preset" });
      saveVoiceStyle(workspace, style);
    }
    const routes = new Map<
      string,
      (req: IncomingMessage, res: ServerResponse) => Promise<unknown>
    >();
    registerVoices(
      {
        pluginConfig: {},
        config: { gateway: { auth: { token: "t" } } },
        registerHttpRoute: (route: { path: string; handler: never }) =>
          routes.set(route.path, route.handler),
        registerTool: vi.fn(),
        lifecycle: {},
        logger: {},
        runtime: {
          llm: { complete },
          config: {
            current: () => ({
              agents: { list: [{ id: "akane" }] },
            }),
          },
          agent: { resolveAgentWorkspaceDir: () => workspace },
        },
      } as unknown as OpenClawPluginApi,
      {
        selection: {
          read: async () => ({
            voice: `speechcpp/${model}`,
            addresses: { speechcpp: "http://127.0.0.1:1" },
            ...selection,
          }),
        } as never,
      },
    );
    vi.mocked(synthesizeSpeech).mockClear();
    const res = {
      headersSent: false,
      writeHead: vi.fn((_status: number) => res),
      setHeader: vi.fn(),
      end: vi.fn(),
    };
    for (let play = 0; play < plays; play += 1)
      await routes.get("/kazusa/voice/speak")!(
        Object.assign(
          Readable.from([
            Buffer.from(JSON.stringify({ id: "akane", ...payload })),
          ]),
          {
            method: "POST",
            headers: { authorization: "Bearer t" },
            socket: new Socket(),
          },
        ) as never,
        res as never,
      );
    return {
      said: vi.mocked(synthesizeSpeech).mock.calls.map(([call]) => call.text),
      asked: complete.mock.calls.map(([call]) => call),
      statuses: res.writeHead.mock.calls.map(([status]) => status),
    };
  };
  const message = { text: "I made it!", mood: "out of breath", message: true };
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is translated and directed by one call, from how it sounded", async () => {
    const { said, asked } = await spoken({ voiceLanguage: "ja" }, message);
    expect(said).toEqual(["[amused, breathless]着いた![breathy laugh]"]);
    expect(asked).toEqual([
      expect.objectContaining({
        messages: [{ role: "user", content: "[out of breath] I made it!" }],
      }),
    ]);
    expect(asked[0].systemPrompt).toContain("Put it into Japanese first");
    expect(asked[0].systemPrompt).toContain("[soft breathy giggle]");
    expect(asked[0].systemPrompt).not.toMatch(/\{\w+\}/);
  });

  it("is heard unacted when it can't be directed, only until it can", async () => {
    const complete = vi
      .fn(async (_: { systemPrompt: string }) => ({ text: "[amused]Made it!" }))
      .mockRejectedValueOnce(new Error("Out of credit"))
      .mockResolvedValueOnce({ text: "" });
    const { said } = await spoken({}, message, complete, 4);
    // The fourth play is the third's clip.
    expect(said).toEqual([
      "[out of breath] I made it!",
      "[out of breath] I made it!",
      "[amused]Made it!",
    ]);
  });

  it.each([
    ["irodori-tts-v5-mf", "[amused]着いた!", "[amused]着いた!"],
    ["untagged-tts", "着いた!", "[out of breath] 着いた!"],
  ])("isn't heard untranslated by %s", async (model, text, heard) => {
    const complete = vi
      .fn(async (_: { systemPrompt: string }) => ({ text }))
      .mockRejectedValueOnce(new Error("Out of credit"))
      .mockResolvedValueOnce({ text: "" });
    const { said, statuses } = await spoken(
      { voiceLanguage: "ja" },
      message,
      complete,
      3,
      undefined,
      model,
    );
    expect(statuses).toEqual([400, 400, 200]);
    expect(said).toEqual([heard]);
  });

  it("keeps how a provider's voice speaks in every direction", async () => {
    const { asked } = await spoken({}, message, undefined, 1, "drawling");
    expect(asked[0].systemPrompt).toContain("speak like this: drawling.");
    expect(asked[0]).toMatchObject({
      messages: [{ content: "[out of breath] I made it!" }],
    });
  });

  it("says a line in a scene untranslated only until it can be translated", async () => {
    const complete = vi
      .fn(async (_: { systemPrompt: string }) => ({ text: "着いた!" }))
      .mockResolvedValueOnce({ text: "" });
    const { said } = await spoken(
      { voiceLanguage: "ja" },
      { text: "I made it!", mood: "shy" },
      complete,
      3,
    );
    // The third play is the second's clip.
    expect(said).toEqual(["[shy] I made it!", "[shy] 着いた!"]);
  });

  it("leaves lines said face to face with their one cue", async () => {
    const { said, asked } = await spoken(
      {},
      { text: "I made it!", mood: "shy" },
    );
    expect(said).toEqual(["[shy] I made it!"]);
    expect(asked).toEqual([]);
  });
});

describe("making every line's voice", () => {
  it("makes characters' lines said face to face, in order, while asked to", async () => {
    let listener: ((event: never) => void) | undefined;
    const kinds: Record<string, "huddle" | "direct"> = {
      h: "huddle",
      d: "direct",
    };
    let always = true;
    const made: string[] = [];
    followLines(
      {
        onAnyEvent: (next) => {
          listener = next;
          return () => {};
        },
        kindOf: async (chatId) => kinds[chatId],
      },
      async () => always,
      async (line) => {
        made.push(`${line.sender}:${line.text}:${line.face ?? ""}`);
      },
      () => {},
    );
    const say = (chatId: string, params: object, byPlayer = false) =>
      listener?.({
        type: "message",
        delivery: {
          sender: "akane",
          chatId,
          params: { text: "Hello", ...params },
          ...(byPlayer ? { byPlayer: true } : {}),
        },
      } as never);
    say("h", { face: { name: "happy" } });
    say("h", { type: "action", text: "waves" });
    say("d", {});
    say("h", {}, true);
    say("h", { type: "speech", text: "Bye" });
    await vi.waitFor(() =>
      expect(made).toEqual(["akane:Hello:happy", "akane:Bye:"]),
    );
    always = false;
    say("h", { text: "Unheard" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(made).toHaveLength(2);
  });
});
