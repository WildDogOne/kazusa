# World registries

A registry is a site that lists worlds and takes new ones. Kazusa knows none of
them by more than an address: whatever a registry is called, and wherever it
keeps its worlds, it says itself. Kazusa's side is `scripts/registry.mjs` (the
protocol) and `scripts/world.mjs` (what's done with it).

`registries` in `apps/kazusa/world-sources.json` names the ones a copy asks,
each an origin; `KAZUSA_REGISTRIES` (separated by commas) takes its place, for a
registry being built. Addresses are https. One on this machine may be http, and
only a registry on this machine may name such an address.

## Finding one

`GET <origin>/.well-known/kazusa-registry.json`, plain JSON:

```json
{
  "name": "Harbor",
  "worlds.v1": "https://harbor.example/api/worlds",
  "publish.v1": "https://harbor.example/api/publishes",
  "limits": {
    "all": { "files": 50000, "bytes": 1073741824, "each": 104857600 },
    "page": { "files": 5000, "bytes": 26214400, "each": 51200 }
  }
}
```

An address may be relative to the origin. This file may redirect, three times at
most and never to this machine; the addresses in it may not. A registry that
takes no worlds leaves `publish.v1` out. A change that an older Kazusa couldn't
read gets a new key (`worlds.v2`) beside the old one.

`limits` is how much a world may have for the registry to take it. How much to
host is its own choice, so Kazusa has no numbers of its own. `all` is every
file, `page` the World Wiki, `memory` what characters know, and `settings`,
`picture` and `voice` as in the table below. Each may say how many `files`, how
many `bytes` together, and how big `each` is. Kazusa leaves out a file that's
bigger and names it, and says so before it uploads anything when the whole is
over. With no `limits`, or in a way Kazusa doesn't know, the registry refuses by
itself. It has to check them again either way: an upload can hold anything.

Everything else answers `{ "data": … }`, or an error status with
`{ "error": { "code", "message" } }`. `message` is shown to the player as it is.
A request that got no answer is sent again, so each must answer the same the
second time.

## `worlds.v1`

| Request             | Answer                                            |
| :------------------ | :------------------------------------------------ |
| `GET`               | Its worlds, best to show first, 100 at most       |
| `GET ?search=words` | Those that match                                  |
| `GET ?page=<url>`   | The one whose page is at that address, or nothing |
| `GET /<id>`         | One world; 404 when it's gone or not shown yet    |

A world:

| Field                         | Meaning                                                       |
| :---------------------------- | :------------------------------------------------------------ |
| `id`                          | Lasting, letters, digits, `-` and `_`; its address may change |
| `name`, `description`, `page` | What people read, and its page there                          |
| `cover`                       | A picture's address, or null                                  |
| `repository`                  | Where git fetches it, without signing in                      |
| `version`, `commit`           | The newest released version, and exactly its files            |
| `includes`                    | `code`, `skills`, both or neither, for the warning            |
| `explained`                   | Where an AI review says what all of those do, or null         |
| `madeWith`                    | `kazusa.madeWith` of its `package.json`, or null              |

Kazusa writes its own release in `kazusa.madeWith` when it publishes, such as
`0.12.0`. One that's older than that says so before a world is started or
updated, and to update Kazusa first (`newerKazusa` in `src/world/versions.ts`).
It never refuses. A copy between releases counts as the last one, and a world
that doesn't say gets no warning.

A version is three plain numbers, such as `1.2.0`: no `v`, no suffix, no leading
zeros, nine digits each at most. They compare as numbers, so `1.10.0` is higher
than `1.9.0`.

Setup shows the first four worlds of each registry beside the listed ones, and
takes the address of any world's page (`KAZUSA_WORLD` too, whichever of its
addresses it is): the site at that address is asked whether it is a registry,
listed here or not. So a world shown there needs a `page` on the registry's own
origin that doesn't end in `.git`, and isn't shown without.

Of what `?page=` is answered with, Kazusa takes the world whose `page` is the
address, and one that sends its whole list whatever it's asked has the right
world found in it. A slash at the end doesn't count, nor what follows a `?` or
`#` that no `page` has. A registry may also answer an address that stays when
the page moves (`https://harbor.example/start/<id>`): with that world alone, and
its `id` as the address's last part, in any case. Anything else is no world.

**Only `commit` is ever used.** Whatever else is in the repository (a branch, a
tag, a later push) is no version until the registry says so. Kazusa fetches that
commit, checks every file of it (below) before any is written out, and only then
tags it `v<version>`, and names it under `refs/kazusa/released/` too: those
alone count here, since its creator may make version tags of their own. From
there an update is like any other world's ([worlds §2](worlds.md)): the player
is told, and chooses.

`kazusa.installed.registry`, `kazusa.installed.world` and
`kazusa.installed.page` in the world's git config say whom to ask for newer
versions, and which world setup shows as this one. A world that's gone from its
registry goes on here as it is.

## `publish.v1`

1. `POST` with
   `{ name, description, contents: { characters, pages, pictures, voices, bytes }, world, from }`,
   where `world` is the ID from the last time, or null. `from`, when there is
   one, is the public repository the world came from: only what its creator's
   Kazusa says, for whoever reviews it. The answer is `{ id, secret, page }`;
   `secret` goes with what follows as `Authorization: Bearer`.
2. The creator opens `page`, signs in, confirms, and gets a code of at most 8
   letters and digits, which they type into Kazusa. The code goes from the
   registry to Kazusa and never the other way: without it, a link somebody sent
   them could publish a stranger's world as theirs.
3. `POST /<id>/upload` with `{ code }`. A wrong one is the error
   `kazusa_publish_code_wrong`, and may be tried again. The answer is
   `{ world, repository, key, package, last, parent }`: where to push, a
   short-lived key for that repository alone, the name its `package.json` must
   have, and the last version and its commit, which this one goes on top of
   (both null for the first). After a version it refused, a registry may give
   the commit of the one before as `parent`, and the refused one's number as
   `last`, which leaves it out of the history. Asking again gives a new key and
   ends the last.
4. Kazusa pushes one commit on `parent` to `main`, straight to `repository`, its
   version in its `package.json`. It never pushes a tag. The key goes in git's
   environment, never on a command line or in a file.
5. `POST /<id>/finish` with `{ commit, version }`. The registry ends the key,
   checks the files by the same list, and answers `{ status, version, page }`:
   `released`, or `reviewing` when a person looks at it first. A version that
   isn't three numbers, isn't higher than the last or isn't the one in
   `package.json` is refused, and its creator is shown the error's `message`.
   When the same commit is asked about again, the registry answers before it
   checks the version, which is the last one by then. That answer may name a
   later version, so Kazusa keeps to the one it sent.

Kazusa works the version out (`nextVersion` in `src/world/versions.ts`): `1.0.0`
first, then the next major when a page of the World Wiki is gone or renamed,
minor when one is new, and patch otherwise. Its creator can type another before
publishing, and one that isn't higher than the last goes nowhere. The last is
the last one sent from here, when that goes on from the one the registry lists:
it's waiting for approval, or was refused. One they didn't type is worked out
again from the last version the registry names.

Once the registry took it, the world stands on that version like any copy of it
(`standOnPublished`): tagged, `play` on it, and `kazusa.installed` naming it.
Commits and version tags its creator had made by hand stay under
`refs/kazusa/own/`. So a creator can go on from another machine, or from a fresh
copy started from their world's page, and each machine is offered what the other
published as an update. `kazusa.published.registry` and `kazusa.published.world`
say where the next version goes.

A copy without `kazusa.published` may be somebody else's. When it was started
from a registry, its next version goes to the world it was started from, never
to a new one, and the registry refuses anyone but its creator at step 2. Kazusa
can't tell who that is before.

A version replaces all of the last one, so one from a world that doesn't go on
from `parent` (`goesOnFrom`) undoes what was published since. Kazusa asks
`worlds.v1` before it starts, and holds `parent` against `play` before it sends
anything, and warns its creator. They update first, or publish anyway: that one
still goes on top of `parent`, whose changes stay in the history and nowhere
else. It holds only for the version they were warned of (`publish` with its
commit), so another that came out meanwhile is another warning. `parent` may be
in review, and shown to nobody: Kazusa then fetches it with the upload's key, so
there's an update to take. From then on that machine counts it as the newest,
though the registry lists the one before (`newestKnown`).

`refs/kazusa/sent` is a version whose answer never came. The world goes on from
it too, but only while it has the files that were sent. Those are read long
before the code is typed in, so `refs/kazusa/publishing` is set before the first
is read. One sent on top of a version without its changes doesn't go on from
that one, which `refs/kazusa/over` names: until it's out, that's still a
warning. Loading a save or taking an update drops all three (`leaveSent`):
nothing is sent then, and a version already sent isn't stood on, so it comes
back as an update. They are changed together with `play` in one git transaction,
and one left by a crash stops nothing. Publishing can't be cancelled while the
registry takes a version, when nobody could say whether it's out.

How each character started is kept here and goes with every version
([worlds](worlds.md), `.start/`). For someone who slept before Kazusa kept that,
their own pages go as `parent` had them, or as the last version sent from here
did when `parent` is one before it, or as this world's own version did when that
goes out without `parent`'s changes. Before any version, they go as the starter
Kazusa comes with has them. So publishing from another machine keeps what
characters were published knowing. They never go as a commit the creator made
has them: that may hold what a character lived through, and can't be taken back.

The creator's world keeps its original pictures and settings, and stands on the
version without what they hide. An update reads a file that differs the way
publishing would (`publishedId` in `world-update/plan.ts`): when that's what the
world stands on, it wasn't changed here. What was never sent, such as a cloned
voice, stays when its settings are updated.

## Worlds already on GitHub

A world cloned from a repository, or whose creator keeps it in one, can be
published like any other. Publishing says where it came from and to go on only
if it's theirs. Its first version here goes on from the highest number released
there (`releasedAt`), since copies from there take only a higher one, and
`kazusa.published.from` keeps the old address, so a later version is higher than
the last one released there too. Until the first is there, in review or out, the
world goes on getting updates from its repository (`kazusa.sending`), so an
upload that fails costs nothing. If the answer never came, it finds that version
once it's out.

**Bringing the players over.** Copies of the old repository keep asking it for
updates. Its creator releases there once more with

```json
{ "kazusa": { "movedTo": "https://harbor.example/me/a" } }
```

in `package.json`. A copy that takes that version asks the page's registry from
then on (`findMoved`, `moveTo`), and only once a version from there is here and
checked. So it moves with the first version there that's higher than its own:
right away, or, when that last release took as high a number, with the next one
there, which is always higher. Until then it has all there is. It keeps its
game: nothing but where updates come from changes. A Kazusa before 0.12 ignores
`movedTo` and stays where it is until it's updated itself.

**Giving the repository itself to the registry** suits a world too large for one
upload, or with many copies in versions that don't know `movedTo`. GitHub sends
the old address on to the new one, for git too, so every copy goes on as it was,
with nothing released and no Kazusa updated. That holds only while:

- nobody makes a repository, or a fork, at the old name: that ends the redirect
- the new repository stays public, and keeps its version tags

It's done by hand, by the owner of both ends:

1. Move out what isn't the world (tools, other branches, open pull requests).
   Everything left becomes the registry's.
2. Transfer the repository on GitHub, and check that `git ls-remote --tags` on
   the old address still answers.
3. Have the registry list it, at the version and commit it's on, as one it was
   given, so that it never deletes a version or hides the repository
   ([openrp.ai's steps](https://github.com/openrp-ai/openrp/blob/main/.agents/skills/openrp/references/api.md#a-repository-given-to-us)).
4. In the creator's own world, set `kazusa.published.registry`,
   `kazusa.published.world` and `kazusa.published.page` with `git config`. The
   next version is then an update of that world.
5. If `apps/kazusa/world-sources.json` lists it, take it out once the registry
   does. Until then, setup shows a world that's in both once.

## From plain files

`worlds.v1` works from any static host, with no program behind it. Its address
ends in a slash, such as `https://harbor.example/worlds/`, so that it isn't sent
on to one that does:

- `.well-known/kazusa-registry.json`, without `publish.v1`; GitHub Pages leaves
  out folders with a dot unless an empty `.nojekyll` is beside them
- `worlds/index.html`: the list, as JSON whatever its name
- `worlds/<id>`: each world, which its copies ask for newer versions

The host ignores `?page=` and sends the list. Its own page for a missing file
will do as a 404. The worlds' files are in git repositories elsewhere.

## What a world may have

`src/world/release-files.ts` has the rules, held twice: to what goes out, and to
what comes in from a registry. A registry holds its own copy and should refuse
the rest too. Anything in the world's own folders may go. What Kazusa reads
settings from has to be what it knows.

| Files                                                                                           | Kind       | What's in them                                                                       |
| :---------------------------------------------------------------------------------------------- | :--------- | :----------------------------------------------------------------------------------- |
| `package.json`                                                                                  | `settings` | Listed fields only; `renames` only from page ID to page ID; plugins only in `shared` |
| `shared/wiki/**.md`                                                                             | `page`     | Up to 4 KB of front matter                                                           |
| `MEMORY.md` and `wiki/{characters,concepts,entities}/**.md` of each character                   | `memory`   | Up to 4 KB of front matter                                                           |
| `stickers.json`, `portraits.json`, `backdrops.json`, `voice.json`                               | `settings` | Known fields only; voices only a provider's                                          |
| Cover, display pictures, stickers, portraits (their `bodies/` and `patches/` too) and backdrops | `picture`  | WebP, PNG or JPEG                                                                    |
| `voice/reference.wav`                                                                           | `voice`    |                                                                                      |
| `skills/` of the world and of each character                                                    |            | Anything                                                                             |
| Anything else in `shared/` and `workspaces/<id>/`                                               |            | Anything                                                                             |

All are plain files, no links or programs. What comes in from a registry is held
to these rules, but to none of its `limits`: once it lowered one, worlds it had
taken before would stop working.

**Never**, whatever the table says: diaries (`wiki/days/`), stories
(`wiki/stories/`), `shared/stats.json`, databases and `openclaw.json`.
`shared/memory-vectors.sqlite` is the one database that may, since it only saves
embedding the pages again.

Pictures go out as only the parts of their files that draw them
(`src/world/plain-picture.ts`): where a photo was taken or the words an image
model was given stay behind, and nothing is drawn again. A recording goes out as
only its sound, and the name of the file it came from stays behind too. No name
may be one Windows keeps for itself, such as `aux.md`.

**Code and skills are warned of until they're explained.** They act on their own
on the machine of whoever starts the world, so `includesOf` works out which of
the two it brings, a registry says so in `includes`, and people read it before
they start the world or update it. Code is any file whose name isn't a known
kind of data, and any plugin the manifest loads; in an update, also any file in
a plugin's folder. Skills count wherever OpenClaw reads them, and so does a page
it has a character's AI go by, such as `workspaces/<id>/AGENTS.md`.

With `explained`, a registry says that an AI reviewed all of that in this
version, and tells people what it does. The warning is then a notice that leads
to that page. Without it, as for every world from a repository's own address,
the warning stays, and says nothing of a review: nobody knows whether there was
one. Any site can be a registry, so only one this copy asks is believed. Kazusa
keeps the page in `kazusa.<commit>.explained`, so it holds for that version
alone, and drops it when the registry takes it back. A registry answers only for
its newest version, so an older one that waits here keeps its page.

`kazusa.config` is still held to a list: a setting such as
`memory.embedding.baseUrl` would send players' keys elsewhere, and no warning
says so. Plugin settings under the ID `kazusa` are left out for the same reason.
