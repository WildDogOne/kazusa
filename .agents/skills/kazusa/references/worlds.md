# World Packages and Versioning

Status (2026-11-14): §1–§3 built; §4 is the agreed design, built through step 1
of its roadmap (§4.8). Read this before changing a world's `package.json`, how a
world is set up or updated, or anything about versions, forks, history or saves.

Goal: a world is a thing people make, share, fork and keep playing. It should
carry who made it and which version it is, take its creator's later releases
without losing what play wrote, and one day be saved and loaded. Each step below
has to stand on the one before it, so the early choices are the ones that
matter.

## 1. The manifest: `package.json`

Every world, template or live, describes itself in an npm-style `package.json`.
npm's own fields say what the world is; everything Kazusa needs sits under one
`kazusa` key, the way tools keep their config in a package.

```json
{
  "name": "cute-and-funny-world-of-kivotos",
  "displayName": "Cute and Funny World of Kivotos",
  "version": "0.3.0",
  "description": "The students of Kivotos, from Trinity to Millennium. …",
  "author": "breados17",
  "homepage": "https://openrp.ai/kazusa",
  "private": true,
  "kazusa": {
    "systemAgent": "arona",
    "defaultGroup": "After-School Sweets Club",
    "defaultUserCharacter": "sensei",
    "defaultStartDate": "2031",
    "renames": { "black_market": "black_market_district" },
    "config": {
      "welcome": ["…"],
      "user": { "id": "user:sensei", "name": "Sensei" },
      "world": { "title": "Kivotos" }
    }
  },
  "repository": {
    "type": "git",
    "url": "https://github.com/openrp-worlds/kazusa-cute-and-funny-world-of-kivotos.git"
  }
}
```

| Field                         | Meaning                                                                                                                                                                           |
| :---------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                        | npm's lowercase slug: the world's lasting identity. Never renamed once released.                                                                                                  |
| `displayName`                 | The name people read (setup guide, screenshot credit). Not npm's own field; editors use it this way.                                                                              |
| `version`                     | Semver, raised with every template release. On a live world: the release it is on.                                                                                                |
| `description`                 | One or two sentences for the setup guide.                                                                                                                                         |
| `author`                      | npm's author, `"Name <email> (url)"` or `{ name, email, url }`. Credited on shared screenshots.                                                                                   |
| `homepage`                    | Where the world lives; the screenshot credit's link.                                                                                                                              |
| `private`                     | Always `true`: a world is never published to the npm registry.                                                                                                                    |
| `kazusa.title`                | The setup guide's label when it shouldn't be `displayName`.                                                                                                                       |
| `kazusa.cover`                | The setup guide's picture of the world: a PNG, JPEG, WebP or AVIF in the repository, at most 1 MB.                                                                                |
| `kazusa.avatar`               | The world's square display picture; same rules as `cover`. Both are set in Settings → General.                                                                                    |
| `kazusa.systemAgent`          | Who the console wears (Settings → General): a cast id; absent, nobody.                                                                                                            |
| `kazusa.language`             | What characters speak and write (Settings → General), as a code such as `zh-Hans`.                                                                                                |
| `kazusa.defaultGroup`         | The group the setup guide picks to start with: a value of one of the world's anchors.                                                                                             |
| `kazusa.defaultUserCharacter` | The character the setup guide picks for the person to play (they can pick another, or nobody).                                                                                    |
| `kazusa.defaultStartDate`     | The day the setup guide opens a new game's start on (Settings → General): `2031-04-08`, or `2031` for the player's own day in that year. The time is always the player's own.     |
| `kazusa.renames`              | Place and concept ids the creator renamed, `{ "old_id": "new_id" }`, so copies follow on update.                                                                                  |
| `kazusa.movedTo`              | The page at a registry a repository's world went to; copies follow it ([registry](registry.md#worlds-already-on-github)).                                                         |
| `kazusa.config`               | Merged into the plugin's config (`openclaw.json`) once, at setup. Later edits here don't reach a world. Must name the operator: `user: { id: "user:<name>", name }` (no default). |
| `repository`                  | Npm's: where the world lives and its updates come from (`{ type: "git", url }`).                                                                                                  |

Rules:

- **One schema.** `WorldPackageSchema` in `@kazusa/client` is the only
  definition; the plugin and the setup guide both parse with it. Add a field
  there first. Unknown keys are kept (`looseObject`), so a world can carry
  fields an older Kazusa doesn't know.
- **Identity is `name`, not the folder.** `name` is what a world _is_; the
  repository a live world was cloned from (its `origin`) is where its updates
  come from.
- **Raise `version` with every template release** (Publish does, §4.7), or
  copies can't tell they are behind. Patch for fixes to pages, minor for new
  characters or places, major when a copy needs the system admin's help to take
  it (renames, removals).
- **Credit comes from the live world's own file.** A fork that wants its own
  credit changes `name`, `displayName` and `author`.
- **No runtime state.** The manifest describes the world as authored. Clock,
  positions, memories and sessions live in stores and `.state/`.

### World-local OpenClaw plugins

A template can carry OpenClaw plugin code under `shared/`. Declare the native
loading configuration in the world's `package.json`:

```json
{
  "kazusa": {
    "systemAgent": "arona",
    "plugins": {
      "load": { "paths": ["./shared/schale"] },
      "entries": {
        "schale-duty": {
          "enabled": true,
          "config": { "daysAhead": 3 }
        }
      }
    }
  }
}
```

`WorldPackageSchema` defines this contract. Setup merges these load paths and
entries into `openclaw.json`. It deduplicates paths and extends an existing
allow list with the declared ids, retains host slots and unrelated plugin
entries, and merges each entry's settings with the template taking precedence.
Settings merge by top-level key; nested values supplied by the world replace
that setting. `kazusa.config` still supplies Kazusa's own settings and the setup
choices still determine the played character, cast and initial clock.

The plugin directory needs its own `package.json` OpenClaw extension entry,
`openclaw.plugin.json` manifest and implementation. A service that must start
with the Gateway declares `activation.onStartup: true` in its plugin manifest.
Use the native service scheduler for recurring work and shutdown ownership.
Plugin code may be loaded from a captured temporary directory, so resolve
mutable world files from the Gateway's world cwd rather than the module path.

The merge happens at initial setup. An existing world's effective settings are
in `openclaw.json`; changing template defaults or taking a world update does not
overwrite them. World updates copy plugin files under `shared/` through the
normal file update mechanism. Runtime state and provider credentials do not
belong in the template declaration.

## 2. Lifecycle today

What's built today: §4.5–§4.7 is the design it follows (a world is a git clone;
an update saves the world, merges the release in and moves `play`).

Where it lives, by layer:

| Layer                   | Files                                                               | What                                                                                                                                                                                                   |
| :---------------------- | :------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Git                     | `src/world/git.ts`                                                  | The one way to run git: which binary (`findGit`), its environment, pinned to a repository (`repoGit`) or none (`plainGit`), and long commands with their progress (`streamGit`).                       |
| The world's repository  | `src/world/repo.ts`                                                 | `play`, releases (newest on the remote, downloaded here, the world's version), `isClone`, clone and fetch of a release, `standOn`.                                                                     |
| The manifest            | `src/world/package.ts`                                              | `package.json`, the credit and the Ready signal.                                                                                                                                                       |
| The update              | `src/world-update/`                                                 | `tree.ts` reads a commit or folder as one side, `plan.ts` decides file by file (`merge.ts`, `parts.ts` per page), `apply.ts` writes it and keeps the report, `register.ts` is the system agent's tool. |
| The frontend's commands | `scripts/world.mjs`                                                 | `list`, `clone`, `check`, `download`, `publish`, each its own process through `runScript`, importing `src/world/` as it is (Node runs TypeScript).                                                     |
| The frontend            | `apps/web/lib/setup/`, `app/update/world/`, `app/setup/start-over/` | Setup, the check and download, Start a new world.                                                                                                                                                      |
| Publishing              | `src/world/publish.ts`, `app/publish/`                              | What of the world goes out, as a commit, and its upload to a registry. What a world from one may have: `src/world/release-files.ts`.                                                                   |
| Saves                   | `src/world/saves.ts`, `scripts/dev.mjs`, `app/saves/`               | Saving, loading, listing and deleting a game (§4.6): the save module, the Gateway restart around it, the frontend's route and the top bar's dialog (`components/shell/saves-dialog.tsx`).              |

`git.ts` and `repo.ts` import only Node's own modules, so the plugin,
`scripts/world.mjs`, `scripts/dev.mjs` and the frontend all use them directly:
there is one definition of each thing (downloaded, a release, a clone). Keep
them that way: a plain Node script can't import a package's TypeScript.

- **Setup** (`apps/web/lib/setup/setup.ts`, `world.mjs list` and `clone`): lists
  the worlds in `apps/kazusa/world-sources.json` by peeking at each one's
  `package.json` (a shallow clone with no file contents, about a second each),
  with the first worlds of the registries it names ([registry](registry.md)),
  and on a pick clones that world's newest release into `world/` (`cloneWorld`:
  cloned beside as `world.cloning`, then its `.git`, `package.json`, `shared/`
  and `workspaces/` moved in, replacing another pick that wasn't set up and
  keeping anything else there, such as `.state/`). The cast is read from the
  clone. `apply` then writes `openclaw.json` (merging `kazusa.config` and the
  native plugin declarations in `kazusa.plugins`): the world is set up once that
  exists. Kazusa's guides reach the console as a copy in
  `.state/kazusa/console/.agents`, rewritten before every Gateway start
  (`scripts/system-agent.mjs`), never a link: a link broke when the folder
  moved, and FAT32/exFAT drives can't hold one. Git's progress comes back as
  JSON lines (`runScript`'s `onProgress`) and is kept in memory for the guide's
  bar (`GET /setup/world`).
- **Credit** (`src/world/package.ts`, `GET /kazusa/world` →
  `WorldMeta.package`): read on each request, so editing the file needs no
  restart. The client's screenshot card credits `displayName`, `author` and
  `homepage` at its foot.
- **Checking** (`world.mjs check`, `checkLiveWorld`, through
  `GET /update/world`, cached 2 minutes): hourly in the client (`useWorldCheck`,
  mounted with the notice) and from Settings → Updates → World's Check again,
  only for the local owner. `ls-remote --tags` gives the newest version tag, or
  its registry says which commit is the newest version; it's new unless `play`
  is on it or has it. Downloaded means its tag is here and names its commit
  (`isDownloaded`, the one test of it): then its notes, the tag's message. Not
  downloaded: its size from GitHub's file lists of `play` and the release
  (display only, absent when GitHub can't say) and a link to its release page.
- **Downloading** (`POST /update/world`, `world.mjs download`, `fetchInto`),
  once the player says so: `git fetch` of the release's tag only (from a
  registry, its commit, checked before it is tagged: `fetchReleased`), with a
  minimum-speed limit, git's progress kept in memory and served with the check.
  Nothing in the world changes.
- **Ready** (`availableUpdate` in `src/world/package.ts`, `downloadedRelease` in
  `src/world/repo.ts`, on each request): `GET /kazusa/world` carries
  `world.update` (`{ commit, date, version, notes, url }`) while the highest
  local version tag (of a registry's world, the highest version it gave) isn't
  in `play`'s history. The client announces it once and Settings offers Ask
  <system agent>.
- **Updating** (`src/world-update/`, the system agent's `world_update`: `check`,
  `apply`, `conflicts`, `show`, `finish`). The release and the base (`play`'s
  commit) are read straight from git (`commitTree`, text in one
  `cat-file --batch`). `check` and `apply` say whether the player saved first
  (`saved`: the before-update save standing where the update starts, `play` or
  an open update's `from`, with when it was made: `saveBeforeUpdate`), the only
  way back (§4.6). `apply`, clock paused, in this order:
  1. Writes `.state/kazusa/world-update/report.json` (conflicts, orphans, the
     commits from and to): the update is open from here on.
  2. Writes the page-by-page merge into the files (pictures with
     `git restore --source`, paths literal): new files first, then what goes.
  3. Moves `play` to the release with the index there (`standOn`). Last, so an
     open report with `play` not on `to` means `apply` was cut short: every
     action but `show` and `apply` then refuses. `apply` again merges what's
     left: a part both sides now agree on merges as it is.

  `show` reads a file at either commit. `finish` checks the map, re-homes and
  deletes the report. Undoing, before or after `finish`, is the player loading
  their before-update save, which also drops an open report. The live
  `package.json` becomes the creator's as is; renames come from it, reach every
  page naming the place (merged or not), and are announced to the map watcher
  before files move so whoever is there follows. `apply` and `finish` each send
  SSE `world`; clients refetch the world and the check.

- **Repository**: setup's clone sets the config every world repository has
  (§4.5), `.git/info/exclude` (only `package.json`, `shared/`, `workspaces/`)
  and `.git/info/attributes`, once. Nothing runs on it at startup, OpenClaw
  included: `base.json` sets `worktreeAcceleration: false`. Without it,
  OpenClaw's startup "dependency template prewarm" (its sandbox backend defaults
  to `docker`) finds each agent's workspace inside the world's repository and
  fetches `origin`'s default branch, a silent download of the creator's
  unreleased work at every start, then sizes and copies it into
  `.state/worktree-projections/` (seen with git tracing, 2026-11-14).
  `base.json` also sets `meta.migrations.webhookListeners: true`: unmarked,
  OpenClaw's startup check for Telegram/Feishu/Teams/Nextcloud Talk webhook pins
  re-reads and validates the whole config, about 2 s, at every start. Worlds
  made before either setting get both from `scripts/plugin-startup.mjs` at their
  next start; a world that recorded real webhook pins keeps them.
- **Git** (`findGit`): `git/` beside the app, GitHub Desktop's portable build
  (`dugite-native`, pinned with its sha256 in `scripts/package.mjs`, Git
  Credential Manager and Git LFS stripped: they are most of it and nothing uses
  them), else the system's. On macOS without the developer tools, `/usr/bin/git`
  only offers to install them, so that counts as none. Every inherited `GIT_*`,
  `EDITOR`, `PAGER` and the like is dropped and no system-wide config is read;
  commands on the world are pinned to its repository with `GIT_DIR` and
  `GIT_WORK_TREE`, so a half-made `world/.git` fails rather than finding an
  enclosing repository. Progress is git's own `--progress` output, parsed in
  `streamGit`.

### Publishing

Settings → Publishing (`world.mjs publish`, `POST /publish`, the owner only)
puts a world on a registry, and publishing again updates it. It is offered where
a registry this copy names takes worlds. The person needs an account there and
nothing else: git and the repository their world goes to never come up. The
steps, and what a world may have, are in [registry](registry.md).

Kazusa puts the files that go in the world's repository as blobs before it asks
anyone to confirm, so what play writes from then on isn't in them, and commits
them on top of the last version published. The game and its saves aren't
touched. Once it's out, `play` moves to it and `origin` to its repository, so
what the creator publishes from another machine arrives as an update. A save
from before stands on the older version, as after any update.

**What goes** (`readRelease`): the World Wiki, backdrops, cover and display
picture; each character's pictures, stickers and voice; their own pages with
only what was `always known`; skills; its plugins' code and manifests; and any
other file in `shared/` or a character's folder that its last version given out
has, or that its creator names in `package.json`: `"files"` lists files and
folders, as npm's packages do. The rest may be what play wrote, even in a commit
its creator made by hand, so it stays behind and is named (`skipped`): all of it
in `shared/`, and in a character's folder what its creator committed. **Never**:
chats, diaries, saves and keys. `package.json` is written anew
(`releaseManifest`), and pictures lose what their files say of how they were
made (where a photo was taken, the words an image model was given).

**What play has written in never goes.** Looking back changes a character's own
pages, so before the first time, `MEMORY.md` and `wiki/` are copied to
`workspaces/<id>/.start/` (`keepStart` in `memory/register.ts`), and that is
what goes, without what they noted by day. Nothing else reads it, and saves
carry it. It wins over the last published version, since the creator may have
changed them after that one, or in `.start/` itself. An update with other
memories for them, published from another machine, deletes the copy
(`dropOldStarts`), and they go as that version has them. An empty diary stays,
which says they slept.

A Kazusa from before stories went over a day at night, in the turn that goes to
bed. For who slept in one that made none, `.start/` is put together at the next
start (`recoverStarts` in `world/starts.ts`), in a world from the starter that
isn't at a registry yet and has no stories of theirs. The `memory` store has
each page as it was before a night, so the first night's are how they started.
Only where that's certain: fewer nights than the 7 it keeps, as many as their
transcript has turns that went over a day (one more is a night cut short, which
isn't kept), no such call without a result (Kazusa was killed before it came),
and no page under another name with what a night wrote, as after a rename. A
page deleted since stays deleted; other edits to a page a night changed don't
go. On a copy of v8, that was all 18 characters with fewer than 7 nights, and
all 846 of their pages were as their creator wrote them.

Anyone else who slept without `.start/` has a night in the `memory` store, or
`wiki/days` or `wiki/stories`, or, if that night was cut short, a `reflect` that
ran in their transcript (`wentOverADay`; by day it refuses). Their pages are
withheld (`withheld`, `withEarlier`): they go out as the last published version
had them, or the starter, else with nothing, which the page says before it's
published (`blank`). The character the creator plays is a character like any
other: their page goes, `defaultUserCharacter` keeps naming them, and the next
person starts as themselves until they pick them. The page of "Player" that the
starter once had stays behind until somebody writes on it. Someone left with
nothing goes with a new `MEMORY.md` holding only their name, since a folder is
what puts them in the cast. The World Wiki goes as it is now, with what
characters added, so the page asks its creator to look it over.

Its creator can choose to send what everyone knows now instead (`current`,
"Publish current memories" on the page, shown once anyone slept, off again for
the next version). Their pages then go as they are, without dated notes and
pages made by playing. Once it's out, `.start/` goes (`dropStart`), so the next
version has them as this one does.

A world started from a page at the registry can only be published by its
creator. One from a repository can be too, and says where it came from
([registry](registry.md#worlds-already-on-github)). One that is behind its
newest version is warned, and can be updated first or published without that
version's changes ([registry](registry.md)). Checkpoints and the review of §4.4
aren't part of it.

## 3. Worlds an older Kazusa made

Not brought along. The release that made worlds clones dropped every migration
for anything older: no world, config or state from before it is upgraded. A
world that is set up (`openclaw.json`) but not a clone of its creator's
repository (no `origin` in `.git/config`) is an older Kazusa's:

- `scripts/dev.mjs` doesn't start the Gateway for it, and says to open the
  frontend.
- The frontend shows Start a new world (`components/setup/start-over.tsx`,
  `POST /setup/start-over`, `startOver` in `lib/setup/setup.ts`): the whole
  `world/` folder, `.state/` included, moves to `old-worlds/world-<time>/`,
  never deleted, and the template copies that Kazusa kept (`worlds/`,
  `.worlds-before-repositories/`) go. Setup then runs as on a new install, and
  `dev.mjs` writes the Gateway's token back into the new `.state/.env` before
  starting it.
- An in-app update from an older Kazusa lands here: its updater keeps `world/`
  and swaps the rest, and the page that asked for it reloads into this screen.
  The macOS app's `rsync` and the Windows uninstaller keep `old-worlds/` and
  `library/` with the world.

## 4. Design: canon, play, checkpoints and saves

Agreed 2026-11-05, with repositories, saves and updates redesigned 2026-11-14
(§4.5–§4.7); not built (§4.10). It replaces the earlier roadmap (isomorphic-git,
commits on a timer). Designed from the people who use it first, then fitted with
git.

### 4.1 Who does what

- **Creators** make a world (a template), playtest it, keep building while they
  play, cut **checkpoints** (chapter starts: "Chapter 2") and publish versions.
- **Players** pick a world and a starting point (the beginning or a checkpoint),
  play, save and load privately, and take the creator's updates without losing
  their game.
- **ARONA** merges and explains, in both directions.

A creator is a player who may push `main`: one mechanism (branch, merge `main`,
save) serves both.

### 4.2 Three kinds of truth

A story world's canon has a time axis. Everything a world holds is one of:

| Kind               | True when                             | Example                                              |
| :----------------- | :------------------------------------ | :--------------------------------------------------- |
| **Timeless canon** | from the beginning, every playthrough | Airi's backstory; a place; a belief Airi always held |
| **Story canon**    | from a checkpoint onward              | at Chapter 2 Airi knows the festival was cancelled   |
| **Play**           | in one playthrough only               | Airi had cake on Tuesday                             |

The vocabulary already exists ([memory](memory.md) §3.4): an undated edit is a
retcon (always true), a dated `## History` line an event, a note's
`always known` source is seeded and timeless while `seen it` or `told by` with a
date happened at a time. Separation builds on these rules; don't invent another
marker.

Personal wiki pages and `MEMORY.md` are the heart of a world, not play to be
discarded: what Airi came to believe while the creator played can be canon, from
the checkpoint that captured it.

### 4.3 Published means text; SQLite never leaves the machine

Worlds and checkpoints, everything pushed, are text only. Long-term memory is
already text (`MEMORY.md`, the personal wiki), and stories turn what was said
into it. So a checkpoint is cut after they have caught up, and `.state/` then
holds only mechanics:

| In `.state/`                     | A text checkpoint instead                                                                                |
| :------------------------------- | :------------------------------------------------------------------------------------------------------- |
| Records (`:tasks`, chat ledgers) | Stories, how things stand with people, lessons and plans: the gist, not the wording.                     |
| Chats and groups                 | Left out at first. Later, optional `chats/<id>.md` imported into the chat store at start.                |
| Clock, positions                 | `scene.json` in the checkpoint (`clock.startAt` exists); no position means home.                         |
| Current activities               | None: the idle check-in has everyone orient themselves, a new world's cold start.                        |
| Desires, familiarity             | Defaults; familiarity falls back to page dates ([memory](memory.md) §7.7). Exportable later, both small. |
| Memory search index              | Rebuilt from text (one embedding pass).                                                                  |
| Decisions, captures, usage, keys | Never part of a world.                                                                                   |

A checkpoint therefore starts like the next morning of a chapter. Why not ship
the databases: the live world's 51 characters hold 573 MB of SQLite; provider
keys live inside it (`secret_store_entries` keeps the value of a soft-deleted
key); most of it is machinery a player doesn't need; and it would tie every
player to the creator's OpenClaw schema.

Private saves (§4.6) do keep the databases: a player expects to resume
mid-conversation.

### 4.4 Separating canon from play

**A checkpoint promotes a moment.** Everything in every mind when the creator
cuts "Chapter 2" becomes story canon for anyone who starts there.

**Each change since the last publish is sorted into one of the three kinds.**
Defaults come from who wrote it and its form:

| Change                                                                                                                       | Default                                     |
| :--------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------ |
| Creator or ARONA, undated: leads, front matter, sections, `always known` notes, `SOUL.md`/`IDENTITY.md`, world pages, skills | Timeless → `main`                           |
| Creator or ARONA, dated: a note with a date, a `## History` line                                                             | Story → the checkpoint                      |
| Characters: sleep, `remember`, visit stubs, `days/`, `## Lately` and plans in `MEMORY.md`                                    | Play → only into a checkpoint, else private |

**Where the defaults come from**: the diff against the last published commit,
with each note's date and source and the form of each part (memory §3.4). A
journal of who wrote each part (our writers log; anything unlogged is the
creator's) can sharpen this later if the review needs it; it isn't built.

**Publish is a review**: ARONA lists the changes in the three kinds and the
creator moves any of them. Promoting to timeless has ARONA rewrite it as undated
or `always known`; promoting to story moves it into the checkpoint; the rest
stays private. Pages about whoever the person mostly played (Sensei, say) are
flagged: in a checkpoint they become a relationship that character inherits.

### 4.5 Repositories

Agreed 2026-11-14, replacing earlier versions of this section. The rule: a world
is a plain git clone, and git's own pieces do the work. Nothing of ours sits
beside them: no refs of our own, no snapshot, no cache, no lock or progress
files.

Two kinds of history that never mix: what is **published** (text, shared,
permanent, on the remote) and what is **played** (local, never pushed).

**Remote, one per world.** Only published commits, so its history never holds a
large file, play the creator kept private, or a secret: once pushed, history
can't be cleaned.

- `main` is timeless canon. **Releases are annotated version tags on `main`**
  (`v0.4.0`; the tag's message is the notes, and a GitHub release with the same
  notes is optional), with `version` in `main`'s `package.json`. Work pushed to
  `main` between releases reaches nobody.
- Each checkpoint is a branch, `checkpoint/<id>`, built on the line before it
  (chapter 1 on `main`, chapter 2 on chapter 1, an "if" scenario on its
  chapter). At each release the creator rebases the checkpoint stack onto the
  release commit and force-pushes it (§4.7), so a checkpoint's tip moves only at
  releases and every checkpoint contains its release, version included.
- **Story order is data, not history**: a list on `main` (`kazusa.checkpoints`
  in `package.json`, `[{ id, title, after }]`). A chapter inserted before
  published ones is a new branch plus an entry in the list.
- Located by npm's `repository` field; identity stays `name` (§1).

**Local, `world/`: a clone of the remote.**

- **Setup clones it**: `git clone --branch <newest release tag> <url> world`,
  then branch `play` at that commit. The files and the history arrive together
  or not at all (git removes a clone that fails). Picking another world before
  starting deletes the folder and clones that one. The world is set up once
  `openclaw.json` is written; `origin` says where it came from. No template
  cache (`worlds/`), no copying, no rooting step.
- **`play` points at the creator's commit the world stands on** (a release, or a
  checkpoint's tip). **The game is the uncommitted changes on top of it**: pages
  characters wrote, notes, new cards, the user's edits. Until saves exist (§4.6)
  nothing local is ever committed, so `play` only ever moves to the creator's
  commits, and **the base of the next update is simply `HEAD`**, correct even
  after the creator rebases a line.
- **What the clone tracks**: the creator's files only, `package.json`, `shared/`
  and `workspaces/`. `openclaw.json` (this machine's config, which the Gateway
  is reading) and `.state/` (the databases and runtime files) are local and
  ignored in `.git/info/exclude`: an update's save must not take the config from
  under a running Gateway or copy hundreds of MB of SQLite, and `git status`
  stays fast. Saves still hold them: a save adds them to its own tree explicitly
  (§4.6). Publishing never can: it builds commits only from the exported parts
  (below), so nothing local reaches the creator's repository whatever git tracks
  here.
- **Repository config, set when it's cloned**: `core.autocrlf=false` (a CRLF
  page would differ from every base), `core.longpaths=true`,
  `fetch.fsckObjects=true`, no signing, a local identity.
- **Our git calls** go through one runner shared by the scripts and the plugin:
  the shipped git (`git/`, else the system's, §2), inherited `GIT_*` variables
  stripped, the repository pinned (`--git-dir`), `--literal-pathspecs` (a file
  called `happy[2].webp` is a name, not a pattern), and creator paths containing
  `..` refused.
- **Progress** (clone, fetch) is git's `--progress`, read by the process that
  runs it (the web server) and served from memory to the page polling it.
  Concurrency is git's own locking: a second writer fails with git's error
  rather than corrupting anything. Git holds a lock for moments, so one older
  than ten minutes was left by a power cut and is deleted before we write
  (`clearStaleLocks`), but never while a save or load is under way: a big one
  holds its own as long as it takes.
- **Disk**: a clone holds each picture twice (an object in `.git` and the file),
  about 2 GB for 1 GB of art. Later: sparse checkout with pictures served from
  git, and a shallow history back to the release the world stands on.

**Publishing** (creators, later), in this order:

1. **Update first**, as "Update my game" does (§4.7), so the creator's world
   stands on the published tip. The review then shows only what this playthrough
   adds, plus the parts where it and the published pages disagree; removing
   something published is a choice made there, never a side effect.
2. **Build fresh commits from the exported parts**, never a branch of the
   playthrough: timeless parts onto `main`'s tree, `git commit-tree -p <tip>`; a
   checkpoint's minds and `scene.json` as a whole new tree (a checkpoint is a
   snapshot of minds: its tree is replaced, not merged). Branching off the
   playthrough and deleting what isn't wanted would publish everything deleted,
   in history.
3. **Release**: bump `version`, tag `main` (annotated, with the notes), rebase
   the checkpoint stack onto it (`git rebase --update-refs main` from the
   deepest chapter; a tree of "if" branches needs a small script), push `main`,
   the tag and `checkpoint/*` (force), nothing else.
4. **The creator's world then stands on the published commit**: `play` moves
   there and their working changes stay, minus what was published. Nothing local
   reaches the remote.

```
remote main:          M1 ── M2 ── R5            R5: release 5 (tag v5)
checkpoint/chapter-1:              └ A1' ── A2'  rebased onto R5
checkpoint/chapter-2:                       └ B1'  rebased onto chapter 1
a player's world:     play = B1 + uncommitted changes
  after updating:     play = B1' + the same changes, merged page by page
```

**Sources**: which worlds a copy offers is a list of providers
(`apps/kazusa/world-sources.json`): `git` repositories, and the registries to
ask ([registry](registry.md)). The setup guide lists them by peeking at each
one's `package.json` (`list`, a shallow clone with no file contents) and clones
only the one picked. No repository is listed now, so setup offers `starter` and
what the registries have. Kivotos was given to openrp.ai's registry, so it lives
in `openrp-worlds` on GitHub; copies from before 0.12 follow GitHub's redirect
from `f1yingbanana`, where nobody may make a repository of that name again.

**Git itself**: the real `git` binary (shipped in the installers; macOS needs
the developer tools). Without git, a world can't be set up or updated.

### 4.6 Saves and loading

Built 2026-11-23 (below). Decided with the user: no autosave before a load
(loading is a choice the player made); one autosave slot for the last clean stop
and one for before an update. Asking the system agent to update from the client
(the notice or Settings → Updates) first asks whether to save into that slot
("Before update to <version>", named from the downloaded release); asking them
in a chat updates without one. That save is the only undo of an update (§4.7):
`world_update` keeps nothing of its own.

- **A save is a commit off to the side** on its own ref
  (`refs/saves/<UTC time>`, `refs/saves/autosave`, `refs/saves/before-update`):
  its **parent is `play`**, the creator's commit the world stands on, and its
  tree is the whole local state: the world folders as they are (`package.json`,
  `shared/`, `workspaces/`, added by name so nothing else of the folder, such as
  `.state/.env`, can get in whatever git ignores), `openclaw.json`, and the
  databases (every `.state/**/*.sqlite` outside `cache/`, `logs/`, `media/`,
  `tmp/` and `worktree-projections/`, but not the memory search's cache), the
  last two added with `git add --force`. Built with a temporary index
  (`saveGame`), so `play`, the real index and the files are untouched. What the
  save is lives in trailers of its message: `Kind: save|autosave`, `Name` (only
  when the player gave one), `Sim-Time: <ms>` (the clock as the Gateway kept
  it), `World-Version`, `Branch` (the line of the creator's history followed:
  `main` until checkpoints, §4.7) and `Kazusa-Version` (`git describe` or the
  installer's `VERSION`); the subject is only for `git log`. A ref without
  `Kind` isn't a save and isn't listed. The dialog shows both versions and warns
  before a load when they differ from what runs: a save from another Kazusa
  release (commits past it don't count) may not load correctly, and one from
  another world version takes the world back to it. `play` itself never gets a
  local commit, so an update's base stays `HEAD`.
- **Only with the Gateway stopped**, run by the process that owns it
  (`scripts/dev.mjs`; the cloud host later). The frontend's command
  (`scripts/world.mjs save|load`, `POST /saves`, the owner only) writes
  `.state/kazusa/save-request.json`; `dev.mjs` sees it and moves it through its
  phases (`waiting`, `pausing`, `stopping`, `saving` or `loading`, `starting`,
  `done` or `failed`), which `GET /saves` reports. A save pauses the clock first
  (through the Gateway's own `/kazusa/clock`), then stops only the Gateway as a
  full stop would (its stdin lifeline: running turns finish, anything frozen on
  the paused clock lets go), saves, starts it again (with every start-up step,
  since a loaded save's config is from then) and puts the old speed back. A load
  leaves it paused, as every start is, and drops why the saved clock was held
  (`KAZUSA_LOADED_SAVE`, read by the clock). Done means Kazusa's routes answer,
  not just the port: about 20 s on a small world. The frontend stays up
  throughout. Requests are picked up once the Gateway has started; one that
  Kazusa stopped in the middle of is finished at the next start (a load or save
  done again) or marked failed. A load that fails after it began replacing files
  stops Kazusa rather than run half one game and half another; the next start
  loads it again. Done only once the world answers; otherwise failed. Never copy
  a database from outside a running Gateway: its own checkpoints write the main
  file while the copy reads it.
- **Before committing**: the Gateway exited with code 0 (otherwise nothing is
  saved or loaded); every leftover `-wal` is checkpointed
  (`PRAGMA wal_checkpoint(TRUNCATE)` through `node:sqlite`). `-wal`, `-shm` and
  lock files are never saved. Read the clock before checkpointing: even a
  read-only open leaves a new log beside the file.
- **Load**: every database of the game being left goes with its logs (an old log
  over another database corrupts it, and one the save lacks isn't the save's),
  untracked world files go (`git clean` of the world folders), the save's tree
  is checked out over them (`read-tree -u --reset` from `play`'s index), `play`
  moves to the save's parent with the index there (the save's differences are
  working changes again), and what belongs to the machine, read before, is
  written back over the save's: all of `config_machine_state` (provider keys and
  their health, model catalogs, update checks) and Kazusa's settings stores
  (`models`, `embedding`, `contextSettings`, `simulationSettings`). What can't
  be written back is reported as a warning, shown once after the reload. The
  memory search's vectors (`kazusa/memory-vectors.sqlite`, keyed by each text
  and model) are neither saved nor touched. No autosave first. Not split yet:
  `openclaw.json` comes back whole from the save, the cast (`agents.entries`)
  with this machine's Gateway, provider and tool settings.
- **Not while an update is open** (its report exists): saving and staging
  refuse, and a load drops a leftover report, since no save holds one.
- **Saves stay on their version.** A save made before an update sits on the old
  release; loading it puts the world back there, and the update is offered
  again. Saves are never rebased: there's nothing to rebase.
- **Updating with saves**: the before-update save first, if the player wants it.
  "Undo the update", before or after `finish`, is then "load that save",
  databases included (positions, chats); loading also drops an open update's
  report. Saving waits while an update is open; loading doesn't.
- **Deleting a save** deletes its ref and runs `git gc --prune=1.hour.ago`:
  database versions no other save holds are freed (about 7 s on a 1 GB
  repository; the Gateway may run); an hour's grace keeps a save being written
  or a download under way whole, and what it spares goes at a later delete.
  Requests from two tabs at once are queued by the frontend's route; git's own
  locks keep its refs and index safe. **When**: the autosave slot holds the
  world's start until its first clean stop (`autosaveStart`, from `dev.mjs`
  before the first Gateway start of a world that never ran: the release, the
  config, and the shared database holding only the keys setup saved), then every
  clean stop writes over it (a Windows Ctrl+C may not exit 0); and "Save now". A
  world that ran before this was built has no start save.
- **Replaced saves** (each stop's autosave, a before-update save) are freed at
  every start, before the frontend and the Gateway, so nothing else of Kazusa's
  is using the repository (`freeReplacedSaves`, from `dev.mjs`): a check that
  every listed save is whole, then `git prune --expire=1.hour.ago`, two minutes
  at most, the rest at the next start. `prune` rather than `gc`: it needs no
  free disk and repacks nothing, so what an earlier `gc` packed stays until a
  save is deleted. Git keeps what a ref, reflog, index or work tree reaches. It
  doesn't run while a world update, or a merge or rebase by hand, is open.
  Anything new that keeps an object by ID in a file, not a ref, for longer than
  an hour needs its own check there. Git's own automatic clean-up is off
  (`maintenance.auto`): it repacks, which a full disk has no room for.
  `git config gc.pruneExpire never` in the world keeps everything (or a time,
  such as `2.weeks.ago`, that long), until a save is deleted.
- **The dialog** (top bar, beside the clock, the owner only): one click opens
  it; Save takes an optional name. Autosaves come first, titled Autosave with
  which one beside it (World start, Last stop, Before update to <version>), and
  can't be deleted: they're slots, written over. The player's saves follow,
  newest first, titled by their name, else by the simulation time then. The
  simulation time (a globe) and when it was saved (a clock) each say which they
  are in a tooltip; then the world version, branch and Kazusa version. Load and
  Delete are confirmed in place. A list, not slots: there's no limit to fill.
  While a save or load runs the dialog can't be dismissed, shows the phases, and
  a page opened meanwhile opens it too. After a save everything is refetched;
  after a load the page reloads.
- **Several playthroughs** (later; a chapter started fresh beside a game in
  progress): saves are named per playthrough
  (`refs/saves/<playthrough>/<name>`); switching autosaves the current one and
  loads the other's latest.
- **Storage**: git stores each distinct database once and each changed one as a
  full compressed copy (`.gitattributes`: `*.sqlite binary -delta`; git finds no
  delta between SQLite versions, and repacking them is slow for nothing). Agent
  and shared databases gzip about 4:1; a save of a world with every database
  changed (51 characters, 573 MB of SQLite) is about 150 MB.
- **Never saved**: `.env*`, `*.key`, `logs/`, `cache/`, `tmp/`, `media/`,
  `worktree-projections/`, `kazusa/system-agent.json` (rebuilt each start),
  `openclaw.json.bak*` and anything else at the top of the folder, and
  `kazusa/memory-vectors.sqlite` (a cache).
- **Provider keys** are one row of the shared database (`config_machine_state`,
  `authProfiles.store` in `state/openclaw.sqlite`), kept over a load with the
  rest of that table; a save holds them too, and nothing with a save in it is
  ever pushed.

### 4.7 Updates and chapters

Agreed 2026-11-14.

- **A playthrough follows one line**: `main` for a game started at the
  beginning, `checkpoint/<id>` for one started there. Its version is the release
  `HEAD` is on (`git describe --tags`).
- **Checking**: `git ls-remote --tags --heads origin`, hourly in the client and
  from Check again, only for whoever may change this machine (the local owner,
  who alone gets the check, the notice and the buttons). New when the followed
  line has moved past `HEAD`: for `main`, a version tag newer than `HEAD`'s; for
  a checkpoint, its tip (it moves only at releases), labelled with the newest
  release. The client shows "Kivotos 0.5.0 is out · 1.1 GB · Release notes ↗";
  the link is built from `origin`'s URL and the tag. Git can't tell a release's
  size without downloading it, so **the size is the one piece from GitHub's
  API**: the file lists of `HEAD` and the release
  (`git/trees/<sha>?recursive=1`, two calls), summing the files the release has
  that `HEAD` lacks. Display only: rate-limited or off GitHub, it's simply not
  shown.
- **Downloading**, once the player says so:
  `git fetch --progress origin tag v0.5.0` (or the checkpoint's branch), nothing
  else, with a minimum-speed limit so a stalled fetch fails. **The progress
  bar** is git's own `--progress` (receiving, then resolving), read by the web
  server that runs the fetch and served from memory to the page; setup's clone
  shows the same bar. Git counts objects, not bytes, so the bar moves unevenly
  when pictures vary in size. "Ready" is a newer local tag (or tip) than
  `HEAD`'s; its notes are the tag's message, already local.
- **Updating** (`world_update`, the system agent, clock paused) is
  `git pull --rebase --autostash` in effect, with our page merge doing the
  "pop":
  1. The player's save first, if they want one (§4.6): the client offers it;
     asked in a chat, the system agent updates without one.
  2. Merge **page by page** (`merge.ts`: each frontmatter key, the lead, each
     `##` section; `## Notes` and `## History` union; a character's own fields
     win on her pages), base = `HEAD`, theirs = the release, ours = the files,
     and write the result: pages, the release's pictures (`git restore`),
     deletions. Both sides changed a part differently: this world's version
     stays and it's reported. A card for a place gone everywhere is dropped if
     it holds nothing the character wrote, otherwise orphaned.
  3. Move `play` to the release with the index there: what differs from it is
     the game again.
  4. The system agent resolves conflicts and orphans in the world's files
     (`show` reads either version of a file), then `finish`: the map must load,
     and stranded characters are re-homed. Nothing committed on `play`. `play`
     moving last tells an interrupted `apply` apart: loading the save, or
     applying again, settles it.
- **The base is `HEAD`**, so a creator rebasing a checkpoint stack doesn't
  matter: the old `HEAD` is exactly the commit the files were built on, and it's
  in the world's own repository even after the remote drops it.
- **Merge, not rebase, of the player's side**: the player has no commits, so
  there's nothing to rebase and no merge commit; the number of checkpoints
  doesn't matter, since a player follows one line. When saves exist they stay on
  their release and are never rebased (§4.6).
- **A release that changes no world file** (only the checkpoint list, say) moves
  `HEAD` with nothing to merge.
- **No migration**: worlds an older Kazusa made aren't updated; their players
  start a new world (§3).
- **Later or sibling checkpoints** are never merged into a game in progress
  (another week); they're offered as "start it fresh", a new playthrough from
  the checkpoint (§4.6), the current one kept.
- **Story beats** (later): story items the creator marks reach games in progress
  as dated `told by` notes, `(news)` History lines or plans, and characters take
  them as news.

### 4.8 Roadmap

1. **Worlds as clones, updates over git** (§4.5, §4.7): setup clones; check,
   download and update as above; older worlds start again.
2. **Saves and loading, locally** (§4.6): the Gateway-only restart on request,
   saves on their own refs, autosave on stop and before updates, the top bar's
   dialog, load. Built.
3. **Publish and checkpoints** (§4.3–§4.5): the review, releasing (version, tag,
   rebasing the stack), consolidation and `scene.json`, "Start Chapter N".
4. **The cloud**: the host owns the Gateway and runs the same module and
   requests; remotes on the platform.
5. **Story beats, seeded chats.**

### 4.9 Open

- Story beats in the first chapters release, or fresh starts only.

### 4.10 Status

Built 2026-11-14 (PR #70) for `main` only: setup clones, checking, downloading
with git's progress, the update (merge, move `play`, `finish`; its own
files-only save and `restore` were replaced by the player's save on 2026-11-23),
Start a new world for an older Kazusa's world (§3), and the release notes link
(§2). One difference from §4.7's wording: an update doesn't check out the
release; it writes the merge into the files and moves `play` and the index to
the release, which leaves the same result without rewriting every file.

Saves and loading built 2026-11-23 (§4.6): Save now, load, delete, one autosave
slot at every clean stop, one before an update when the player asks for it, this
machine's keys and settings kept over a load.

Publishing `main` to a registry built 2026-12-23 (§2), without checkpoints or
the review.

**Later**: splitting `openclaw.json` between the save and the machine (§4.6),
checkpoint branches and a playthrough's followed line, "start it fresh", the
disk savings, and worlds off GitHub (no size shown).

## 5. Known edges

- A `package.json` makes npm treat `world/` as its own project root: `npx`
  inside it doesn't find the repo's binaries. Call
  `../../../node_modules/.bin/openclaw` from `world/`.
- `kazusa.config` applies once, at setup; to change a running world's settings,
  edit `openclaw.json` (or ask the system admin), not `package.json`.
- Setup needs the internet: listing peeks at each world's repository, and the
  one picked is downloaded (Kivotos is about 75 MB, mostly stickers).
- An update replaces the live `package.json` with the template's: a fork's own
  `name`, `author` or `version` would be overwritten. Fine while worlds don't
  fork; §4.5 resolves it (a fork merges, it isn't replaced).
