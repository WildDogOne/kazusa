# Visual Novel Mode for Huddles (the Scene view)

Built: the scene, the line as it is said (§6.2), full screen, the backlog,
reading mode, faces (§6.3) and outfits (§6.4). Rigs and 3D (§9) are not. §4 is
the scene as it is; §13 logs every change of mind, and §14 lists where an early
outside research report and this code disagree.

Goal: a face-to-face conversation looks like people in a place, not like a group
chat. A background for where they are, a figure for each person talking, a line
of dialogue as it is said. Everything else in Kazusa stays as it is: the scene
is another way to look at a huddle, never another kind of conversation.

Names. "Stage" is taken twice (the client's main area, `StageView`; the
backend's onstage/offstage, `src/stage/`), so this document says **Scene** for
the visual novel view, **figure** for a person drawn in it and **backdrop** for
the picture behind them. A checkpoint's `scene.json`
([worlds](../../kazusa/references/worlds.md) §4) is unrelated.

## Contents

- 0 Decisions, 1 Build or adopt an engine, 2 Simulation, 3 Player, 4 The scene
  as built, 5 Architecture, 6 Backend changes, 7 Reading mode, 8 Assets, 9 Rigs
  and 3D, 11 Risks, 12 Open questions, 13 Decision log, 14 The research report

## 0. Decisions

1. **We build the scene ourselves and adopt no visual novel engine** (§1).
2. **The scene is DOM only**: one `<img>` for the backdrop, one per figure, a
   dialogue box. No canvas, no WebGL, no new dependency.
3. **The scene is a renderer of a huddle**, chosen with `chats.as=scene|list`.
   Same chat, same messages, same composer. The transcript is the scene's
   backlog.
4. **The server keeps pacing.** The floor already makes speech take time, one
   speaker at a time ([floor](../../kazusa/references/floor.md)). The client
   lays out and reveals.
5. **No feature here adds a model call or a decision call.** What the scene
   needs beyond the words rides calls that already happen (a tag in a line the
   character is already saying) or is computed by code (time of day).
6. **A face is the speaker's own choice and everyone present sees it**:
   `[face=<mood>]` written into a line of `speak`, from the same vocabulary as
   stickers (§6.3).
7. **Looks come in sets, for people and for places.** A character's set is
   outfit × mood (`[<outfit>-]<mood>`, as stickers are today). A place's
   backdrop set is state × time of day (`[<state>-]<time>`). The mood is chosen
   by the character; the outfit and the place's state come from the status
   system ([status](../../kazusa/references/status.md)); the time is picked by
   code from the sim clock.
8. **Art belongs to the world and ships with it**, in the world's repository,
   kept together by file convention and served by plugin routes. Nothing goes in
   `apps/web/public`, and nothing in `IDENTITY.md`, which is in every turn's
   system prompt.
9. **Scene state lives in a Zustand store**, changed by pure reducer functions;
   renderers hold no rules, so rigs or 3D can replace the DOM renderer later
   (§9).

## 1. Build or adopt an engine

The report concludes we should not adopt an engine. That conclusion is right.
Its reasons are partly beside the point, so here is the argument from our code.

### 1.1 What an engine is, and what we would use of it

| Part of a VN engine                       | Kazusa already has                                                                                      | Use the engine's? |
| :---------------------------------------- | :------------------------------------------------------------------------------------------------------ | :---------------- |
| Script language and parser                | There is no script. The story is the simulation, live.                                                  | No                |
| Flow control (advance on click, labels)   | Speech is timed by the floor and the sim clock. Advance on click is a clock hold (§7), not a script.    | No                |
| Game state, variables                     | Keyed stores, ledgers, the canonical message database.                                                  | No                |
| Save, load, rollback                      | Worlds, checkpoints and saves ([worlds](../../kazusa/references/worlds.md) §4). Play is not reversible. | No                |
| Backlog / history                         | `messages.sqlite`, `GET /kazusa/messages`, the virtualized `MessageList`.                               | No                |
| Live updates                              | One SSE stream per tab, `LiveHandler` registry.                                                         | No                |
| Menus, settings, UI chrome                | The shell, `ui/` primitives on `ui-sdk`, `features/`, URL state.                                        | No                |
| Asset loading                             | Immutable versioned URLs (`/kazusa/avatar`, `/kazusa/sticker`), the browser's image cache.              | No                |
| **Stage: backdrop, figures, transitions** | Nothing.                                                                                                | This is the gap   |
| **Text box: name, line, reveal**          | Bubbles only.                                                                                           | This is the gap   |

The gap is the two smallest parts, and for static pictures they are image
elements with CSS transitions and a text reveal. Adopting an engine to get them
means running a second state container beside ours and fighting the other eight
rows. It would also break the client's fixed decisions: one backend (D2),
contracts in `@kazusa/client` (D3), registries (D8), one lens layer (D9).

### 1.2 The candidates

License and versions rechecked 2026-11-11 for the first two; the other two are
as the report states them.

| Engine     | Stack                                      | License  | Why not                                                                                                                                                       |
| :--------- | :----------------------------------------- | :------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| WebGAL     | React 17, Redux, PixiJS 6 (`webgal` 4.6.6) | MPL-2.0  | We are on React 19 and Next 16. Driven by `.txt` scripts; every line would be serialized into its DSL to be parsed back. Its whole runtime is the click loop. |
| Pixi'VN    | PixiJS 8 canvas, UI left to React          | LGPL-2.1 | The closest fit, and still: one dialogue slot, a step history we would have to disable, and a canvas we do not need for `<img>` figures.                      |
| Monogatari | Web Components, global singletons          | MIT      | DOM images like our prototype, but built on reversible script actions and a one-time global init that breaks on React remount.                                |
| Narrat     | Vue 3, Pinia                               | MIT      | Wrong framework. Its side dialogue panel is a layout idea, not code we can use.                                                                               |

SillyTavern's visual novel mode is the nearest prior art for chat-driven
sprites: figures divided across the width, a classifier picking one of a fixed
set of expression labels from each reply. Ours differs where it matters: looks
are per character, and the speaker chooses their own face.

### 1.3 Where the report's reasoning is off

- Its percentages ("85% discarded") are estimates, and its main technical
  objections are about problems we do not have. Text clobbering, a playback
  queue with time dilation and a 4-slot LRU cache for 100-person rooms all
  assume raw, unpaced lines from a crowd. Here a huddle is a small conversation
  and the floor already paces it (§14).
- It recommends PixiJS, Spine and Live2D as phase two. For static pictures a
  canvas adds cost (context loss, texture lifecycle, harder screenshots) and
  nothing we need. A canvas is justified only when figures are rigs (§9).

### 1.4 What we will take from outside, later

Renderer runtimes, not engines, and only when a world's art needs them:

- `three` with `@pixiv/three-vrm` (MIT) for VRM figures.
- A Spine or Live2D runtime for 2D rigs. Both carry license conditions (Spine's
  runtimes are licensed to Spine Editor licensees; Live2D's Cubism SDK has its
  own release terms). Read them before a world depends on either.

## 2. Simulation: what a conversation looks like

The design method ([kazusa skill](../../kazusa/SKILL.md)) starts here. What do
people in a room perceive, what does Kazusa already simulate, and what would the
scene show?

| In a real conversation                         | Kazusa today                                                                                             | The scene shows                                   | Missing                                                               |
| :--------------------------------------------- | :------------------------------------------------------------------------------------------------------- | :------------------------------------------------ | :-------------------------------------------------------------------- |
| You are somewhere.                             | `Chat.placeId`; the place page (`summary`, body, `parent`).                                              | The backdrop.                                     | A backdrop set for the place (§8.2).                                  |
| It is some time of day.                        | The sim clock, `useSimNow()`.                                                                            | The set's picture for that time.                  | Nothing: code picks.                                                  |
| The place is in some condition.                | Nothing.                                                                                                 | The set's picture for that state.                 | A place's state (the status system; default only for now).            |
| Certain people are in this conversation.       | Huddle `members`; SSE `chats`; journal `chat.members_changed`.                                           | Their figures.                                    | Portraits (§8.1).                                                     |
| People walk up and walk off.                   | `speak`, `leavePlace`, system action lines.                                                              | Figures enter and leave.                          | Nothing.                                                              |
| One person speaks at a time, and it takes time | The floor; `composingMs(…, "speaking")`; the `typing` event with `mode: "speaking"`.                     | The speaker stands out; the line appears as said. | The line's text at its start, not its end (§6.2).                     |
| Someone cuts in; a sentence breaks off.        | `CUT_IN`; cut-off lines commit up to the word reached, ending in "—".                                    | Two speakers lit; the first line stops.           | Nothing beyond §6.2.                                                  |
| You see what people do.                        | Action bubbles (`type: "action"`), third person, face to face only.                                      | A narration line.                                 | Nothing.                                                              |
| You see their faces, and they see each other's | A `[face=<mood>]` at a spoken line's start (§6.3); stickers stay out of huddles.                         | The figure's expression.                          | Nothing.                                                              |
| You see what they wear.                        | The `outfit` status ([status](../../kazusa/references/status.md)), naming a sticker set's outfit (§6.4). | The figure's outfit.                              | Nothing.                                                              |
| You do not see thoughts.                       | Monologues live on task rows (observer data). Unsaid lines reach no ledger.                              | Nothing in the Player lens.                       | Lens selectors (`lib/lens/`, not built), if the Observer wants minds. |

Two things follow.

**Characters already give stage directions.** An action bubble is one, and the
`speak` description teaches it. We do not need the model to write more prose.
What was missing was one small categorical fact per line (the face, §6.3) and
one piece of slow state (the outfit, §6.4); both are built.

**Looks already exist as a vocabulary.** A sticker set names each look
`[<outfit>-]<mood>` and `stickers.json` describes outfits and faces in words.
The imported sets are face crops of full-body expression portraits, so every
sticker name corresponds to a whole-figure picture we can fetch again (§8.4).
One vocabulary drives three pictures of the same thing: the sticker, the
portrait, and later a 3D model's expression.

## 3. Player: what is fun, and where it shows

- **Walking in.** You go to a place, the backdrop is that place at this hour,
  and the people you turned to are standing there.
- **Reading a table by looking at it.** Who is speaking, who just stopped, who
  walked off.
- **A face that changes, and gets noticed.** The same sentence lands differently
  said with a flat stare. Because the others see it too, someone can ask what
  that look was for.
- **Being cut off.** A line stops mid-word with "—" and another figure lights
  up.
- **Small physical business.** Action lines read as narration between spoken
  lines.
- **Reading at your own pace.** Reading mode (§7): the world waits for your
  click, like a visual novel, and the next line is already there when you do.
- **Peeking.** The Observer opens someone else's huddle and watches it as a
  scene, read-only. Also the easiest thing to show a new user.
- **A picture worth sharing.** A scene screenshot (backdrop, figures, the line,
  the world's credit).

Where it surfaces: the Chats view, for a huddle, as its default rendering, with
or without art. One control switches to the transcript and back. Text chats
never use it.

Never fun: a figure for every one of 40 people in a cafeteria, faces that
flicker on every line, waiting several seconds after every click, or any wording
in a character's prompt about sprites, slots or scenes.

## 4. The scene as built

```text
┌ scene: the backdrop fills all of it, down to the bottom edge ─────────┐
│ 10:00 ⏸ 1× 10× 60× ⏩                        [log] [read] [exit]     │  full screen only
│                    figures                                            │
│   Alex   I haven't. What does it say?             echoes: earlier     │
│   Hanae  That they need volunteers, and nobody—   lines, own names    │
│  ┌ Neru ┐                                                             │
│  ┌──────┴──────────────────────────────────────────────────────┐      │
│  │ Signed up yet. Right, Juno? Nobody but us.               ▾  │      │  one speaker, one line
│  ├─────────────────────────────────────────────────────────────┤      │
│  │ Say something, or *do something*                         ↑  │      │  reply row, same panel
│  └─────────────────────────────────────────────────────────────┘      │
└───────────────────────────────────────────────────────────────────────┘
```

- **The panel holds one line**, under a name plate that is always that line's
  speaker. An action is narration with no plate. A line being said types out at
  the speaker's pace (§6.2).
- **Echoes**: up to two earlier lines above the plate, each under its own name,
  older on top and fainter. In live mode an echo fades about 12 seconds after
  leaving the panel. Clicking one opens the backlog.
- **The reply row is the panel's footer**, and the scene runs to the bottom
  edge. It is the transcript composer's own implementation in another shell, so
  drafts are shared. There is no Say | Do: a reply wholly wrapped in asterisks
  (`*waves*`) is sent as an action, anything else as speech.
- **Controls.** Header: Reading mode, Full screen, then Scene | Transcript, so
  the toggle never moves. Full screen: the time with the top bar's clock
  controls at the top left, and an icon cluster at the top right (backlog,
  reading mode, exit).
- **Full screen** uses the browser's API and falls back to an in-app full-window
  layout where that is missing or refused. View state only.
- **Backlog**: the transcript (`MessageList`) in a panel inside the scene, so it
  also works in browser full screen.
- **Backdrop crop**: `object-fit: cover` anchored at 50% across, 40% down. The
  real pictures are about 1.42:1.

## 5. Architecture

### 5.1 Layers

```text
plugin read model          existing: chats, message, typing, clock
  + portraits, backdrops   new art routes and fields (§6.1)
  + speech start, face     later fields on existing events (§6.2, §6.3)
        │  @kazusa/client schemas, parsed at the fetch boundary
        ▼
lib/scene/director.ts      pure reducers: (SceneState, event) → SceneState
lib/scene/pick.ts          pure: backdrop file for (set, state, sim time);
                           portrait file for (set, outfit, mood)
        │
lib/live/scene-state.ts    Zustand store: scenes by chat id, reading buffer
        │  per-chat selectors, useShallow for collections
        ▼
SceneRenderer              features/world/scene/*
  dom (M0: <img> + CSS)    later: rigs, three (§9), same props
        ▼
overlay (DOM, always)      name plate, line, narration, controls
```

### 5.2 State

Scene state is shared client state, so it follows the client's Zustand rules
([kazusa-client skill](../SKILL.md) §5):

- `lib/live/scene-state.ts` holds data only:
  `scenes: Record<chatId, SceneState>`. Actions are named module exports that
  call `setState` with a reducer from `lib/scene/director.ts`. No store
  wrappers, no contexts mirroring it.
- The existing live handlers and the SWR fetchers call those actions: `message`,
  `typing` and `chats` events, and the huddle's first read (which seeds the
  scene, as other snapshots seed their projections).
- Components subscribe per chat with scalar selectors (`useSceneLine(chatId)`)
  and `useShallow` for the figure list. A scene is created when its view mounts
  and dropped when it unmounts.
- Preferences (reading mode on or off, the default rendering) live in the
  persisted preferences store in `lib/state/`. `chats.as` stays in the URL.
- Art manifests are resources, so they are SWR, not Zustand.

The sketch below is the first plan, kept for its shape; the built types
(`SceneLine` with `whole`, `shownAt` and `face`; `SceneState` with one `line`,
`echoes`, `reading`, `wanted`, `moods` and more) are in `lib/scene/state.ts`.

```ts
/** A look by its set-name parts. No outfit means usual clothes. */
interface Look {
  readonly outfit?: string;
  readonly mood?: string;
}

interface Figure {
  readonly id: string; // character id
  readonly slot: number; // stable while present
  readonly look: Look;
  readonly presence: "entering" | "here" | "leaving";
  readonly speaking: boolean;
}

interface SceneLine {
  readonly messageId?: string; // absent while the line is still being said
  readonly speakerId: string;
  readonly kind: "speech" | "action";
  readonly text: string;
  /** Sim-time window of the saying, when known (§6.2). */
  readonly said?: { readonly from: number; readonly until: number };
  readonly cutOff: boolean;
}

interface SceneState {
  readonly chatId: string;
  readonly placeId?: string;
  readonly figures: readonly Figure[];
  readonly lines: readonly SceneLine[]; // the few on screen, newest last
  /** Lines received but not shown yet: reading mode (§7), or catching up. */
  readonly ahead: readonly SceneLine[];
}
```

Deliberately absent: URLs, pixel positions, timers, the renderer kind, and the
time of day (renderers read `useSimNow`).

### 5.3 Director rules

- **Who is drawn.** Only members who have portraits. Someone without them is
  never a figure and never takes a slot, whatever they say or do; their lines
  show in the dialogue box under their name, as the player's do. Until it is
  known whether a member has portraits, nothing is drawn or reserved for them.
- **Five slots or one.** A wide scene has five slots; an upright phone has one.
  There is nothing in between.
- **Balanced.** In the five-slot scene the figures stand evenly about the
  centre, and an even number skips the middle slot:

  | Figures | Columns (0 to 4, left to right) |
  | :------ | :------------------------------ |
  | 1       | 2                               |
  | 2       | 1, 3                            |
  | 3       | 1, 2, 3                         |
  | 4       | 0, 1, 3, 4                      |
  | 5       | 0, 1, 2, 3, 4                   |

  People keep their left-to-right order. When someone joins or leaves, the
  others slide to their new columns; nobody jumps, and nobody moves because
  someone speaks.

- **One slot.** The figure is whoever the newest line belongs to or is speaking
  now, at bust framing; a change of speaker is a cross-fade in place.
- **More drawable members than five.** The rest are not drawn and nothing lists
  them. When one of them speaks or acts, they take the place of whoever did so
  longest ago.
- **The lit figure** is the speaker of the line in the panel, for exactly as
  long as that line is there: speech or action, finished or still being said,
  and in reading mode the line shown, not the one waiting. Everyone else is
  slightly dimmed, even someone speaking into the echoes. When the panel is
  empty, or its line belongs to the player or to someone who is not drawn,
  nobody is dimmed. Nobody changes size or position for speaking.
- **One scale.** Every portrait is drawn at its natural pixel size times one
  factor for the whole scene, times its own `placement.scale` (next point),
  standing on one floor line. Nothing is fitted to a box (§8.1). Built
  differently from the first plan, which had no per-picture scale.
- **Centred and stood on the figure, not the picture.** The point put on a
  column's centre is the figure's own (`placement.centre`, the middle of the
  face), and the row put on the floor line is where it stands
  (`placement.floor`), so a wing, weapon or bag that reaches out to one side or
  below the shoes moves neither. Each outfit's `scale` draws the character as
  tall as they are (§8.1).
- **Face.** A figure keeps the mood of its last line that carried a `face`
  (§6.3). It returns to the set's resting `default` (§8.1) when the person
  leaves the huddle.
- **Lines.** The panel holds one line. The line it replaces becomes an echo; at
  most two echoes show. When two people speak at once, the line that started
  most recently takes the panel and the other lands in the echoes.
- **Cut-offs.** A committed text that ends in "—" and is shorter than the line
  being revealed stops the reveal there.
- **Catching up.** At 1x the server's pacing is the pacing. When the clock runs
  faster, lines can arrive faster than they can be read: they wait in `ahead`,
  each line gets a minimum time on screen by its length, and the overlay shows
  "N behind · Jump to live". The view never changes the clock outside reading
  mode.
- **Opening mid-conversation.** The scene starts from the current members and
  the last few cached messages; nothing is replayed.

### 5.4 Renderer contract

```ts
interface SceneRendererProps {
  readonly chatId: string; // subscribes to its own scene
  readonly art: SceneArt; // manifests for this scene's cast and backdrop
  readonly maxFigures: number;
}
```

A renderer draws the best form of art it supports and falls back down the list:
model → rig → portrait. With none of them the person is not drawn.

### 5.5 Where it lives in the client

- `features/world/scene/`: `scene-view.tsx`, `dom-renderer.tsx`, `backdrop.tsx`,
  `figure.tsx`, `dialogue-box.tsx`, `said-text.ts`, `echoes.tsx`, `backlog.tsx`,
  `scene-switch.tsx`, `use-chat-rendering.ts`, `use-reading-mode.ts`,
  `use-scene-fullscreen.ts` and `fullscreen-controls.tsx`. The reading-mode
  toggle sits in `chat-header.tsx` and the full-screen cluster; there is no
  `reading-controls.tsx`.
- `lib/scene/`: `state.ts`, `director.ts`, `pick.ts`, `layout.ts`, `reveal.ts`,
  `reading.ts`, `rendering.ts`, `fullscreen.ts`, tests beside each (tables of
  events in, states out).
- `lib/live/scene-state.ts`: the store and its actions.
- `chats/search-params.ts`: `chats.as` (`scene` | `list`), `history: "replace"`.
  A sent huddle follows the link, else the viewer's remembered choice
  (`huddleRendering`, default `scene`), with or without art (`chatRendering` in
  `lib/scene/rendering.ts`); text chats and draft huddles are always the list.
  Built differently from the first plan, which also required the `scene` domain
  to be live.
- `chat-view.tsx` and `observed-chat-view.tsx` pick `MessageList` or `SceneView`
  for `chat.type === "huddle"`. No shell change and no new registry entry: this
  is inside an existing stage view.
- Domain `scene` in `Domain` and in `/kazusa/world` capabilities (D10).
- D1 holds: no lore in components. D5 holds: a scene loads art only for its own
  cast. The chrome stays the neutral instrument panel; the scene is the one
  surface where the world's art dominates, so the overlay uses the existing
  surface and foreground tokens over a scrim, no gradients.

## 6. Backend changes

Each is a contract change first (`@kazusa/client`), then the plugin, then the
proxy allowlist and access policy (`observe`, like stickers).

| #   | Change                                 | Phase | New model calls | New decision calls | Prompt and schema cost                                                     |
| :-- | :------------------------------------- | :---- | :-------------- | :----------------- | :------------------------------------------------------------------------- |
| 6.1 | Portrait and backdrop routes, fields   | M0    | 0               | 0                  | None                                                                       |
| 6.2 | A spoken line's text when it starts    | M1    | 0               | 0                  | None                                                                       |
| 6.3 | `face` on a spoken bubble, seen by all | M1    | 0               | 0                  | About 20 mood words once in the cached tool schema; a few tokens when used |
| 6.4 | Outfit, from the status system         | M2    | 0               | 0                  | One optional `start_task` parameter for characters with outfits            |
| 6.5 | Reading mode hold                      | M2    | 0               | 0                  | None                                                                       |

### 6.1 Art routes and fields (M0)

- `GET /kazusa/portraits?id=`: a character's portrait set: names, each picture's
  URL and `placement` (§8.1). Fetched per scene member, never per roster row.
- `GET /kazusa/portrait?id=&name=&v=`: one picture, served exactly like stickers
  (roster ids only, names in the set only, raster only, immutable cache, version
  from mtime).
- `CharacterSummary.portraitUrl?`: the portrait the figure rests in (§8.1),
  beside `avatarUrl`.
- Place frontmatter gains `backdrop: <set>` in `PLACE_FRONTMATTER`
  (`location/map.ts`). The read model resolves it up the `parent` chain, so a
  room without one uses its building's and 720 places need a few dozen sets.
  `Place.backdrop?: string`.
- `PlacesResponse.backdrops`:
  `Record<set, { files: { name, url, state?, time }[], states? }>` (`states`:
  each declared state word and what it means), and the world's `times` (§8.2).
  The client picks the file; the server pushes nothing as time passes.
- `GET /kazusa/backdrop?set=&name=&v=`: one picture from the world's
  `shared/backdrops/<set>/`.
- A `backdrop` that names no set is a `problems` entry for `wiki_lint`, never a
  failed map load.
- This is a frontmatter field, not prose mining (D4), and something a
  description cannot say, so it does not break Location's "no flag for what a
  description can say".

### 6.2 The line as it is said (M1)

Built (2026-11-12) as described below, with these rules for the reveal:

- `composingMs`, `cutOff`, `heardOf` (what has been heard so far, at word
  boundaries) and `sayingOf` (what shows so far, letter by letter) live in
  `@kazusa/client`, so the client reveals by the server's rates.
- The screen is faster than the saying: a line is typed out in the first 70% of
  its speaking time (`REVEAL_SHARE` in `apps/web/lib/scene/reveal.ts`) and
  stands whole for the rest, a pause before it lands and the next begins. The
  server's timing is untouched. A cut commits only what had been said, in whole
  words, so what was typed ahead of that leaves the screen.
- A line that never lands (the speaker's run ended, they left) disappears: a
  stop with no message before it. The server therefore sends a line's message
  before the stop that ends its saying; the other way round, every finished line
  left the panel, came back as a new line with its entrance, and held the next
  line back until it was already said.
- A line lands in place: the same element, no entrance, its time on screen
  counted from when it started.
- There is no "…" state: a line being said is the typewriter. Against a Gateway
  whose speaking events carry no text, the panel keeps the previous line until
  the message lands.
- A world's custom `messaging.rates` are not sent to the client yet, so its
  reveal uses the default rates.

Before this, a spoken bubble sets `typing { mode: "speaking" }`, waits its
speaking time, then commits the message. Clients learn the words only when they
are over, so a scene can only show "…" and then a finished line while the next
speaker has already started.

Change: the speaking event carries the line.

```ts
// TypingStreamEvent, when mode is "speaking" and isTyping is true
speech?: {
  text: string;
  face?: { name: string }; // §6.3
  from: number; // sim time
  until: number;
}
```

- `Messaging.play` already has the text and the duration when it calls
  `setTyping`. Nothing else changes: the message still commits at the end, and
  characters still hear a line when it is finished.
- The client reveals the text across `from..until`, converted through the clock
  projection, so a pause freezes the reveal and speed changes are followed.
- A cut-off commits `cutOff(text, fraction)`; the reveal snaps to the committed
  text.
- Faithful to the simulation: [floor](../../kazusa/references/floor.md) says a
  line "is heard as it is said". Only the wire was late.
- It is what makes reading mode possible (§7), and the hook for voice later.

### 6.3 Face (M1)

Built (2026-11-12) as described below, with these differences:

- The delivery freezes `face: { name, seen? }`, not `{ name, v }`. The client
  finds the name in the portrait set it already fetched, whose URLs carry their
  versions, so a replaced picture also shows on older lines, as with stickers.
- `seen` is what listeners read: the tag the speaker wrote, `[face=<mood>]` (a
  field and a described look were both copied into the text, see the messaging
  reference). It is decided before the line is said (`sayFaces` in
  `messaging/faces.ts`), so a replayed send matches: only a face that differs
  from the speaker's previous one in that chat, or the one before it in the same
  call, gets it. The previous face is kept in memory (`Messaging.shownFace`) and
  forgotten when they leave; after a restart the first face a speaker shows is
  read again.
- In usual clothes the picture's name is the mood. A mood the clothes they have
  on have no picture for shows that outfit's neutral face, or in usual clothes
  the set's resting `default` (`pickPortrait`), and listeners still read the
  mood. The field offers the moods of what they are wearing (§6.4); a mood only
  another outfit has is not offered, and is taken as written when they use it.
- The director keeps each member's face in `SceneState.moods`: from the speaking
  event as a line starts, else from the message as it lands (an action, an older
  Gateway), seeded from history and from a line already being said when the
  scene opens, worn by a figure as it walks in, dropped when they leave. In
  reading mode a line's face, and its speaker's turn (who is drawn when not
  everyone fits), wait with the line: they change when the reader advances onto
  it (`show` in the director), so the picture never runs ahead of the text.
  Someone who left while their line waited stays gone: the reader gets the line,
  not its speaker back.

The character chooses the face, in the `speak` call they are already making, and
everyone present sees it.

**Which tool.** Face to face is `speak`: lines said where the speaker stands.
Texting is `send_message`, into a chat by its address. Both take plain text
bubbles; what else a bubble carries is written into it, as every character reads
it, never a field beside the text (a field beside the text was filled as well as
the text, 2026-11-13):

| Written into a bubble | `speak` (and the player's `aloud`)                                                 | `send_message`                   |
| :-------------------- | :--------------------------------------------------------------------------------- | :------------------------------- |
| words                 | said, takes speaking time and the floor                                            | typed, takes typing time         |
| `*an action*`         | its own bubble, kept, takes no time                                                | stays out of texts (the wording) |
| `[face=<mood>]`       | at a line's start, kept, shown and read                                            | dropped: a phone shows no face   |
| `[sticker=<name>]`    | dropped; the rest is said, and only a call left empty is refused (`speak-sticker`) | its own bubble, kept             |

**The face.**

- The moods offered are the character's own: the distinct moods of their
  portraits in what they are wearing (`faceMoods`, §6.4), the usual clothes'
  where that outfit has no portrait. A mood that no portrait shows in what they
  wear would change nothing on screen.
- The list changes only when they change outfit, so the tool definition stays in
  the cached prefix from turn to turn. A character with no portraits in usual
  clothes (no `default`, so not drawn) is offered none.
- It applies from that line on. The wording (`kazusa-tools#speak.text`) asks for
  a face on the first line and on each line where it changes.
- Bubbles are tidied as meant (`tidyBubbles`): a tag written loose
  (`` `[face=calm` `` from a broken call) is closed, a face alone in a bubble
  goes onto the line after it, and quote marks around a whole bubble are taken
  off.
- An unknown mood is dropped silently and the line is said: a refused call costs
  a whole retry.

**Resolving it.** With the outfit the character has on now (§6.4), the look is
`<outfit>-<mood>`. If that outfit has no such mood, the figure keeps the outfit
and shows its neutral face (else its first); in usual clothes, the set's resting
`default`. Listeners still read the mood. A delivery keeps the mood alone
(`face`), never the outfit: a figure is drawn in what is worn now, so an old
line never puts someone back in clothes they have changed out of. A sticker is
different: it is a picture sent, frozen with its outfit.

**What everyone reads.** People see faces, so listeners do too:

- The line a listener receives, and the same line in every ledger and in the
  decision model's context, carries the look in a few words when it changes: the
  `look` text from `stickers.json`, else the mood word. Wording and placement
  belong to `kazusa-deliveries`; as a shape:
  `- [Hoshino 12:03] (annoyed, a flat stare) I said no.`
- Frozen at send, like a sticker's text. Nobody makes a vision call.
- Only on change: a face equal to that speaker's previous one adds nothing.
- It is part of the line, not a message of its own, so it adds no stimulus and
  no attention decision.

**On the wire.** `ChatMessage.face?: { name: string }` and the same on the 6.2
event, so the figure's face changes as the line starts.

Why part of the line and not a bubble of its own: every message in a huddle is a
stimulus and an attention decision for each listener. The tag reuses the sticker
vocabulary without that cost. Why not the decision model: a face that characters
react to has to be the speaker's own, and a judged face would also be one more
answer to produce per send.

### 6.4 Outfit (built, from the states system)

Clothes persist: nobody changes between two lines. What a character is wearing
is the built-in `outfit` state ([states](../../kazusa/references/status.md) §3):

- Its values are the outfits their `stickers/stickers.json` declares plus their
  usual clothes.
- The character changes it in their own turn: `changes` on `start_task`, or
  `change_state` in the middle of an activity. The user can set it in the
  inspector.
- The scene reads it from `GET /kazusa/stats` and SSE `stats` (`useWornOutfit`)
  and sets `Look.outfit`. A line's `face` stays the mood alone, so a figure
  shows what is worn now, not what was worn when an old line was said.
- `speak` offers only the faces, and `send_message` only the stickers, of what
  they are wearing; people present read a face in a few words.

### 6.5 What does not change

- No new tool. No decision question added.
- No ticking push: reveal progress and the time of day are computed on the
  client from sim time, like desires and trips.
- No floor hold while the player types (§14).

## 7. Reading mode: advance on click

A toggle (the open book) for people who want to read at their own pace. It is a
client-side convenience and deliberately simple. Offered only to someone who may
control the clock (`manage`), because the world's time is one clock for
everyone.

- While on, new lines wait. The world runs while nothing is waiting and pauses
  as soon as a line is.
- An advance shows the next waiting line: a click or tap anywhere on the scene,
  or Space, Enter or →. When nothing else waits, the world runs again at the
  speed it had.
- A line counts as waiting from the moment it starts being said (§6.2), so the
  next line is usually there when the reader clicks. The world was paused as it
  started, so it is typed out from its start once the reader has it, the same as
  a line asked for before it came. If someone cuts in on it afterwards, the
  panel shortens to what was said.
- An advance while the panel's line is still being typed out shows that line
  whole; the next advance moves on. A line being said that the reader gets to
  while others still wait shows whole at once: the world stays paused for them,
  so it could not be typed out.
- When the reader has asked and nothing waits, the panel says who is thinking or
  speaking, in words, and only what is known: someone whose line is already on
  screen is not "speaking" (its saying runs on after the reader has it), and
  with nobody speaking or thinking it says "Waiting for someone to speak", never
  that a line is coming.
- Turned on with the clock at 0, it starts the world at 1×, since it needs the
  world running to get a line. Turned off, it restores exactly the speed it
  found, 0 included. A speed it could not set is tried again two seconds later,
  and turned off meanwhile it still restores the speed found.
- It turns itself off, showing everything that waited, when the rendering
  switches to the transcript, the chat is left, the huddle ends, or the speed is
  changed elsewhere (then nothing is set back). Back from the browser's
  back-forward cache it is off: leaving the page already restored the speed.
- Replying shows what waited first, then sends. Nobody clicks through their own
  line: once it shows, the next line shows as it arrives, as if asked for. A
  reply sent in an earlier reading session doesn't hold this one. A reply that
  fails in the scene gets a "Show" action on its toast, opening the backlog,
  where it can be retried.
- A line that arrives by a history read (the chat's messages fetched again)
  answers a click made before it came, as a live one does.
- View state: never saved, never in the URL. Opening a chat cannot pause the
  world.

Not built, by decision: holding the clock inside Messaging, and jumping the
clock past the rest of a line on advance. They would shave a few seconds and
close one edge case, at the cost of new state in the code that owns pacing.

## 8. Assets

### 8.1 Character looks

Everything for a character stays in their workspace, under the same names:

```text
workspaces/<id>/
  avatar.webp
  stickers/                 # face crops; a packed portrait needs none (below)
    happy.webp
    gym-happy.webp
    stickers.json           # the vocabulary: outfits, each look in words
  portraits/                # whole figures, same names as the stickers
    gym-happy.webp          # a picture of its own
    bodies/neutral.webp     # packed: what the usual clothes' looks share
    patches/happy.webp      # packed: the part of it that is "happy"
    portraits.json          # optional: placement, patches (below)
```

- A sticker and a portrait with the same name are the same look: one outfit, one
  mood. `stickers.json` describes both. No second vocabulary.
- **Packed portraits.** Where an outfit's looks are one drawing but for the
  face, `node scripts/picture.mjs pack` (`scene/pack-portraits.ts`) keeps one
  whole as the body and only a patch of each other. In `portraits.json`:
  `"patches": { "neutral": { "on": "neutral" }, "happy": { "on": "neutral", "at": [312, 208] } }`:
  the look is `bodies/<on>`, with `patches/<look>` put over it at `at`
  (`[right, down]`); without `at` it is the body itself.
  - It knows nothing of faces: it compares pictures of one size in 8 px cells
    and keeps the box around what differs, when that is under 40% of the
    picture. Other pictures stay whole, and an outfit can have several bodies.
  - A whole file of the same name in `portraits/` wins. That is how the Wiki
    replaces a look; it then forgets the patch.
  - Whoever serves a packed look draws it (`draw.ts`, `sharp`): about 50 ms the
    first time, and the URL is cached forever. The body's own look, which is the
    one a character rests in, is sent as its file. The Gateway takes `sharp`
    from beside the plugin (`sharp.ts`), since the copy OpenClaw makes of it
    doesn't load on Linux.
  - Kivotos went from 1,010 MB of portraits to 105 MB, no 8 px cell further than
    7 out of 255 from the picture it was packed from.
- **Stickers from portraits.** `placement.<outfit>.sticker` is
  `[left, top, side]`, the square of an outfit's portraits its stickers show
  (past the edge is see-through). Every packed look without a sticker file is
  then a sticker, cut at up to 256 px. A whole portrait gives none: one put
  there by hand may be framed any way. `stickers.<name>.cut` in `stickers.json`
  (`{ "portrait", "square" }`) cuts one sticker from any portrait, whole or
  packed, instead; that is what the sticker dialog in Looks saves. It can move
  the outfit's square too, which leaves the stickers with a cut of their own.
  `pack` sets the square around the faces for an outfit without sticker files,
  and deletes files that show the same as the square. A sticker removed in the
  Wiki is `"hidden": true` in `stickers.json`.
- **Scale is in the pixels.** The importer scales every picture by one factor
  (0.8) relative to a 1,920-high source canvas, so a sprite drawn on a taller or
  shorter canvas comes out the same size as the rest, and it never trims the
  canvas bottom, which is the floor every figure stands on. The renderer draws
  each picture at its natural size times one scene-wide factor and the picture's
  own `scale` (below). Sizing figures by eye position was tried and dropped: it
  enlarged short characters and gave one character's outfits different head
  sizes.
- **Placement is per outfit**, in `portraits.json`:
  `"placement": { "": { "centre": 0.52, "eyes": 0.17, "scale": 0.93 }, "gym": { "centre": 0.48, "floor": 0.95, "eyes": 0.15, "scale": 0.98, "offset": [0, -20] } }`.
  Keys are an outfit's word (`""` for pictures without one) or one picture's
  name, which wins.
  - `centre` is where the figure is across the picture (0 left edge, 1 right;
    the middle when absent): the importer writes the middle of the face the
    stickers were cut from. Taking the middle of the picture's bottom rows was
    tried and dropped: a wing tip, a bike wheel or one toe is often all that
    reaches them.
  - `floor` is where the figure stands down the picture (0 top edge, 1 bottom;
    the bottom edge when absent). The canvas bottom is usually the floor, but a
    wing, a weapon or a bike's wheel can reach lower than the shoes, and the
    figure then floats above everyone else's feet. The importer looks for the
    lowest row with enough solid picture just above it, within a stride of the
    figure's centre, so a tip or a strand doesn't count (36 of this cast's 357
    outfits stand above the bottom edge, most by 1–2%, the largest by 17%). A
    stride, not less: in a wide stance the nearer foot is the lower one in the
    picture and well out from under the head, and a narrower look took the far
    foot for the floor and sank the figure. Something solid within a stride that
    isn't a foot (a flag, a rifle's muzzle, a wheel) is corrected by hand (3
    outfits).
  - `eyes` is where the eyes are down the picture, the same way.
  - `scale` (1 when absent) draws the character as tall as they are. The source
    art fills its canvas from halo to shoes whoever it shows, so its pixels say
    nothing about height. The importer takes the character's height (the plan's
    `height`, or `--height`): while standing, the eyes are at one fraction of
    anyone's height, whatever the arms, wings, weapon or halo do, so
    `scale = 8.11 px/cm × height ÷ the pixels from floor to eyes`. For this cast
    that is 0.83 (128 cm) to 1.23, median 1.
  - The rule is wrong for a figure that isn't standing (seated, kneeling, lying,
    crouched): its eyes are low for another reason. Those are set by hand, to
    the value that makes the head as large as in the character's standing
    outfits (20 of this cast's outfits). The importer keeps a `scale`, `floor`
    or `offset` it finds, so a correction outlives a re-import; the world
    repository lists the ones made by hand, with reasons, in
    `art-sources/portraits/_placement-by-hand.json`. Head size within a
    character is checked by eye, heads side by side as drawn, and by the
    distance between the eyes where both show; the sticker's box was used first
    and ran 5–10% small.
  - `offset` is `[right, down]` in the picture's own pixels, by hand.
  - Sizing by face size across characters was tried twice (the sticker's box,
    and the area where expressions differ) and dropped: both vary too much
    between characters. Within one character they agree well enough to check one
    outfit against the others.
- **What the scene does with it** (`standFigure`): `centre` goes on the column's
  centre and `floor` on the scene's floor line, at `scale` times the scene's own
  factor. `FIGURE_HEIGHT` is that factor's one knob, the size of the whole cast:
  it is below 1 so that the tallest characters' heads stay in the scene, and no
  figure is ever shrunk on its own to fit. The one-slot scene (an upright phone)
  is framed by the `eyes` instead: a character of typical height's are at one
  place, and a fifth of the wide scene's height difference is kept
  (`BUST_HEIGHT_SHARE`), so a tall character's face is a little higher in the
  frame and a short or seated one's a little lower, without anyone's leaving it.
- `size` and `eyeline` are still written, from the `neutral` set, but nothing
  reads them.
- The default portrait, what the figure rests in, is in the usual clothes until
  outfits come (§6.4): `neutral`, else `calm`, `content` or `happy`, else the
  first by name. A character with no `portraits/`, or with pictures of outfits
  only, is not drawn in a scene at all. Built differently from the first plan
  (first by name, any outfit): a character with only swimsuit art stood in a
  meeting room in it, and one without `neutral` rested `angry`.

### 8.2 Backdrop sets

A place's pictures are a set, as a character's are, with the two axes that fit a
place: its **state** (like an outfit) and the **time of day** (like a mood).
Many places share one set, so sets live in one shared library:

```text
shared/backdrops/
  classroom/
    day.webp
    dusk.webp
    night.webp
    festival-day.webp       # later: a state of the place, as a name prefix
    backdrops.json          # optional: { "states": { "festival": "…" } }
  hallway/
    day.webp                # a set with one picture shows it at every hour
```

- A place page names a set: `backdrop: classroom`. Rooms inherit their
  building's unless they name their own.
- A name is `[<state>-]<time>`. A first word is a state only when
  `backdrops.json` declares it, the rule sticker names use for outfits.
- **Code picks the picture; no model is asked.** Time is deterministic:
  - The world declares its times of day once, in the plugin's config
    (`scene.times`, default `day` from 06:00, `dusk` from 17:00, `night` from
    19:00; a world sets its own names and hours).
  - The picture is the set's file for the current time. If the set has none for
    it, the nearest earlier time it does have, wrapping round the day.
  - The place's state is the default (no prefix) for now. When the status system
    gives places a state, the same pick tries `<state>-<time>` first.
- The pick is a pure function in `lib/scene/pick.ts`, evaluated from
  `useSimNow("minute")`, with a cross-fade when it changes.
- 16:9, about 1920 wide, WebP, `object-fit: cover`.

### 8.3 Distribution

Art ships in the world's repository, beside the stickers that are already there;
cloning it at setup is acceptable. The pilot (§8.4, step 7) measures the real
size before the full import. For scale: the 4,769 stickers at 256 px are most of
the Kivotos template's 75 MB, and whole-figure portraits will be several times
that per picture.

If the measured size turns out to be a problem, the reserve is to store one
whole figure per outfit plus a small face patch per mood (the imported pictures
differ only in the face) and stack them in the renderer. It is an optimization,
not part of the plan.

### 8.4 Importing

The art is imported by tools kept in the world's own repository, written for its
source ([importing](../../kazusa/references/importing.md)). The Kivotos
template's run, with what it found and what is missing, is in that repository's
`tools/README.md`.

## 9. Rigs and 3D

Nothing in §5 or §6 is specific to flat pictures. That is the whole plan for 3D:
the state and the signals are the durable part, and a renderer is replaceable.

### 9.1 What carries over unchanged

| Need in 3D                        | Already supplied by                                                  |
| :-------------------------------- | :------------------------------------------------------------------- |
| Who is present, entering, leaving | `SceneState.figures[].presence`                                      |
| Who is speaking, and for how long | §6.2 (`from..until`): drives mouth movement without audio            |
| Expression                        | §6.3 `Look.mood`, mapped to the model's expressions                  |
| Outfit                            | §6.4 `Look.outfit`, mapped to a model variant                        |
| Gaze                              | The speaker (everyone looks at who is talking)                       |
| Where they stand                  | Slots now; later, spots within a place (Location already has `spot`) |
| Light and the place's condition   | The same time and state that pick a backdrop                         |

### 9.2 What is new

- **A renderer chunk.** `three` with `@pixiv/three-vrm`, loaded with
  `next/dynamic` (`ssr: false`) only when a scene's art has models, so worlds
  without them never download it. Dispose models on leave; the same cap on
  figures.
- **A model manifest** per character (`workspaces/<id>/model/model.json` beside
  `model.vrm`): mood → expression weights, outfit → model file or material set,
  height and eye height.
- **A mood map with defaults.** VRM's standard expressions are few (happy,
  angry, sad, relaxed, surprised, neutral). The shared mood vocabulary maps onto
  them by default, and `model.json` overrides per model. Unknown moods fall back
  to neutral.
- **Gestures.** A small shared pool of body animations (idle, explain, excited,
  arms crossed, thinking, nod). If chosen at all, chosen like the face: an
  optional field on the bubble, never a call of its own. Action bubbles stay
  narration text: free prose is not turned into animation.
- **Who a line is to.** Heads turning to the person addressed would need that
  fact. It is not planned; if it ever is, it rides a call that already happens.
- **Camera.** Deterministic shots from scene state, computed in the renderer.
- **The room.** First the same flat backdrop behind a transparent canvas. Then a
  panorama. Then a modelled place with named spots.
- **Fallback.** A character with no model is drawn as their portrait on an
  upright plane, so a world never needs every model before turning 3D on.

### 9.3 One renderer per scene

Flat rigs (Spine, Live2D) and 3D models do not share a canvas well. A scene
picks one renderer from its world's art (`dom`, `rig` or `three`) and every
figure falls back within it. The report is right about this.

### 9.4 Voice

Out of scope, but the seam is §6.2: speech has a start, a text and a duration. A
voice clip would start there, and its real length would have to become the
line's speaking time, which is a floor change with its own design.

## 11. Risks and what to measure

| Risk                                                | Measure or mitigation                                                                                                    |
| :-------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------- |
| Models set `face` on every line, or never           | Count faces per spoken line and distinct moods per character in a live run; tune the skill wording, as for stickers.     |
| `face` raises `send_message` failures               | Unknown moods are dropped, not refused. Compare the failure rate before and after.                                       |
| Seen faces make characters talk about faces         | Read a live table after M1. The look is shown only on change and in few words; cut it to the mood word if needed.        |
| Lines land late relative to the highlight in M0     | Known and accepted for M0; §6.2 is the first item of M1.                                                                 |
| Reading mode still feels slow                       | Measure click-to-line wait in a live huddle. If it is often over a second: a deeper buffer for watching, off by default. |
| A reading-mode hold left on freezes the world       | Not durable; released when the view closes; the top bar shows the pause.                                                 |
| The clock above 1x makes a live scene unreadable    | The catch-up buffer and "Jump to live".                                                                                  |
| Portrait sizes differ between characters and worlds | A `scale` per outfit from the character's height, corrected by hand for poses that aren't standing (§8.1).               |
| Repository size                                     | Pilot numbers before the full import; the reserve in §8.3.                                                               |

## 12. Open questions

1. **Rights**: full-size franchise art in a public repository is a larger
   exposure than 256 px stickers. Shipping it with the world is decided; this is
   only a flag.
2. **Is the player drawn?** Assumed no (first person).
3. **The name** "Scene" in the UI.
4. **"Assets placed together"** is read here as: a character's stickers and
   portraits side by side in their workspace under the same names, and one
   shared `shared/backdrops/` library. If it meant one top-level art folder for
   the whole world, §8.1 moves but nothing else changes.
5. **The status system's code name** and the rest of
   [status](../../kazusa/references/status.md) §6.

## 13. Decision log

- **A face's words are frozen only when it changes, decided at send**
  (2026-11-12, building §6.3). The name goes on every line that carries a face,
  so the figure is right however the scene was opened; what listeners read
  (`seen`) is set before the line is said, against the speaker's last face
  there, so the retained plan and a replay agree. Comparing when each listener
  is notified would need the order of deliveries at read time.

- **A face is written into a spoken line** (`[face=<mood>]`), as a sticker is
  into a text. Talking and texting are two tools (`speak`, `send_message`):
  sharing one, characters wrote in-person scenes into their group texts
  (2026-12-02).
- **Relationship values are not frontmatter and not fixed** (2026-11-11, second
  review): generic pair attributes in the status system, with a design of their
  own ([status](../../kazusa/references/status.md) §4).
- **Faces are a bubble field, chosen by the speaker, and seen by listeners**
  (2026-11-11, review). The first draft had the decision model judge a face in
  the speech judgment and kept it invisible to characters. Review asked for
  characters to see faces and for the choice to come through the chat tool. A
  face characters react to must be the speaker's own, and a field costs no call.
  A sticker bubble in huddles was rejected: one more message, so one more
  attention decision per listener per face.
- **No new model or decision calls** (2026-11-11, review). Judged outfit and
  judged addressee were dropped. Outfit moved to the status system, set on
  `start_task`; who a line is to is not planned.
- **Backdrops are sets, like stickers** (2026-11-11, review): state × time of
  day, `[<state>-]<time>`, picked by code from the sim clock. Replaces "one
  picture and a colour tint". States exist in the naming now and switch later.
- **Outfit belongs to the status system** (2026-11-11, review), sketched in the
  kazusa skill's [status](../../kazusa/references/status.md) so the scene and
  stickers share one source.
- **Members without a slot are ignored** (2026-11-11, review). No chips, no
  "also here".
- **Five slots or one, balanced** (2026-11-11, third review, after seeing the
  prototype in a browser). Filling from the centre outward left a lone figure
  off-centre with an even slot count, and two-to-four-slot layouts on narrow
  screens overlapped badly. Now a wide scene always has five slots with the
  figures balanced about the centre (even counts skip the middle), and an
  upright phone shows one figure, the speaker.
- **The speaker is lit, not scaled** (2026-11-11, third review). Scaling from
  the feet lifted the speaker's eyes above everyone else's.
- **No portraits, no figure** (2026-11-11, third review). The avatar card stood
  in a slot among full figures and looked wrong; someone without art is not
  important enough to take one. Their lines still show.
- **Every huddle is a scene** (2026-11-11, third review). Without a backdrop the
  surface is transparent, slightly darkened; the figures in front are still
  worth seeing. The "has art" gate on the default is gone.
- **Art ships in the world's repository** (2026-11-11, review). The optional art
  pack was dropped; layered storage is only a reserve.
- **Reading mode** (2026-11-11, review): advance on click by holding the world
  one unheard line ahead, so the next line is there when the reader clicks.
- **No reduced-motion variant** (2026-11-11, review).
- **Scene state is a Zustand store** (2026-11-11, review), per the client's
  rules.

- **One line in the panel, echoes above it** (2026-11-12, after use). The
  three-line box put the newest speaker's name plate over an older line by
  someone else. Now the panel holds one line and earlier lines sit above the
  plate under their own names.
- **The reply row is in the panel; no Say | Do** (2026-11-12). The separate
  composer below the scene did not match its width and stopped the backdrop
  short. A reply wrapped in asterisks is an action.
- **Reading mode is client-side and simple** (2026-11-12). An Auto / Manual
  rework with quiet detection was built and withdrawn in favour of the first
  logic. The server-side hold and clock jump from the earlier §7 are dropped.
- **In reading mode the picture waits with the line** (2026-11-13, after use). A
  face changed as its line started, before the reader had advanced onto it, and
  a line already started was shown whole on an advance, so only a line asked for
  in advance was typed out. Now faces and turns change on the advance, every
  line is typed out, and a click while one is being typed shows it whole.
- **The lit figure follows the panel's line** (2026-11-12), not speaking events,
  which dimmed a speaker the moment their line finished.
- **Figures share one scale** (2026-11-12). Sizing by eye position rescaled
  every character; the importer's per-set height fit did too. Both are gone.
- **Figures are centred on the face** (2026-11-12), not the picture's box.
- **Figures are as tall as their characters** (2026-11-12): a `scale` per outfit
  from the character's height and the eye height in the picture, set by hand for
  the few poses that aren't standing. Matching face sizes across characters was
  tried and made sizes worse.
- **Figures stand on their feet** (2026-11-12), not on the picture's bottom
  edge: a wing, weapon or wheel that reaches lower left some of them floating.
- **One number sizes the whole cast** (2026-11-12): `FIGURE_HEIGHT`. Making the
  tallest fit is never done by shrinking individual figures.
- **No "…"** (2026-11-12): with the line delivered as it starts, a line being
  said is the typewriter.

## 14. Where the research report differs from this code

The report had no access to the repository. Corrections, so its details are not
copied by mistake:

| The report says                                                                | In this code                                                                                                                                                                    |
| :----------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Places are `shared/locations/<loc>.md`                                         | `shared/wiki/entities/places/<place_id>.md`, parsed by `PLACE_FRONTMATTER`.                                                                                                     |
| A room holds 20 to 100 agents in one conversation                              | A place holds many huddles. A huddle is one small conversation; huddles never merge, and people split off side conversations.                                                   |
| `sub_clusters` in place frontmatter for "conversation islands"                 | Redundant: that is what a huddle is, created by `speak`, not by a place's configuration.                                                                                        |
| A 4-slot LRU cache is the core of the stage                                    | A one-line rule for the rare large huddle (§5.3).                                                                                                                               |
| A client "time-dilation playback queue" paces lines by word count              | The server paces speech: speaking time per writing system, one floor per huddle. The client only catches up above 1x.                                                           |
| Lines clobber each other 200 ms apart                                          | A spoken line waits for the floor unless its speaker cuts in, which is a judged, visible event.                                                                                 |
| Focusing the input sends a floor-hold that pauses NPC turns                    | No such route, and the opposite design: the player is unpaced and can talk over anyone, to see who stops. Holding the world is reading mode's job, on a click, not on focus.    |
| Emotion comes from a `record_thought` tool and `[emotion]` tags, 5 or 6 values | No such tool. Looks are per character (`[outfit-]mood`, 50 to 84 each in the imported world) with outfits and face descriptions; the speaker picks a mood on the bubble (§6.3). |
| "Mask vs. motive" subtext under each line                                      | Monologues exist only on task transitions and are observer data. Showing minds goes through the lens layer, later.                                                              |
| A `visual:` block in `IDENTITY.md`                                             | `IDENTITY.md` is injected into every turn's system prompt. Art is files by convention in the workspace, like `avatar.*` and `stickers/`.                                        |
| Assets under `public/characters/<id>/` in the Next app                         | Art belongs to the world and is served by plugin routes through the proxy (D2). The app ships no world content (D1).                                                            |
| Backgrounds are `stage_backgrounds: { day, sunset, night }` URLs per place     | A place names a shared set; the set's files are named by state and time; code picks (§8.2).                                                                                     |
| "Zero-SQLite, file-first"                                                      | Machine state is in SQLite-backed keyed stores and Kazusa's own message database. Only qualitative content is Markdown.                                                         |
| Transport is "SSE / WebSocket / cached poll"                                   | One SSE stream per tab, `GET /kazusa/events`; no WebSocket from the browser.                                                                                                    |
| A new Zustand "Stage Director" store with its own roster, history and locks    | A Zustand store, yes (§5.2), holding only layout and lines. Roster, history and typing already live in existing stores and SWR caches.                                          |
| Phase 2 is PixiJS with Spine and Live2D; phase 3 is React Three Fiber          | Not scheduled. DOM covers static pictures. A canvas arrives with rigs or models (§9), and Spine and Live2D have licence terms to check first.                                   |
| A scroll lock and "Reading history" banner                                     | The transcript toggle is the backlog; the scene itself has no scrollback to lock.                                                                                               |
