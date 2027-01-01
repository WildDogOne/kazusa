# Messaging — Conversations and Delivery

`src/messaging/` implements `send_message`, `speak`, `create_group`,
`list_chats`, `manage_chat`, `manage_friend` and `set_typing`, registered by the
unified plugin. Messaging owns conversation routing metadata and direct/group
chat persistence; Perception only admits stimuli after their ledger writes have
committed. Never dispatch a character turn in a chat ledger or ask Perception to
append the chat again. All character inference belongs to `agent:<id>:brain`;
private monologue or final brain prose never substitutes for `send_message` or
`speak`.

## Authorship and roles

Derive the sender's stable agent ID from the tool execution context, not an
LLM-supplied argument. Resolve the display name from character identity data.
Write one record to each participant's private view of the conversation:

- Every copy, the sender's own included: `role: "user"`. OpenClaw's catalog
  projects `senderIdentity` only for user-role rows, so an assistant-role self
  copy would read back unattributed.
- Direct keys: `agent:<owner>:chat:direct:<peer-id>`.
- Group keys: `agent:<owner>:chat:group:<group-id>`. Membership is resolved when
  a send is accepted. Each current member receives a private copy; membership
  never permits reading another agent's memories or backfilling older dialogue.
- Huddle keys: `agent:<owner>:chat:huddle:<id>`, a face-to-face conversation at
  one place (`kind: "huddle"`, id `huddle:<id>`, `placeId`). `speak({ to })`
  turns to people at the sender's place (checked through the `placeOf`
  dependency), one person's move at a time; huddles never merge (live, merging
  grew one to 17 people). To people in another huddle the speaker walks over to
  it; to some of the speaker's own, it is said there and all of it hears; to
  people in none, they join the speaker's, or one starts. Named people in two
  huddles: the speaker goes to the first named's, and the result says who didn't
  hear (`kazusa-results#aloud-unheard`). With no `to`, `speak` says it in the
  speaker's own huddle here or, in none, in a new one with only them in it:
  talking to themselves, until someone turns to them. On the way it is said on
  the trip (Location's `wayOf`: place `way:<task id>`, "On the way to …"), where
  nobody else stands; `to` anyone there is still refused (`aloud-on-the-way`).
  Their next conversation anywhere ends a one-person one without a line (live,
  106 of 180 refused `speak` calls on the way were people talking to
  themselves); so does being called into someone's conversation. Huddles never
  merge; a `mergedInto` left on an old one still sends replies on to where it
  went. Speaking into a huddle's address at its place walks over to it and takes
  the speaker out of their other one (Sensei's `aloud` sends; characters have no
  address to speak into). `leavePlace` (called by Location on every move)
  removes the mover with a `*leaves, heading toward …*` line to those still in
  it; moving to another huddle posts `*moves to another conversation*`. A huddle
  with fewer than two left dissolves. Same frozen-audience rule; `manage_chat`
  only `leave`s a huddle: `*steps back from the conversation*`, still at the
  place. See [location](location.md) §4.6.

Authorship is the `senderIdentity`, never the role. The same rule applies to
direct and group chats:

| Actual speaker | Alice's native ledger         | Bob's native ledger         |
| -------------- | ----------------------------- | --------------------------- |
| Alice          | `user`, sender `alice` (self) | `user`, sender `alice`      |
| Bob            | `user`, sender `bob`          | `user`, sender `bob` (self) |
| Sensei, played | `user`, sender `sensei`       | `user`, sender `sensei`     |

A played character's lines are theirs: the person at the keyboard sends as them
(`byPlayer` on the delivery), never as a `user:` id. Current WebChat ingress
only reaches the owner of its selected session. Native roles are a persistence
adapter detail. The production chat UI should render stable sender identities
and mark the viewer's own messages as self; it should not choose one character
as the group's universal assistant. Context assembly already renders each
character's private view as attributed dialogue, not a shared execution session.

Set native attribution on the copies, alongside the ordinary message fields:

```typescript
{
  role: "user", // every copy; the sender is identified by senderIdentity
  content: [{ type: "text", text }],
  timestamp: simulationTimestamp,
  __openclaw: {
    senderId: agentId,
    senderName: displayName,
    senderIdentity: {
      type: "observation",
      id: agentId,
      pluginId: "kazusa",
      accountId: null,
      senderKind: "bot",
    },
  },
}
```

These are OpenClaw's native persisted sender fields, not a custom Kazusa
metadata schema. `senderId` and `senderIdentity.id` must agree. Observation
identity is attribution, never an authorization credential. Do not invent a
human `profile` identity for a character. OpenClaw 2026.10.5's transcript sender
reader accepts `profile`, `remote`, and `observation`, but rejects `agent` even
though the broader participant type includes it. The native builder is not a
public SDK export; verify this persisted format when upgrading OpenClaw.

Do not insert `[speaker:...]` or `Name:` prefixes for attribution. Body text is
not identity. Context rendering uses only `__openclaw.senderIdentity.id`, as
exposed by the native catalog's `item.sender.identity.id`, for **both** native
roles. `(self)` requires that explicit ID to match the ledger owner. Missing
metadata renders `unknown`; role, peer address and display name are never
fallback evidence. Task records need no speaker.

**Installed SDK limitation:** OpenClaw 2026.10.5 persists outgoing metadata but
omits it from assistant catalog items. Those records currently render `unknown`.
The native transcript contract test covers this omission. Keep the bounded
catalog reader; do not add full-history scans or role inference to conceal it.
Complete outgoing attribution needs a native bounded read exposing the stored
metadata (or an upstream catalog fix). Human sends use `senderKind: "human"`;
agent sends use `"bot"`.

## Persistence and notification

- Use the public session-transcript runtime to append and publish ledger
  updates. Never read or write OpenClaw's own SQLite or patch its transcript
  schema. Canonical messages are in Kazusa's own database (below).
- Record native `message.timestamp` in simulation milliseconds. Preserve the
  occurrence timestamp across recipient copies and later attention admission;
  keep host envelope timestamps and session bookkeeping in real time.
- Serialize ledger appends in nondecreasing simulation-time order, including
  concurrent group senders. Equal timestamps preserve append order. Do not
  append backdated imports into a live ordered ledger: context pagination stops
  at the first older-than-window record.
- Use stable per-copy idempotency keys so retrying a partially delivered group
  message cannot duplicate successful writes. Notify Perception only after the
  corresponding recipient copy commits; `IGNORE` never erases that copy.
- Keep one text block per record, including any future media summary. This keeps
  one catalog text item equal to one chat/task message. Context assembly accepts
  native catalog display normalization and its 6,000-character item clipping,
  then budgets whole returned items without further clipping.

## Installed SDK and migration boundary

The current dependency is OpenClaw `2026.10.5`. Messaging uses a version-2 tool
context so the host must supply `assertInvocationCurrent`, and passes its
post-acceptance delivery lifetime through transcript `preparation.source`. Do
not reintroduce the deprecated `beforeFreshMessageCommit` option.

This SDK exposes the guarded runtime `patchSessionEntry`, but does not export
`prepareSessionEntryPatch` or `applySessionEntryPatch`. The rolling
[session-entry migration guide](https://docs.openclaw.ai/plugins/sdk-migration/how-to-migrate#prepare-session-entry-changes)
deprecates `patchSessionEntry`. When upgrading OpenClaw, migrate ledger creation
to the injected `prepareSessionEntryPatch` with `prepare` and host `authority`;
do not declare a missing runtime method or add a legacy fallback. Availability
in the installed SDK is distinct from conformance to the latest rolling docs.

## Conversation tools and routing metadata

`send_message` takes a required `sessionKey` and `text`: it only ever writes
into a chat, and refuses a huddle's address (`kazusa-results#text-only`). The
caller supplies its own full key or the `chat:...` shorthand; the registry
resolves the current members. Starting a chat is its own tool:
`create_group({ members, title? })` for a text group (one other member is the
canonical direct pair, and its title is ignored), which returns the address.
What is said in person is `speak({ text, to? })`, with no address: one person
talks in one conversation at a time. Talking and texting are separate tools
because, sharing one, characters standing together ran in-person scenes in their
group texts. A direct chat needs neither: `chat:direct:<id>` works on first
contact. The address is required: an optional one was left out on 41% of
follow-up sends. `text` is one plain string, a bubble per line: 1 to
`messaging.maxBubbles` lines with words in them, each within the per-line limit
in `SAID` (`conversations.ts`); blank lines are skipped, and more lines than the
cap are refused (`kazusa-results#speech-lines`). (A list of strings broke in a
new way each time it was repaired; see `SAID`.) Backticks or quotes around an ID
in `to` or a `sessionKey` are stripped. **What a character reads is exactly what
it writes**, and one function is the inverse of the other (`readAs`/`heardAs`
and `written` in `conversations.ts`):

| Written and read      | Is                                                    |
| :-------------------- | :---------------------------------------------------- |
| `*sets the bag down*` | an action, face to face; by text, typed as it is      |
| `[face=annoyed] No.`  | the face a line is said or done with, face to face    |
| `[sticker=laughing]`  | a sticker of the sender, by text, a bubble of its own |

Characters copy what they read. When an action read as `[type=action] text`
beside a `type` field, the tag went into the text as well; when a face read as
`(annoyed, a flat stare)` beside a `face` field, so did the note (2026-11-13,
live). So there are no fields beside the text, nothing is shown that `written`
would not take back as the same thing, and a new thing seen of a speaker (an
outfit, later) is added the same way: one tag, written as read. Only those exact
forms are read: a bubble that opens and closes with an asterisk, a face tag
opening a bubble, a bubble that is only a sticker tag (names may use spaces or
`_` for `-`). A face that is not one of the writer's moods is dropped with its
tag, and a sticker they don't have is refused. Anything else is speech as typed:
a bubble that mixes an action or a sticker with words is the model's to get
right, which the skills demand (an action and a sticker MUST each be an item of
their own), and code does not split or guess (decided 2026-11-13: no custom
parsing to rescue a model's mistake). An action is done, not said, in third
person without the sender's name. The canonical message stores the plain text
and `type: "action"`, which the client gets. System lines (leaving, moving to
another conversation, `manage_chat` changes) are actions too. Media is future
work. The human HTTP send keeps a single `text` per request. Absent stored
titles are `null`, not `undefined`, so retained records satisfy the native JSON
state contract.

Direct chat identity is derived from its sorted pair. The adapter generates a
fresh server-owned UUID for every send, independent of the provider's reusable
tool-call IDs. A new group or huddle gets a random 10-character id
(`newChatId`), short enough to copy into every reply; each `create_group` makes
a new group. Titles are labels, not identities; changing a title never changes a
key. A group made without a title stays untitled (`title: null`, no "Group chat"
default): clients name it by its members, and each ledger's label lists the
others in it.

`list_chats({ query? })` returns only the caller's current memberships with its
own session keys, titles, and member IDs. It reads routing metadata, not
transcripts. Agents can use a known context header or result key directly;
lookup is needed only when choosing an unknown or ambiguous chat. Agent-facing
conventions call `chat:...` keys chat addresses while the API retains native
`sessionKey` terminology. All native session-orchestration tools are denied via
`tools.deny: ["group:sessions", "message"]` (`sessions_list`,
`sessions_history`, `sessions_send`, `sessions_spawn`, `session_status`) in
`openclaw.json`, on top of an explicit character `tools.allow` list. The
built-in `message` tool is also denied: its native delivery mirror bypasses
Kazusa canonical acceptance and cannot substitute for `send_message`. Native
`memory_search` (with `sources: ["memory", "sessions"]`) indexes past session
transcripts and handles cross-session recall safely without exposing raw session
manipulation tools to roleplay characters.

`manage_chat` requires a group `sessionKey` and one action:

- `rename` with `title`.
- `add_members` or `remove_members` with only the affected `members`.
- `leave` with no additional fields. A character leaving a group is asked first
  and leaves on the second call in the same run (`meansToLeave`): done with a
  run, they sometimes called `leave` instead of ending it.
- `join` with no additional fields, for a **joinable** group the caller isn't
  in.

Any current member may manage a group. Direct chats have fixed membership. A
group the owner has made joinable (`joinable: true` on the routing metadata, set
by `POST /kazusa/chats/settings { chatId, joinable }`, permission `manage`, from
the chat sidebar's Open to join switch, whoever the owner plays or none) can be
joined by anyone who has its address, as people join a server channel: there is
no listing of joinable groups, so a skill names the address. Closing it again
keeps everyone in it. An empty joinable group is still open, not ended, in the
observer list. Anyone who plays (owner or collaborator, playing someone or only
watching) can make one with nobody in it yet, titled
(`POST /kazusa/chats/open { title }`, permission `play`; New chat → open group
in the client), for people to join. Anything else refuses `join` with
`kazusa-results#chat-not-joinable`. Each change is announced in the group as a
message from the actor (`*adds Natsu to the chat*`, `*removes …*`,
`*leaves the chat*`, `*joins the chat*`, `*renames the chat to "…"*`): for those
going, before they go; for those coming, once they are in. A replayed change is
not announced twice. Changes affect future sends. A removed member keeps its
prior private ledger but cannot discover, manage, or submit new messages to the
group. Joining creates an empty native session view and never copies earlier
dialogue. An accepted message still finishes delivery to its original recipients
after removal; replaying that receipt is not acceptance of a new message.

The retained native `chats` keyed store owns only shared routing metadata:
conversation ID, kind, members, group title, creation fingerprint, and pending
native session projection. OpenClaw sessions remain each character's private
ledger; neither native participant identity nor sidebar grouping defines this
shared membership. Title changes project `displayName` with `preserveActivity`
so renaming does not pretend a new message arrived. Failed projections remain
pending and retry after restart. Removed members' old views remain unchanged. A
creation whose first delivery acceptance fails may leave discoverable empty
routing metadata; an internal retry with the retained request ID reuses it.
Re-executing the tool starts a new send. There is no cross-store atomic
transaction.

## Friends

Characters only text their friends (`src/messaging/friends.ts`). `Messaging`
checks it in one place, `requireFriends`, for a direct chat, a new group and
`add_members` (you bring in your own friends; the others needn't know each
other). Being in a group already, joining an open one and talking in person take
no friendship, so strangers meet face to face or in a group. People outside the
world (`user:`, `guest:`) are exempt. Whoever a person plays is held to it like
anyone.

- **Who starts as friends:** a pair with no record is friends when each has a
  page on the other with `learned: always known`, unless `friends` on either
  page says otherwise: `false` on one is enough, else `true` on one is
  (`Memory.startingFriends`). Nothing is seeded, so it holds for characters
  added later too. Someone met in play has to be added.
- **Changing it:** **Friends by default** on a pair in a character's
  Relationships tab (`POST /kazusa/friends/start`, `manage`) writes `friends` on
  the pages they have on each other, and on those kept as they started
  (`.start/`), so it is published too. Pages say how they start and the record
  what came of it in play, so a pair with a record stays as it is, and the card
  and the switch say so. Play never writes `friends`: a world update then brings
  the creator's to pages this world didn't set it on. A page edited by hand
  counts within a minute.
- **`manage_friend`** `add` sends a request, or says yes to theirs; `delete`
  ends a friendship, turns a request down or takes yours back. A request and a
  yes can carry a `message`. A request stays open until it is answered or taken
  back, and only then can they ask again.
- **What the other sees:** a request and a yes are action lines in their direct
  chat, and reach them like a text. A deletion or a no is a line only in the
  actor's own copy (watchers see it), and with no chat between them yet there is
  no line, since a new, empty chat would give it away. The other learns of it
  when a text is refused (`friend-gone`), and a request turned down looks
  unanswered to whoever sent it.
- **Kept** in the retained keyed store `friends`, by pair.
  `GET /kazusa/friends?character=` (`observe`) lists friends and open requests,
  `POST /kazusa/friends/manage` (`play`) acts as the played character, and the
  SSE event `friends` names the pair that changed.

## Guests and linked channels (`guest:`, `src/bridges/`)

A group or a direct chat can be linked to a Discord channel
(`POST /kazusa/bridges/link { chatId, channelId }`, owner only, from the chat
sidebar; not a conversation in person, which ends and has nobody on Discord in
it). A direct chat is two people's: only a linked account speaks into it, as
whoever its person plays, and everyone else in the channel is ignored. In a
group, people writing in the channel are **guests**: `guest:discord-` and ten
letters and digits (`guestId`, a hash of the account, the same every time; an
18-digit Discord id cost tokens and got miscopied), outsiders like `user:`
(`isOutsider`), with no brain, no ledger, no place and no membership. Their
lines come in through `Messaging.postAsGuest`, into the group whatever its
members, so whoever is in it now hears them and nobody else; with nobody in it,
nobody does. The audience is the members plus the guest; only characters get
copies. The Discord message id is the request id, so a line received twice is
taken in once. Names are kept as written on one line of at most 32 characters,
without backticks or brackets (`guestName`). Characters read a guest as "Name
`guest:…`" in deliveries and the chat tail, which otherwise name people by id
alone (a guest has no page to look the id up in; the name is the transcript's
`sender.label`). They grow familiar with guests by id like anyone else. The
client shows a guest by name only.

Everything said in a linked group goes the other way, from any instance
(`onAnyEvent`): one webhook per channel posts it under the speaker's name, with
their own avatar, as a GitHub raw link to the world's repository at the commit
`play` names (`bridges/pictures.ts`): only committed art shows. Actions are
italic, a sticker is uploaded as its picture, nobody is ever pinged. A guest's
own line is never posted back. An open group posts `*joins the chat*` even when
nobody else is in it, so the channel sees who signs in.

One connection per process (`kazusa.bridges` cell), made at `gateway_start` and
whenever the owner saves the bot token (`POST /kazusa/bridges/token`, an auth
profile `discord:manual` beside the provider keys; never sent back). Links are
the retained `"bridges"` store; a load keeps both (saves' `MACHINE`). Linking
checks the channel first and refuses one the bot can't use, saying why
(`checkChannel`). Each link is checked when the bot connects, when it is linked,
and at most every 15 s while Settings or the sidebar asks (`checkLinks`): a
channel the bot can't see (Discord then delivers nothing from it, though webhook
posts still work), one that isn't a text channel, or no Manage Webhooks comes
back as the link's `problem`, in plain words, and in the Gateway log; the
channel's and server's names come back too (`channelName`, `server`), shown as
"#name in Server". A link whose group isn't in this world (kept on a load from
another game) says so (`MISSING_CHAT`); nothing written in its channel is taken
in, and linking a group that isn't here is refused.

**Typing.** While anyone in a linked group types (not a guest, not aloud), the
channel shows the bot typing, again every 8 s while anyone still is. Discord
can't show a webhook's name typing nor stop it early, so it lapses up to ten
seconds after the line is posted; naming the bot after the place ("SCHALE
Office") reads best.

**World plugin commands.** The Discord bridge uses OpenClaw's native
`createPluginCommandRuntime()` when constructing a transport. At connection it
publishes `listNativeCandidates("discord")`, restricted to public commands
(`requireAuth: false`), alongside its reserved `/link`. World plugins register
with
`api.registerCommand({ name, description, channels: ["discord"], requireAuth: false, handler })`.
Keep world data, formatting and operations in the world plugin, not the bridge.
The simple adapter supports text replies and one optional free-text `args`
option (`acceptsArgs: true`); richer reply media and protected commands are
outside this adapter's contract. It defers Discord interactions before execution
and delivers long text in chunks with mentions disabled. Native
`prepareDispatch`/`execute` own command routing; Discord users are passed as
unauthorised senders, without equating account linking with owner authority.
Each connection replaces this bot's global command catalog, removing commands no
longer installed. Use a bot dedicated to this world. Restart the Gateway after
adding/removing plugin commands to rebuild the native runtime and catalog;
reconnect also republishes the catalog. There is no second plugin registry or
setting-specific command in Kazusa.

**A person's own account.** Anyone who plays links their Discord account in
Settings → Chat apps: Kazusa makes a code (`POST /kazusa/bridges/account/code`,
six letters and digits, ten minutes, once) and they send it from Discord, with
the bot's `/link` command (an ephemeral reply) or alone in a direct message. The
account is kept in their own settings (`src/user-settings.ts`, retained store
`"userSettings"`, one record per person by `user:` id, kept on a load like the
links); an account is one person's, so linking it moves it. What a linked person
writes in a linked channel is said by the character they play (`byPlayer`),
joining an open group first, and their own Discord message is taken down, since
the character's copy is posted in its place (Manage Messages; without it the
link reports it). A line that can't be said (watching, or a character who isn't
in the chat and can't join it) gets a 🚫 reaction, and its writer a direct
message saying why (Add Reactions); so does a stranger's line in a linked direct
chat's channel, without the message. A guest's line comes in as one line: their
own line break could start what reads as someone else's record. Unlinked, they
are a guest again, as is someone invited who may no longer play
([auth](auth.md#several-players)); in a chat that is the operator's alone,
someone invited is told nobody heard them. Not yet: lines said while the bot was
disconnected are not posted later.

## People at the keyboard (`user:`)

A person is nobody in the world ([implementation](implementation.md) §3.10).
They play a character, whose sends are that character's own (`messaging.send`
with `byPlayer`: unpaced, into the character's ledgers, `byPlayer` on the
delivery and the stimulus), or nobody. A `user:` id, the operator, appears in
exactly one kind of chat: a direct chat with the system agent, the console
(`validateMembers` refuses any other). What follows describes how that `user:`
participant is carried; the in-world Sensei is now a character agent.

- **Namespace & Addressing**: Human IDs use the `user:` prefix (e.g.
  `user:sensei` or `user:abc123`). Validated by
  `PARTICIPANT_ID = z.string().regex(/^(?:user:)?[a-z0-9][a-z0-9_-]*$/)`. Direct
  chats use the session key `agent:<agentId>:chat:direct:user:<userId>` (e.g.
  `agent:kazusa-kyouyama:chat:direct:user:sensei`).
- **Configuration**: the operator is configured in `openclaw.json` under
  `plugins.entries.kazusa.config.user` (`{ id: "user:<name>", name }`, usually
  from the world's template), declared in `openclaw.plugin.json`. It is
  required, with no default, so no setting's names leak into another.
- **Human delivery**: Humans belong to the canonical message's frozen
  `audience`. `copies` contains actual agent projections only; there are no fake
  settled human copies, human agent directories or human brains. Human history
  is read from the canonical store, filtered by acceptance-time audience.
- **Development WebChat Bridge**: The default WebChat is not the production UI.
  For development, a human can use a character's direct ledger session
  (`agent:<agentId>:chat:direct:user:<userId>`). The current `before_dispatch`
  hook claims the event, resolves a sender from the native input or peer/config
  fallback, and sends a simulation-timestamped stimulus to that owner's
  Perception. Generic input into `chat:direct:bob` can therefore be attributed
  to Bob; this development-only limitation is currently accepted.
- **People take part as characters**: a person is in groups, huddles and direct
  chats as the character they play, like anyone in the world; several people
  would each be there as their own character. Their `user:` id itself is outside
  the world and is never a member of any chat but their console with the system
  agent (`validateMembers`), by design. Native WebChat remains a direct-chat
  development bridge only.
- **Wiki Grounding**: Sensei is a character like any other: their World Wiki
  page is `shared/wiki/characters/sensei.md`, and characters keep their own page
  of them under that id. The operator has no page; the system agent knows them
  from her `USER.md`.

### Human conversations and the custom client

Sends from the client use the same acceptance and agent fan-out policy as agent
speech. `Messaging.send()` writes each agent copy before notifying that agent's
Perception. It never creates a human brain. Who a request acts as is `actorFor`
([implementation](implementation.md) §3.10): the operator in their console, the
played character everywhere else, unpaced and marked `byPlayer`. The HTTP
adapter exposes `/kazusa/chats`, `/kazusa/messages`, `/kazusa/send`,
`/kazusa/chats/manage`, `/kazusa/agents`, `/kazusa/typing` and `/kazusa/events`.
These are Kazusa routes, not native `chat.send`. Wire schemas are shared through
`@kazusa/client`; the backend binds the configured operator and whoever they
play (`ChatsResponse.operator` / `.player`). See
[the client reference](client.md) for typing, sequence pagination and live
verification. End-user authentication is deferred.

Native WebChat's claimed-dispatch fallback may persist a human message with
wall-clock time and native input identity after the Perception hook runs. It
bypasses canonical acceptance and does not fan out to other group members.
Changing the frontend while retaining native `chat.send` does not fix this.

### Design decision: canonical server and private agent projections

Kazusa's message database, `<state dir>/kazusa/messages.sqlite`
(`messaging/message-database.ts`), is the **canonical conversation server**.
Each accepted message is stored once, permanently, keyed by its stable message
ID. It records text, sender ID/name, conversation ID, simulation time,
acceptance sequence, frozen `audience`, and agent-copy progress. There is no TTL
or deletion on delivery completion, but a delivered message is slimmed: once
every copy is written, published and notified, each copy keeps only who it was
for, which side they were on, and when they read it (its address only if it
isn't the usual one). Ledger ids and progress flags were only needed to finish
delivering; a message read back marks itself `settled` in their place, and
`isDeliverySettled` checks that first. Index rows name a message by its row
number and a chat by its number in `chats`, not by their long ids. Together this
is about a quarter of the size (measured 2026-11-10: 51 MB to 14 MB for 10,565
messages). The separate retained `chats` keyed store owns current membership and
titles.

It is Kazusa's own SQLite file, not an OpenClaw keyed store, because a keyed
store can only be read by its key: who received what, and what came after
someone's last line, meant reading every message ever sent (measured 2026-11-10:
964 ms of a 975 ms decision context with 16 deciding at once). A `received`
table (one row per audience member, indexed by participant, chat and sequence,
with a partial index for their own lines) makes a participant's side of a chat
an indexed read (`conversation()`), which chat facts and the inbox (`inbox`,
`recentLines`) use without the `messages` queue. Every other reader has its own
indexed query too, and none lists every message: a history page (by chat and
sequence, or by what one participant received), a chat's latest message,
everyone who received in a chat, the timeline's window (by sim time, newest
first, the newest `limit` plus any sharing the last one's time), and read
receipts from the reader's oldest unread message (`unread`). Startup reads only
the highest sequence and the unfinished deliveries (`unsettled`). Both small
tables are kept by the same write as the message. `node:sqlite` is synchronous,
so a new query must stay indexed: a full read and parse of 10k messages holds
the main thread about 26 ms. One connection per file for the process. The schema
is versioned with `PRAGMA user_version`. Search over what was said is its own
FTS5 table in the same file ([chat search](#chat-search)).

Each native `agent:<id>:chat:*` transcript is that character's private **client
projection**, retained for context assembly and native session-memory search. It
contains only messages that character was entitled to receive. Human clients
read the same canonical history filtered by frozen audience; they do not read
another character's private session. Joining grants no backfill, leaving stops
future receipt, and previously received history remains readable. Removal does
not cancel delivery of already accepted messages.

Projection checkpoints live on the canonical record. Only unfinished work stays
in RAM; replay reads the permanent message by ID and keeps its original audience
and time. This removes the separate settled-result cache. Humans need neither
projection checkpoints nor synthetic native receipts. A message's existence
means accepted, not necessarily projected, noticed or answered.

Tradeoff: canonical text plus agent transcripts consumes extra disk space, and
cross-store appends still need small recovery checkpoints. In return, history
and retry identity have one source of truth, human groups need no dummy agent,
and clients can resynchronize without merging private ledgers. History is read
by acceptance sequence, filtered by frozen audience before paging. The database
keeps every message in one file for now; sealed archive files for old messages
are a later change.

## Chat search

A character looks up what was said with `recall`, which returns episodes after
its wiki entries ([memory](memory.md#6-the-character-what-they-see-and-do)).
There is no separate tool and no decay: a promise from last week is found as
readily as one from this morning. This is the safety valve for the short chat
tail. The same reader brings earlier episodes to mind each turn (passive
recall): see the last item below.

- **Index.** `message_text`, an FTS5 table in the message database (schema
  version 3), over each message's words as its listeners heard them (`heardAs`:
  an action as `*text*`, a face's description before the line, a sticker by
  name), with the wiki's tokenizer (`FTS_TOKENIZER`). Its external content is
  the view `message_words`, which calls `heard_as`, a function each connection
  registers, so the words are stored once. A message's words never change after
  its first save, so one trigger on insert keeps the index current in the same
  transaction as the message. A database without the table indexes what it holds
  with one `rebuild` when it opens. A connection that has not registered
  `heard_as` (the `sqlite3` shell) can read but not insert messages. `unicode61`
  does not split CJK text; chunk vectors (below) cover it. Searches forgive
  typos as the wiki's do ([memory](memory.md#72-retrieval-prefetch), step 2),
  from the words said as spelled: `message_spellings`, a contentless FTS5 table
  without positions or stemming, fed by its own insert trigger, whose vocabulary
  (`fts5vocab`) is read again each minute.
- **Who may read what.** Every search read joins the reader's own `received` row
  (the audience frozen at the time of the message, their own lines included) and
  leaves out any line with an `unread` row, before it ranks or limits. So a
  character who left a group, or joined it later, never finds a line outside
  their own audience, and search can't show what Perception has not let through.
  The reads are `find` (BM25 over an FTS5 query), `sentBy` (newest first) and
  `around` (the reader's lines either side of one in a chat), all indexed.
- **Ranking** (`messaging/episodes.ts`, `findEpisodes`). Every chunk the reader
  took in (half its lines, received and read) in the window is a candidate, the
  closed ones and, in passive recall, those still open in their other chats, and
  each gets one score, a weighted sum (`RECALL_WEIGHTS`): 0.4 per deviation its
  vector stands above the reader's mean cosine for what was said (each concern's
  own vector, the best counting), 0.4 the same for the moment in its context;
  2.5 times its BM25 for each concern's words as a share of the best chunk's, 2
  for the context's words (the tail's last 4 lines); −0.4 per `ln(1 + hours)` of
  age; 1 if it is from the chat the moment is in; 2 / (1 + rank) if the person
  speaking said something in it, their newest such chunk first; 3 for a
  conversation still going in another chat (passive recall only); 1.5 if a page
  the moment names links to it, 1 if a note the wiki reached came from it
  (below). The weights were fitted on the real pool, where judges marked line by
  line what each moment needed, then rounded; they hold across worlds (trained
  on two, tested on the third: 90–92%). A conversation still going has no chunk
  text yet: its lines' words rank it, as a share of the best such line (`find`
  over lines no closed chunk holds). Active recall has no chat, no age and no
  open bonus, and no stimulus speaker: what its query names and matches, and the
  people it names (person pages) as speakers. The rank fusion it replaced found
  half of what the pool's moments needed, its candidates capped at 6 a vector,
  chunk words off whenever vectors existed, and open chats unranked.
- **Episodes.** An episode is a chosen chunk, the lines of it the reader took
  in, never one the turn shows or another episode already holds; chunks the size
  cap cut from one conversation become one episode, whichever of them come up (a
  silence starts another conversation), each chunk still taking a slot of its
  own. A chunk the turn shows half of or more is left out, and sets no curve.
  Chunks come best first, above a score of 0 (`RECALL_FLOOR`), until
  `maxEpisodes` chunks (passive: 4 in 1,200 tokens; `recall`: 4 in 2,000,
  repeats giving way) or about the budget, skipping one that doesn't fit for the
  next that does; an episode scores as its best chunk. A hit isn't grown into a
  window, and no neighbour is brought for being next to one: on the pool,
  neighbours bought less than more chunks at the same tokens. Each is laid out
  like the chat tail (`ledgerRenderer`: the reader's address for the chat, day
  lines, `[id HH:mm] text`, `you` for their own lines). Wording is
  `kazusa-results#recall-*` and `kazusa-deliveries`.
- **Chunks** (`message-database.ts`, `chunks.ts`). Each chat is also cut as it
  is said into saved chunks, the unit chunk keywords and vectors score: about
  350 tokens, closed by a silence (15 sim minutes face to face, 1 sim hour in a
  text chat) or by the size cap, a chunk the cap closed sharing its last 3 lines
  with the next (a silence shares none: what follows is another conversation). A
  row keeps its source ids, sequence range, sim times, medium, the huddle's
  place when known, and the audience frozen as each line was said
  (`chunk_audience`, for indexed reads of a reader's own). A new message joins
  its chat's open chunk in the same transaction as its save; `closeQuiet(now)`
  closes what a silence has ended by sim time (the chat tail and the index call
  it). Only a closed chunk is final: then its text (`Name: words` per line)
  enters `chunk_text`, an FTS5 table with the same tokenizer, and it can embed.
  A database without the chunk tables (new, or lost) cuts what it holds when it
  opens, in order (16,806 messages in 0.4 s); places were never saved with
  messages, so those chunks have none.
- **Chunk vectors** (`chunk-index.ts`). In the background, outside any delivery,
  every couple of seconds: close quiet chunks, then embed every closed chunk
  after the model's checkpoint (`chunk_progress`, by close order, `closed_seq`)
  with the world's embedding model (`memory.embedder`), 64 texts a call. Each
  batch's vectors and the moved checkpoint save in one write, so a failed batch
  moves nothing and is tried again (the wait doubling from 15 s to 10 min), and
  a restart resumes where it was. Vectors are kept by text hash and model
  (`chunk_vectors`), so a rebuilt table or a model switched back costs nothing
  to embed again. No model: words only.
- **Chunk vectors at recall.** The vector reads are brute force over every chunk
  the reader heard in the window with a vector for the model (`nearestChunks`),
  each query on its own curve. The chats search by each concern's words alone,
  the same vectors the wiki uses, and by the moment in its context (the tail's
  last 4 lines and what was said, `Name: words`, as chunks embed:
  `vectors.extra`). A chunk not embedded yet still ranks by its words; with no
  provider, words only. Per-line vectors are not kept: on the pool, the best
  line's vector ranked no better than the chunk's.
- **Links to the wiki**. A wiki page the query names (by name or alias,
  `linkedPages`) reaches the chunks it links to: those whose words name it
  (`findChunks` over its names, each confirmed by the wiki's own reading of a
  name, `mentionsIn`), and those whose vector stands out for one of its
  passages, 1.5 standard deviations above the reader's mean cosine to that
  passage (`LINK_SPREADS`). The old lighthouse reaches what was said about Cape
  Ise. A page linked to more than a fifth of what they heard in the window (and
  more than 3 chunks) is a hub, a cafeteria or a friend in every chat, and links
  none. Each page brings 2 chunks, those that name it before those near it by
  vector, each the most relevant to the query first; a linked chunk scores
  `link` (1.5) more. Links are resolved at recall, not stored: they follow every
  wiki edit (a new alias, a page sleep wrote) at no index cost, and the reader
  is always the episode's witness. Every hop is checked: only pages they can see
  and only the passages their depth lets them read (`sightOf`, the wiki's own
  rules), then only chunks they took in half of in the window (the same reads as
  above).
- **Notes find their conversations**. A note in the wiki that the turn's cues
  reached (`recollect`, at most 3) is a cue of its own (`PageLink.source`): the
  chunk said on the note's day, with a line by whoever told it (`told by`,
  `overheard`), nearest the note by vector (by its words without one), one
  chunk, scoring `source` (1) more. With other wiki passages searching the chats
  too, it crowded out what the moment needed on the real pool.
- **What the turn shows is left out.** The stimuli that woke the turn and the
  chat tail's lines, for `recall` and passive recall alike, so each line appears
  at most once. The context engine records the tail's ids when it builds the
  turn (`turnChats`), so a clock that runs on during the turn doesn't change
  them. The store leaves them out in the query (`Hidden`), before its candidate
  limit, so a busy tail can't crowd out older matches.
- **Passive recall** ([prefetch](memory.md#72-retrieval-prefetch)). The brain
  prefetch searches with the wiki's concerns (`searchTexts`: what was said in
  each chat, the activity, today's plans), each on its own, with the last line's
  sender as the speaker and its chat as the moment's. Every read takes only the
  last 72 sim hours, and an episode stops at that edge; older is fainter by the
  age weight, never halved away. At most 4 chunks in 1,200 tokens, each its own
  slot (chunks of one conversation show together) (`DIALOGUE.episodeCount`,
  `episodeTokens`), chosen best first and shown in the order they happened
  ([context assembly](context_engine.md#selection-and-token-budgets)).

## Tool and delivery lifecycle

The tool requires the execution context's `agentId` and matching brain session.
Display names use the configured native identity, then the character's
`IDENTITY.md` YAML `name`, then the stable ID. Arguments cannot supply
authorship.

Agent-to-agent delivery is local. Recovery exists because acceptance, native
recipient transcript writes, and Perception intake are separate commits, not
because the simulation needs a remote messaging transport. A process restart or
plugin reload can interrupt those steps. An append can commit before its receipt
is saved, so retrying must reuse its identity instead of adding the text again.
Likewise, a committed record may still need its attention notification. Stable
IDs, retained unfinished work, and frozen audiences address those concrete gaps.
They do not promise a read receipt, an immediate reply, or exactly-once
thinking. No settled-result cache is needed; durable message lookup handles
internal delivery retries.

The message database records intent before any append and tracks session
identity, committed message ID, publication, and attention notification for each
copy. The model supplies no request ID: the adapter creates a fresh server-owned
UUID inside each tool execution, scoped again to the sender. Provider tool-call
IDs are correlation metadata and may repeat within one brain session; never use
them for durable deduplication. Re-executing the tool accepts a new send, even
with identical text or a reused call ID. This avoids rejecting valid speech and
requiring another model call. A host replay after acceptance persists but before
its result is recorded can therefore duplicate a send; this is an accepted
tradeoff, not an exactly-once invocation guarantee.

Delivery retries run automatically from retained state without another agent
call. They reuse the accepted message, timestamp, frozen audience and per-copy
native idempotency keys, including across membership edits, partial failures and
restarts. Exact-session appends reject a rebound ledger instead of silently
writing into a replacement session.

A single write queue serializes membership edits and send acceptance, then
orders copies by acceptance. A failed copy blocks later writes to that ledger
while other ledgers continue. Active deliveries are pruned from memory upon
settlement (`isDeliverySettled`). The service resumes retained work at startup
and retries pending work without invoking an LLM. Disposal cancels retries and
guards further writes.

Internal retries consult the retained message even after hundreds of newer sends
and across restarts. Conflicting payloads under the same internal request ID are
rejected. Client message events fire on new canonical acceptance, not on an
internal retry. They are best-effort invalidations; clients recover missed
events by reading history rather than requiring another durable event-delivery
log.

After a recipient copy commits, messaging publishes its native transcript update
and directly submits its unchanged text, stable sender ID, message ID, and
original timestamp to `perception.receive()`. It never dispatches a turn to a
chat session or routes its own notification back through `before_dispatch`.
Notifications run outside the write queue and are not awaited by the sending
tool: recipient turns can themselves send messages without deadlocking. The
owning instance's `api.lifecycle.runInBackgroundContext` clears caller context,
and `runDetachedWebhookWork` reserves notification work before the HTTP/tool
owner returns (`src/background-work.ts`). Retry timers use the same pair. A bare
webhook helper does not clear Gateway caller authority. Perception independently
owns the delayed coalescer and full brain dispatch scopes; a bare
fire-and-forget promise can inherit a closed host scope even in this entirely
local system.

`delivered` confirms all required agent ledger copies committed; `pending`
confirms retained intent with incomplete ledger delivery. Neither is an
attention or reply receipt. Attention delivery is retried with the same stimulus
ID; Perception owns its existing deduplication and adoption policy. There is no
cross-store transaction or claim of exactly-once brain execution. `IGNORE` keeps
the chat record.

**Read receipts** are the one attention fact a sender sees. A recipient copy's
`readAt` is the sim time its brain was shown the message: Perception's `onRead`
fires when a delivery is adopted (after any `response_latency` wait, or when a
deferred message is picked up) and when `recover()` finds a handoff the brain
already took. `markRead` stamps the copies and emits SSE `read`. In a text chat
every unread copy up to the newest message shown is read, as opening a chat
shows everything above it. Face to face the wait is short, and only the lines
taken in count (the client says "observed"): a line let go unheard, stale or
tuned out, isn't heard later. Ignored, waiting and offstage messages stay
unread. A steer carried back by an interrupted send is read when the next model
call starts on it, so a text in the chat being typed into is read seconds after
it arrives. Humans have no copies, so no receipts. `clientMessage` projects
`receipts: [{ id, readAt? }]`, one per recipient copy.

## Paced speech (outbox)

A person types bubble by bubble, and can be cut off. Each bubble (line of
`text`) becomes its own canonical message with
`requestId = messagingId([toolRequestId, index])`, so history, ordering, frozen
audiences, ledger copies and notifications are unchanged per bubble.

- **Pacing.** Every bubble, the first included, takes its time to compose before
  it is sent: thinking is not typing. `composingMs(text, medium, rates)`
  (`@kazusa/client` `speech.ts`, re-exported by `messaging/composing.ts`) sums
  each character's time per writing system (`messaging.rates.typing` and
  `.speaking`), counted as graphemes, so an emoji is one key. Typed on a phone
  every key counts, spaces and punctuation too: letters 3/s (36 words a minute,
  Palin et al. 2019), Chinese characters and kanji 0.75/s (a reading, then a
  pick), kana 1.5/s, Hangul blocks 1.2/s; the last three are estimates from
  small studies. Said aloud only what is pronounced takes time (letters 12/s,
  han 5/s, kana 8/s, hangul 7/s). A sticker takes 1.5 s to pick; an action takes
  no time. No cap: a long message takes long. The wait is on the simulation
  clock: wall time is the remaining sim time divided by speed, re-checked at
  most every 250ms. A paused clock (speed 0) holds the bubble until it runs
  again; the shutdown signal lets the rest go at once. The system agent and
  recovered plans send at once.
- **Typing indicator.** Set only while a bubble is being typed or said, in that
  bubble's chat, with `mode: "typing" | "speaking"`; the send, or anything that
  stops it, clears it. A line said aloud carries itself on its speaking event,
  as it starts: `speech: { text, face?, from, until }` (sim time, `until` =
  `from` + its `composingMs`; `face` as under Faces), so clients can show it as
  it is said; a typed message never does, and the stop never does. Nothing else
  changes: the message still commits when the line has been said, at `until`
  (the time taken to send the event counts toward the wait), and is heard then;
  a cut-off still commits `cutOff(text, fraction)`. `composingMs`, `cutOff`,
  `heardOf` and `sayingOf` live in `@kazusa/client` (`speech.ts`), shared with
  the client's reveal. A send emits its message before the stop that clears its
  indicator, so a client can tell a line that landed from one that was dropped.
  Reading a message or thinking about a reply sets nothing: read receipts and
  the brain's status show those. A character's indicator has no expiry; one set
  from the client (as the played character, or in the console) lapses after 8 s
  unless the composer renews it.
- **Face to face** (a huddle), every spoken line also waits for the huddle's
  floor; actions never do. A steer that stops a line mid-way commits what was
  heard of it, ending in "—"; a text stopped while being typed is never sent.
  See [floor](floor.md).
- **Blocking tool.** `send_message` returns only after the last bubble or an
  interruption, so the brain stays busy and new stimuli are judged by
  `attention_allocation` with the current speech in Jev's state. The time it
  waits is not thinking, so it costs nothing of the run's time limit.
- **Interruption.** A steer for a speaker goes to
  `Messaging.interrupt(agentId, { message, atPause })`, which aborts the outbox
  and keeps the message on the speech under way. Unsent bubbles are dropped and
  never reach any ledger; a text being typed is never sent. The result reports
  `{ status: "interrupted", said, unsaid, meanwhile }`, and the tool's reply is
  the usual JSON followed by `meanwhile` as its own text, read as a delivery is.
  Perception marks it read when the next model call starts and adopts it when
  one completes; a run that ends first (a limit, a failure) leaves it waiting
  for the next turn. Handing the steer to the host instead, after the abort,
  lost a race: the abort returned the tool, the next model call started, and the
  steer landed only after the next send (live, 1-11 minutes of typing blind).
  With `atPause`, a line being said aloud is finished first (`yielding`), then
  the send stops.
- **Everyone gone.** A conversation in person can end while someone is still
  talking in it: the other turns away, or leaves. `speak` then answers as an
  interrupted send does, with who went as its own text
  (`kazusa-results#turned-away`, or the `aloud-gone` ones when they left the
  place). It is never an error: what was said until then was heard.
- **On screen.** A text arriving in the chat a send is typing into uses a
  shorter burst window (2.5 s, or 5 s while the peer is still typing) and is
  judged by Jev with `currentSpeech` (`medium`, `state`, `said`, `unsaid`). Only
  `STEER` aborts typing; `QUEUE_NEXT` lets the send finish before `queuedReview`
  checks again.
- **A send begins** (`speaking` dependency): Perception takes back a steer still
  waiting for the host, and it rides on this send instead, before a word is
  typed.
- **Crash recovery.** The plan is retained in the `outbox` store at the start of
  the call and deleted when it completes or is interrupted. On startup,
  `resume()` sends every bubble of a surviving plan immediately; bubbles that
  were already sent are replays of their stable IDs. Re-executing the tool is
  instead a new send with a new server-owned identity.
- **One outbox per character.** A new `send_message` from the same character
  aborts an older one still pacing.

## Stickers

A sticker is a picture of the sender from their own sticker set, sent as a
bubble of its own: `[sticker=maid-laughing]` on a line of its own in `text`. In
this kind of roleplay it adds imagery to a chat rather than copying how often a
real person sends one, so the wording asks for good taste: a sticker marks a
change of mood and doesn't repeat the last one, unless a strong feeling deserves
the emphasis. That is a hint only. Code never rejects a repeated mood or limits
how many a send has, and a world overrides the wording in its own
`kazusa-tools#send_message.text`.

**Files.** `workspaces/<id>/stickers/<name>.<webp|png|gif|jpg|avif>`, raster
only, about 256 px square with a transparent background (Discord shows a sticker
at its own size). A packed portrait gives its sticker without a file
([visual novel](../../kazusa-client/references/visual-novel.md) §8.1). A name is
lowercase words joined by `-`: `[<outfit>-]<mood>`, such as `laughing` or
`maid-laughing`. The mood comes first from a shared vocabulary (neutral, happy,
laughing, excited, smug, shy, flustered, sheepish, surprised, confused, worried,
sad, crying, annoyed, angry, determined, thinking, sleepy), or another plain
word where none fits. Each name is distinct, so there is no `-2`. The optional
`stickers/stickers.json` adds what the files can't say:

```json
{
  "outfits": { "maid": "a black-and-white maid dress and headband" },
  "stickers": {
    "maid-laughing": { "look": "laughing with eyes squeezed shut" }
  }
}
```

- `outfits` describes each outfit other than the character's usual clothes
  (their page) once. A name starts with an outfit only when `outfits` declares
  it, so `eyes-closed` stays a mood; an outfit may have dashes
  (`school-uniform`), and the longest declared one that fits wins.
- `cut` takes a sticker from a portrait instead of a file:
  `{ "portrait": "happy", "square": [360, 20, 380] }`, the square's left, top
  and side in that portrait's pixels. A file of the sticker's name wins, and
  without the portrait there is no sticker.
- `look` starts with the mood and says what the face does. Without it the mood
  word stands alone. A sticker missing from `stickers` still works.

**Sending.** `src/stickers/` reads a character's set from disk each time its
tools are built, so an edit applies from the next turn. Offered are those of the
outfit they wear, or where it has none, those that name no outfit; any other of
theirs is still sent when used. The names are listed in the `text` description
(`kazusa-tools#send_message.text`, its `{stickers}`; `none` for a character
without any). The face moods are listed the same way in `speak.text`
(`{faces}`): neither has a section of its own that reads like a field
(2026-12-02). `send_message` resolves the name before pacing: the retained
bubble is `{ type: "sticker", text, sticker: { name, v } }`, where `text`
describes the picture, frozen at send, and `v` is the file's mtime in base 36. A
name they don't have fails the call.

**What everyone reads.** Ledgers, notifications, Jev and `said` read
`[sticker=<name>]`, the tag as it was written: the name says the mood and the
outfit. `text` is `<Name>, <look or mood>[, in <outfit>]`, for example "Aris,
laughing with eyes squeezed shut, in a black-and-white maid dress and headband";
it is the client's alt text and is not shown to characters, who would write it
back. Nobody makes a vision call. A sticker in a huddle is dropped, because it
is a phone thing.

**Client.** `ChatMessage` carries `type: "sticker"`, `text` as alt text and
`sticker: { name, url }`. The url is
`/kazusa/sticker?id=<sender>&name=<name>&v=<v>` and is served from the workspace
like an avatar, cached forever. Replacing a file changes `v` only for later
messages; old ones load whatever the name holds now. The chat shows the image
without a bubble at about 128 px, and the chat list previews it as "Sticker".
The player can't send stickers yet.

**Importing.** Kazusa has no importer: a world builds its stickers from its
source with tools of its own ([importing](importing.md)).

## Faces

Face to face, a line or an action can carry the face it is said or done with:
`[face=annoyed] I said no.` Unlike a sticker it is part of the line, not a
message of its own, so it adds no stimulus and no attention decision
([visual novel](../../kazusa-client/references/visual-novel.md) §6.3).

- **The moods.** Only a character with portraits is told of faces: the distinct
  moods of their pictures in the usual clothes (`faceMoods` in
  `messaging/faces.ts`, from `readPortraits`; none when the figure isn't drawn),
  listed in the `text` description, the same from turn to turn, so the schema
  stays in the cached prefix. A tag naming none of them is dropped and the line
  is still said. In a text chat the face is dropped.
- **Wording.** `kazusa-tools#speak.text` gives the form and the moods
  (`{faces}`, or `none`), and asks for a face on the first line in a
  conversation and on each line where it changes.
- **Frozen at send** (`sayFaces`): the bubble becomes `face: { name, seen? }`.
  `name` is the picture, `<mood>` in the usual clothes until outfits exist.
  `seen` is what everyone reads of it, the tag as written (`faceTag`); it is set
  only when the face differs from the speaker's previous one in that chat, or
  the one before it in the same call.
- **The previous face** is `Messaging.shownFace`: kept in memory per chat and
  speaker as messages are accepted, and forgotten when they leave. After a
  restart the first face a speaker shows is read again.
- **What everyone reads.** `heardAs` puts `seen` before the line, outside an
  action's asterisks: `[face=annoyed] I said no.`,
  `[face=annoyed] *looks away*`. Stimuli and ledgers read that; `said` and the
  journal preview do not. Lines stored before 2026-11-13 keep the older `(look)`
  note until they leave the records, and are copied as plain text meanwhile.
- **Client.** `ChatMessage.face: { name }`, and the speaking event's
  `speech.face`, so a figure changes face as the line starts.

See [context assembly](context_engine.md) for the shared simulated-time window
and [Perception](perception.md) for attention admission. `kazusa-tools`
describes chat discovery, both send forms, and group management. The native
receipt reports what was delivered.

`conversations.ts` defines tool schemas and conversation addressing;
`messaging.ts` owns membership and the retained delivery state machine;
`register.ts` binds those policies to native state, session, transcript,
identity, lifecycle, and tool-context APIs. `http.ts` serves the configured
human through the shared client contract. `set_typing` explicitly signals
composition; native lifecycle events only clear it, never infer it from
thinking.

## Roleplay context and delivery receipts

Confirmed sends stay in the host-owned current tool exchange. Historical ledgers
are pinned for the turn so the same send is not also presented as prior speech
before the turn ends. Repeated representation is not repeated delivery: verify
canonical message IDs before diagnosing duplicate sends.
