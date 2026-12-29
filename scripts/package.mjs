#!/usr/bin/env node
/**
 * Builds an unsigned installer into `dist/` on a Mac: `node scripts/package.mjs
 * <win-x64|darwin-arm64> [version]`. Windows needs `brew install makensis`.
 * `.github/workflows/release.yml` runs this for tags. Beside the installer goes
 * a `.tar.gz` of the same files, which Settings → Updates downloads
 * (`scripts/update.mjs`).
 *
 * Only git-tracked files are staged, so a local world, its keys and `.env`
 * can't end up in a package. The repo's layout is kept because the world's
 * config and the plugin find each other by relative path.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN } from "./build-plugin.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const NODE_VERSION = process.version;

const TARGETS = {
  "win-x64": {
    os: "win32",
    cpu: "x64",
    archive: `node-${NODE_VERSION}-win-x64.zip`,
    nodeBinary: "node.exe",
    git: {
      asset: "windows-x64",
      sha256:
        "f1e17876337d7be143e5d51976da36643d65528125cfbc14d57f171de0fd5f14",
    },
    natives: [
      "@next/swc-win32-x64-msvc",
      "@openclaw/fs-safe-win32-x64-msvc",
      "@lydell/node-pty-win32-x64",
      "@koromix/koffi-win32-x64",
      "sqlite-vec-windows-x64",
    ],
  },
  "darwin-arm64": {
    os: "darwin",
    cpu: "arm64",
    archive: `node-${NODE_VERSION}-darwin-arm64.tar.gz`,
    nodeBinary: "bin/node",
    git: {
      asset: "macOS-arm64",
      sha256:
        "1110de343de11cc6f469b782b60f36217b9199b5e06875dd65baa26dd60563c7",
    },
    natives: ["@next/swc-darwin-arm64", "@openclaw/fs-safe-darwin-arm64"],
  },
};

// GitHub Desktop's portable git (github.com/desktop/dugite-native): built to
// run from any folder, for both systems. Pinned; each asset's sha256 is above.
const GIT_RELEASE =
  "https://github.com/desktop/dugite-native/releases/download/v2.56.0-2/dugite-native-v2.56.0-a44aeca";

const INCLUDED = [
  "package.json",
  "package-lock.json",
  "scripts/build-plugin.mjs",
  "scripts/dev.mjs",
  "scripts/drive-letter.mjs",
  "scripts/old-traces.mjs",
  "scripts/picture.mjs",
  "scripts/plugin-startup.mjs",
  "scripts/registry.mjs",
  "scripts/system-agent.mjs",
  "scripts/update.mjs",
  "scripts/world.mjs",
  "apps/",
  "packages/",
  ".agents/skills/",
];
const EXCLUDED = [
  /\.test\.tsx?$/,
  /\.env\.example$/,
  // The recall bench and its 7 MB of vectors: a measuring tool, not the app.
  /^apps\/kazusa\/plugins\/kazusa\/src\/messaging\/recall-bench\//,
];
// Windows refuses paths over 260 characters, and the install folder takes up to 70.
const LONGEST_PATH = 190;

/** Build workers and file indexers can still be letting go of a big folder. */
function removeTree(target) {
  rmSync(target, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 500,
  });
}

function run(command, args, cwd, env = process.env) {
  console.log(`\n> ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd, env, stdio: "inherit" });
}

function stageTrackedFiles(stage) {
  const tracked = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).split("\0");
  for (const file of tracked) {
    if (!INCLUDED.some((prefix) => file === prefix || file.startsWith(prefix)))
      continue;
    if (EXCLUDED.some((pattern) => pattern.test(file))) continue;
    if (existsSync(path.join(ROOT, file)))
      cpSync(path.join(ROOT, file), path.join(stage, file));
  }
}

/**
 * The web build and the plugin's bundle need dev tools and run here, so they
 * get their own host install.
 */
function buildFrontend(stage) {
  run("npm", ["ci", "--no-audit", "--no-fund"], stage);
  // OpenClaw runs `dist/index.js` when there is one, not the TypeScript.
  run("node", [path.join(ROOT, "scripts/build-plugin.mjs"), stage], ROOT);
  // The stage's own esbuild: a release runs from a checkout without packages.
  createRequire(path.join(stage, "package.json"))("esbuild").buildSync({
    entryPoints: [path.join(stage, "packages/client/src/index.ts")],
    outfile: path.join(stage, "packages/client/index.js"),
    bundle: true,
    format: "esm",
    packages: "external",
  });
  run(
    "node",
    [path.join(stage, "node_modules/next/dist/bin/next"), "build"],
    path.join(stage, "apps/web"),
  );
  removeTree(path.join(stage, "apps/web/.next/cache"));
  removeTree(path.join(stage, "apps/web/.next/dev"));
  removeTree(path.join(stage, "node_modules"));
  for (const dir of ["apps/web/node_modules", "apps/kazusa/node_modules"])
    removeTree(path.join(stage, dir));
}

/** Scripts are skipped: they'd run here, for the wrong platform. */
function installForTarget(stage, target) {
  run(
    "npm",
    [
      "ci",
      "--omit=dev",
      `--os=${target.os}`,
      `--cpu=${target.cpu}`,
      "--ignore-scripts",
      "--no-bin-links",
      "--no-audit",
      "--no-fund",
    ],
    stage,
  );
  // npm links every workspace into `node_modules`, and symlinks don't survive an
  // installer. Only the client is imported by name, so it goes in as a file:
  // plain JavaScript, since Node runs no TypeScript from `node_modules`.
  const modules = path.join(stage, "node_modules");
  for (const entry of readdirSync(modules, {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isSymbolicLink()) rmSync(path.join(entry.parentPath, entry.name));
  const client = path.join(modules, "@kazusa/client");
  mkdirSync(client, { recursive: true });
  renameSync(
    path.join(stage, "packages/client/index.js"),
    path.join(client, "index.js"),
  );
  writeFileSync(
    path.join(client, "package.json"),
    JSON.stringify({
      name: "@kazusa/client",
      type: "module",
      exports: "./index.js",
    }),
  );
}

/**
 * Files in the installed packages that nothing runs: source maps, type
 * declarations, and READMEs and changelogs. A third of `node_modules`'s files,
 * and on Windows every file costs the installer, and Defender's scan of it,
 * time. OpenClaw's Markdown stays: it reads its docs.
 */
function pruneModules(stage) {
  const modules = path.join(stage, "node_modules");
  const unused = (relative) => {
    const name = path.basename(relative).toLowerCase();
    if (name.endsWith(".map") || /\.d\.[cm]?ts$/.test(name)) return true;
    return (
      /^(readme|changelog|history)([.-].*)?\.md$/.test(name) &&
      !relative.startsWith(`openclaw${path.sep}`)
    );
  };
  let removed = 0;
  for (const entry of readdirSync(modules, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (!unused(path.relative(modules, file))) continue;
    rmSync(file);
    removed++;
  }
  console.log(`Pruned ${removed} files nothing runs from node_modules`);
}

async function download(url, file) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}

async function stageNode(stage, target) {
  const work = path.join(DIST, "node-download", target.archive);
  removeTree(work);
  mkdirSync(work, { recursive: true });
  const base = `https://nodejs.org/dist/${NODE_VERSION}`;
  const archive = path.join(work, target.archive);
  await download(`${base}/${target.archive}`, archive);
  await download(`${base}/SHASUMS256.txt`, path.join(work, "SHASUMS256.txt"));
  const expected = readFileSync(path.join(work, "SHASUMS256.txt"), "utf8")
    .split("\n")
    .find((line) => line.endsWith(`  ${target.archive}`))
    ?.split(" ")[0];
  const actual = createHash("sha256")
    .update(readFileSync(archive))
    .digest("hex");
  if (!expected || actual !== expected)
    throw new Error(`Checksum mismatch for ${target.archive}.`);
  run("tar", ["-xf", archive, "-C", work], work);
  const folder = target.archive.replace(/\.(zip|tar\.gz)$/, "");
  const binary = path.basename(target.nodeBinary);
  cpSync(
    path.join(work, folder, target.nodeBinary),
    path.join(stage, "node", binary),
  );
}

/**
 * Git Credential Manager (a .NET app with its own UI) and Git LFS: most of the
 * download, and nothing a world's repository uses. git itself links none of
 * their libraries.
 */
function isGitExtra(name, isDirectory) {
  if (/^git-(credential-manager|lfs)/.test(name)) return true;
  if (isDirectory) return /^[a-z]{2}(-[A-Za-z]+)?$/.test(name);
  return (
    /^([A-Z].*|mscorlib|netstandard)\.dll$/.test(name) ||
    /\.(dylib|pdb)$/.test(name) ||
    /^(gcmcore|av_libglesv2|msalruntime|libSkiaSharp|libHarfBuzzSharp)\.dll$/.test(
      name,
    ) ||
    /\.(deps|runtimeconfig)\.json$/.test(name) ||
    ["NOTICE", "createdump", "uninstall.sh"].includes(name)
  );
}

async function stageGit(stage, target) {
  const work = path.join(DIST, "git-download", target.git.asset);
  removeTree(work);
  mkdirSync(work, { recursive: true });
  const archive = path.join(work, "git.tar.gz");
  await download(`${GIT_RELEASE}-${target.git.asset}.tar.gz`, archive);
  const actual = createHash("sha256")
    .update(readFileSync(archive))
    .digest("hex");
  if (actual !== target.git.sha256)
    throw new Error(`Checksum mismatch for git (${target.git.asset}).`);
  const git = path.join(stage, "git");
  mkdirSync(git);
  run("tar", ["-xzf", archive, "-C", git], work);
  const extras =
    target.os === "win32"
      ? ["ucrt64/bin", "ucrt64/libexec/git-core"]
      : ["libexec/git-core"];
  for (const dir of extras)
    for (const entry of readdirSync(path.join(git, dir), {
      withFileTypes: true,
    }))
      if (isGitExtra(entry.name, entry.isDirectory()))
        removeTree(path.join(git, dir, entry.name));
}

function allFiles(stage) {
  return readdirSync(stage, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) =>
      path.relative(stage, path.join(entry.parentPath, entry.name)),
    );
}

function verify(stage, target) {
  const files = allFiles(stage);
  const secrets = files.filter(
    (file) =>
      !file.includes("node_modules/") &&
      /(^|\/)(\.env[^/]*|\.state\/.*|openclaw\.json[^/]*)$|^apps\/kazusa\/world\//.test(
        file,
      ),
  );
  if (secrets.length)
    throw new Error(`Would ship local state: ${secrets.join(", ")}`);
  // A Mac's git links its commands to itself; only Windows can't keep links.
  const links = readdirSync(stage, {
    recursive: true,
    withFileTypes: true,
  }).filter(
    (entry) =>
      entry.isSymbolicLink() &&
      !(
        target.os === "darwin" &&
        path.relative(stage, entry.parentPath).startsWith(`git${path.sep}`)
      ),
  );
  if (links.length)
    throw new Error(
      `Symlinks left: ${links.map((link) => path.join(link.parentPath, link.name)).join(", ")}`,
    );
  if (!existsSync(path.join(stage, PLUGIN, "dist/index.js")))
    throw new Error("The Kazusa plugin isn't bundled.");
  const missing = target.natives.filter(
    (name) => !existsSync(path.join(stage, "node_modules", name)),
  );
  if (missing.length)
    throw new Error(`Missing native packages: ${missing.join(", ")}`);
  // What no test sees: scripts running on what an install has.
  if (target.os === process.platform && target.cpu === process.arch)
    run(
      "node",
      [
        "scripts/picture.mjs",
        "avatar",
        path.join(ROOT, ".github/assets/logo.webp"),
        path.join(DIST, "verify-avatar.webp"),
      ],
      stage,
    );
  const longest = files.reduce((a, b) => (b.length > a.length ? b : a), "");
  console.log(
    `\n${files.length} files. Longest path is ${longest.length} characters.`,
  );
  if (longest.length > LONGEST_PATH)
    throw new Error(`Path too long for Windows: ${longest}`);
}

/** Convert the shared logo with macOS's image tools; both installers build here. */
function stageAppIcon(stage, target) {
  const logo = path.join(ROOT, ".github/assets/logo.webp");
  const work = path.join(DIST, `icons-${target.os}`);
  removeTree(work);
  mkdirSync(work, { recursive: true });
  try {
    if (target.os === "win32") {
      // sips writes one image per ICO. Keep its bitmap/PNG encoding, collecting
      // the sizes into one directory so Explorer can choose the right one.
      const frames = [16, 24, 32, 48, 64, 128, 256].map((size) => {
        const file = path.join(work, `${size}.ico`);
        run(
          "sips",
          [
            "-s",
            "format",
            "ico",
            "-z",
            String(size),
            String(size),
            logo,
            "--out",
            file,
          ],
          work,
        );
        const frame = readFileSync(file);
        if (frame.readUInt16LE(4) !== 1)
          throw new Error(`Expected one icon image in ${file}.`);
        return frame;
      });
      const directory = Buffer.alloc(6 + frames.length * 16);
      directory.writeUInt16LE(1, 2);
      directory.writeUInt16LE(frames.length, 4);
      let offset = directory.length;
      const images = frames.map((frame, index) => {
        const entry = 6 + index * 16;
        frame.copy(directory, entry, 6, 22);
        directory.writeUInt32LE(offset, entry + 12);
        const start = frame.readUInt32LE(18);
        const image = frame.subarray(start, start + frame.readUInt32LE(14));
        offset += image.length;
        return image;
      });
      writeFileSync(
        path.join(stage, "Kazusa.ico"),
        Buffer.concat([directory, ...images]),
      );
    } else {
      const iconset = path.join(work, "Kazusa.iconset");
      mkdirSync(iconset);
      for (const size of [16, 32, 128, 256, 512]) {
        for (const scale of [1, 2]) {
          const pixels = String(size * scale);
          const file = path.join(
            iconset,
            `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`,
          );
          run(
            "sips",
            ["-s", "format", "png", "-z", pixels, pixels, logo, "--out", file],
            work,
          );
        }
      }
      run(
        "iconutil",
        ["-c", "icns", iconset, "-o", path.join(stage, "Kazusa.icns")],
        work,
      );
    }
  } finally {
    removeTree(work);
  }
}

/** Keep launch paths relative to this file, including when changing drives. */
function stageWindowsLauncher(stage) {
  writeFileSync(
    path.join(stage, "Kazusa.cmd"),
    [
      "@echo off",
      "setlocal EnableExtensions DisableDelayedExpansion",
      'cd /d "%~dp0"',
      "if errorlevel 1 exit /b 1",
      '".\\node\\node.exe" ".\\scripts\\dev.mjs" --packaged',
      "exit /b %errorlevel%",
      "",
    ].join("\r\n"),
  );
}

function buildInstaller(stage, version) {
  const script = path.join(DIST, "kazusa.nsi");
  const output = path.join(DIST, `Kazusa-${version}-Windows.exe`);
  const launch = `/d /v:off /s /k ""$INSTDIR\\Kazusa.cmd""`;
  const uninstallKey =
    "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Kazusa";
  // Per-user, so no admin prompt. An update defaults to the folder already in
  // use. A chosen folder may hold other things, so only what's installed is ever
  // removed. `cmd /k` keeps the window open to show any error; /d skips the
  // user's shell AutoRun, and /v:off preserves exclamation marks in the path.
  //
  // The files go in as one tar that Windows' own tar.exe unpacks: Defender
  // scans each file an unsigned installer creates hard (0.9.0's 68,610 took
  // 222 s at 3.6 cores of scanning), and Microsoft-signed tar.exe's lightly
  // (57 s), even when the installer starts it. Uncompressed, so the installer's
  // LZMA still compresses it.
  const tarball = path.join(DIST, "kazusa.tar");
  run("tar", ["--no-xattrs", "-cf", tarball, "-C", stage, "."], DIST, {
    ...process.env,
    COPYFILE_DISABLE: "1",
  });
  writeFileSync(
    script,
    `Unicode true
Name "Kazusa"
OutFile "${output}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\\Programs\\Kazusa"
InstallDirRegKey HKCU "${uninstallKey}" "InstallLocation"
SetCompressor /SOLID lzma
ShowInstDetails nevershow

!include "MUI2.nsh"

!define MUI_ICON "${path.join(stage, "Kazusa.ico")}"
!define MUI_UNICON "${path.join(stage, "Kazusa.ico")}"

!define MUI_DIRECTORYPAGE_TEXT_TOP "Kazusa and your world will be kept in this folder. To update, keep the folder you installed to: your world stays as it is."
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckFolder
!insertmacro MUI_PAGE_DIRECTORY

!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Launch Kazusa"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchKazusa
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

; Nothing can be replaced or removed while it's running.
!macro WaitUntilStopped
  retry:
  IfFileExists "$INSTDIR\\node\\node.exe" 0 stopped
  ClearErrors
  FileOpen $0 "$INSTDIR\\node\\node.exe" a
  IfErrors 0 closeNode
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Kazusa is still running. Press Ctrl+C in its window and wait for it to finish, then choose Retry." /SD IDCANCEL IDRETRY retry
  Abort "Kazusa is still running."
  closeNode:
  FileClose $0
  stopped:
!macroend

; Everything but the player's world, in apps\\kazusa\\world.
!macro RemoveAppFiles
  RMDir /r "$INSTDIR\\node"
  RMDir /r "$INSTDIR\\git"
  RMDir /r "$INSTDIR\\node_modules"
  RMDir /r "$INSTDIR\\scripts"
  RMDir /r "$INSTDIR\\packages"
  RMDir /r "$INSTDIR\\.agents"
  RMDir /r "$INSTDIR\\.update"
  RMDir /r "$INSTDIR\\apps\\web"
  RMDir /r "$INSTDIR\\apps\\kazusa\\plugins"
  RMDir /r "$INSTDIR\\apps\\kazusa\\shared"
  RMDir /r "$INSTDIR\\apps\\kazusa\\starter"
  Delete "$INSTDIR\\apps\\kazusa\\base.json"
  Delete "$INSTDIR\\apps\\kazusa\\world-sources.json"
  Delete "$INSTDIR\\apps\\kazusa\\package.json"
  Delete "$INSTDIR\\package.json"
  Delete "$INSTDIR\\package-lock.json"
  Delete "$INSTDIR\\VERSION"
  Delete "$INSTDIR\\Kazusa.cmd"
  Delete "$INSTDIR\\Kazusa.ico"
!macroend

Function CheckFolder
  ; Its own folder, wherever the player points, so nothing mixes with their files.
  StrCpy $0 $INSTDIR "" -7
  StrCmp $0 "\\Kazusa" named
  StrCpy $INSTDIR "$INSTDIR\\Kazusa"
  named:
  StrLen $0 $INSTDIR
  IntCmp $0 ${260 - LONGEST_PATH} shortEnough shortEnough
  MessageBox MB_ICONEXCLAMATION "That folder's path is too long for Windows. Choose one closer to the top of the drive."
  Abort
  shortEnough:
  ClearErrors
  CreateDirectory "$INSTDIR"
  FileOpen $0 "$INSTDIR\\.kazusa-write-test" w
  IfErrors 0 writable
  MessageBox MB_ICONEXCLAMATION "Kazusa can't write to that folder, and it needs to keep your world there. Choose a folder in your user account."
  Abort
  writable:
  FileClose $0
  Delete "$INSTDIR\\.kazusa-write-test"
FunctionEnd

Function LaunchKazusa
  SetOutPath "$INSTDIR"
  Exec '"$SYSDIR\\cmd.exe" ${launch}'
FunctionEnd

Section "Kazusa"
  !insertmacro WaitUntilStopped
  !insertmacro RemoveAppFiles
  SetOutPath "$INSTDIR"
  IfFileExists "$SYSDIR\\tar.exe" haveTar
  MessageBox MB_ICONEXCLAMATION "Kazusa needs Windows 10 version 1803 or later, which comes with tar. Update Windows, then run this again." /SD IDOK
  Abort "Windows has no tar."
  haveTar:
  DetailPrint "Unpacking Kazusa's files..."
  InitPluginsDir
  File "/oname=$PLUGINSDIR\\kazusa.tar" "${tarball}"
  nsExec::ExecToStack '"$SYSDIR\\tar.exe" -xf "$PLUGINSDIR\\kazusa.tar" -C "$INSTDIR"'
  Pop $0
  Pop $1
  Delete "$PLUGINSDIR\\kazusa.tar"
  StrCmp $0 "0" unpacked
  MessageBox MB_ICONEXCLAMATION "Kazusa couldn't unpack its files: $1" /SD IDOK
  Abort "tar failed."
  unpacked:
  WriteUninstaller "$INSTDIR\\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\\Kazusa.lnk" "$SYSDIR\\cmd.exe" '${launch}' "$INSTDIR\\Kazusa.ico" 0
  CreateShortcut "$DESKTOP\\Kazusa.lnk" "$SYSDIR\\cmd.exe" '${launch}' "$INSTDIR\\Kazusa.ico" 0
  WriteRegStr HKCU "${uninstallKey}" "DisplayName" "Kazusa"
  WriteRegStr HKCU "${uninstallKey}" "DisplayIcon" '"$INSTDIR\\Kazusa.ico",0'
  WriteRegStr HKCU "${uninstallKey}" "DisplayVersion" "${version}"
  WriteRegStr HKCU "${uninstallKey}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${uninstallKey}" "UninstallString" '"$INSTDIR\\Uninstall.exe"'
SectionEnd

Section Uninstall
  !insertmacro WaitUntilStopped
  !insertmacro RemoveAppFiles
  MessageBox MB_YESNO|MB_ICONQUESTION "Also delete your world, any worlds set aside, and its API keys? This can't be undone." /SD IDNO IDNO keepWorld
  RMDir /r "$INSTDIR\\apps\\kazusa\\world"
  RMDir /r "$INSTDIR\\apps\\kazusa\\old-worlds"
  RMDir /r "$INSTDIR\\apps\\kazusa\\library"
  Delete "$INSTDIR\\apps\\kazusa\\install.json"
  keepWorld:
  Delete "$SMPROGRAMS\\Kazusa.lnk"
  Delete "$DESKTOP\\Kazusa.lnk"
  DeleteRegKey HKCU "${uninstallKey}"
  Delete "$INSTDIR\\Uninstall.exe"
  ; Only empty folders go: a kept world, or anything else in them, stays.
  RMDir "$INSTDIR\\apps\\kazusa"
  RMDir "$INSTDIR\\apps"
  RMDir "$INSTDIR"
SectionEnd
`,
  );
  // Homebrew's makensis 3.13 dies with bad_alloc without a UTF-8 locale.
  run("makensis", ["-V2", script], DIST, {
    ...process.env,
    LC_ALL: "en_US.UTF-8",
  });
  rmSync(tarball, { force: true });
  return output;
}

/**
 * Finder gives an app no terminal, and a downloaded unsigned app may run from a
 * read-only copy. So the app copies itself to a folder of the player's and runs
 * in Terminal from there, which also keeps the world safe when the app is
 * replaced. Quarantine is cleared on that copy because the player has approved
 * the app by then, and native modules can't load with it set. The copy is made
 * again only for a different app: Settings can update the copy past the app.
 */
function launcherScript() {
  return `#!/bin/bash
set -e
bundle="$(cd "$(dirname "$0")/../Resources/kazusa" && pwd)"
home="$HOME/Library/Application Support/Kazusa"
command="$home/Kazusa.command"
mkdir -p "$home"
cat > "$command" <<EOF
#!/bin/bash
set -e
cd "$home"
if [ -f "$bundle/VERSION" ] && ! cmp -s "$bundle/VERSION" .bundle-version; then
  echo "Setting up Kazusa. This takes a minute, once per version."
  rsync -a --delete --exclude /apps/kazusa/world/ --exclude /apps/kazusa/old-worlds/ --exclude /apps/kazusa/library/ --exclude /apps/kazusa/install.json --exclude /.update/ --exclude /.bundle-version --exclude /Kazusa.command "$bundle/" ./
  xattr -dr com.apple.quarantine . 2>/dev/null || true
  cp "$bundle/VERSION" .bundle-version
fi
exec ./node/node scripts/dev.mjs --packaged
EOF
chmod +x "$command"
open -a Terminal "$command"
`;
}

/**
 * What an installed copy updates from: the installer's files, nothing else.
 * "in-app-update" tells people on the release page it isn't for them. Every
 * installed updater finds it by the `-${name}.tar.gz` ending, so keep that.
 */
function buildArchive(stage, name, version) {
  const output = path.join(
    DIST,
    `Kazusa-${version}-in-app-update-${name}.tar.gz`,
  );
  // No AppleDouble `._` files or extended attributes, which Windows would unpack.
  run("tar", ["--no-xattrs", "-czf", output, "-C", stage, "."], DIST, {
    ...process.env,
    COPYFILE_DISABLE: "1",
  });
  console.log(`\nBuilt ${output}`);
}

function buildDiskImage(stage, version) {
  const root = path.join(DIST, "dmg-root");
  const contents = path.join(root, "Kazusa.app/Contents");
  const output = path.join(DIST, `Kazusa-${version}-Mac.dmg`);
  removeTree(root);
  mkdirSync(path.join(contents, "MacOS"), { recursive: true });
  mkdirSync(path.join(contents, "Resources"));
  renameSync(
    path.join(stage, "Kazusa.icns"),
    path.join(contents, "Resources/Kazusa.icns"),
  );
  renameSync(stage, path.join(contents, "Resources/kazusa"));
  writeFileSync(
    path.join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>Kazusa</string>
  <key>CFBundleIdentifier</key><string>ai.openrp.kazusa</string>
  <key>CFBundleName</key><string>Kazusa</string>
  <key>CFBundleIconFile</key><string>Kazusa.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
</dict>
</plist>
`,
  );
  const launcher = path.join(contents, "MacOS/Kazusa");
  writeFileSync(launcher, launcherScript());
  chmodSync(launcher, 0o755);
  symlinkSync("/Applications", path.join(root, "Applications"));
  // Made plain, then converted: `create` straight to LZMA keeps the empty
  // space it sized the volume with, twice the size of the converted image.
  const plain = path.join(DIST, "Kazusa-plain.dmg");
  run(
    "hdiutil",
    [
      "create",
      "-volname",
      "Kazusa",
      "-srcfolder",
      root,
      "-ov",
      "-format",
      "UDRO",
      plain,
    ],
    DIST,
  );
  // LZMA: a third of zlib's (UDZO) size, for a copy into Applications about
  // 9 s slower. Every Mac it runs on (Apple silicon, macOS 11 on) opens it.
  run(
    "hdiutil",
    ["convert", plain, "-format", "ULMO", "-ov", "-o", output],
    DIST,
  );
  rmSync(plain, { force: true });
  removeTree(root);
  return output;
}

const name = process.argv[2] ?? "win-x64";
const target = TARGETS[name];
if (!target)
  throw new Error(
    `Unknown target ${name}. Use: ${Object.keys(TARGETS).join(", ")}`,
  );
const version =
  process.argv[3] ??
  JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const stage = path.join(DIST, `kazusa-${name}`);
removeTree(stage);
mkdirSync(stage, { recursive: true });

stageTrackedFiles(stage);
buildFrontend(stage);
installForTarget(stage, target);
pruneModules(stage);
await stageNode(stage, target);
await stageGit(stage, target);
stageAppIcon(stage, target);
if (target.os === "win32") stageWindowsLauncher(stage);
writeFileSync(path.join(stage, "VERSION"), `${version}\n`);
verify(stage, target);
buildArchive(stage, name, version);
const build = target.os === "win32" ? buildInstaller : buildDiskImage;
console.log(`\nBuilt ${build(stage, version)}`);
