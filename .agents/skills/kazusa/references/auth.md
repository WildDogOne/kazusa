# Authentication and permissions

Agreed 2026-11-06; privacy and letting people in moved here on 2026-12-24. The
recorded implementation status and acceptance evidence are below; design
decisions do not establish current deployment or validation.

## Ownership boundary

Keep roles, permission enforcement, the viewer contract, permission-aware
controls and who may enter a world in open-source Kazusa. Keep Supabase
authentication, accounts, billing, and visitor caching/SSE fan-out in OpenRP /
Kazusa Cloud. One UI serves every mode.

A private world and friends to play with are for everyone who runs Kazusa, never
something a host adds and charges for (decided 2026-12-24; until then letting
people in was the host's). A host only hosts: it signs its owner in, and nobody
needs an account with it to join a world.

The browser uses the Next `/kazusa/*` proxy and the plugin HTTP/SSE read model,
always same-origin. There is no direct browser-to-Gateway transport: no browser
Gateway URL or token, no query-string tokens, and no plugin CORS. Keep the
native OpenClaw Gateway private and its credential server-side; the plugin
accepts only the server's `Authorization: Bearer` header. Don't use OpenClaw
operator scopes as application roles: most Kazusa routes use `auth: "plugin"`;
some need native `auth: "gateway"` caller authority. Preserve that distinction
when consolidating route guards.

## Roles and deployment modes

| Action                                                                    | Owner | Collaborator | Visitor |
| ------------------------------------------------------------------------- | ----- | ------------ | ------- |
| Observe the world's exposed data                                          | Yes   | Yes          | Yes     |
| Chat and move their own player                                            | Yes   | Yes          | No      |
| Edit world/wiki/map, configure models/providers, control time/cast/brains | Yes   | No           | No      |
| Use the system admin agent                                                | Yes   | No           | No      |

Use a small fixed permission map, separate from feature availability
(`capabilities`). Do not add a configurable ACL engine. A collaborator is
someone the owner lets play, and someone they let view is a visitor; neither
needs an account, only their code (below).

- `local`: zero-login owner, with the desktop frontend bound to loopback. Keep
  Gateway token authentication even here. Never infer ownership from a request's
  Host, Origin, loopback proxy address, or forwarded headers. The local frontend
  still refuses non-loopback `Host` names (`localhost`, `*.localhost`,
  `127.0.0.1`, `[::1]`) on the page, proxy and host routes, so a DNS-rebound
  name cannot borrow the owner's proxy; that check only rejects, never grants.
- `public` with owner sign-in (`KAZUSA_OWNER_SIGN_IN=1`: `npm run public`, a
  container): **private until its owner lets others in** (below). The owner's
  signed cookie makes a browser the owner, a friend's makes it a collaborator or
  a visitor, and anyone else is refused, or a visitor once the world is public.
- `public` without it: a read-only demo with no owner to ask, so every browser
  is a visitor, with no sends, typing, movement or mutations. It uses a private
  operator path.

A viewer without `play` only watches (`watchesOnly(viewer)` in
`http/helpers.ts`): they are an observer, whoever anyone plays. Who "you" are
belongs to each person, so every route that answers it reads the viewer: `world`
and `chats` give `player: null` and no chats of their own, `observe/chats` lists
the played character's chats with everyone else's, and both history routes read
any chat as an observer does. A chat a person outside the world is in
(`user:<id>`: only ever the operator's console with the system agent) is never
shown to a watcher: not listed, its history refused, its messages and the
attention decisions about its lines left out of the timeline's windows
themselves (`without`, so a page still fills), and kept out of the event stream,
`journal` and `player` events included. Add a route or event that carries chat
text or the player's identity and it must do the same.

There is no mode for a host that logs people in itself and vouches for them in a
header. `trusted-proxy` was one, from 2026-11-06 to 2026-12-25: Kazusa Cloud
runs worlds in public mode with owner sign-in, so nothing ever used it.

Local mode is a deployment choice, not a security boundary against someone
already holding the private Gateway credential. Do not publish a local-mode
frontend through a tunnel; select public mode explicitly on the public frontend.

## Enforcement

Use one method/path/permission table in `@kazusa/client`, shared by the Next
proxy and plugin route registrar. Unknown routes are denied; adding a route
requires classification. Consolidate messaging's duplicate registrar. Check
authorization before reading bodies, calling services, or starting an SSE
subscription. Authenticate delegated identity before trusting it. Keep native
Gateway authorization on routes that require caller authority.

Prefer native tools over HTTP wrappers for admin diagnostics: an HTTP route that
runs retrieval or embeddings (the removed `memory/preview`) spends provider
quota and must never be `observe`.

Protect all mutations, including send/typing/group membership, movement, clock,
Stop, onstage/offstage, wiki changes, map layout, profile, providers, models,
and context settings. Operational reads also need explicit classification; GET
is not automatically public. Protect `/setup`, `/setup/world`, `/reveal`, and
both methods of `/update` outside the plugin proxy. Desktop setup/reveal/update
are local-owner-only. Hosted frontends never run setup machinery (catalog,
subprocesses, local world config); their readiness comes from the Gateway. The
local page checks only that `world/openclaw.json` exists and enumerates setup
choices only when it renders the guide.

Ordinary character brain traces and memories remain observable. The current
native system agent's require `manage` (`refuseSystemAgent`): its tool inputs
and outputs can contain administrative secrets, and it talks only with the
owner. Check this before reading session, transcript, wiki or failure state,
using the authenticated role passed by the shared registrar.

Keep same-origin checks for browser mutations. Deny plugin-authenticated
requests when the service credential is missing. A Gateway-authenticated route
instead relies on the Gateway's native authentication, not a missing-token
bypass masquerading as authentication.

## UI and viewer contract

Expose an uncached `GET /kazusa/access` and `useAccess()`; viewer permissions
must not be embedded into shared cacheable world snapshots. Viewer identity is
distinct from the configured in-world player. Until access is known, mutations
are disabled. The server remains authoritative after UI state becomes stale.

Visitors see a read-only indicator. Disable composers and typing, group and
movement actions, time/cast/Stop controls, map saves, wiki editing, and settings
mutations, including shortcuts and deep links. Gate action hooks as well as
controls. Preserve browsing, search, screenshots, watchlists, and browser-local
preferences. Extend registries and hooks rather than fork the UI.

## Who may enter

- **One check.** `resolveViewer` (`lib/auth/access.ts`) throws
  `PrivateWorldError` (401) for anyone who may not enter, so whatever asks who
  is there refuses them without a check of its own. Every page and route must
  ask it, or ask for the Gateway token. `lib/auth/private-world.test.ts` walks
  every `app/**/route.ts` as a stranger and fails on a route that forgot; only
  signing in and out is open.
- **Where it is kept.** `access.json` beside the world's state
  (`.state/kazusa/`), written only by Next (`lib/auth/world-access.ts`; its
  shape is in `@kazusa/client`, as the plugin reads it too): whether the world
  is public, and each member's name, role (`play` or `view`) and code. So a
  world stays private while its Gateway starts or is down, loading a save
  changes nobody's access, and a new world starts private. A file that can't be
  read lets in only the owner. Kazusa never puts a code in the world, its saves
  or a log.
- **One code to enter.** The private page has one box, for an access code: a
  member's, or the owner's Gateway token. `POST /sign-in` tells which it is and
  answers with an HttpOnly cookie. A link fills the box in: `/#code=<code>` for
  a member, `/#owner=<token>` for the owner. Whoever holds a code is that
  person.
- **A code that works once** signs the owner in from a host's link, so the token
  is never in a browser's address, where it would stay good for whoever saw it.
  The host's server signs in at `POST /owner`, asks `POST /owner/code` with that
  cookie for `{code}`, and sends the browser to `/#code=<code>`. It works for a
  minute (`lib/auth/owner-code.ts`), in memory only; used, expired and unknown
  codes get the 401 of any wrong code. Only the owner's cookie can ask for one,
  and no page can (`Origin`), as a script would then hold what an HttpOnly
  cookie keeps from it. The session it opens is as old as the one that asked, so
  codes never outlast the 30 days.
- **Changing or taking access back** (`/access`, owner only) counts from the
  next request and ends open event streams at once (`lib/auth/open-streams.ts`):
  a stream outlives the check on its request, so anything else long-lived must
  be held there too. The character of someone who may no longer play is handed
  back in the same step.
- **Caches in front.** The proxy marks everything `private` where a world has an
  owner, pictures included, so no CDN keeps what it later may not show.
- **Whoever hosts the world** may read it as a visitor with
  `Authorization: Bearer <Gateway token>`, as `/status` asks.
  `KAZUSA_SIGN_IN_URL` is where such a host signs its owner in: the private page
  links there, since its owner was never shown a token. It also turns on the AI
  notice in chats (`lib/ai-notice.ts`), which other worlds show only with
  `KAZUSA_AI_NOTICE=1`.

## Several players

Each person who plays has their own character; two never share one.

- **Who is asking.** A route's handler gets a `Viewer`: the owner, a visitor, or
  a collaborator with their `person` (id and name). `players.of(viewer)` is that
  person's player; `players.all()` is everyone who plays. Never read who acts
  from a request body.
- **How the plugin knows.** Next finds the friend their cookie belongs to and
  passes `x-kazusa-role: collaborator` and `x-kazusa-person` to the plugin,
  which refuses that role without a person. The owner's cookie wins over a
  friend's.
- **The console is the owner's.** A collaborator can't play the character it
  wears, or write in, manage or type in any chat its agent is in, whoever they
  play: that agent has the admin tools.
- **What they read.** Everything a visitor can: every chat in the world, but
  none a person outside it is in.
- **When play ends.** The owner ends anyone's with `player/release`. Someone
  else with no page open for `AWAY_MS` (`stage/absence.ts`) gives their
  character back too, which also covers one removed while the Gateway was down.
  The owner's own character stays theirs. Who is active is the owner's to
  decide, so a character someone else brought on goes off again when their play
  ends (`broughtOn`).
- **Discord.** Each person links their own account and speaks there as whoever
  they play. For someone invited, the bridge reads `access.json`
  (`src/world-access.ts`) on every line: removed, or only let to view, they are
  a guest from the next one, even if the Gateway was down when it happened.
  Writing there counts as having a page open, so they aren't taken for away.

Keep canonical conversation IDs and frozen audiences; do not migrate to invented
`dm:*` or `group:*` session namespaces. Future DM privacy must cover history,
previews, timeline, and SSE together; hiding a chat row is insufficient.

## Follow-up boundaries

Scalability is a separate, deferred PR: selected shared visitor snapshots, short
cache lifetimes, request coalescing, and an upstream SSE subscription per world
with edge fan-out and snapshot recovery. Account for periodic snapshot reads and
reconnect bursts, not just SSE connections. Preserve existing asset caching and
pagination; do not implement new caching or a relay in auth PRs.

## Validation

Enumerate mutation routes and prove visitor denial happens before side effects.
Test missing/wrong credentials, spoofed role headers, unknown modes/routes,
same-origin enforcement, standalone setup/update routes, and owner operation.
Verify SSE still connects/reconnects and denies unauthorized subscriptions. Run
plugin and web typechecks and relevant tests. Before calling the demo ready,
exercise both local owner and public visitor in a browser against the backend:
disabled controls produce no writes, manual writes fail, and reads remain live.
Record local tests separately from native Gateway and browser evidence.

## Deployment details

`npm run public` builds and serves Next with `KAZUSA_AUTH_MODE=public` and
`KAZUSA_OWNER_SIGN_IN=1`, keeping the Gateway local on loopback. An owner signs
in on the private page, or under Settings → Connection in a public world, with
the Gateway token: `POST /sign-in` compares it in constant time and issues
`kazusa_owner`, an issue timestamp signed with token-keyed HMAC-SHA256,
HttpOnly, SameSite=Lax (arriving by a link from elsewhere must not show the
owner a private page, and Firefox holds a Strict one back when a page reached
from another site reloads), Secure under HTTPS, valid 30 days. The token itself
is not stored in the cookie. Token rotation signs out every device;
`DELETE /sign-in` signs out that browser. A host's server signs in at
`POST /owner` with `{token}`: Kazusa Cloud calls it on worlds of every version,
so keep its address and shape. It then opens the world for its owner with a
one-time code (above). This optional desktop/tunnel flow is separate from a
read-only public demo.

The owner, at this machine or signed in, may maintain setup/start-over and
app/world updates (`requireMaintainer`); setup/start-over refuse an existing
world. `/reveal` stays loopback-local only.

Unknown modes fail closed with 503. Never trust forwarded host headers as
identity. Server-only Gateway credentials are required in every mode.

## Implementation status and acceptance

Recorded tracker from 2026-11-06 onward, consolidated 2026-11-28. These are
historical checks, not a fresh assertion that a deployment is ready. Each PR
must work with its predecessors; demo publication depends on the server and UI
acceptance milestones.

| Work                             | Recorded status               | Required behavior                                                                                                                 |
| -------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| PR 1, `codex/auth-server-access` | Implemented; ready for review | Shared role/route policy; guards before side effects; local/public resolution; protected setup, diagnostics and SSE.              |
| PR 2, `codex/auth-readonly-ui`   | Implemented; ready for review | Permission-based registries and disabled mutation controls; observer features remain available; real Gateway/browser acceptance.  |
| PR 4, collaborator identities    | Implemented                   | A person per request for messaging, movement, reads and SSE; signed identity; no admin-agent access; play that ends when they go. |
| PR 5, visitor scaling            | Deferred                      | Measure reads/connections first; cloud caching, upstream SSE fan-out, recovery and load limits remain separate work.              |

### Recorded evidence and review fixes

- PR 1: 19 focused files / 92 tests, plugin/web/client typechecks and targeted
  lint/format passed. Real Next 16.4.3 HTTP checks returned uncached visitor
  access and 403 on seven POST routes plus updater GET despite forged owner
  identity. That check found and fixed a `.js`/`.ts` bundling failure. The full
  suite recorded 1148 passing and seven failures reproduced on unchanged HEAD:
  two world-map fixtures, four watcher timeouts and deleted-place trip
  settlement. Native Gateway/browser acceptance was not claimed by PR 1 alone.
- Review fixes: removed the side-effecting `memory/preview` and
  `knowledge/explain` HTTP wrappers while keeping native diagnostic tools;
  protected the system-agent trace with manage; rejected DNS-rebound local Host
  names; avoided setup machinery on hosted pages; removed direct browser Gateway
  transport, token URLs, client credentials and plugin CORS.
- PR 2: `useAccess` loading/first-error fail-closed and later-error preservation
  tested (7); registry permission gates tested (4). Composers, typing, groups,
  movement, clock, Stop, cast, wiki/map editing and administrative settings
  respect permissions; observation, preferences, search and screenshots remain.
  Hooks avoid unauthorized background fetches and direct-link bypasses.

Before declaring acceptance current, rerun the affected checks and actual
Gateway/Next/browser paths. Unit tests, source inspection and historical test
counts are distinct evidence. Keep cloud accounts, billing and scaling in
OpenRP.
