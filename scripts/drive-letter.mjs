/**
 * Windows opens `d:\kazusa` and `D:\kazusa` alike, and some terminals and
 * editors start in the first. OpenClaw's file checks compare paths letter by
 * letter against the `D:` spelling, so from `d:` no plugin loads ("copy path
 * changed during operation"). Kazusa always runs from the capital one.
 */
import {
  existsSync,
  readdirSync,
  readlinkSync,
  rmdirSync,
  symlinkSync,
} from "node:fs";
import path from "node:path";

/** The path with its drive letter, if it has one, as a capital. */
export function capitalDrive(file) {
  return file.replace(/^[a-z]:(?=[\\/])/, (drive) => drive.toUpperCase());
}

/**
 * `npm ci` run from `d:` links the workspaces to `d:` paths, which outlive it:
 * a later start from `D:` still reaches them through the link. Makes those
 * links again and returns their names. Only links are touched, never what they
 * point to.
 */
export function relinkWorkspaces(root) {
  if (process.platform !== "win32") return [];
  const modules = path.join(root, "node_modules");
  if (!existsSync(modules)) return [];
  const relinked = [];
  const visit = (dir, scope = "") => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(file);
        const capital = capitalDrive(target);
        if (capital === target) continue;
        rmdirSync(file);
        symlinkSync(capital, file, "junction");
        relinked.push(scope + entry.name);
      } else if (!scope && entry.isDirectory() && entry.name.startsWith("@"))
        visit(file, `${entry.name}/`);
    }
  };
  visit(modules);
  return relinked;
}
