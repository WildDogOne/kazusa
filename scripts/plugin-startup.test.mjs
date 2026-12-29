import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  allowNewBundledPlugins,
  allowKazusaModelCalls,
  allowNewCharacterTools,
  CHARACTER_DENIED_TOOLS,
  denyImpliedTools,
  IMPLIED_TOOLS,
  loadNewPlugins,
  MEDIA_GENERATION_TOOLS,
  raiseDecisionLimits,
  skipUnusedStartupWork,
  startProviderPlugins,
} from "./plugin-startup.mjs";

const policy = { allowPromptInjection: true };

function repo(world) {
  const root = mkdtempSync(path.join(tmpdir(), "kazusa-plugin-startup-"));
  const app = path.join(root, "apps/kazusa");
  mkdirSync(path.join(app, "worlds"), { recursive: true });
  writeFileSync(
    path.join(app, "base.json"),
    JSON.stringify({
      config: {
        plugins: {
          entries: {
            kazusa: {
              enabled: true,
              hooks: { allowConversationAccess: true },
              config: {
                contextEngine: {
                  decisionMaxTokens: 24000,
                  decisionIdentityMaxTokens: 1000,
                  decisionSoulMaxTokens: 4000,
                },
                perception: { decisionTimeoutMs: 30000 },
              },
            },
            zai: { enabled: true, hooks: policy },
            venice: { enabled: true, hooks: policy },
            groq: { enabled: true, hooks: policy },
          },
        },
        tools: {
          alsoAllow: ["start_task", "delay_task", "change_state", "talk"],
        },
      },
    }),
  );
  if (world) {
    mkdirSync(path.join(app, "world"));
    writeFileSync(path.join(app, "world/openclaw.json"), JSON.stringify(world));
  }
  const read = () =>
    JSON.parse(readFileSync(path.join(app, "world/openclaw.json"), "utf8"));
  return { root, read };
}

describe("startProviderPlugins", () => {
  it("adds the policy where a world has none, keeping everything else", () => {
    const { root, read } = repo({
      plugins: {
        allow: ["kazusa", "zai", "venice"],
        entries: {
          kazusa: { enabled: true, config: { user: { id: "sensei" } } },
          zai: { enabled: true },
        },
      },
      gateway: { port: 18789 },
    });
    expect(startProviderPlugins(root)).toEqual([
      "2 model provider plugins now start with the Gateway, so characters share one Kazusa.",
    ]);
    expect(read()).toEqual({
      plugins: {
        allow: ["kazusa", "zai", "venice"],
        entries: {
          // Only base.json's provider policy is copied, never other hooks.
          kazusa: { enabled: true, config: { user: { id: "sensei" } } },
          zai: { enabled: true, hooks: policy },
          venice: { hooks: policy },
        },
      },
      gateway: { port: 18789 },
    });
  });

  it("leaves a policy the user chose, and does nothing a second time", () => {
    const world = {
      plugins: {
        entries: {
          zai: { hooks: { allowPromptInjection: false } },
          venice: { hooks: policy },
          groq: { hooks: { allowConversationAccess: true } },
        },
      },
    };
    const { root, read } = repo(world);
    expect(startProviderPlugins(root)).toHaveLength(1);
    expect(read().plugins.entries).toEqual({
      zai: { hooks: { allowPromptInjection: false } },
      venice: { hooks: policy },
      groq: { hooks: { allowConversationAccess: true, ...policy } },
    });
    expect(startProviderPlugins(root)).toEqual([]);
  });

  it("does nothing before a world exists", () => {
    const { root } = repo(undefined);
    expect(startProviderPlugins(root)).toEqual([]);
  });
});

describe("loadNewPlugins", () => {
  const OPENRP = "../../../node_modules/@openrp-ai/openclaw-provider";
  const MISSING = "../../../node_modules/@openclaw/not-installed-provider";
  /** Base lists Kazusa, OpenRP's package (installed) and one not installed. */
  const withLoadPaths = (root) => {
    const file = path.join(root, "apps/kazusa/base.json");
    const base = JSON.parse(readFileSync(file, "utf8"));
    base.config.plugins.load = {
      paths: ["../plugins/kazusa", OPENRP, MISSING],
    };
    writeFileSync(file, JSON.stringify(base));
    const plugin = path.join(root, "node_modules/@openrp-ai/openclaw-provider");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(
      path.join(plugin, "openclaw.plugin.json"),
      JSON.stringify({ id: "openrp" }),
    );
    return root;
  };

  it("loads and allows, by its manifest id, a plugin added after the world was made", () => {
    const { root, read } = repo({
      plugins: {
        allow: ["kazusa", "zai"],
        load: { paths: ["../plugins/kazusa"] },
      },
    });
    expect(loadNewPlugins(withLoadPaths(root))).toEqual([
      "This world now loads new plugins: openrp.",
    ]);
    // One not installed yet waits for the next start.
    expect(read().plugins).toEqual({
      allow: ["kazusa", "zai", "openrp"],
      load: { paths: ["../plugins/kazusa", OPENRP] },
    });
    expect(loadNewPlugins(root)).toEqual([]);
  });

  it("leaves a world without an allowlist allowing everything", () => {
    const { root, read } = repo({
      plugins: { load: { paths: ["../plugins/kazusa"] } },
    });
    loadNewPlugins(withLoadPaths(root));
    expect(read().plugins).toEqual({
      load: { paths: ["../plugins/kazusa", OPENRP] },
    });
  });
});

describe("allowNewBundledPlugins", () => {
  /** Base allows Kazusa, zai and LM Studio; OpenClaw ships zai and LM Studio. */
  const withBundled = (root) => {
    const file = path.join(root, "apps/kazusa/base.json");
    const base = JSON.parse(readFileSync(file, "utf8"));
    base.config.plugins.allow = ["kazusa", "zai", "lmstudio", "openrp"];
    writeFileSync(file, JSON.stringify(base));
    for (const id of ["zai", "lmstudio"]) {
      const dir = path.join(root, "node_modules/openclaw/dist/extensions", id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "openclaw.plugin.json"), "{}");
    }
    return root;
  };

  it("allows a plugin OpenClaw ships that base.json allows since, once", () => {
    const { root, read } = repo({ plugins: { allow: ["kazusa", "zai"] } });
    expect(allowNewBundledPlugins(withBundled(root))).toEqual([
      "This world now allows new plugins: lmstudio.",
    ]);
    // One loaded by path is `loadNewPlugins`' to add.
    expect(read().plugins.allow).toEqual(["kazusa", "zai", "lmstudio"]);
    expect(allowNewBundledPlugins(root)).toEqual([]);
  });

  it("leaves a world without an allowlist allowing everything", () => {
    const { root, read } = repo({ plugins: {} });
    expect(allowNewBundledPlugins(withBundled(root))).toEqual([]);
    expect(read().plugins).toEqual({});
  });
});

describe("denyImpliedTools", () => {
  const arona = {
    $include: "./.state/kazusa/system-agent.json",
    workspace: "./workspaces/arona",
  };

  it("denies the implied tools to each plain character, once", () => {
    const { root, read } = repo({
      tools: {
        profile: "minimal",
        fs: { workspaceOnly: true },
        exec: { applyPatch: { enabled: false } },
      },
      agents: {
        defaults: { systemAgent: { agentId: "arona" } },
        entries: {
          arona,
          hina: { workspace: "./workspaces/hina" },
          ui: { workspace: "./workspaces/ui", identity: { name: "Ui" } },
          // Tools of her own are the world's decision.
          yuuka: {
            workspace: "./workspaces/yuuka",
            tools: { alsoAllow: ["read"] },
          },
        },
      },
    });
    expect(denyImpliedTools(root)).toEqual([
      "2 characters now deny tools they never use: shell, files, media generation and image viewing.",
    ]);
    const world = read();
    const deny = { deny: CHARACTER_DENIED_TOOLS };
    expect(world.agents.entries).toEqual({
      arona,
      hina: { workspace: "./workspaces/hina", tools: deny },
      ui: {
        workspace: "./workspaces/ui",
        identity: { name: "Ui" },
        tools: deny,
      },
      yuuka: {
        workspace: "./workspaces/yuuka",
        tools: { alsoAllow: ["read"] },
      },
    });
    // The sections stay: workspaceOnly would still bound a file tool.
    expect(world.tools.fs).toEqual({ workspaceOnly: true });
    expect(denyImpliedTools(root)).toEqual([]);
  });

  it("covers a character added since the last start", () => {
    const { root, read } = repo({
      agents: { entries: { hina: { workspace: "./workspaces/hina" } } },
    });
    denyImpliedTools(root);
    const file = path.join(root, "apps/kazusa/world/openclaw.json");
    const world = read();
    world.agents.entries.iroha = { workspace: "./workspaces/iroha" };
    writeFileSync(file, JSON.stringify(world));
    expect(denyImpliedTools(root)).toHaveLength(1);
    expect(read().agents.entries.iroha.tools.deny).toEqual(
      CHARACTER_DENIED_TOOLS,
    );
  });

  it("brings a deny this script wrote before up to date, and nothing else", () => {
    const { root, read } = repo({
      agents: {
        entries: {
          hina: { tools: { deny: [...IMPLIED_TOOLS] } },
          // Written once the media tools joined, before view_image did.
          iroha: {
            tools: { deny: [...IMPLIED_TOOLS, ...MEDIA_GENERATION_TOOLS] },
          },
          // A narrower deny of the world's own making stays as it is.
          ui: { tools: { deny: ["exec"], alsoAllow: ["read"] } },
          mari: { tools: { deny: ["exec"] } },
          // So does a deny holding more than the earlier one.
          koyuki: { tools: { deny: [...IMPLIED_TOOLS, "image_generate"] } },
        },
      },
    });
    expect(denyImpliedTools(root)).toEqual([
      "2 characters now deny tools they never use: shell, files, media generation and image viewing.",
    ]);
    expect(read().agents.entries.hina.tools.deny).toEqual(
      CHARACTER_DENIED_TOOLS,
    );
    expect(read().agents.entries.iroha.tools.deny).toEqual(
      CHARACTER_DENIED_TOOLS,
    );
    expect(CHARACTER_DENIED_TOOLS).toContain("view_image");
    expect(read().agents.entries.ui.tools).toEqual({
      deny: ["exec"],
      alsoAllow: ["read"],
    });
    expect(read().agents.entries.mari.tools).toEqual({ deny: ["exec"] });
    expect(read().agents.entries.koyuki.tools).toEqual({
      deny: [...IMPLIED_TOOLS, "image_generate"],
    });
    expect(denyImpliedTools(root)).toEqual([]);
  });

  it("does nothing before a world exists", () => {
    expect(denyImpliedTools(repo().root)).toEqual([]);
  });
});

describe("skipUnusedStartupWork", () => {
  it("turns all three off in a world that has no setting, once", () => {
    const { root, read } = repo({ meta: { lastTouchedVersion: "2026.10.5" } });
    expect(skipUnusedStartupWork(root)).toHaveLength(1);
    expect(read()).toEqual({
      meta: {
        lastTouchedVersion: "2026.10.5",
        migrations: { webhookListeners: true },
      },
      models: { catalogRefresh: { enabled: false } },
      worktreeAcceleration: false,
    });
    expect(skipUnusedStartupWork(root)).toEqual([]);
  });

  it("keeps the model list in a world that chose it, and its providers", () => {
    const models = { catalogRefresh: { enabled: true }, providers: { a: {} } };
    const { root, read } = repo({ models });
    skipUnusedStartupWork(root);
    expect(read().models).toEqual(models);
  });

  it("keeps webhook pins a world recorded", () => {
    const pins = { telegram: [["a", "b"]] };
    const { root, read } = repo({
      meta: { migrations: { webhookListeners: pins } },
    });
    skipUnusedStartupWork(root);
    expect(read().meta.migrations.webhookListeners).toEqual(pins);
    expect(read().worktreeAcceleration).toBe(false);
  });

  it("does nothing before a world exists", () => {
    expect(skipUnusedStartupWork(repo().root)).toEqual([]);
  });
});

describe("allowNewCharacterTools", () => {
  it("adds a tool a later Kazusa brought, in its place, once", () => {
    const { root, read } = repo({
      tools: { profile: "minimal", alsoAllow: ["start_task", "delay_task"] },
    });
    expect(allowNewCharacterTools(root)).toEqual([
      "Characters can now use new tools: change_state, talk.",
    ]);
    expect(read().tools).toEqual({
      profile: "minimal",
      alsoAllow: ["start_task", "delay_task", "change_state", "talk"],
    });
    expect(allowNewCharacterTools(root)).toEqual([]);
  });

  it("keeps a world's own tools and leaves out one it denies", () => {
    const { root, read } = repo({
      tools: {
        deny: ["talk"],
        alsoAllow: ["delay_task", "my_tool", "start_task"],
      },
    });
    allowNewCharacterTools(root);
    expect(read().tools.alsoAllow).toEqual([
      "delay_task",
      "change_state",
      "my_tool",
      "start_task",
    ]);
  });

  it("leaves a world without the list alone, and does nothing before one exists", () => {
    const { root, read } = repo({ tools: { profile: "full" } });
    expect(allowNewCharacterTools(root)).toEqual([]);
    expect(read().tools).toEqual({ profile: "full" });
    expect(allowNewCharacterTools(repo().root)).toEqual([]);
  });
});

describe("raiseDecisionLimits", () => {
  const world = (contextEngine) => ({
    plugins: { entries: { kazusa: { config: { contextEngine } } } },
  });
  const engine = (read) => read().plugins.entries.kazusa.config.contextEngine;

  it("raises the old numbers to base.json's, once", () => {
    const { root, read } = repo(
      world({
        decisionMaxTokens: 8000,
        decisionIdentityMaxTokens: 600,
        decisionSoulMaxTokens: 1000,
        decisionMemoryMaxTokens: 1000,
      }),
    );
    expect(raiseDecisionLimits(root)).toHaveLength(1);
    expect(engine(read)).toEqual({
      decisionMaxTokens: 24000,
      decisionIdentityMaxTokens: 1000,
      decisionSoulMaxTokens: 4000,
      decisionMemoryMaxTokens: 1000,
    });
    expect(raiseDecisionLimits(root)).toEqual([]);
  });

  it("keeps a number the world's owner chose", () => {
    const { root, read } = repo(
      world({ decisionMaxTokens: 12000, decisionSoulMaxTokens: 1000 }),
    );
    raiseDecisionLimits(root);
    expect(engine(read)).toEqual({
      decisionMaxTokens: 12000,
      decisionSoulMaxTokens: 4000,
    });
  });

  it("gives decisions the new wait, unless the owner chose one", () => {
    const waiting = (decisionTimeoutMs) =>
      repo({
        plugins: {
          entries: {
            kazusa: { config: { perception: { decisionTimeoutMs } } },
          },
        },
      });
    const wait = (read) =>
      read().plugins.entries.kazusa.config.perception.decisionTimeoutMs;
    const old = waiting(10_000);
    expect(raiseDecisionLimits(old.root)).toHaveLength(1);
    expect(wait(old.read)).toBe(30_000);
    const chosen = waiting(5_000);
    expect(raiseDecisionLimits(chosen.root)).toEqual([]);
    expect(wait(chosen.read)).toBe(5_000);
  });

  it("does nothing before a world exists", () => {
    expect(raiseDecisionLimits(repo().root)).toEqual([]);
  });
});

describe("allowKazusaModelCalls", () => {
  it("lets Kazusa name the model of its own calls, once", () => {
    const { root, read } = repo({
      plugins: { entries: { kazusa: { enabled: true } } },
    });
    expect(allowKazusaModelCalls(root)).toHaveLength(1);
    expect(read().plugins.entries.kazusa.llm).toEqual({
      allowModelOverride: true,
    });
    expect(allowKazusaModelCalls(root)).toEqual([]);
  });

  it("keeps what the world's owner chose", () => {
    const { root, read } = repo({
      plugins: {
        entries: { kazusa: { llm: { allowModelOverride: false } } },
      },
    });
    expect(allowKazusaModelCalls(root)).toEqual([]);
    expect(read().plugins.entries.kazusa.llm.allowModelOverride).toBe(false);
  });

  it("does nothing before a world exists", () => {
    expect(allowKazusaModelCalls(repo().root)).toEqual([]);
  });
});
