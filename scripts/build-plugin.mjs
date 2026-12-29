#!/usr/bin/env node
/**
 * Bundles the Kazusa plugin into `apps/kazusa/plugins/kazusa/dist/index.js`.
 * OpenClaw loads a plugin's built entry when it has one (`src/index.ts` →
 * `dist/index.js`) and its TypeScript otherwise: from source it copies the
 * plugin and transforms every file on each start, 7.9 s of a 181-character
 * world's start-up against 1.8 s for one bundled file.
 *
 * `node scripts/build-plugin.mjs [root] [--refresh]`: root is a Kazusa checkout
 * or an installer's staging folder, the current one by default. `--refresh`
 * builds only over a bundle already there (`refreshBundle`), as every launcher
 * does first. esbuild comes with OpenClaw, so every install has it.
 */
import { existsSync, realpathSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PLUGIN = "apps/kazusa/plugins/kazusa";

/**
 * Builds the bundle under `root`, into `outdir` (the plugin's `dist`). The
 * plugin finds its files (`shared/`, skills) from `import.meta.url`: each
 * file's is rewritten to where that file sits, relative to the bundle, so the
 * paths hold wherever the app is installed.
 */
export async function buildPlugin(
  root = process.cwd(),
  outdir = path.join(root, PLUGIN, "dist"),
) {
  // As esbuild names files: links resolved (a linked checkout, macOS `/tmp`).
  const plugin = realpathSync(path.join(root, PLUGIN));
  const rewritten = [];
  const require = createRequire(path.join(root, "package.json"));
  const { build } = await import(
    pathToFileURL(require.resolve("esbuild")).href
  );
  const outfile = path.join(outdir, "index.js");
  // The bundle's folder as esbuild sees the plugin's, for relative paths.
  const realOutdir = path.join(
    plugin,
    path.relative(path.join(root, PLUGIN), outdir),
  );
  const ownUrl = {
    name: "kazusa-own-url",
    setup(context) {
      context.onLoad({ filter: /\.ts$/ }, async ({ path: file }) => {
        const source = await readFile(file, "utf8");
        if (!source.includes("import.meta.url")) return undefined;
        // Another package's own place (a workspace link) would need the same.
        if (path.relative(plugin, file).startsWith(".."))
          throw new Error(
            `${file} finds files from import.meta.url, outside the plugin.`,
          );
        rewritten.push(path.relative(plugin, file).split(path.sep).join("/"));
        const relative = path
          .relative(realOutdir, file)
          .split(path.sep)
          .join("/");
        return {
          contents: source.replaceAll(
            "import.meta.url",
            `new URL(${JSON.stringify(relative)}, import.meta.url).href`,
          ),
          loader: "ts",
        };
      });
    },
  };
  const started = performance.now();
  const result = await build({
    absWorkingDir: root,
    entryPoints: [path.join(plugin, "src/index.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    // OpenClaw is the host: its SDK must be the instance it runs. `sharp` loads
    // a library built for the machine it is on.
    external: ["openclaw", "openclaw/*", "sharp"],
    plugins: [ownUrl],
    // CommonJS dependencies bundled into ESM still call `require`.
    banner: {
      js: 'import { createRequire as __kazusaRequire } from "node:module"; const require = __kazusaRequire(import.meta.url);',
    },
    legalComments: "none",
    logLevel: "warning",
    metafile: true,
  });
  const bytes = Object.values(result.metafile.outputs)[0]?.bytes ?? 0;
  return {
    outfile,
    rewritten,
    bytes,
    inputs: Object.keys(result.metafile.inputs).length,
    ms: Math.round(performance.now() - started),
  };
}

/**
 * In a checkout the bundle is current or gone, since OpenClaw runs it over the
 * source: one already there is built again, and one that can't be is removed,
 * so the source runs. Throws when it can be neither, and then nothing may start
 * the Gateway. Returns what will run.
 */
export async function refreshBundle(root) {
  const dist = path.join(root, PLUGIN, "dist");
  if (!existsSync(path.join(dist, "index.js"))) return "source";
  try {
    await buildPlugin(root);
    return "bundle";
  } catch (error) {
    rmSync(dist, { recursive: true, force: true });
    console.warn(
      `Couldn't bundle the Kazusa plugin, so its source runs: ${error.message}`,
    );
    return "source";
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const root = path.resolve(
    args.find((arg) => !arg.startsWith("--")) ?? process.cwd(),
  );
  if (args.includes("--refresh")) await refreshBundle(root);
  else {
    const built = await buildPlugin(root);
    console.log(
      `Kazusa plugin: ${path.relative(root, built.outfile)}, ${(built.bytes / 1048576).toFixed(1)} MB from ${built.inputs} files in ${built.ms} ms`,
    );
  }
}
