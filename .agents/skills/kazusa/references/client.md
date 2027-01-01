# Kazusa client: requirements and integration

`apps/web` is the person's interface to the world: they talk with the system
agent as themselves and play any character, or none (implementation.md §3.10).
It uses the Kazusa conversation API, with shared wire schemas in
`packages/client` (`@kazusa/client`). Native WebChat sessions are not group
conversations. Do not send group messages through native `chat.send` or read UI
history through native `chat.history`.

## Product and architecture decisions

- The retained `messaging` store is the canonical conversation server; `chats`
  owns membership and titles. Native agent transcripts are private projections
  for context and memory search. Humans need no dummy agent, transcript or
  brain.
- A send freezes its audience and commits each agent's copy before notifying
  that agent's Perception. Ignoring the stimulus does not erase the message.
  Inference happens only in `agent:<id>:brain`.
- Display `senderId` and `senderName`; mark the configured human as self. Native
  assistant/user roles do not determine UI authorship or alignment.
- The MVP has one configured human, returned by `/kazusa/chats`. Request bodies
  cannot choose a sender. Local-owner/public-visitor route permissions are
  implemented; authenticated collaborator player identities are a later PR. See
  [auth](auth.md) and
  [auth implementation status](auth.md#implementation-status-and-acceptance).
  Viewer role is distinct from that configured human, and public viewers cannot
  send.
- Joining grants no earlier history; removal stops future sends and receipt.
  Rejoining does not reveal messages sent during the absence. Previously
  received history remains readable, filtered by each message's frozen audience.
- Any current member may rename a group, add/remove members or leave. Direct
  pairs have fixed membership. Titles are labels; conversation IDs remain
  stable.
- A new group is a local draft until its first message creates the conversation.
  Existing chats need only their address and text, never a repeated member list.
- Local pending, canonical acceptance and completed agent projections are
  distinct. None means noticed, read or guaranteed reply. Read is its own fact:
  `ChatMessage.receipts` carry each character's `readAt`, the moment Perception
  showed their brain the message (SSE `read` updates it live). The client shows
  one check for sent and two for read by every character ("observed" face to
  face). The operator sends no receipts; a played character's messages are
  marked read as they reach the person (Perception's `toPlayer`).

## API and client behavior

The Next route `app/kazusa/[...path]/route.ts` forwards the fixed API paths to
the Gateway on the same origin, including SSE. `KAZUSA_GATEWAY_URL` selects the
upstream; the server-only `OPENCLAW_GATEWAY_TOKEN` is forwarded without exposing
it in browser configuration, and `scripts/dev.mjs` supplies both. It binds the
frontend to loopback, since the proxy adds the token. `KAZUSA_AUTH_MODE=local`
(default) grants owner access; `public` grants visitor. `/kazusa/access` reports
that role and its permissions with `Cache-Control: no-store`. The proxy replaces
incoming identity headers with its resolved role. Plugin routes use the shared
permission registrar and require the service token (or native Gateway auth on
the routes needing caller authority). Actor identity remains the configured
player. No browser supplies a trusted identity itself.

Scene art (`portraits`, `portrait`, `backdrop`) is the exception: the route
reads it from the world's folder itself (`lib/world-pictures.ts`), after the
same role check, so a picture never waits on a busy Gateway. `scripts/dev.mjs`
names the folder in `KAZUSA_WORLD_DIR`; without it, and for anything not found
there, the Gateway answers as for every other route.

| Route                                            | Contract                                                                                                                                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /kazusa/agents`                             | Roster IDs, display names and optional avatars.                                                                                                                                                |
| `GET /kazusa/avatar`                             | `id` (roster agent) and cache-busting `v`; streams `<workspace>/avatar.<ext>` with an immutable cache header. Characters and roster entries point here when `IDENTITY.md` sets no `avatarUrl`. |
| `GET /kazusa/chats`                              | `operator`, `player` (`null` while watching), and their conversations with canonical `id`, viewer `sessionKey`, `type`, `name`, members and latest preview.                                    |
| `GET /kazusa/messages`                           | `chatId`, optional sequence `before`, optional `limit`; returns `messages`, `nextCursor`, `hasMore`.                                                                                           |
| `GET /kazusa/observe/chats`, `/observe/messages` | Read-only: chats neither the operator nor the played character is in, and any chat's full history. Mutates nothing; gated by `observer.enabled` (default on).                                  |
| `POST /kazusa/send`                              | Stable automatic `requestId`, text and either `sessionKey` or new-chat members/title; returns canonical message and delivery status.                                                           |
| `POST /kazusa/chats/manage`                      | `sessionKey` plus `rename`, `add_members`, `remove_members`, `leave` or `join` (a joinable group).                                                                                             |
| `POST /kazusa/chats/open`                        | `play`: `{ title }` makes an open group nobody is in yet; answers `{ chatId }`.                                                                                                                |
| `POST /kazusa/chats/settings`                    | Owner only (`manage`): `{ chatId, joinable }` opens a group to anyone with its address, or closes it.                                                                                          |
| `GET /kazusa/friends?character=`                 | `observe`: whose friends they are, requests `incoming` and `outgoing`, who they are `starting` with, who is `settled` in play, and with whom it was `ended`.                                   |
| `POST /kazusa/friends/manage`                    | `play`: `{ action: "add" or "delete", who, message? }` as the played character; answers what it came to (`change`).                                                                            |
| `POST /kazusa/friends/start`                     | `manage`: `{ pair: [a, b], friends }` says whether two characters start as friends. What came of it in play stays.                                                                             |
| `POST /kazusa/typing`                            | `sessionKey` and `isTyping` for the configured human.                                                                                                                                          |
| `GET /kazusa/events`                             | Audience-filtered message, typing and chat-change events; initial connected event includes active typing.                                                                                      |

Messages use canonical simulation timestamps and acceptance sequences.
Pagination uses the server's `nextCursor` and `hasMore`, never timestamps or
page length; several messages may share a frozen-clock time. Each browser
submission gets one automatic UUID, retained across retries. Reconcile the
optimistic bubble by `requestId`, then use its canonical ID/sequence/time. Equal
text is not a retry.

SSE carries best-effort notifications, not another durable message log.
Deduplicate by message ID, refresh history after reconnect and invalidate chat
metadata after membership/title changes. Subscription precedes the initial
snapshot so changes during that read are buffered. Slow connections close and
recover through ordinary history refresh.

## Typing means composing

A character shows typing only while `send_message` is composing a bubble: from
when that bubble's typing (or, face to face, speaking) time starts until it is
sent or stopped, in that bubble's chat. Perception, model start, adoption and
thinking are not typing signals; the read receipt and the brain's status show
those. Events carry `mode: "typing" | "speaking"`, which the client words. A
line said aloud also carries itself as it starts:
`speech: { text, face?, from, until }` (sim-time ms; `face` as on its message,
`ChatMessage.face`: [messaging](messaging.md), Faces), only while `mode` is
`"speaking"` and `isTyping` is true, never on a typed message, and replayed in
`connected.typing` while it is being said. Clients reveal it across that window
letter by letter with `sayingOf` (`@kazusa/client`); a client may type it out
faster than it is said, to leave a pause before the next line (the Scene view
does). `cutOff` keeps only what had been said, in whole words, so a cut-off
takes back whatever a client showed beyond that. The message still commits once
the line has been said, at `until`, and goes out before the stop that ends its
saying: a stop with no message before it means the line was never said.

Human typing comes from composer activity, refreshes while input continues and
expires after eight seconds if the browser disappears. Agent typing lasts until
the bubble is sent or stopped, with no timeout, so a paused world holds it.
Membership checks and audience filtering apply to both. Reconnect restores the
active snapshot; membership removal clears the affected indicators.

## Minimum backend complexity

Keep one permanent canonical record, its frozen audience and progress for actual
agent copies. Stable per-copy IDs cover a restart between separate SQLite
commits. Only unfinished work needs in-memory tracking/retry scheduling.
Perception owns attention deduplication and adoption. Do not add a
settled-result cache, fake human receipts or a second browser-delivery ledger.

History and startup currently scan retained records: simple at current volume,
but O(total history). Add a supported index only after measuring the cost.
`messaging.ts` owns policy; `http.ts` adapts it to the wire contract and uses
the installed SDK's bounded request-body reader. `register.ts` binds native
storage, transcripts, tools and lifecycle. The context renderer uses only native
sender metadata projected from `__openclaw`; the installed catalog's omission of
outgoing assistant metadata is independent of the UI's canonical sender fields.

## Validation

Run `npm test`, `npm run typecheck` and
`npx tsc --noEmit --incremental false -p apps/web/tsconfig.json`. A build that
ignores TypeScript failures is not sufficient. Unit tests cover delivery/retry,
membership, attribution, typing lifecycle, HTTP handlers and sequence
pagination. The native transcript contract test separately uses temporary
OpenClaw SQLite stores.

Live verification on 2026-10-27 exercised a real Gateway/model turn: HTTP
accepted a human message, Perception admitted it to Kazusa's brain,
`send_message` created an attributed canonical reply, and SSE plus the
frontend's history endpoint returned that reply. A second send through the
frontend observed the agent's actual `set_typing` true/false events followed by
its canonical reply. Real execution exposed closed async scopes, non-JSON
undefined state, incorrect context session identity and a built-in `message`
bypass that mocks had missed. See the messaging and Perception references for
their ownership fixes. This is not full browser rendering or multi-agent group
validation.

For a complete acceptance pass, use disposable state, three agents, and play one
of them (A); the other two are B and C:

1. Send a unique direct message. Check one canonical record, one recipient copy,
   `__openclaw` sender, Perception intake and actual native adoption separately.
2. As A, send to a group with B and C. Check two projections/intakes, the line
   marked `byPlayer` in A's own ledger, and distinct replies in the same
   conversation; A's model does not run while played.
3. Freeze time and paginate multiple pages, then reconnect SSE. Check sequence
   order and convergence to the same message IDs without duplicates or gaps.
4. Remove/re-add A (played) around a message between B and C. The absence stays
   hidden; old received history remains readable, and removal prevents
   sends/management.
5. In the console, send to the system agent as the operator: one recipient copy,
   sender `user:<id>`, and the operator alone with her in that chat.
6. Restart after acceptance but before all projections. Retry the same
   submission ID and verify one canonical record, unchanged audience/time and no
   duplicate copy.
7. Observe composing true, send/cancel/end false, and no typing for an ignored
   input. Exercise busy steering and queued attention separately from idle wake.

Record message/chat IDs, audience, simulation time, copy receipts and adoption;
never log credentials. Gracefully stop the test Gateway when finished.
