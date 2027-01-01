---
name: world-building
description:
  "Create or edit characters, their stickers and voices, seed the World Wiki or
  a character's personal wiki, create or change places, define the world's
  states (a mood, health, how one person regards another, a chapter) and set
  their values, write skills every character can use, and give yourself new
  skills or tools. Use when the user asks to add someone to the world, change
  who a character is or what they remember, label or fix stickers, write lore,
  add to the map, track a value on characters or change what someone is wearing,
  give someone a voice, teach characters how to do something, have you learn
  something or use a tool you lack."
---

# Building the World

Everything here is a Markdown edit with your file tools, except one line of
`openclaw.json` and the world's states (`shared/stats.json`, and `set_state` for
their values). Requests come from the user only.

For one character, place or page, this skill is enough. For anything bigger (a
whole world, a region, a faction, many characters, building from a wiki), read
`world-project` first: it covers how to do that across many runs.

**A character is one page: theirs in the World Wiki.** It is who they are, and
they read all of it on every turn; others see as much of it as they know them.
Workspace `IDENTITY.md` and `SOUL.md` files are no longer read: never write
them. The user edits all of this in the app's **Wiki**: a character's page with
its Memory, Looks and Stickers tabs, places, lore and the Backdrops folder. It
writes the same files you do, so a fix they can make themselves, a picture above
all, is quicker there; say so when it helps.

**Read `shared/wiki/INDEX.md` first.** It is the world's front page, written for
you and for the people who build the world: what the world is and at what
moment, the player, where the lore starts, the shape of the map, the cast, and
the conventions this world keeps. Characters never read it and the memory index
skips it, so it is only a guide; the folders are the full listing. Keep it high
level, and update it when you change something it describes (a new district, a
new group, a convention, the counts). A world without one gets one when you
first build it out.

## Two wikis

- **World Wiki (`shared/wiki/`)** is what is true. Characters never write it
  directly.
- **Personal wiki (`workspaces/<id>/wiki/`)** is what one character believes. It
  can be wrong, and only they ever see it.

Put a fact in the world and a character's opinion of it in their wiki. Never
copy world text into a personal page, and never give someone a page they
couldn't know.

| What                 | Where                              |
| :------------------- | :--------------------------------- |
| Person: who they are | `shared/wiki/characters/<id>.md`   |
| Anything else        | `shared/wiki/concepts/<id>.md`     |
| Lore, events, rules  | `shared/wiki/concepts/<id>.md`     |
| Goals and plans      | `workspaces/<id>/MEMORY.md`        |
| Their view of people | `workspaces/<id>/wiki/characters/` |
| Places they know     | `workspaces/<id>/wiki/concepts/`   |
| Their own theories   | `workspaces/<id>/wiki/concepts/`   |

A page's id is its filename, and a personal page uses the same id as the world
page it is about. Before writing a new kind of page, `ls` the folder and `read`
one or two similar pages. Older pages may use older fields; match the formats
below for anything new, and don't rewrite old pages unless the user asks.

Write pages without em dashes (—) or centre dots (·): characters pick them up
and their speech stops sounding like people. Use a comma, a full stop, brackets
or a spaced hyphen ( - ) instead.

## When a change takes effect

| Change                                                      | Takes effect                                |
| :---------------------------------------------------------- | :------------------------------------------ |
| Personal wiki, `MEMORY.md`                                  | That character's coming turns               |
| Their World Wiki page                                       | Coming turns, and the client's next refresh |
| Adding to `agents.entries` in `openclaw.json`               | By itself, but it can interrupt your turn   |
| Any place, or a `home` on a character card                  | Within a second, once the map loads         |
| Concept pages                                               | Coming turns                                |
| A character's `stickers/`                                   | That character's next turn                  |
| `shared/stats.json`, or a value set with `set_state`        | Coming turns                                |
| Anything under `shared/skills/`, or a character's `skills/` | Within a second; their next turn            |

**A broken map still loads, without the broken parts.** A page that doesn't
parse is left off the map; an unknown `parent` puts the place at top level; a
connection to an unknown place, or one declared on both pages, is ignored; an
unknown `home` leaves them homeless; places with no way to the rest can't be
reached. After changing a place or a `home`, run `wiki_lint` with no agent: it
names each of these.

**Rename or remove a place with its tools, never by hand.** `map_rename_place`
moves the page and changes the id everywhere (other pages, characters' cards,
whoever is there or on the way). `map_remove_place` takes it off the map: places
inside it move up to its area, connections to it go, links to it become plain
text, homes there and anyone there move to its area. Editing `place_id` or
deleting the file yourself keeps people from being stranded, but leaves every
link to the old id for `wiki_lint` to report.

**Every id is shared.** Characters, places and concepts share one namespace of
ids, and of names and aliases too. Two pages with one id hide each other, and a
generic alias such as "the gate" can send someone to the wrong place. Use
`wiki_lint`, `world_audit` (who's connected to whom), `map_route` (travel times)
and `memory_preview` (what someone would recall) to check your work.

## Creating a character

First decide with what the user asked for:

- **Simulated:** thinks and acts on their own, and costs model calls. Needs
  every step below.
- **Background:** only exists for others to talk about. Needs their World Wiki
  page alone, and no workspace or `openclaw.json` entry.

If the user gave only a rough idea, make the creative choices yourself and tell
the user what you chose. Don't stop to ask.

1. Pick an id in kebab-case, unused in `shared/wiki/characters/`. If other
   characters have a page by that id in `workspaces/*/wiki/`, they already know
   someone by it, perhaps a character deleted since: before you write anything,
   ask the user whether the new character should take over what they remember,
   or use another id.
2. Pick a `home`: a place in `shared/wiki/concepts/`. Create a place first if
   they need their own room.
3. Write their page, `shared/wiki/characters/<id>.md`, in layers: each character
   sees as much as they know them (see Seeding the World Wiki).

   ```markdown
   ---
   name: <Full Name>
   aliases: [<other names they answer to>]
   summary: <One line: all someone who has only heard of them knows.>
   in: { <their club or team>: close, <their school or city>: knows }
   home: <place_id>
   ---

   # <Full Name>

   Who they are, plainly: what anyone who knows them knows.

   ## Profile

   Age, looks, what they do: for those who know them well.

   ## Inner voice

   Known by: <id>

   Temperament, habits, how they talk, how they treat the people around them,
   what they want. Only they know it. This is what makes them distinct, so give
   it the most care.
   ```

   Not their relationships: each person who matters to them gets a page in their
   wiki (below), which is what brings that person to mind and what sleep and
   `remember` keep current. Facts with no field of their own (a birthday, a
   weapon) are lines in the text: Kazusa reads only the fields above.

4. Make their workspace folder, `workspaces/<id>/`.
5. Write `workspaces/<id>/MEMORY.md` and seed their wiki (below).
6. Never create an `AGENTS.md` in a character's workspace. An avatar is
   `avatar.webp`, `.png` or `.jpg` in the workspace root: the user's picture if
   they give one, otherwise one you download and crop yourself (`world-project`,
   Portraits).
7. Message the user with what you made, because the next step can interrupt your
   turn.
8. Last, `edit` `openclaw.json` to add this under `agents.entries`:
   `"<id>": { "workspace": "./workspaces/<id>" }`. Leave the rest of the file
   alone.

Once registered, a character is onstage and costs model calls unless the user
takes them offstage. They start at `home`.

## Editing a character

- **Who they are:** their World Wiki page. Their inner voice is a section
  `Known by:` them alone.
- **What they remember or believe:** their `MEMORY.md` and personal wiki. An
  edit to a belief means they always believed it.
- **What is true of them:** the same page. Other characters' notes that disagree
  stay as they are, unless the user asks you to sweep them.
- **Not in Markdown:** where they are now, their current activity and their
  desires live in machine state. Writing them in a file changes nothing, and
  `home` only decides where someone starts if they have never moved. Tell the
  user what can't be done with files. What they are wearing and the world's
  other states are machine state too, but those you can set: see States.
- **Renaming an id** touches the card, the workspace, `openclaw.json` and every
  page that mentions it (`grep` for the id finds them). Tell the user what it
  would involve before starting. When you rename a place or concept in a
  template that others have copied, also add it to `kazusa.renames` in the
  template's `package.json` (`{ "old_id": "new_id" }`), so their copies follow
  it when they update (see `world-update`).

## Stickers

A character can send a sticker in a chat: a small picture of themselves, from
their own set. Others read a line describing it, built from the labels below, so
the labels are what matters.

```text
workspaces/<id>/stickers/
  happy.webp            # their usual clothes, the ones their page describes
  laughing.webp
  maid-laughing.webp    # another outfit: the outfit's word comes first
  stickers.json
```

```json
{
  "outfits": { "maid": "a black-and-white maid dress and headband" },
  "stickers": {
    "laughing": { "look": "laughing with eyes squeezed shut" },
    "maid-laughing": { "look": "laughing with eyes squeezed shut" }
  }
}
```

- **A name** is lowercase words joined by `-`: an optional outfit word, then the
  mood. Use these moods where they fit: neutral, happy, laughing, excited, smug,
  shy, flustered, sheepish, surprised, confused, worried, sad, crying, annoyed,
  angry, determined, thinking, sleepy. Another plain word is fine when none
  does. Each name is distinct, so never `happy-2`; give the second one a truer
  mood instead. A general sticker's mood never starts with an outfit's word:
  with a `band` outfit, `band-practice` is a band sticker.
- **`outfits`** describes every outfit except their usual clothes, once, as
  someone would see it. Only words declared here count as outfits in a name, and
  a new one takes every picture whose name already starts with it, so choose a
  word none does. Each one is also something the character can change into (see
  States). They are offered the stickers of what they are wearing, or when that
  outfit has none, the ones that name no outfit. So one set without outfits is
  enough.
- **`look`** starts with the mood and says what the face and hands do. It is
  optional, but without it others read only the mood word.
- **Files** are raster images (`.webp`, `.png`, `.gif`, `.jpg`), square, about
  256 px, ideally with a transparent background. The filename without its
  extension is the name.
- **From portraits.** Whole figures in `portraits/`, named the same way, are how
  they are drawn in scenes. When an outfit's portraits differ only in the face,
  they give its stickers too, with no files in `stickers/`. After portraits are
  added, run `node ../../../scripts/picture.mjs pack workspaces/<id>` with
  `exec` from the world's folder: it keeps what they share once, a tenth of the
  size, and finds the square around the face. To move that square, edit
  `placement.<outfit>.sticker` in `portraits/portraits.json`
  (`[left, top, side]` in the portrait's pixels, `""` for the usual clothes). To
  cut one sticker its own way, or from another portrait, give it
  `"cut": { "portrait": "happy", "square": [360, 20, 380] }` in `stickers.json`.
  To drop one of these stickers, give it `"hidden": true` in `stickers.json`.
- Others read "<Name>, <look>, in <outfit>". Describe only what is visible: no
  franchise names, and nothing the picture doesn't show.

**Editing.** Relabel a sticker or describe an outfit by editing `stickers.json`.
`view_image` on a file shows what it really looks like, so check before you
label. You can't download, crop, rename or delete pictures yourself. When a name
must change, or the user wants new stickers, ask them to put or rename the files
in the folder, then label them. A character's sticker habit, such as rarely
using them or favoring one, belongs in their page's inner voice.

## A character's voice

When a voice model is picked (Settings → Models), whoever plays hears each
character's lines in the scenes they watch, in that character's voice. The model
is a hosted provider's (with its key under Providers) or speech.cpp's, which the
user runs on their computer and connects under Providers. Settings → Voice says
whether anyone can be heard and why not, and can have lines translated into the
language the voice speaks before they are spoken (what is read stays as
written). The mood of the face a line is said with goes with it, on models that
take words for how to speak.

A voice is a provider's voice (picked by id, good on all its models), their
recording (heard on any model that clones), or one made from words (which
becomes their recording). `show` says which of these the model in force takes
(`presets`, `clone`, `describe`). A character can have voices from several
providers; on a model with none it takes, they are silent.

```text
workspaces/<id>/voice/
  reference.wav     # their recording, which any model that clones can take
  voice.json        # { "style", "recording", "voices": { "<provider>": … } }
                    # keyed by provider, or maker on OpenRP: "elevenlabs", "openrp/fish-audio"
```

Use `character_voice`; never write these files yourself. Start with `show`: it
says the model in force, the languages it speaks, whether it can clone (`clone`)
or make a voice from words (`describe`), their voice on it, and the model's own
`voices`.

- **`search`**, on a model with a `library` (ElevenLabs' Voice Library), finds
  its most used voices in the language lines are spoken in that match `query`:
  English words for how they sound (`cute anime girl`, `calm deep man`). Read
  the gender, age and description of each, and search again with other words
  rather than settle.
- **`pick`** a voice by id: one of the model's `voices`, or one `search` found.
  Choose by what their page says of how they sound, and by the voice's language
  when it gives one. Give each character their own voice where you can. The user
  can also paste one they found in the library on the Voice tab.
- **`describe`** makes a new voice from `description`, only on a model with
  `describe: true`. Write it in the model's language, about the voice itself:
  age, pitch, texture, how near it feels (`落ち着いた低めの声の大人の女性`). It
  replaces their recording. Make one, then let the user hear it before you try
  again.
- **`style`** is how they speak: a few English words that open every line as a
  cue with the face's mood (`cheerful, energetic` makes
  `[cheerful, energetic, shy]`), which the voice follows and doesn't say. Keep
  it to the manner of speaking, and short.
- **`remove`** takes their voice on the model in force away: the one picked
  there, else, on a model that clones, their recording, which every model that
  clones uses. Voices picked on other models stay.

A character with a voice also sends a voice message now and then, when something
is better heard than typed. One who loves sending them, or never does, has that
in their page's inner voice.

You can't hear a voice: tell the user to listen on the character's page, Voice
tab, where they can play any line with any face. A recording of the character is
the best voice on a model that clones; the user gives one there (5 to 30 seconds
of them speaking alone). Every agent can have a voice, you too.

## Seeding the World Wiki

```markdown
---
summary: <One line on what this is.>
aliases: [<other names people use>]
known:
  everyone: heard of
  <a group that knows it>: knows
---

# <Title>

What most people know, in a paragraph. It is part of [[<another page's id>]].

## <Inside detail>

Detail only insiders would know.

## History

- <date>: Something that happened.
- <date> (news): Something announced publicly.
```

A page has three layers, and each character sees as many as they know it: who
has **heard of** it sees the `summary`, who **knows** it the opening (the text
before the first `##`), who **knows it well** the sections, when one comes up.

- `summary` is one line. Left out, it is the opening's first sentence.
- `known` says who knows it: each group (its id or name) and how well its
  members know it: `heard of` (the summary), `knows` (and the opening) or
  `close` (and the sections). `everyone` is every character, e.g.
  `everyone: heard of` for a well-known school. Only a group can know a page. A
  page with no `known` (a home, a hideout) is known only to those who live there
  or around it, or have been there.
- **Links are how pages relate:** `[[id]]` or `[[id|words]]` anywhere in the
  text (a club's school, a rival, who was there). A character follows a link
  only from a part they can see, so a link in a section only those close to it
  read stays theirs. There is no `parent` for anything but a place's area.
- **Components** make a concept more: `group: true` makes it something people
  are in, which can know pages; the place fields below put it on the map. One
  page can be both (a school you go to and are in).
- A character is in the groups their page lists in
  `in: { night_watch: close, northgate_academy: knows, choir: heard of }`. The
  level is how involved they are, and caps what they get through the group: a
  close member gets all it knows, a member (`knows`) its pages' openings, an
  associate (`heard of`) their summaries. Two members know each other as well as
  the less involved of them, and know it's through that group. `known` adds
  anyone else (`everyone: knows` for a public figure).
- **A secret only some characters know goes on each knower's own page about
  it**, in their words, so it is theirs to forget or get wrong. Never on the
  world page, whose only `Known by:` is a character's inner voice on their own
  page.
- On character cards, set `short_name` when the familiar name differs from the
  first word of `name`. Characters answer to it in group chats. Use aliases for
  additional names they answer to. Keep the full name in the world's preferred
  order.
- Kazusa reads `name`, `aliases`, `summary`, `known`, and on a character `in`
  and `home`, on a group `group: true`, on a place its map fields. Anything else
  is a line in the text, where characters read it.
- An undated edit is a retcon: it was always true. A dated line under
  `## History` is something that happened, and `(news)` after the date makes it
  public.
- `## History` dates must be real (`2026-01-05`). The ancient past goes in an
  ordinary section instead.

## Seeding a character's wiki

Write pages only where the character colors the facts: people they have a
relationship with, strong opinions, misconceptions and secrets. Don't write a
page for everything they could know. A page is their annotation, read beside the
World Wiki page with the same id (as far as they know it): never repeat what the
world page says, only what they think, feel or noted.

**A person** (`wiki/characters/<id>.md`):

```markdown
---
name: <Full Name>
aliases: [<what this character calls them>]
summary: <One line on who they are to this character.>
relation: <a word or two, such as friend, rival or mentor>
learned: always known
---

# <Full Name>

In their own voice, first person: what they think of this person.

## Notes

- <date> (always known, sure): Something they know about this person.

## Open threads

- <A promise or unfinished business.>

## What they think of me

<Their guess at how this person sees them.> (think so)
```

Write **What they think of me** as a real guess, not a mirror of how the
character feels. Each side guesses separately and either can be wrong, which is
where the drama comes from. Relations are words; don't use numbers. For a human
player, name the file after their id without `user:` and add
`peer_id: user:<id>`.

Characters can only text their friends. Two people start as friends when
**each** has a page on the other with `learned: always known`; otherwise they
must meet or send a request. Enemies who know each other would start as friends
too: put `friends: false` under `relation` on either page. `friends: true` makes
friends of two who wouldn't be. So when you add someone, also write the pages
others have on them, and leave out whoever they haven't met.

**A place** (`wiki/concepts/<place_id>.md`). The places a character knows are
exactly the ones they have a card for, so give them their home and everyday
haunts. Anywhere else, they take in the whole description on their first visit.

```markdown
---
place_id: <place_id>
name: <Display Name>
aliases: [<what this character calls it>]
learned: always known
---

What this place means to them, in their own voice.
```

**Their own view or theory** (`wiki/concepts/<id>.md`): `summary`, a
first-person lead and `## Notes`.

**Notes** are one line each, newest first: `- date (source, certainty): text`.

- Sources: `seen it`, `told by <id>`, `overheard <id>`, `read it`, `my guess`,
  `always known`.
- Certainty: `sure`, `think so`, `suspect`, `doubt it`.
- Seeded notes use the world's start date and `always known`.

**`MEMORY.md`** has `## Lately` (who they are these days), `## Goals` and
`## Plans`. Never write where they are, their hunger or their activity there.

## Starting memories for the published world

Everyone in a published world is as they were before play changed them. For
someone with a story or a lesson of their own, that is kept in
`workspaces/<id>/.start/`: a `MEMORY.md` and a `wiki/`, laid out like their own.
Edit those to change what they start with there.

Someone play has changed who has no `.start/` starts as the last published
version has them, or with no memories if there is none. Say so, and don't write
one: what you know of them is from play.

## Files left out of the published world

Settings, Publishing names the files that stay behind because play may have
written them, such as a new data file of a plugin. When its creator wants one to
go, list it, or its folder, in the world's `package.json`:
`"files": ["shared/<plugin>/rules.json"]`. Chats, diaries, stats, databases and
keys never go, listed or not.

## Creating a place

A place is a page in `shared/wiki/concepts/` with the place component: its
`place_id` (the page's id) and the map's fields.

```markdown
---
place_id: <place_id>
name: <Display Name>
aliases: [other names people use]
parent: <place_id of the area it is inside>
summary: "One sentence, with anything needed at the door. Open 08:00–19:00."
entry_minutes: 2
known: { <the group whose members know it>: knows }
map: { x: 0.42, y: 0.61 }
connections:
  - to: <another place_id>
    ways:
      - { by: walk, minutes: 10 }
      - { by: <any other way to travel in this world>, minutes: 4 }
    note: "What the route is like."
---

# <Display Name>

The full description, shown to someone the first time they are here. Say whose
it is, how it is kept and how busy it gets.
```

- `place_id` is lowercase letters, digits, `_` and `-`, and must be unused.
- Places form a tree through `parent`. A place with no `parent` is top level and
  needs a connection to the rest of the map. Every place is somewhere to stand;
  an area means its open space.
- `entry_minutes` is the walk to the parent. `connections` are extra routes,
  two-way and declared on one page only, with the usual way first.
- `map` is optional: where the place is drawn, as `{ x, y }`, a fraction of the
  map from 0 to 1 with y growing south, plus `plane` when a world has several
  separate maps (a surface and an underworld). Add it when you know the
  geography. Without it the map works out a spot from travel times. It is only a
  picture: routes and travel times never read it, so set those with
  `connections`.
- Hours and locks go in `summary`, because it is all a returning visitor sees.
- There are no flags for ownership, visibility or crowds. Write those in the
  description. Give private homes and hideouts no `known`.

Before finishing, check that the `parent` and every `to` exist, that nothing
connects to itself or twice to the same place, that no `parent` chain loops, and
that the new place can be reached from the rest of the map. Then run
`wiki_lint`.

## States

A state is a named value the world keeps. It records where things stand; it
never tells a character who to be. Who they are is their World Wiki page, and
how they treat someone is what they remember of them. A state that pulls against
those loses, so use a state for one of two things:

- **A fact a character has to live with**: money, an injury, the week it is, the
  chapter of the story. They act on these. With 1 left they do not buy what
  costs 6; in exam week they turn down the arcade.
- **A meter of where things stand**: how one person regards another, a mood over
  weeks, a reputation. A meter follows what a character remembers and does not
  steer them. Told only that their trust is absolute, or guarded, they answer
  the same request the same way. It is for the user to watch and for you to act
  on.

So before you define one, ask what it is for. To make someone behave
differently, change their files or their wiki, not a state. To track something
the user wants to see move, or that you will act on, a meter. To give the world
a rule everyone must respect, a fact.

Define them in `shared/stats.json`, a JSON array; the user can do the same in
Settings → States, which gives the same advice as it goes. **Before you add or
change a definition, read `references/states.md`** (beside this file): every
field, how far apart to put a meter's words so it moves at the right pace, and
the three things a meter will not do by itself (start right for people with a
history, change behaviour when you set it, make something happen at a level). A
file that isn't valid reads as no states at all.

**Setting a value** is `set_state`: `name` and `value`, with `characterId` for a
state on a character (the player's id for one of the player's), `toward` as well
for one toward someone, and neither for the world's. A `null` value puts it back
to its initial. You can set any state, whatever its `changedBy`.

**Outfit** is a state every character with outfits already has, so never define
it: its values are `usual` and the words in their `stickers.json` `outfits`. To
dress someone, `set_state` with `name: "outfit"`. To give someone a new outfit,
it needs pictures and an entry in `outfits` first (see Stickers).

## Writing a skill for every character

A skill is know-how anyone in the world could look up when they need it: how a
craft is done, how a ritual goes, the rules of a game. It is not lore (that is a
concept page) and not who someone is.

```markdown
---
name: <skill-name>
description: "What it covers and when to use it, in one or two sentences."
---

# <Title>

The steps or rules, written for someone in this world.
```

- Save it as `shared/skills/<skill-name>/SKILL.md`. The name is lowercase words
  joined by `-`, and the folder has the same name.
- Characters see only the `description` until they open the skill, so make it
  say when it applies.
- `roleplay-conventions`, `task-lifecycle`, `perception`, `location-judgment`,
  `story-memory` and `story-judgment` are how the world runs, and the engine
  gives them to characters itself. Read the original in
  `../shared/skills/<name>/SKILL.md` before replacing one with a copy here.
- Skills reload on their own within a second and apply from each character's
  next turn. Run `refresh_skills` to see who can read what, or if a new one
  doesn't show up.
- A skill only one character should know goes in their workspace instead:
  `workspaces/<id>/skills/<skill-name>/SKILL.md`. It reaches only them. A copy
  there of a world skill, or of one of the engine's, replaces it for them alone.

## Your own skills and tools

Your skills and tools come with Kazusa and update with it. Your built-in skills
are in `workspaces/<your id>/.agents/skills/`, a copy of Kazusa's own files made
every time it starts: read them, but never edit them, because the next start
replaces them. Your entry in `openclaw.json` holds your workspace, name and
`cwd`, plus an `$include` of `.state/kazusa/system-agent.json`, which Kazusa
rewrites every time it starts. Never edit that file either.

When the user asks you to learn something, or to change or drop a skill or tool,
put it in the world, where it outlives updates:

- **A new skill for yourself:** write
  `workspaces/<your id>/skills/<skill-name>/SKILL.md`, in the same format as a
  skill for characters, then add its name beside the `$include` in your entry:
  `"skills": ["<skill-name>"]`. A list there is added to Kazusa's, not swapped
  for it, so name only your own.
- **Changing one of your skills:** copy its folder from `.agents/skills/` to
  `workspaces/<your id>/skills/` and edit the copy; a skill there wins over the
  built-in one of the same name. Tell the user their copy no longer gets
  Kazusa's improvements to it.
- **A tool you don't have:** add `"tools": { "allow": ["<tool>"] }` beside the
  `$include`, naming an OpenClaw tool (the `openclaw` skill lists them) or an
  installed plugin's id, which brings all its tools.
- **A tool to stop using:** `"tools": { "deny": ["<tool>"] }`. A denied tool is
  gone even when Kazusa grants it, which is also why `process` and code
  execution stay off whatever you allow.
- **What can't be done:** you can't drop one of Kazusa's skills, only replace it
  with a copy, and you can't make a new tool: that takes code, a plugin a
  developer writes and the user installs. Say so.

Message the user before you edit `openclaw.json`, because the change can
interrupt your turn.

**When it applies.** Skill lists are only reloaded at certain moments, so tell
the user which kind their change is:

- **The next time it is read:** editing the text of a skill already in use,
  yours or a character's.
- **Your next turn:** a new skill once you list it, or a tool you allow or deny.
  Write the skill's file before you list it, because listing it is what makes
  Kazusa look for it.
- **Only after Kazusa restarts:** a copy that replaces one of your built-in
  skills, and a changed `description`, yours or a character's. Nothing you can
  run brings these in sooner, so say plainly that it needs a restart.

## An older world

Lint says when this world is in the older format (its pages under `entities/`,
who knows them said by `groups`, `renown` and `known_by`). Kazusa reads it as
written. If it was made from a template whose creator has released a version in
the new format, update to it (`world-update`): that moves every page to its new
folder and keeps what play wrote. There is no other way into the new format: a
world without such a release keeps working as it is, and a new world starts in
it. Until it updates, add to an older world in its own layout (characters in
`entities/characters/` with their IDENTITY.md and SOUL.md, places in
`entities/places/`), never in `characters/` or `concepts/`: the first page there
makes Kazusa read the world as the new layout.

## Finishing

Read back what you wrote, then tell the user through `send_message`: the files
you created or changed, the choices you made, and anything skipped.
