# Dependencies

Read before adding a package or copying in component code (D11 in `SKILL.md`).

## The rule

Before adding a package, look for what already does the job:

- the platform: canvas 2D, CSS animations, view transitions, `Element.animate`;
- React: `<ViewTransition>`;
- ui-sdk;
- what `apps/web/ui/` and `apps/web/package.json` already have.
  `apps/web/ui/tailwind.css` holds the app's keyframes;
  `apps/web/features/wiki/motion.ts` wraps view transitions; `sayingOf` in
  `@kazusa/client` types text out.

A new dependency must do something these can't, be used in more than one place
or for something central, and not ship a second copy of what we have. Record
each addition below, with its reason.

Copied-in component code (shadcn registries, React Bits, Skiper UI) counts as a
dependency too: it is code we maintain without the upstream's fixes. A paid
registry's files must not land in this public repository.

## Added

| Package            | For                                              | Why                                                                                                                                                                                                                                           |
| ------------------ | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| use-intl           | the app's text in more than one language         | plurals, values inside sentences and keys the type check knows. It is next-intl's core, with the same API. next-intl adds locale URLs, server components and extraction, which a client-side app has no use for, and native compilers (14 MB) |
| intl-messageformat | checking translations in `scripts/translate.mjs` | the parser use-intl already brings. Development only                                                                                                                                                                                          |

## Weighed and declined

The onboarding refresh, 2026-12:

| Asked for                    | For                                                         | Instead                                                                         |
| ---------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------- |
| framer-motion                | one card growing                                            | a `flex-grow` transition                                                        |
| gsap, @gsap/react, SplitText | typing, words fading in                                     | `apps/web/hooks/use-typewriter.ts` on `sayingOf`, `animate-ui-fade-in` per word |
| vgpu (WebGPU), WebGL shaders | glyph waves, a letter glitch                                | `apps/web/ui/glyph-field.tsx`, canvas 2D                                        |
| img-auto-parallax            | a slight sway on hover, via an 18.7 MB depth model          | nothing: not worth the download                                                 |
| @fontsource/*                | monospace and rounded faces                                 | `ui-monospace`; the rounded face is already loaded by `next/font`               |
| hand-built FLIP code         | faces flying into the cast list, a cover into the next step | view transitions                                                                |
