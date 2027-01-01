# Kazusa Client UX Specification

## Contents

1. Principles
2. Visual language
3. Top bar
4. Section rail and sidebars
5. Stage: World
6. Stage: Chats
7. Stage: Timeline
8. Inspector
9. Status bar
10. Scale patterns (100–300 characters)
11. States: loading, empty, unavailable
12. Mobile

---

## 1. Principles

1. **Glance, then peek, then dossier.** Every entity has three zoom levels: a
   row or chip (glance), a hover card (peek) and the inspector (dossier). All
   three come from the entity registry, so every mention of a character, chat or
   place behaves the same way.
2. **Facts and thoughts are visibly different** (D7). The `<Fact>` and
   `<Thought>` components carry this styling. Never style subjective content as
   a fact.
3. **The simulation should explain itself.** When something happens, or fails to
   happen, the UI links to the cause it knows about: the message that woke
   someone, or the task they were in. Don't invent causes.
4. **Detail is opt-in at scale.** With 300 characters, the default views are
   aggregate and filterable. Per-character depth shows up for the selection, the
   watchlist or compare lanes.
5. **Sim time everywhere.** Use the format `Day 3 · 14:32` and relative
   durations in sim minutes (`34m left`, `12m ago`).

## 2. Visual language

- **Aesthetic:** a neutral, dense, calm instrument panel. Generous line height
  for body copy, tight rows in lists. No decorative illustration in the chrome.
  World imagery (avatars, a future map) supplies the color and personality.
- **Tokens (3–5 colors):** `background`, `surface` (cards, rails), `foreground`,
  `muted` (secondary text, borders), and one `accent`. World metadata may
  override `accent`. Status colors reuse the accent and muted tokens plus a
  single `destructive` for errors. No purple or violet, and no gradients.
- **Type:** `M PLUS Rounded 1c` (`--ui-font-face`) with `tabular-nums` for sim
  times, IDs, counts, and durations.
- **Presence ring (the signature element):** a ring around every avatar,
  encoding _structured_ state only.

  | State          | Source field                          | Rendering                                                                          |
  | -------------- | ------------------------------------- | ---------------------------------------------------------------------------------- |
  | Idle           | `status.brain = "idle"`               | thin solid ring, muted                                                             |
  | Thinking       | `status.brain = "thinking"`           | accent arc rotating slowly (respects `prefers-reduced-motion`: static accent ring) |
  | Composing      | `status.composingIn.length > 0`       | accent ring with three-dot notch                                                   |
  | Queued stimuli | `status.queued > 0`                   | small mono count badge at 4 o'clock                                                |
  | Unknown / NPC  | `brain = "unknown"` or `kind = "npc"` | dashed muted ring                                                                  |

  Never derive ring state from task type or description text. Rest or sleep
  appearance arrives only when the backend exposes a structured field.

- **Fact style:** an upright, iconified chip or line in foreground on surface,
  for example `▸ Started reading · 60m`.
- **Thought style:** italic muted text with an attribution prefix ("Alice
  thinks" or a leading avatar) and an optional confidence bar. Inline only,
  never a card.
- **Timeline kinds** are told apart by Lucide icon and label. Don't add a hue
  per kind.
- **Motion:** one restrained entrance for new live events (fade and slide 4px).
  No scattered micro-animations.

## 3. Top bar

From left to right:

- **World title** from world metadata (fallback "Kazusa").
- **Sim clock:** `Day N · HH:MM`, a day-phase label (Morning, Afternoon,
  Evening, Night) derived from sim time, and the date on hover. Mono.
- **Speed controls:** Pause, 1×, 10×, 60× (presets are configurable), plus an
  "Advance" popover (+15m, +1h, +custom). Forward only. Observer lens only. Each
  control is an action on `POST /kazusa/clock`. Show an optimistic value, then
  reconcile.
- **Search (⌘K):** a command palette over characters (fuzzy match on full name,
  short name, aliases and affiliation), chats, places (later) and sections. When
  only the short name explains the match, show it in parentheses after the full
  name. Selecting an entity sets the selection without leaving the current
  section. Selecting a section navigates. Triggered from the rail's search icon,
  the top bar on phones, or ⌘K / Ctrl+K anywhere.
- **Lens indicator:** "Observer" (a disabled select until the Player lens
  exists).

The top bar never hosts feature-specific controls. Those belong inside their
stage view.

## 4. Section rail and sidebars

Each column narrows the one before it: **rail** (where) → **section sidebar**
(which) → **stage** (what) → **inspector** (details).

- **Rail** (`md` and up): one icon per registered `StageView`, a tooltip with
  its label, an accent bar on the current section, and an optional count badge
  (Chats unread). The ⌘K search icon and the Settings gear sit at the bottom.
  Settings is a separate button outside the tab list; opening it deselects the
  main tabs. On mobile the main sections form a bottom tab bar and Settings
  opens from More.
- **Settings** has its own navigation button and page: its sidebar lists
  categories (Connection, Models), the stage shows one page of titled blocks,
  and below `lg` the category list is the first screen. World defaults live
  here; per-character overrides live in the inspector, and each side links to
  the other.
- **Settings → Models**, top to bottom: **Providers** (connected ones only, each
  saying what it runs or what's wrong; the rest are behind **Add provider**, a
  search whose first choice is a player's own OpenAI-compatible server), **Main
  models** (characters, console), **Helpers** (decisions, memory search,
  pictures, voice, translation), then OpenClaw's settings file. A model is one
  row: what it's for on the left, its picker on the right (`ModelRow`,
  `RoleRow`). Keys and addresses are typed in dialogs. A player's own provider
  (`custom-provider-dialog.tsx`) needs only an address: **Find models** asks the
  server, adds up to twelve at once and offers more as suggestions, and any id
  can be typed. Removing one names what it runs. With no provider connected,
  only the invitation to add one and the settings file show: pickers with
  nothing to pick would each repeat the same missing thing.
- **Section sidebar:** each `StageView` registers its own `sidebar`. There are
  no sidebar tabs, and a sidebar never shows another section's content. Sidebars
  share one toolbar shape: search (the count lives in the placeholder) and a
  single trailing action. A dot marks non-default filters.
- **Below `lg`** the sidebar isn't docked. Chats shows it as the section's first
  screen until a chat is opened (with a back button on the stage). World opens
  on the map, and "Who's where" opens its sidebar as a sheet. Timeline opens it
  as a sheet from a Filters button.

**Chats sidebar:** rows show a presence avatar for DMs (so you see who is
thinking about a reply), last message or a typing shimmer, time, unread. Every
row reserves 48 px for its icon. Show the other members, excluding the player.
When reading along, show everyone. Two faces overlap. Three form a triangle with
two above and one centered below. Four fill a 2×2 grid. For five or more other
members, the bottom-right circle counts those beyond the first three (five
others show "+2"). Offstage portraits fade against a solid circle so faces
behind them stay hidden. Trailing action: New chat. Observed chats will appear
below as a section (needs `observe`).

**World sidebar (who is where):** one row per person, never folded.

- **Watching:** starred characters who are onstage.
- **Each occupied place** as a heading (name, outermost area), in map order,
  with its people under it. The heading flies the map there and opens the place.
  Empty places are left to the map and ⌘K.
- **On the way** (time to arrival) and **Not on the map** (onstage, no
  position), only when someone is.
- **Search** covers the whole cast, offstage too.
- **Footer:** "N of M onstage · Change" opens the cast list.

**Characters sidebar (the cast):** a contact list with sticky headings.

- Show the full name in the order the world gives it. In compact labels use the
  character's `shortName`, falling back to the first word of the full name.
  Character search and the person picker in States also match the short name.
- **Show:** Everyone, Onstage, Offstage.
- **Group by:** Group (nearest, named from its page; "No group" last), Name
  (`nameInitial`: base letter, Korean consonant, kana row, Chinese reading from
  `pinyin-pro` loaded on demand; "#" last), Activity (task category, then none,
  then Offstage) or Status (Thinking, Composing, Waiting, Idle, Offstage; one
  each, `statusOf`).
- **Rows:** greyed avatar offstage; a You badge on the character you play
  (Played on someone else's).
- **"⋯":** New character, Who's onstage…, Play as character….
- **Group headings** (Group only): Bring all onstage / Send all offstage, for
  the whole group whatever the search hides. Both open the cast list prefilled.
- **Cast list** (`cast-dialog.tsx`): fixed height, search, All/None, a lit face
  is onstage, a tag only on rows that would change, cost and paused-clock notes,
  one Apply. A played character stays lit and locked.
- Only the cast: not the system agent, not a person who is just a page.

**New page / New character** (one dialog, `new-page-dialog.tsx`): Name, Id (from
the name, `lib/wiki/page-id.ts`; Customize to type one; "It can't be changed
later"), Concept or Character, and in the World Wiki **Simulate**: on, the
character joins the cast offstage and opens in Characters; off, a page only,
opened in the Wiki. A page is saved at once, so an empty one can be found and
deleted. Creating or deleting a character waits for the Gateway to reload the
cast (up to 20 s; past that it answers anyway and the roster catches up).

**Timeline sidebar (filters):** Following (Everyone / Watchlist, plus any
specific characters from "Open in Timeline" as removable chips) and Show (one
checkbox per registered timeline kind; the default set, every kind without
`hiddenByDefault`, means no `tl.kinds` param). Clear resets everything.

## 5. Stage: World

The map, always; the sidebar says who is where.

- **URL params:** `world.in` (`place:<id>`, the place the map flies to) and
  `world.plane`.
- **Map:** regions stack a translucent fill, so depth reads as contour lines. An
  island is the rounded hull around what's in it (a fixed-size open space, its
  places, its sub-areas' islands), rounded at the area's own scale and cached
  per area, so moving one place changes only that side. Roads on foot are solid;
  anything ridden is dashed. An area's inside opens with zoom, and hidden places
  pass their roads and people to the area around them. What's written is decided
  per zoom on screen pixels (`planLabels`): people, then area names, then other
  places, then travel times, each only if it fits. Everyone onstage stays on the
  map. Coordinates come from each page's `map`, and each plane is its own map;
  roads to another plane aren't drawn. Editing is explicit (Edit map), so a
  stray drag while panning can't change anything.
- **Map editor** (tablet and desktop; hidden below `md`), for whoever may manage
  the world. Everything is a draft until Save writes it in one batch
  (`POST /kazusa/places/edit`: new pages, fields, roads, then removals, checked
  whole first); every edit is a step Undo and Redo name. What a creator does,
  and how:
  - **Add a place:** double-click the map (inside the area under the pointer),
    or the bar's add button / `N` (middle of the view). It lands in the nearest
    free spot, so nothing else moves; its name is focused, and its id comes from
    the name at save time.
  - **Move:** drag a place (its inside comes along) or arrow keys on a focused
    place. Nothing else ever moves: a place with a position keeps it until
    someone moves it, so islands may overlap if put there. The one exception:
    places saved on the very same spot are spread so none hides another.
  - **Nest:** let go on another area's island or on a place to put it inside;
    the target lights up in the accent colour and "Into X" says so. Let go
    anywhere else (its own area, open ground past its edge) and it stays in its
    area, which grows to hold it. To move it out to an area above, let go on
    that area's centre dot, or use Inside in the card.
  - **Roads:** drag the knob beside the picked place to another place or area,
    or "Add a road to…" in the card; click a road to edit its ways (the first is
    the usual one), minutes and note. A road is written on one page; a new one
    on a new place's page.
  - **Edit:** name (the old name stays an alias, cards follow), walk-in minutes,
    Arrange inside (an area), Auto-arrange (the whole plane).
  - **Card:** the name as its heading, then Inside, Walk in and Roads, and the
    buttons Open Wiki, Rearrange (areas) and Delete. No explanatory text: labels
    are one or two words, and the bar shows only what changed.
  - **While dragging**, the map is laid out as letting go would leave it (the
    area it's in, or would go into, grows to hold it), and what's shown stays as
    it was when picked up, so nothing hides as it passes over.
  - **Delete** (card or Delete key): what was inside moves up, roads to it go;
    Save asks first and says, for each deleted place with people in it, how many
    would move and where to.
  - **Find:** ⌘K or the list beside the map picks a place into the editor and
    flies to it; places made in this edit and the pick always show.
  - Close asks before throwing edits away; leaving the page with edits asks too.
    The draft survives switching sections.
- The map shows everyone onstage who has a position. Narrow screens show the map
  with a "Who's where" button that opens the sidebar as a sheet. A world without
  places shows "No map yet".

## 6. Stage: Chats

Each chat conversation opens inside its dedicated view (`features/chats/`).

- **List sections:** **Mine** (the player is a member: composable, typing, the
  current behavior) and **Observed** (all other canonical chats through
  `/kazusa/observe/*`, read-only).
- Filter both by **All** (default), **DMs**, **Group Chats** or **Favorites**.
- **Who writes the messages:** `features/chats/ai-notice.tsx` says under the
  reply box, in the scene's panel, in the observing note and in the visitor
  welcome that AI does. Only a hosted world shows it (Kazusa Cloud), or one
  started with `KAZUSA_AI_NOTICE=1`; the rest draw nothing in its place. Laws on
  AI companions ask for it to be easy to see from before the first message: keep
  it in view and at full `text-ui-soft` contrast, never in a placeholder or a
  tooltip. Its other wording is for chats a person may be speaking in.
- **Observed chats look different:** an "Observing, read-only" banner, no
  composer, and a muted surface. Nobody should mistake observing for
  participating.
- **List controls:** search, a participant filter (multi-select characters),
  "Live now" (activity in the last N sim minutes), sorted by latest sequence.
  The list is virtualized, since observed chats can number in the thousands.
- **The list is the Chats section's sidebar**, not part of the view. Below `lg`
  the view shows it as the first screen until a chat is open.
- **Face to face vs. on the phone:** huddles (`type: "huddle"`) are listed first
  under "In person at <place>", and the text chats under "Messages" (no headings
  when there is no huddle). A huddle's header says "In person at <place>", its
  composer reads a message wholly wrapped in asterisks (`*waves*`, `**waves**`)
  as something done, sent as an action without them (`parseReply`; anything else
  is said as typed, and text chats read nothing into asterisks); its placeholder
  says so ("Say something, or _do something_") and a draft that would be sent as
  an action shows in the actions' muted italics. It has no member management
  (people join by speaking and leave by walking away), and someone saying a line
  reads "speaking" (the event's `mode`). Titles come from members when the
  server's title is just a member id (`chatTitle`), so a DM shows the partner's
  name.
- **Actions** (`type: "action"`) are narrated, never bubbled: one line in the
  sender's lane, the name upright and the rest italic ("**Kazusa** leans back.
  She sips her tea."). The text is stored without its subject, the client
  supplies it (`actionLine`), so multi-sentence prose reads naturally, and a
  model that names itself anyway or wraps the line in asterisks does not produce
  a doubled name. A speech run right after the same sender's action skips its
  name header. The list preview narrates actions the same way ("Sensei waves",
  never "You waves") and prefixes group and huddle lines with the speaker.
- **Presence-aware header:** the title and subtitle are plain text; only what
  says where it goes is clickable. A DM shows the partner's avatar (opens them)
  and current activity (task icon, "Reading · 34m left"; typing overrides it). A
  group's subtitle names the members; a huddle's title is the place (a link to
  it) over "In person · names". Groups reuse the sidebar icon and show the same
  other members and overflow count in the subtitle. Huddles stack up to three
  faces. Both icons keep presence rings and open the chat details as one button,
  hidden below `sm`. Then one contextual action (Add people in a group, Call
  people over in a huddle, Talk in person in a DM when you stand together) and
  Details (ⓘ), pressed while the inspector already shows the chat's subject.
  Observed chats get faces and Details only.
- **The inspector follows the open chat:** opening a chat selects its subject
  (the partner of a DM, otherwise the chat: members with their activity, and a
  huddle's place). It is a quiet selection: below `xl` it does not pop the
  inspector sheet over the chat. Selecting something else afterwards sticks; a
  link that carries both `chats.id` and `sel` keeps its `sel`.
- **Voice messages:** a bubble with a play button, bars and its length. There is
  no audio until someone presses play, so the bars start as how the words would
  rise and fall (`expectedLook`): louder at the start of a sentence, a dot at
  each breath, more of them the longer it is. Once played, they and the length
  are the voice that was heard (`heardLook`), kept in this browser. Until opened
  its button stands out and its words stay hidden, in the chat list too ("Voice
  message"); played, its words come out as they are said and stay, on this
  browser, and the bubble grows a line at a time: never leave room for words not
  said yet. A captions button shows them without playing. While one is made the
  bars pulse; the button stops it. Its bars are a slider (`ui-sdk`) while it
  plays and once it was opened: dragging or pressing them moves it, silent until
  let go, and starts one that wasn't playing; words already out stay out. Before
  that a press on them plays it from its start. A touch that turns into
  scrolling the chat moves nothing. Whoever can't hear its sender gets its
  words, after how it sounded. While one is recorded the header says so and the
  typing bubble has a microphone. A screenshot shows its words.
- **Scene or Transcript:** a sent huddle (yours or observed) can be drawn as a
  scene instead of the transcript. Behind the people is the place's backdrop for
  the sim hour; a place without one has no picture, only the app's background
  darkened slightly, and no big place name (the header names it). Only people
  with portraits are drawn: anyone without them never appears and never takes a
  place, and their lines show in the dialogue box under their name, as the
  player's do. A wide scene has five places and an upright one (a phone held
  upright) has one, nothing in between. In the wide scene the figures stand
  balanced about the middle (one in the middle; two either side of it; three in
  the middle three; four skipping the middle; five across), in the same
  left-to-right order; when someone comes or goes the others slide to their new
  places, and nobody moves because someone speaks. With more than five who can
  be drawn, someone not shown who speaks or acts takes the place of whoever did
  so longest ago. On an upright phone the one figure, from the chest up, is
  whoever said the newest line or started speaking last, a change fading across
  in place, placed by the eyes so the face stays in the frame (a taller person's
  a little higher). Every picture is drawn at one scale for the scene times its
  own, which makes each character as tall as they are, with the figure, not the
  picture, centred on its place and standing on one floor line at the scene's
  foot; nobody is enlarged or shrunk to fit. A figure shows the face of the
  latest line its person gave one, from when that line starts, until they show
  another or leave; before any, their resting picture in their usual clothes.
  Whoever's line is in the panel (said or done, still being said or finished) is
  at full brightness for as long as it is there, and everyone else a little
  dimmed, even someone else who is speaking; when the panel's line is the
  player's or someone not drawn, or there is none, nobody is dimmed. Nobody
  grows or steps forward. The scene runs down to the bottom edge; at its foot,
  in one centred column with one left edge, a panel on a flat scrim of the
  background colour holds exactly one line: the newest, under a name plate that
  is always its speaker's, or an action as italic narration without a plate. A
  line being said types out letter by letter at the speaker's own pace, a little
  faster than it is said so it stands whole for a moment before it lands (frozen
  while the world is paused), and becomes the line as committed: whole, or cut
  short with a dash, losing whatever was typed past the cut. Someone cutting in
  takes the panel; the line they cut goes on above it and lands there. A line
  that never lands goes, and the one before it comes back. No animated dots
  anywhere. (A Gateway too old to send the words: the panel keeps the previous
  line until the new one lands whole.) The panel is never taller than half the
  scene; a long line scrolls inside it. The two lines said before it float above
  it as echoes, each small on its own thin scrim with its own name, the older
  fainter, fading about 12 seconds after they left the panel (hovering holds
  them); they never sit between a plate and its words. "N behind · Jump to live"
  appears on the panel's edge while lines wait their turn. In your own huddle
  the panel ends with the reply row: a borderless box that grows to about four
  lines ("Say something, or _do something_"; Enter sends, Shift+Enter breaks the
  line) and Send, the same draft as the transcript's box; why nobody answers
  shows as a slim row just above the panel. The scene never shows an unsent
  line: a reply that fails says so in a toast whose Show button opens the
  backlog, where it can be retried. Someone else's huddle ends its panel with
  the read-only note instead. People walk in and out with a short fade and
  slide. A **Scene | Transcript** control in the header switches (`chats.as`,
  also remembered as the default); every huddle opens as a scene, with or
  without art, unless the link or that choice says Transcript; the buttons only
  the scene has sit left of it, so it never moves. Text chats never show it.
- **Full screen:** while the scene shows, a button left of the switch shows it
  full screen: the backdrop, the people and the panel with, in your own huddle,
  its reply row, so you can keep talking (someone else's huddle keeps its
  read-only note instead). The browser's full screen where it can, else the
  scene laid over the whole window (an iPhone); either way an icon-only exit
  button, in a cluster of icon buttons with tooltips at the top right (Backlog,
  Reading mode, Exit full screen), and Escape leave, and the sim time shows
  quietly in the other corner since the top bar is hidden, with the top bar's
  own clock controls (pause, speeds, advance) beside it for someone who may
  control the clock. A wide screen gets five places, an upright phone one.
  Switching to the transcript, the huddle ending or leaving the chat ends it. It
  is not remembered and not in the link. Backdrops are cropped, never stretched
  or boxed: an upright or near-square scene shows the middle of the picture, a
  wide one a little more of the top than the foot, which the dialogue box
  covers.
- **Backlog:** the transcript over the scene, as a visual novel's backlog: the
  same messages, receipts, stickers and actions, opened at the latest. A
  right-hand panel of readable width over a flat shade of the background (the
  whole scene on a phone), inside the scene, so it works in full screen too.
  Opened by clicking an echo, or by Backlog in full screen's cluster; closed by
  its button, a click on the shade, or Escape, which then does nothing else (it
  does not leave full screen). It never advances anything in reading mode.
- **Reading mode:** an open-book button left of full screen (and in full
  screen's cluster), off by default, offered only to someone who may control the
  clock. While on, new lines do not show as they arrive: they wait for the
  reader. The world runs while nothing waits and pauses while a line waits; a
  paused world is started at 1× when it is turned on, since a line needs the
  world to run. An advance (a click or tap anywhere on the scene but its
  controls, the reply row, the echoes and the backlog, or Space, Enter or →
  outside a text field; the whole scene shows the pointer) shows the next
  waiting line (one that has started being said counts, and types out from where
  it has got to, or shows whole when more lines still wait behind it; its
  speaker's face and turn change then, not before, and someone who left while it
  waited is not brought back); an advance while it is still typing out shows it
  whole; when nothing else waits the world runs again. Asked for with nothing
  waiting, the next line shows the moment it lands, and the panel's corner says
  in words who is thinking or speaking (no animated dots); a breathing caret
  there says a line is ready. Echoes stay until pushed out. A reply first shows
  what waited, is sent, then the world runs, and the line that follows it shows
  as it arrives, without a click. It ends, showing everything that waited and
  putting back the speed it found exactly (paused included), when turned off, on
  switching to the transcript, on leaving the chat or the page, when the huddle
  ends, or when the speed is changed from the top bar or the scene's own clock
  controls or a save is being loaded (then without setting anything back: a
  loaded game starts paused), or when the page comes back from the browser's
  back-forward cache. A speed it could not set is tried again shortly, and
  leaving still puts back the speed it found. It is not remembered and not in
  the link: opening a chat never pauses the world.
- Deep links: `view=chats&chat=<chatId>&msg=<messageId>` scrolls to the message
  and highlights it. Timeline rows link here.

## 7. Stage: Timeline

The world journal, designed for hundreds of actors. There are **no default
per-character swimlanes**.

### 7.1 Layout

```text
┌ Facet bar: [Characters ▾ 3] [Kinds ▾ task, chat] [Chats ▾] [Watchlist only] [Compare ▸] ┐
├ Overview strip: stacked histogram of events per bucket across the loaded range;   ┤
│ drag/click to jump; current viewport window highlighted                              │
├ Event stream (virtualized, newest at bottom, sticky day/hour headers)               ┤
│ Day 3                                                                                │
│ 14:00 ───────────────────────────────────────────────────────────────────────────── │
│ 14:02  ▸ [avatar Alice] Started reading · 60m · "Counterpoint, Ch. 4"               │
│          Alice thinks: just one more chapter before the seminar…                     │
│ 14:05  ✉ [Bob] → [Group: Study Hall] "anyone at the library?"          open chat ›  │
│ 14:10  ⋯ 12 characters started sleeping (14:05–14:10)                     expand ▾  │
│                                                       [ 4 new events ↓ ] (live pill) │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

### 7.2 Behavior

- **Presets:** Activity is the default: all events except clock changes,
  encounters and interrupted activities. It includes ignored/deferred messages
  so a missing reply can be understood without changing filters. Highlights
  shows activity starts and delays, and the nights of older worlds. Everything
  includes every kind. Spoken and Texted show only what people say, in person or
  in text chats.
- **Data:** `useSWRInfinite` over `GET /kazusa/timeline?before=` (scrolling
  back), plus live `journal` events appended at the tail. Filters map 1:1 to
  query params (`actors`, `kinds`, `chats`). The server filters; the client
  doesn't download everything and filter locally.
- **Live tail:** at the bottom, new events auto-append. When scrolled away, a "N
  new events" pill appears, like a chat scroller.
- **Overview strip:** from `GET /kazusa/timeline/histogram` with the same
  filters. It scales with time range, not character count.
- **Collapsing:** consecutive events with the same `collapseKey` (low-salience
  kinds such as identical task starts) merge into one expandable summary row.
- **Row anatomy:**
  - sim time (mono), kind icon, and actor chips (max 3, then `+n` that opens a
    popover)
  - the `fact` line
  - an optional `thought` line in thought style
  - an optional target link (opens a chat at the message, or selects an entity)
- **Compare mode:** pin up to 8 characters (the watchlist is a preset). A Gantt
  of task bars for the visible time window appears above the stream. Lanes are
  only for the pinned set, so this stays cheap at any world size.
- **Inspector integration:** the inspector's "Recent" section is this same
  stream component, filtered to one actor and limited to a few rows, with "Open
  in Timeline" applying `tl.actors=<id>`.
- **URL params:** `tl.actors`, `tl.kinds`, `tl.chats`, `tl.compare`, and later
  `tl.at` (replay cursor, see the roadmap).

## 8. Inspector

Entity-polymorphic and deliberately slim. Sections are registry entries. If a
section starts growing tabs, the depth belongs in a stage view instead.

Start from the player's question for each section (the `kazusa` skill's design
method, perspective 2): what are they doing, how do they feel, what have they
been up to, who are they. A section that answers none of these, or repeats
another one, does not belong. Prefer one line of facts to a card; icons only
where they tell kinds apart; no system jargon (ids, "stimuli", brain states the
presence ring already shows).

**Character:** the panel answers, without scrolling, who they are, what they are
doing and how they feel. Everything else folds under its title (the inspector
frame's `fold`), with its key fact beside the folded title, and the viewer's
open or folded choice carries over to every character.

1. **Header:** presence avatar (large), name (id on hover), their description
   (two lines at most, its `[[links]]` live), and "NPC"/"Offstage" only when so.
   A failed turn is one red line, "Latest turn failed: …", whose whole error
   opens on click. Then one toolbar of icon buttons with tooltips, most used
   first, as many as fit, the rest in More: Message (hidden while your direct
   chat with them is open), Talk in person (same place) or Go to <place>, Stop
   thinking (only while they are), Memory, Brain, Enable/Disable (manage);
   Watch, Wiki page, Chats and Timeline always live in More. Who you play is
   chosen from the status bar, not here.
2. **Now:** the task as one line (category icon and label, `34m left`; the
   start–end times on hover), the description clamped to two lines (tap to
   expand), the progress bar; then the place on one line (`2h here`, the area on
   hover) and who else is there: one person as their chip ("With <Airi>", which
   selects her), more as up to four faces and "With Airi and 3 others", which
   opens the full list (people they have not noticed are dimmed, "Hasn't noticed
   them" on hover). On a trip, "To <place> · arrives 20:40" and "Near <place>,
   then <purpose>". Then "Writing in <chat>" while composing.
3. **Desires:** background pressure, so it stays quiet: only desires below the
   world's initial state, or ones the current task is moving (accent, target
   tick, trend arrow), get a row: prettified name, a bar segmented at the
   world's state boundaries, and the state word the brain reads. When none do,
   the three lowest, so the section always says something; "N more" shows the
   rest (remembered). Hidden for the one you play. When each changes ("Rising to
   full by 07:00", "Turns low in 38m") is in the name's hover with the
   description, never a line of its own. Levels are computed on the client from
   the closed-form record; no numbers are shown (they are in the meter's ARIA
   value).
4. **Recent** (folded; "Task started at 23:15"): the last 3 journal events for
   this actor (`RECENT_KINDS`: activity starts/delays, chat changes, encounters
   and ignored/deferred messages; independent of Timeline presets), plus "Open
   in Timeline".
5. There is no About section: the header's description and the Wiki page (in
   More) cover who they are.
6. **Model** (live agents only; folded; the model's name, "(world)" when it
   follows the default): chat model and reasoning level, each saying whether it
   follows the world default or was chosen for this character, with "Use world
   default" to undo a choice.
7. **Memory and context** (live agents only; folded; "Follows the world" or how
   many settings are theirs).

The player's chats with a character are one tap away through Message and the
Chats list, so there is no Conversations section.

**Chat:** type ("Group chat", "In person at <place>"), members as roster rows
with their activity, "Open in Chats" unless it is already open.

**Place:** area breadcrumb above the name, summary, aliases, description
(collapsed), "Open in World"; Here now / Inside / On the way here; Getting
around (parent, children, connections). Place chips inside place lists drop
their pin.

## 9. Status bar

A slot registry for small global signals. It never holds controls that change
simulation state.

Each item links to the tab that holds the detail:

| Side  | Item       | Content                                                                                     |
| ----- | ---------- | ------------------------------------------------------------------------------------------- |
| start | Connection | `● Live` / `◌ Reconnecting…` / `✕ Offline` with last-event time                             |
| end   | Machine    | `Low on memory`, for the owner while the world's machine is short of something: what to do  |
| end   | Update     | A new Kazusa release, for whoever maintains this machine: Settings → Updates                |
| end   | Problems   | `⊗ 43 ⚠ 1` for every wiki, the characters' own included (managers; hidden at 0): Problems   |
| end   | Failures   | `2 failed`: whose latest turn or decision failed, each opening that character               |
| end   | You        | "You are <name> at <place>" or "an observer": Play as, and the place                        |
| end   | Activity   | What you have who you play doing, only while there is something; opens Set activity         |
| end   | Activities | One total of people thinking, writing or waiting; opens the grouped list, including at zero |

What the machine is short of also shows once as a notice that stays until it's
closed, then not again for a week. A phone has it in More, with the dot. It says
what's wrong, what that does to the world, and in one line what helps: fewer
active characters, and for the processor also fewer thinking at once, which
hardly changes the memory used. A full disk has no such advice, and nothing here
mentions where the world is hosted or getting more. Settings → Usage always
shows how much of each is used, above what the LLM calls cost.

Mobile keeps Activities in More and omits app-update alert rows and dots. A
release can be skipped in Updates; a version-specific cookie hides its alerts
until a later release. A container announces nothing, unless its host sets
`KAZUSA_UPDATE_URL`: then it's told like any other copy, and Updates links to
that page instead of installing.

Reserved for later: storyteller ticker (salient journal kinds), next scheduled
wakes, token/cost meter (Observer debug), notifications and mentions.

## 10. Scale patterns (100–300 characters)

- Virtualize every list longer than about 50 items: roster, timeline, observed
  chats, tree occupants and the palette.
- Filter and aggregate on the server. The client renders windows.
- Keep high-frequency live state in Zustand with per-id selectors. A delta
  re-renders one row. The clock anchor and sampled time live in a separate store
  so timer ticks do not evaluate entity selectors.
- Use the shared `useSimNow` (minute resolution by default). Rows compute "time
  left" from it without their own intervals.
- Focus sets (watchlist, compare pins, selection) are the only path to
  per-character detail in aggregate views.
- Collapse low-salience runs. Surface high-salience events first in summaries.

## 11. States

- **Loading:** skeleton rows sized like real rows, with no layout shift.
- **Empty:** one sentence explaining why ("No events match these filters") plus
  a reset action.
- **Unavailable:** "Not available from this backend yet", naming the missing
  domain, for example "Needs: timeline". Never a blank panel.
- **Error:** inline alert with a retry. SSE errors surface only in the status
  bar's connection item.

## 12. Mobile

- The stage is full-screen. The view switcher becomes a segmented control in the
  top bar.
- The roster is a left sheet and the inspector a bottom sheet (snap points 50% /
  90%).
- Dialogs open as sheets from the bottom (`DialogPanel` / `AlertPanel` in
  `ui/dialog.tsx`), capped at `calc(100dvh - 3rem)` on mobile.
- Status items fold into a top-bar overflow menu.
- The timeline overview strip collapses to a thin scrubber. Compare mode is
  limited to 3 pins.
