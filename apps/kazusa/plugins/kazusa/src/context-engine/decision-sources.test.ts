import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { readSessionTranscriptCatalogPage } from "openclaw/plugin-sdk/session-transcript-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDecisionContextAssembler } from "./decision-sources.ts";

vi.mock("openclaw/plugin-sdk/session-transcript-runtime", () => ({
  readSessionTranscriptCatalogPage: vi.fn(),
}));
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
  vi.clearAllMocks();
});
async function fixture(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kazusa-decision-"));
  directories.push(dir);
  return dir;
}
async function put(root: string, name: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
  await fs.writeFile(path.join(root, name), text);
}

describe("Decision context sources", () => {
  it("uses the SDK workspace and follows empty catalog pages for incoming and pending channels", async () => {
    const workspace = await fixture();
    const wiki = await fixture();
    // Their World Wiki page: the opening is who they are, the sections more.
    await put(
      wiki,
      "entities/characters/alice.md",
      "Alice the student\n\n## Inside\n\nProtect my friends",
    );
    await put(workspace, "MEMORY.md", "Promised to help Bob");
    const resolveWorkspace = vi.fn(() => workspace);
    const now = Date.parse("2026-10-24T12:00:00Z");
    vi.mocked(readSessionTranscriptCatalogPage).mockImplementation(
      async ({ cursor }) =>
        cursor
          ? {
              items: [
                {
                  type: "agentMessage",
                  text: "Earlier conversation",
                  timestamp: new Date(now).toISOString(),
                },
              ],
            }
          : { items: [], nextCursor: "next" },
    );
    const api = {
      id: "kazusa",
      rootDir: fileURLToPath(new URL("../..", import.meta.url)),
      config: {},
      pluginConfig: { memory: { wikiDir: wiki } },
      runtime: {
        agent: {
          resolveAgentWorkspaceDir: resolveWorkspace,
          session: { resolveStorePath: () => "/store" },
        },
      },
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });
    const assembler = createDecisionContextAssembler(api, {
      clock: { time: () => now },
    });
    const incoming = {
      id: "1",
      sender: "bob",
      sessionKey: "agent:alice:chat:direct:bob",
      timestamp: now,
      text: "Hello",
    };
    const result = await assembler("alice", {
      brainStatus: "busy_thinking",
      incomingBundle: [incoming],
      pendingQueue: [
        { ...incoming, id: "2", sessionKey: "agent:alice:chat:group:club" },
      ],
    });
    expect(resolveWorkspace).toHaveBeenCalledWith(api.config, "alice");
    expect(result).toMatchObject({
      state: {
        character: {
          identity: "Alice the student",
          soul: "## Inside\n\nProtect my friends",
          memory: "Promised to help Bob",
        },
      },
      questions: {
        attention_allocation: expect.objectContaining({ type: "choice" }),
      },
    });
    expect(readSessionTranscriptCatalogPage).toHaveBeenCalledTimes(6);
    expect(JSON.stringify(result)).toContain("chat:group:club");
  });

  it("scores texts by Kazusa's own rubric for someone whose own has no such part", async () => {
    const workspace = await fixture();
    const skill = path.join(workspace, "skills", "perception");
    await fs.mkdir(skill, { recursive: true });
    const question = "{ criteria: { WAKE: Now., IGNORE: No. } }";
    await fs.writeFile(
      path.join(skill, "SKILL.md"),
      `---
rubric:
  instructions: Judge.
  questions:
    wake_decision: ${question}
    attention_allocation: ${question}
    response_latency:
      criteria:
        - { minutes: 0, description: Now. }
        - { minutes: 5, description: Soon. }
---
`,
    );
    const now = Date.parse("2026-10-24T12:00:00Z");
    vi.mocked(readSessionTranscriptCatalogPage).mockResolvedValue({
      items: [],
    });
    const config = {};
    const assembler = createDecisionContextAssembler(
      {
        id: "kazusa",
        rootDir: fileURLToPath(new URL("../..", import.meta.url)),
        config,
        pluginConfig: { memory: { wikiDir: await fixture() } },
        logger: { warn: vi.fn() },
        runtime: {
          config: { current: () => config },
          agent: {
            resolveAgentWorkspaceDir: () => workspace,
            session: { resolveStorePath: () => "/store" },
          },
        },
      } as unknown as OpenClawPluginApi,
      { clock: { time: () => now }, phone: async () => [] },
    );
    const { questions, reply } = await assembler("alice", {
      brainStatus: "idle",
      incomingBundle: [
        {
          id: "1",
          sender: "bob",
          sessionKey: "agent:alice:chat:direct:bob",
          timestamp: now,
          text: "Hello",
        },
      ],
      pendingQueue: [],
    });
    expect(Object.keys(questions)).toEqual(["need", "pull", "free", "spark"]);
    expect(reply).toBeDefined();
  });

  it("recollects from what came in oldest first, so a chat's newest words are searched", async () => {
    const workspace = await fixture();
    const wiki = await fixture();
    const now = Date.parse("2026-10-24T12:00:00Z");
    vi.mocked(readSessionTranscriptCatalogPage).mockResolvedValue({
      items: [],
    });
    const api = {
      id: "kazusa",
      rootDir: fileURLToPath(new URL("../..", import.meta.url)),
      config: {},
      pluginConfig: { memory: { wikiDir: wiki } },
      runtime: {
        agent: {
          resolveAgentWorkspaceDir: () => workspace,
          session: { resolveStorePath: () => "/store" },
        },
      },
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });
    const recollections = vi.fn((): readonly string[] => ["Bob, a friend"]);
    const assembler = createDecisionContextAssembler(api, {
      clock: { time: () => now },
      recollections,
    });
    const line = (id: string, text: string) => ({
      id,
      sender: "bob",
      sessionKey: "agent:alice:chat:direct:bob",
      timestamp: now,
      text,
    });
    const idle = await assembler("alice", {
      brainStatus: "idle",
      incomingBundle: [line("2", "newer")],
      pendingQueue: [line("1", "older")],
    });
    expect(recollections).toHaveBeenCalledWith(
      expect.objectContaining({
        stimulus: "older\nnewer",
        seeds: ["bob", "bob"],
      }),
      expect.anything(),
    );
    expect(JSON.stringify(idle.state)).toContain("Bob, a friend");
    // Mid-turn, nothing is recalled.
    recollections.mockClear();
    const busy = await assembler("alice", {
      brainStatus: "busy_thinking",
      incomingBundle: [line("3", "newest")],
      pendingQueue: [],
    });
    expect(recollections).not.toHaveBeenCalled();
    expect(busy.state).toMatchObject({ personalWiki: [] });
    expect(JSON.stringify(busy.state)).not.toContain("Bob, a friend");
    // The floor recalls: who they defer to depends on who is talking.
    const floor = await assembler("alice", {
      brainStatus: "busy_thinking",
      incomingBundle: [],
      pendingQueue: [],
      currentSpeech: { said: [], unsaid: ["Wait, listen"] },
      speech: {
        sessionKey: "agent:alice:chat:huddle:k3x9p2m0qa",
        medium: "speaking",
        floor: { speaking: ["carol"], turn: "dave", waiting: 0 },
      },
    });
    expect(recollections).toHaveBeenCalledWith(
      expect.objectContaining({
        stimulus: "Wait, listen",
        seeds: ["carol", "dave"],
      }),
      expect.anything(),
    );
    expect(JSON.stringify(floor.state)).toContain("Bob, a friend");
  });
});
