# UI Architecture on ui-sdk

Read before touching `apps/web/ui/` or `apps/web/features/`.

Kazusa's web interface is built natively on [ui-sdk](https://ui-sdk.dev)
(`@ui-sdk/react` and `@ui-sdk/core`). Layers are enforced by
`no-restricted-imports` in `apps/web/eslint.config.mjs`:

```text
packages/pages/          # @kazusa/pages: how a world's pages are drawn, for this app and any
                         #   other site that shows a world. Props in, no hooks into the app
  src/map/               # @kazusa/pages/map: the world map. `useMapView` decides what shows,
                         #   `MapCanvas` draws it; `PlaceMap` is the whole thing read-only
  src/map/canvas*.ts(x)  # pannable canvas: ui-sdk createViewport + spatial roving focus,
                         #   with a camera that flies (van Wijk), glides (springs) and
                         #   coasts after a fling; reduced motion jumps
ui/                      # generic component library built on ui-sdk: no Kazusa data
  theme.css              # two-hue palettes on <html data-palette>, --ui-* tokens, light/dark
  tailwind.css           # the app's own animations, over @kazusa/pages/styles.css (ui-* colours)
  palettes.ts            # palette list (stable values, shown labels, swatches)
  cx.ts, avatar.tsx, …   # from @kazusa/pages, for the many files here that use them
  <name>.tsx             # one component (or family) per file, wrapping @ui-sdk/react parts
features/                # the application, built strictly from ui/ + lib/ + hooks/
  shell/                 # frame, sections, top bar, clock/, status bar + status/, More sheet,
                         #   saves, visitor welcome, command palette, details panel
  setup/                 # SetupFrame, first-run SetupGuide, CastPicker, PlayAsPicker,
                         #   AccessGate, StartOver
  characters/ places/ chats/ world/ stats/ timeline/ wiki/ settings/
app/globals.css          # @layer ui-sdk; @import "tailwindcss"; @import "../ui/tailwind.css";
app/layout.tsx           # M PLUS Rounded 1c as --ui-font-face, bg-ui-ground, NuqsAdapter
```

## Layering and Styling Conventions

- **`ui/`** imports only React, `@ui-sdk/*`, `lucide-react`, and
  `@kazusa/pages`. No `@/`, `@kazusa/client`, `nuqs`, SWR, or Zustand.
  Components accept plain props (`presence`, `name`, `src`), never domain IDs to
  resolve internally. Never mention a franchise or setting name.
- **`features/`** imports UI components from `@/ui/*` and `@kazusa/pages`, never
  `@ui-sdk/*` directly; extend or add a `ui/` wrapper instead (`TextButton` for
  a press that reads as prose).
- Style with Tailwind v4 classes keyed on `ui-sdk`'s state attributes: `ui-*`
  palette tokens (`bg-ui-surface`, `text-ui-soft`, `inset-ring-ui-line`,
  `shadow-ui`, `animate-ui-*`), `rounded-full` or explicit pixel/rem radii
  (`rounded-[1rem]`), explicit border colours (`border-ui-line`), and `cx` from
  `ui/cx.ts` so caller overrides win. Size icons with `[&_svg]:size-4` on the
  parent.
- Before using or adding a component, follow the `ui-sdk` skill and read
  `node_modules/@ui-sdk/react/docs/llms.txt`, then the page for each component
  (`docs/components/<name>.md`). To compose a custom primitive from behaviors,
  inspect `docs/core.md` headings and `docs/rendering.md`.

## Shared pages (`packages/pages`)

A page's layout lives here once: `PageHead`, `Eyebrow`, `PageColumns`,
`PageFacts`, `PageDetails`, `PageArticle`, `Prose` and links, `PageTree` and
`ShelfTiles`, the `Yearbook` with its tiles, `CastNav`, `Looks`,
`AcquaintanceCard`, `PictureFrame`, and what they are made of (`Avatar`,
`Portrait`, `Infobox`, `Tabs`, `Tree`, `PackedGrid`). The app's `features/wiki`
and `features/characters` give them this world's live data and its actions.

- A component takes what it shows as props. It fetches nothing, reads no URL and
  knows no other app. Links ask `PageLinksProvider`, which the shell fills in.
- Page text can be a stranger's. `Prose` draws a few marks and links only pages;
  keep every pattern linear, as `pages.test.ts` checks with hostile text.
- Its words are the `pages` messages, in `packages/pages/messages`. The host
  adds them to its own under `pages`, and `npm run translate` covers both.
- Its colours are the `--ui-*` tokens, which the host defines.
- Icons and ui-sdk parts must exist in every host's version, not only this
  one's.
- Another site takes a build of it: `npm pack -w @kazusa/pages` writes
  `kazusa-pages-<version>.tgz`. Raise the version with each change the other
  site takes, so its lockfile sees a new one.

## Surface Decisions

### Chats and World Conversations

- **Chats (`features/chats/`)** holds direct and group conversations (unread
  counts and composer with `ui/composer.tsx` + `ui/scroll-log.tsx`). Huddle
  links (`chats.id` of a huddle, `chats.talk`) route to World.
- **World (`features/world/`)** holds face-to-face huddles over the map
  (`world.talk=<chatId>`, `world.as=scene|list`, `world.with=<characterId>`),
  opening with an iris transition from the trigger point (`talk-origin.ts`)
  while the map remains mounted underneath.
- Route every navigation to a chat through `conversationPatch` in
  `features/chats/open.ts` and spread `conversationParsers` into
  `useQueryStates`.
- Never animate a CSS transform on or around a `ScrollArea` while opening:
  `stickToEnd` measures geometry and releases if shifted; use opacity or
  `clip-path` transitions (`animate-ui-thread-in`, `animate-ui-iris-in`).
- World's sidebar ranks rooms (`rankRooms`: your room, active speech, latest
  talk, fullest) and lists each talk inside `ui/talk-group.tsx`.

### Timeline (`features/timeline/`)

- Uses `ui/timeline.tsx` (`Chronicle` wrapping ui-sdk `Timeline`),
  `ui/collapsible.tsx`, shared `ClubGroupItem`
  (`features/characters/club-group-item.tsx`), `ui/avatar.tsx`, and top-anchored
  `ScrollFeed` in `ui/scroll-log.tsx`.
- Pure grouping and facet filtering live in `lib/timeline/chronicle.ts`.

### Characters and Profiles (`features/characters/`)

- Gallery (`gallery.tsx`) lays out compact square portrait tiles in a `Yearbook`
  (`PackedGrid`: `columnsFor` ResizeObserver subgrids). Thinking rings a tile;
  inactive characters render dimmed/grayscale.
- Profiles share the wiki layout (`features/wiki/world-page.tsx`, `PageColumns`
  and `PageFacts`) with tabs: Page, Relationships, Looks, Memory and Voice. The
  box beside them shows their profile picture (`avatar.<ext>`), which whoever
  runs the world changes there on the Page tab, saved at once. On Looks it shows
  the portrait being tried on. Looks has the portraits by outfit, then one
  Stickers section: those that name no outfit first, without a heading of their
  own, since they may be for any clothes.
- `StageDialog` (`stage-dialog.tsx`) manages active/inactive characters using
  `ui/checkbox.tsx` (`CheckList` / `CheckRow`) and `AlertPanel`; `PlayAsDialog`
  (`play-as-dialog.tsx`) uses `ui/choose-list.tsx` (`Observer` + cast).
- `NewCharacterDialog` (`new-character-dialog.tsx`) uses `ui/field.tsx`
  (`TextField`) and adds simulated characters as inactive.

### Setup (`features/setup/`)

- `SetupFrame` frames the owner sign-in and outdated-world screens: uniform
  desktop sizing (`896×624`) when `uniform` is set, full-height mobile sheets.
- The first-run `SetupGuide` is the designer's own full screen instead: a line
  per step across the top (`Button`s with `before:` bars), a centred monospace
  heading per step (`STORY_TITLE`), and "← Back / Continue →" centred at the
  bottom. It follows the palette in light and dark.
- `CastPicker` shares `ClubGroupItem` with Timeline (showing `+` / `✓` / `−`
  actions, defaulting from the world package's `defaultGroups` +
  `defaultCharacters`), `PlayAsPicker` pre-selects `defaultUserCharacter` when
  provided, and `Starting` takes the whole screen (an iris in) until the Gateway
  answers: a `GlyphField` glitch, its title on a cleared band, and her face in
  brighter letters under the pointer.
- `StartTimePicker` asks when the world's time begins, last before the model:
  now on the viewer's own clock, on the world's `defaultStartDate` when it has
  one (Settings → General sets it: a year, or a date). The date and time are
  typed (`DateField`, `TimeField`), or picked from `MonthCalendar` and by moving
  the sun along `DaySlider`. On a phone the step line names only the current
  step.
- The guide opens with `Intro` (the logo as a turning ASCII sculpture, three
  typed lines, "Skip intro"); its last line glides into `WorldPicker`'s heading.
  Worlds are portrait `RadioCard`s (a real radio group; two to a row on a phone,
  names under them) showing their `cover` (the picture their `package.json`'s
  `kazusa.cover` names), or a `GlyphField`, with words on a band only for a
  blank world or a link. The one hovered or picked grows over a glow in
  `--ui-primary`; once one is picked the rest dim and its download runs inside
  its card. "From a link" takes the address of a world's page at any registry,
  or any `https://` git URL, and its card is named once the world is known,
  never by the address. A world picked before the guide (`KAZUSA_WORLD`) stands
  alone there (`PickedWorld`), downloading, with nothing else to pick unless
  that fails. Continuing flies the picked cover to fill the screen, holds it,
  and dissolves into the cast step, where the starting cast's faces scatter and
  then fly into the list (`CastReveal`). Every motion is a view transition or
  CSS, and none plays when the system asks for reduced motion.

### Dialogs, Buttons, and Feedback

- Confirming dialogs (`AlertPanel`, `DialogPanel`) answer with `Cancel` and
  `Confirm`; titles and descriptions explain what confirming does.
- Pending buttons keep their label constant and swap in a spinning
  `LoaderCircleIcon` (`animate-ui-spin`, via `pending` or a Promise-returning
  `onClick` on `Button`/`IconButton`).
- **Toasts (`ui/toast.tsx`)**: built on `@ui-sdk/react/toast`. Desktop anchors
  `side="top"` center; mobile (`max-width: 767px`) anchors `side="bottom"`
  centered above the bottom `SectionNav` bar with stack offsets/entrance flipped
  upward and `ToastAction` inside the text column so descriptions use the card's
  full width. Tests firing toasts without `<Toasts />` mock `@/ui/toast`.

### Shell, Navigation, and Responsive Rules (`features/shell/`)

- `SECTIONS` in `features/shell/sections.ts` defines the top-level sections,
  rail badges, and `narrow` presentation (`pane` for Chats/Wiki/Settings,
  `sheet` for Timeline, `tabs` for World).
- `SectionNav` (`ui/nav-rail.tsx`) renders route tabs (`TabsIndicator`)
  vertically on desktop (`md:`+) and as a compact bottom bar on mobile
  (`max-md:`). Settings is a standalone button outside the tab list; opening it
  clears the main tabs and their indicator.
- Right-side drawers fill the viewport height and have square corners. Their
  bodies opt out of dragging so inner content scrolls normally. The wrapper
  defaults to the pointer driver: native scroll-snap can close a sheet when
  focus returns from a menu.
- Below `xl`, details open in a bottom/side `Drawer`; below `md`, stages run
  edge-to-edge without outer card shadow/radius, narrow navigation uses
  `[view-transition-name:pane]`, and secondary header controls move into
  `MoreMenu` (`features/shell/more-menu.tsx`).
- Long-press / context menus share `ui/context-menu.tsx` (compact context menu
  on desktop/fine pointers, titled bottom sheet on touch).
- `data-selected:` targets ui-sdk's bare `data-selected=""` attribute cleanly
  across all Tailwind utilities.
