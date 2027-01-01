# Perception — Universal Attention Gate & Stimulus Router (Jev Decision Model)

Drafted under `src/perception/` inside the unified Kazusa plugin
(`@kazusa/plugin`). Perception acts as the sensory nervous system for each
autonomous character, gating environmental stimuli, direct chats, group
messages, and task deadlines before they reach the agent's single cognitive
execution lane: `agent:<id>:brain`.

---

## 1. Core Architectural Paradigm: Jev Decision Model

Earlier designs routed stimuli through a secondary generative LLM chat session
(`agent:<id>:perception`). That approach suffered from high latency (2–5s),
significant token costs ($0.015+ per check), output JSON parsing fragility,
prompt-injection vulnerabilities from untrusted incoming text, and lossy
generative summarization.

Kazusa refactors Perception to use OpenClaw's native **Decision Model API**:
`api.runtime.decisions.evaluate({ state, questions }, { agentId, purpose: "perception" })`.

### Why Decision Models for System 1 Attention

- **Sub-100ms Latency**: A single forward pass evaluates categorical choices in
  ~70–200ms without iterative auto-regressive token generation.
- **Calibrated Softmax Probabilities**: Directly outputs exact probabilities
  ($P(\text{STEER})$, $P(\text{QUEUE\_NEXT})$, $P(\text{IGNORE})$), enabling
  rigorous mathematical hysteresis.
- **Zero Generated Output Tokens**: $0.042 per million input tokens (compared to
  ~$15.00/1M for frontier generative LLMs).
- **Zero Prompt Injections**: Incoming chat text cannot inject instructions to
  hijack tools or escape the prompt, because the decision model only predicts
  categorical logits.
- **Verbatim Stimulus Preservation**: Stimuli admitted to the brain pass through
  completely intact. No hallucinations, omissions, or generative paraphrasing.
- **Provider**: `kazusa/jev` (`src/decisions/jev.ts`), fixed in
  `agents.defaults.decisionModel`. It runs Jev through OpenRouter or TypeSafe,
  whichever Settings → Models picked (`ModelSelection.decision`), read per call
  so a switch reloads nothing.

---

## 2. Resolution of OpenClaw 2026.10.5 Runtime Constraints

In OpenClaw 2026.10.5, `api.runtime.gateway.request(...)` and
`api.runtime.gateway.readSessionFacts(...)` are restricted by
`canTrustedOfficialPluginRequestScopes` to bundled or trusted-official plugins.
Local plugins cannot call those Gateway RPCs.

Perception's policy operates in-process; this does not by itself solve the
supported delivery/steering transport:

1. **Inbound Message Interception**: The native `api.on("before_dispatch")` hook
   claims incoming direct/group messages (`return { handled: true }`), stopping
   unmanaged auto-replies and registering the stimulus. The producer owns prior
   ledger persistence.
2. **In-Process Lifecycle Tracking**: Brain busy/idle state is tracked in
   real-time via
   `api.agent.events.registerAgentEventSubscription({ streams: ["lifecycle"] })`,
   monitoring `agent_start` and `agent_end` events for `agent:<id>:brain`.
3. **Public Brain Handoff**: The internal Kazusa channel uses
   `dispatchReplyWithBufferedBlockDispatcher` targeting `agent:<id>:brain`.
   Routine inputs use `InboundEventKind: "room_event"` to queue behind a busy
   turn; urgent steering uses `"user_request"`. Native `onAdopted` acknowledges
   custody; deferred or uncertain handoffs retain their pending reservation.
4. **Explicit Speech**: The channel suppresses automatic outward replies.
   Visible dialogue requires Kazusa `send_message`; built-in `message` is
   denied.
5. **No Ghost Sessions**: Deletes `agent:<id>:perception`, eliminating
   tool-stripping hacks (`toolsAllow: []`), prompt overrides, and cross-session
   fact reads.

### Host work ownership (verified live 2026-10-27)

Use the public channel dispatcher and adoption lifecycle; do not import private
session controllers or deprecated `queueAgentHarnessMessage`. Perception never
appends brain/chat transcripts to manufacture admission.

OpenClaw scopes async work to its owner. Returning HTTP success or resolving
Perception ingress does not keep a detached timer/model run alive. Use the
owning instance's native `api.lifecycle.runInBackgroundContext` composed with
`runDetachedWebhookWork` (`src/background-work.ts`) for these concrete lifetime
boundaries. The native lifecycle runner drops request/tool context while
preserving current plugin bindings; the webhook helper reserves Gateway work
admission. Neither a bare webhook helper nor a module-load
`AsyncLocalStorage.snapshot()` supplies both guarantees. Module loading can
itself happen inside a request, so a snapshot can restore expired authority.

- Messaging reserves notification work before its HTTP/tool caller returns.
- Perception reserves a scope spanning the whole coalescing wait and drain.
  Cancelling that timer resolves its wait, so disposal does not leak the scope.
- Brain submission owns the full dispatcher promise, even after `onAdopted` or
  `onDeferred` resolves ingress. Later tool continuations still need live scope.
- A drain scheduled by adoption and a delivery retry enter their own detached
  scope. Errors remain observed; an adopted turn is never replayed for a later
  model/tool failure.

Keep the fixed window starting at the first arrival. The public
`channel-inbound-debounce` helper buffers until a quiet interval; it does not
provide detached work ownership. Replacing the coalescer would change attention
latency under continuous traffic without fixing the scope failure.

Native keyed-store values must be JSON. Delete absent optional run/context
properties rather than writing explicit `undefined`; tests enforce that same
contract. Recovery never blindly repeats possibly adopted work: it checks each
delivery still in custody against the brain transcript (`adoptedByBrain`). Found
means the turn ran, so its stimuli become processed; missing means they return
to pending. Only without that check does it quarantine (`stopped`); see §8.6 for
the other ways a character comes to be stopped and how it ends. A restart
tombstone on `:brain` is cleared by the brain channel, which then retries the
handoff once (implementation.md §3.4).

- [Webhook and SDK helpers](https://docs.openclaw.ai/plugins/sdk-subpaths)
- [Inbound debounce](https://docs.openclaw.ai/plugins/sdk-channel-inbound)

---

## 3. Universal Attention Gate: Idle & Busy Brain Evaluation

Characters are never truly "idle" in Kazusa—sleeping, reading, meditating,
eating, and resting are active tasks in `tasks`. Therefore, **every incoming
stimulus is evaluated through Jev against the agent's current activity and
state**, regardless of whether the brain LLM lane is currently executing.

```text
Incoming Stimulus / Coalesced Bundle (Chat / Physical Event / World Notice)
                               │
                               ▼
        Producer persists chat ledger before Perception intake
                               │
                               ▼
       Compile State Prefill (Task, Focus, Desires, Context)
                               │
                               ▼
              Jev Decision Model Evaluation
            (`api.runtime.decisions.evaluate`)
                               │
         ┌─────────────────────┴─────────────────────┐
         ▼                                           ▼
   [Brain is IDLE]                            [Brain is BUSY]
         │                                           │
 Choices: WAKE vs IGNORE                     Choices: STEER vs QUEUE vs IGNORE
         │                                           │
  P(WAKE) ≥ T_wake?                           P(STEER) ≥ T_steer(focus)?
  ├── Yes ➔ Wake :brain                       ├── Yes ➔ Steer active :brain run
  └── No  ➔ IGNORE (Stay quiet)               ├── No & P(QUEUE) ≥ 0.5 ➔ Hold in queue
                                              └── No ➔ IGNORE (Stay focused)
```

### 3.1 Idle Brain Evaluation (`WAKE` vs `IGNORE`)

Characters in Kazusa are never truly inactive: sleeping, reading, meditating,
and resting are distinct active tasks tracked in `tasks`. When incoming stimuli
arrive while the LLM brain lane is idle, Perception evaluates whether the
stimuli warrant waking the character from their current activity.

#### 1. Activity Context Resolution

Perception retrieves the character's active task via
`taskStore.getActiveTask(agentId)`. If no task is currently active, it defaults
gracefully:

```typescript
const defaultActivity = {
  type: "resting",
  description: "Lounging and reflecting",
  startedAt: null,
  endAt: null,
  focusLevel: 0.1,
};
```

Focus level is computed dynamically using `resolveTaskFocus(task)` (e.g. low for
resting, medium for chores, high for studying/combat).

#### 2. Pure Semantic Evaluation (No Hardcoded Heuristics)

Unlike brittle heuristic architectures, Perception uses **no hardcoded keyword
matching or focus threshold overrides**:

- Activity context (e.g. sleep, meditation, intense combat, casual lounging) is
  provided directly to the Jev Decision Model in
  `DecisionEntry.currentActivity`.
- Jev evaluates semantic salience directly and returns categorical decisions
  (`choice: "WAKE"` vs `"SLEEP"`, or `"STEER"` vs `"QUEUE_NEXT"` vs `"IGNORE"`).
- This keeps the codebase minimal and eliminates stray assumptions or arbitrary
  magic numbers.

#### 3. Queue-Next Fast-Path Bypass (`allQueued`)

When a character was previously busy thinking, stimuli evaluated as `QUEUE_NEXT`
were **already explicitly approved** for attention once the active thought
completes.

- When the brain finishes its turn and becomes idle, Perception inspects the
  bundle:
  ```typescript
  const allQueued =
    bundle.length > 0 && bundle.every((item) => item.action === "QUEUE_NEXT");
  let shouldWake = allQueued || !evaluateDecision;
  ```
- If `allQueued === true`: Perception **bypasses Jev re-evaluation entirely**
  and delivers the bundle immediately (`shouldWake = true`). This prevents
  redundant decision-model latency and guarantees instant delivery.
- If no decision model is configured (`!evaluateDecision`): Perception fails
  open to deliver, ensuring no events are dropped.

#### 4. Context Assembly (`DecisionBatch`)

When Jev evaluation is required, the Context Engine's dedicated decision
assembler compiles the full `DecisionBatch` (`{ state, questions }`) containing
the state data and the rubrics resolved from
`shared/skills/perception/SKILL.md`:

```typescript
const batch: DecisionBatch = await this.assembleDecisionContext(agentId, {
  activeTask: task,
  brainStatus,
  brainContext: state.brainContext,
  incomingBundle: bundle,
  pendingQueue: state.pending,
  signal: this.lifetime.signal,
});
```

#### 5. Jev Evaluation & Outcome Handling

Perception submits a choice evaluation query to Jev
(`api.runtime.decisions.evaluate`):

- **Question**: `wake_decision`
- **Instructions**:
  `"Should the character be woken up from '${task?.description}' to respond to this incoming sensory bundle?"`
- **Criteria**:
  - `WAKE`: The incoming stimuli are relevant, direct, or urgent enough to wake
    the character from their current activity.
  - `IGNORE`: The stimuli are ambient chatter, background noise, or negligible
    while engaged in this activity (e.g. sleep/rest).
- **Outcome**:
  - $P(\text{WAKE}) \ge T_{\text{wake}}$ ➔ **WAKE**: Consolidated single-turn
    presentation delivered to `agent:<id>:brain` via `followup` turn with
    `[INTERRUPT]\nIncoming chats: [...]` containing all bundle IDs.
  - $P(\text{WAKE}) < T_{\text{wake}}$ ➔ **IGNORE**: Stimuli are dropped from
    `state.pending` attention queue, but **safely retained in the subjective
    ledger** (`agent:<id>:chat:*`) for permanent memory and historical recall.
  - **Error Safety**: If `evaluateDecision` throws or encounters a network
    error, the catch block retains all items in `state.pending` without dropping
    them. Zero message loss.

### 3.2 Busy Brain Evaluation (`STEER` vs `QUEUE_NEXT` vs `IGNORE`)

- When the brain is already actively executing a cognitive turn, incoming
  stimuli compete for working memory.
- Jev evaluates categorical choices:
  - _Question_:
    `"Given the character is actively thinking and engaged in '${task?.description ?? "active reasoning"}', how should the character allocate attention to this incoming bundle (considering its combination and context)?"`
  - _Choices_: `["STEER", "QUEUE_NEXT", "IGNORE"]`
- **Semantic Focus Rather Than Ad-Hoc Numbers**: Instead of fragile hardcoded
  probability thresholds, the character's active task description (e.g.
  low-focus lounging vs high-focus studying/combat) and context are provided
  directly to Jev in `currentActivity`. Jev semantically weighs whether the
  stimuli warrant immediate mid-thought steering.
- **Routing Rules**:
  1. **STEER**: Joins the steer queue. While a send is under way, the queue
     rides back on its result (see Paced speech below). Otherwise, whenever the
     brain is running and no steer is in custody, the whole queue (up to the
     batch limits) goes into the active brain execution lane as one steer via
     OpenClaw's `mode: "steer"` session queue
     (`InboundEventKind: "user_request"`). A steer the turn refused is taken
     back when the turn ends and joins the next turn's batch.
  2. **QUEUE_NEXT**: Retained in the pending attention queue to be delivered
     automatically when the current brain run finishes.
  3. **IGNORE**: Dropped from pending attention. The message remains permanently
     recorded in the subjective chat ledger.
  4. **Attention Floor for Deadlines**: Task deadlines can never be dropped into
     `IGNORE`; if evaluated as `IGNORE`, they clamp to `QUEUE_NEXT`.
  5. **Fallback Policy**: If Jev is unavailable or throws, Perception queues the
     bundle for the next turn (`QUEUE_NEXT`; a group chat `DEFER`s), so nothing
     is dropped or stalled and nothing interrupts a turn while the decision
     service is down.

---

## 4. Multi-Stimulus Arrival & Emergent Salience (Combination Effects)

In real conversational environments, messages frequently arrive in fragments or
rapid succession (e.g., `"Hey"`, `"are you there?"`,
`"quick emergency in the kitchen"`). Furthermore, two individually routine
messages from different peers can combine to create an urgent situation.

If stimuli were evaluated in isolated silos:

1. Fragmented messages would be discarded as `IGNORE` before the punchline
   arrives.
2. An earlier clue (e.g., `"Do you smell smoke?"`) discarded as `IGNORE` would
   lose its context when a subsequent message
   (`"The building alarm is ringing!"`) arrives.

To guarantee context integrity and capture **emergent combination salience**,
Perception employs three mechanisms:

### 4.1 Ingestion Debouncing & Coalescing Window

- When a stimulus arrives, Perception initiates a brief perceptual coalescing
  window (`coalesceWindowMs`, 10 s by default; 250 ms when the stimulus is
  someone talking face to face).
- Any additional stimuli arriving within this window are grouped into a single
  **incoming bundle**.
- This guarantees multi-line chat bursts (common on Discord/Telegram) are
  evaluated as a coherent whole rather than piecemeal.
- Mid-turn, lines gather per conversation (`midTurnGatherMs`, 10 sim seconds by
  default): a conversation's first line waits for the rest, and that
  conversation's lines are one decision. Conversations never share one, so a
  line said to them is not let go with talk elsewhere. Lines in the chat they
  are typing into are judged at once. A line still gathering when the turn ends
  is judged with whatever the turn left for review, before the next turn.

### 4.2 Cumulative Context in State Compilation

When Jev evaluates an incoming bundle, `state` provides:

- **`recentChannelContext`**: The last 3–5 messages from that channel ledger,
  ensuring continuous conversational flow even across intervals.
- **`pendingQueue`**: Any stimuli currently waiting in the attention queue from
  earlier arrivals.
- **`incomingBundle`**: The newly arrived stimuli to be evaluated.

### 4.3 Collective Salience & Priority Escalation

- Jev evaluates the **entire bundle** collectively against the character's
  active task:
  - _Example_: Stimulus A (`"Did you smell smoke?"`) alone has $P(\text{STEER})
    = 0.20$ (low urgency).
  - Stimulus B (`"The toaster is flaming!"`) arrives.
  - When evaluated together with A and recent channel context, the combined
    bundle yields $P(\text{STEER}) = 0.98$!
- **Escalation of Previously Queued Items**:
  - If Stimulus A was already sitting in `QUEUE_NEXT`, and newly arrived
    Stimulus B elevates the overall situation to `STEER`, **both A and B are
    admitted and steered into the brain together**.
  - Context is never severed or evaluated in an amnesiac vacuum.

---

## 5. Consolidated Queue Draining (Single-Turn Batch Presentation)

When an agent is busy or asleep, stimuli evaluated as `QUEUE_NEXT` accumulate in
the pending attention queue.

### The Anti-Pattern: Serial Ping-Pong Turns

In naive queue implementations, when the brain finishes its current run, the
queue pops items one-by-one:

- Brain finishes Turn 1 $\to$ wakes for Message 1 (Turn 2) $\to$ finishes $\to$
  wakes for Message 2 (Turn 3) $\to$ finishes $\to$ wakes for Message 3 (Turn
  4).
- This produces severe conversational lag, burns unnecessary LLM turns, and
  forces the character into robotic, fragmented single-line replies.

### The Kazusa Pattern: Consolidated Single-Turn Presentation

1. **Batch Drain on Turn Completion**: When the active brain run completes
   (`agent_end` lifecycle event on `agent:<id>:brain`), Perception drains **all
   eligible pending stimuli in one single batch** (up to `maxBatchSize`).
2. **Simultaneous Admission**: All drained stimulus IDs are atomically removed
   from `pending` and marked admitted.
3. **Single Wake Signal**: Perception issues a single wake signal to
   `agent:<id>:brain`.
4. **Context Engine Synthesis**: When `agent:<id>:brain` awakens, the Context
   Engine's `assemble()` pipeline pulls recent stream ledgers with native
   structured sender attribution and renders chronological speaker/time
   envelopes.
5. **Holistic Response**: The agent synthesizes all incoming messages in a
   **single, unified, coherent LLM turn** (e.g., addressing Bob's questions and
   Clara's updates simultaneously in one natural response).

---

## 6. Context Assembly & Decision Schema

When stimuli arrive, the Context Engine compiles a structured, bounded
`DecisionBatch` (`{ state, questions }`) passed directly into
`api.runtime.decisions.evaluate`.

### State Payload Schema (`DecisionBatch.state`)

```typescript
interface DecisionStatePayload {
  character: {
    id: string;
  };
  currentActivity: {
    type: string;
    description: string;
    startedAt: number | null;
    endAt: number | null;
    focusLevel: number; // 0..1 numerical scalar from resolveTaskFocus
  };
  brainStatus: "idle" | "busy_thinking";
  recentChannelContext: Array<{
    role: string;
    text: string;
    timestamp?: number;
  }>; // Trailing messages from session store runtime
  pendingQueue: Array<{
    id: string;
    sender: string;
    text: string;
    timestamp: number;
  }>; // Stimuli already deferred in the attention queue
  incomingBundle: Array<{
    id: string;
    sender: string;
    text: string;
    timestamp: number;
  }>; // Newly arrived stimuli to be evaluated
}
```

### Decision Request Format: Idle Brain (`WAKE` vs `IGNORE`)

```typescript
const outcome = await api.runtime.decisions.evaluate(
  {
    state: stateData, // brainStatus: "idle", pendingQueue: []
    questions: {
      wake_decision: {
        type: "choice",
        instructions: `Should the character be woken up from '${task?.description ?? "resting"}' to respond to this incoming sensory bundle?`,
        criteria: {
          WAKE: "The incoming stimuli are relevant, direct, or urgent enough to wake the character from their current activity.",
          IGNORE:
            "The stimuli are ambient chatter, background noise, or negligible while engaged in this activity (e.g. sleep/rest).",
        },
      },
    },
  },
  {
    agentId,
    purpose: "perception.idle_salience",
    rubricVersion: "2",
  },
);
```

### Decision Request Format: Busy Brain (`STEER` vs `QUEUE_NEXT` vs `IGNORE`)

```typescript
const outcome = await api.runtime.decisions.evaluate(
  {
    state: stateData, // brainStatus: "busy_thinking", pendingQueue: [...]
    questions: {
      attention_allocation: {
        type: "choice",
        instructions: `Given the character is actively thinking and engaged in '${task?.description ?? "active reasoning"}', how should the character allocate attention to this incoming bundle (considering its combination and context)?`,
        criteria: {
          STEER:
            "The incoming stimuli (individually or combined) are urgent, dangerous, or important enough to immediately interrupt current thoughts.",
          QUEUE_NEXT:
            "The stimuli are relevant and should be addressed, but can wait until the current thought/action concludes.",
          IGNORE:
            "The stimuli are routine chatter, ambient background noise, or irrelevant to the character's current activity and should not draw attention.",
        },
      },
    },
  },
  {
    agentId,
    purpose: "perception.salience",
    rubricVersion: "2",
  },
);
```

---

## 7. Ledger Persistence & Per-Agent Subjective Storage

### Design Decision: Per-Agent Subjective Ledgers

We explicitly choose to store separate subjective transcripts per character:

- Direct: `agent:<id>:chat:direct:<peer>`
- Group: `agent:<id>:chat:group:<group>`

**Rationale**:

1. **Dual-Wiki Subjective Epistemology**: Characters only possess knowledge of
   events they personally perceived.
2. **Native OpenClaw Compatibility**: Standard channel adapters (Discord,
   Telegram, WhatsApp, Web UI) write and read native agent transcripts without
   custom reverse-proxies or dummy observer agents.
3. **Negligible Storage Cost**: A text chat message averages ~1 KB. 10,000 group
   messages across a 5-member simulation consume only ~50 MB of local SQLite
   disk space. The engineering complexity of a shared observer agent far exceeds
   the disk cost.

### Ledger Writer Contract & Separation of Responsibilities

1. **Perception Never Writes to Ledgers**:
   - Perception is strictly an **Attention / Salience Gate**, not a transcript
     writer.
   - Perception takes pure in-memory `Stimulus` objects, evaluates salience via
     Jev, and delivers cognitive prompts to `agent:<id>:brain`.
   - Perception never calls `appendSessionTranscriptMessageByIdentity` or
     manages session entries for any ledger.
   - Its own records: per-character inbox state in the `"inbox"` keyed store,
     and the attention decisions worth showing the player (a text left unread or
     set aside, the played character unheard in person, a conversation left) in
     its own `decisions.sqlite` database. Every ledger is replayed into a
     prompt, so attention mechanics ("noticed after 94s", "queued, not steered")
     stay out of ledgers and never reach a character or the decision model.

2. **`send_message` Tool (Egress & Mutual Ledger Writer)**:
   - Implemented in `src/messaging/`; follow
     [the messaging contract](messaging.md), including native `__openclaw`
     sender metadata, simulation timestamps, ordered writes, and idempotency.
     Perception never supplies missing attribution by writing to the transcript.
   - When Agent Alice sends a message to Agent Bob via `send_message`:
     - Writes outbound record to Alice's ledger (`agent:alice:chat:direct:bob`,
       `role: "assistant"`).
     - Writes inbound record to Bob's ledger (`agent:bob:chat:direct:alice`,
       `role: "user"`).
     - After the recipient copy commits, calls `perception.receive()` directly
       with its original simulation timestamp and stable message ID.
       Notification runs outside the ledger write queue; no turn runs in the
       chat session.

3. **`before_dispatch` Hook (Universal Ingress Interceptor)**:
   - Catches external inbound messages targeting `agent:*:chat:*`. Internal
     `send_message` delivery calls Perception directly after ledger persistence.
   - Returns `{ handled: true }` to silence OpenClaw's raw, unmanaged auto-reply
     turn.
   - Extracts the clean message text and forwards the `Stimulus` into
     `perception.receive(recipient, stimulus)`.
   - Does not perform duplicate ledger writes; transcript persistence was
     already completed prior to attention admission.

---

## 8. Task Deadlines as First-Class Sensory Stimuli

In earlier drafts, task deadlines were treated as an out-of-band procedural
boolean (`state.deadline`). That approach had major conceptual and practical
drawbacks:

1. Deadlines could never interrupt or steer an ongoing thought, even for
   dangerous or urgent countdowns (e.g. food burning on a stove).
2. Deadlines bypassed the Jev attention allocation gate.
3. Procedural timestamp math (`Date.parse(task.endAt) <= simNow`) suffered from
   sub-second timer scheduling jitter.

Kazusa unifies task deadlines under the **universal sensory stimulus model**: in
biological cognition, a kitchen timer ringing or a clock striking the hour is
simply an **internal auditory/temporal sensory stimulus (`Stimulus`)**.

### 8.1 The Stimulus Contract for Deadlines

When Taskman's wake timer reaches a lease's end, Perception receives the
deadline as a first-class `Stimulus`:

```typescript
const stimulus: Stimulus = {
  id: `task-deadline:${task.id}`,
  sessionKey: `agent:${agentId}:tasks`,
  sender: "kazusa:clock",
  text: `Activity check-in: your ${task.type} activity was planned to end at ${formatSimTime(endAt)}. Reassess your progress.`,
  timestamp: clock.time(),
};
await perception.receive(agentId, stimulus);
```

### 8.2 Wake Timer, Not Cron

Taskman keeps every onstage lease end in one in-process schedule and arms a
single timer for the soonest (`taskman/wakes.ts`). When it fires, the deadline
goes straight to `perception.deadline(agentId, note)` in the background, so it
arrives on time even while `:brain` is thinking, and Jev can steer the turn.
`before_agent_reply` claims any cron run for a character silently, without a
check-in, and `cron_reconciled` removes stray `Wake <id>` jobs.

### 8.3 The Cognitive Attention Gate & Attention Floor

Because the deadline enters `state.pending` as a standard stimulus, it passes
through the unified cognitive attention gate, with one fundamental cognitive
invariant: **the passage of time cannot be un-elapsed, and characters are never
taskless**. Therefore, task deadlines possess an **attention floor of
`QUEUE_NEXT`**:

1. **When Brain is Idle**:
   - The deadline stimulus unconditionally wakes the character (`WAKE`) so they
     can reflect, transition activities, or extend the lease via `start_task` or
     `delay_task`. Jev's `wake_decision` is bypassed (`hasDeadline === true`).
2. **When Brain is Busy (Interruption in Progress)**:
   - Jev evaluates the incoming sensory bundle against the ongoing thought and
     active task:
     - **STEER**: If the task deadline is urgent, hazardous, or time-critical
       (e.g. boiling soup, bomb defusal countdown), Jev evaluates `STEER`. The
       character is immediately steered mid-turn.
     - **QUEUE_NEXT**: If the task deadline is routine (e.g. reading a book,
       resting), Jev evaluates `QUEUE_NEXT`. The stimulus waits in
       `state.pending` until the current thought/reply concludes, and then
       drains as a wake turn.
     - **Safety Clamp on IGNORE**: While ambient chat stimuli can be dropped if
       Jev evaluates `IGNORE`, Perception enforces that task deadlines **can
       never be dropped into non-existence**. Any `task-deadline:*` stimulus in
       an `IGNORE` bundle is automatically clamped to **`QUEUE_NEXT`**. This
       completely prevents "zombie characters" (where an agent would be left
       taskless without a future wake).

### 8.4 Retiring the Alarm: Preemption and Task Transitions

In human cognition, when an agent consciously abandons or switches tasks early,
they **cancel the alarm**:

- If during an interruption turn the agent decides to stop studying early and
  help Bob, the agent calls `start_task("helping_bob", 45)`.
- Calling `start_task` immediately moves the character's wake to the new lease's
  end: the schedule holds one end per character, so the old alarm is gone.
- **Race Condition Defense**: If an old wake fired just before the new lease was
  written, Perception inspects the stimulus `taskId` against
  `taskStore.lookup(agentId)`:
  ```typescript
  if (currentTask.id !== deadlineTaskId) {
    // Stale timer for a retired/replaced task; discard silently
    return;
  }
  ```
  The stale deadline is dropped silently without touching an LLM or distracting
  the character.

---

### 8.5 Interleaving Examples (Collision Scenarios)

The following scenarios illustrate how task deadlines and interruptions
interleave naturally in Kazusa:

#### Example 1: Routine Task Deadline During Conversation (`QUEUE_NEXT`)

- **Scenario**: Alice is reading a book (scheduled until 14:00).
- **13:55**: Bob sends a direct chat: _"Did you see the announcement about the
  election?"_
- **13:56**: Alice's brain starts an LLM turn on `agent:alice:brain` to reply to
  Bob.
- **14:00**: While Alice is still generating her response, the reading deadline
  wake fires.
- **Attention Gate**: Jev evaluates the reading deadline against her active
  thought. Routine reading completion is not an emergency: Jev marks it
  **`QUEUE_NEXT`**.
- **14:01**: Alice completes her message to Bob. Her brain turn ends.
- **Drain**: Perception detects turn completion and drains pending `QUEUE_NEXT`
  items.
- **Outcome**: Alice's brain awakens with the deadline percept. Having just
  replied to Bob, Alice now decides what to do next with full working memory:
  calls `start_task("writing_notes", 30)`.

#### Example 2: Urgent Task Deadline / Hazard During Conversation (`STEER`)

- **Scenario**: Alice is simmering soup on high heat (scheduled for 10 minutes
  until 12:10).
- **12:08**: Bob asks a deep, complex philosophical question. Alice begins an
  extensive cognitive turn.
- **12:10**: The 10-minute soup timer deadline fires.
- **Attention Gate**: Jev evaluates the soup deadline against her active
  thought. Unattended boiling soup is an active hazard: Jev evaluates
  **`STEER`**!
- **Outcome**: Alice's active turn is immediately steered mid-thought. She
  generates: _"Hold on Bob, my soup is boiling over, let me take it off the
  stove!"_, invokes `start_task("eating", 20)`, and avoids burning down the
  kitchen.

#### Example 3: Task Preemption / Switching (`Canceling the Alarm`)

- **Scenario**: Alice is studying in her room (scheduled until 17:00).
- **16:30**: Bob bursts in with an emergency: _"Clara fell down the stairs, I
  need your help carrying her!"_
- **16:31**: Alice starts an interruption turn. She decides to immediately
  abandon studying: `start_task("helping_clara", 60)`
- **Task Transition**: `start_task` replaces the active task and moves Alice's
  wake to Clara's deadline (17:31).
- **Outcome**: The 17:00 study alarm is wiped from the scheduler. If a
  sub-second race had caused the 17:00 study timer to pop in transit, Perception
  checks `currentTask.id !== "study_task_id"` and silently discards it. Alice is
  never distracted by a study alarm while bandaging Clara.

#### Example 4: Coalesced Arrival (Simultaneous External and Internal Stimuli)

- **Scenario**: Alice is meditating quietly in her room (brain is idle).
- **09:00:00.100**: Her 30-minute meditation task deadline fires.
- **09:00:00.250**: Within the coalescing window, Bob sends a message: _"Good
  morning! Are you free for coffee?"_
- **Coalescing**: Perception bundles both stimuli into a single sensory intake:
  ```text
  Incoming chats: [{"sender":"bob","text":"Good morning! Are you free for coffee?"}]
  Scheduled meditating task deadline reached at 09:00:00.000Z.
  ```
- **Outcome**: Alice wakes up in a **single LLM turn** perceiving both that her
  meditation ended and that Bob reached out. She responds naturally: _"Good
  morning Bob! I just finished meditating, so I'd love to grab coffee."_ and
  calls `start_task("coffee_with_bob", 45)`. Zero split-brain, zero redundant
  LLM turns.

---

### 8.6 Overdue and Taskless Check-ins

A consumed one-shot deadline leaves an overdue activity when a turn ends without
`start_task`/`delay_task`: the run failed, hit its limit, or the model chose
nothing. A new character can have no activity and no first alarm. Both get the
same check-in, not a fabricated resting lease: the character is still at what
they were doing, over time, until they decide otherwise.

The idle supervisor (`taskman/supervisor.ts`) runs every 60 real seconds
(`taskman.supervisor.intervalMs`) and wakes up to two characters a tick
(`maxAgentsPerTick`). It skips a paused clock, offstage characters, a thinking
brain and an activity still under way. Everyone else gets `idleWake`: a
`task-idle:<id>:<sim time>` stimulus that is delivered without asking Jev and is
dropped as stale once a new activity starts. Queued items don't skip a check-in;
picking up the phone shows them too. One check-in waits at a time: asking again
re-offers the one already queued.

**Stopped.** A run that ends in an error or is aborted (run limit, provider
failure, shutdown), and a handoff that fails, set `stopped`, which holds the
whole queue. A new stimulus clears it when no handoff is in custody; the
supervisor's check-in is that stimulus for an overdue character, so a failed run
is picked back up within a tick or a few. A handoff still in custody is settled
only by `recover()` at the next start (§2).

---

## 9. Configuration & Categorical Attention Decisions

### 9.1 User Configuration (`plugins.entries.kazusa.config.perception`)

| Setting               | Default | Scope                                                                                                                                                                                                                                                                                      |
| :-------------------- | :------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `coalesceWindowMs`    | `10000` | Milliseconds to debounce incoming rapid-fire messages into a single sensory bundle (250 at most face to face).                                                                                                                                                                             |
| `midTurnGatherMs`     | `10000` | Sim milliseconds a line heard mid-turn waits for more of its conversation; that conversation's lines are then judged as one. 0 judges each as it comes.                                                                                                                                    |
| `maxConcurrentBrains` | `16`    | Brains starting to think at once, across the cast. A waiting character holds no reservation; what arrives meanwhile joins the one turn built when their slot opens. Settings → Context → Thinking at once overrides it live, without a restart.                                            |
| `answerPlayersFirst`  | `true`  | Whoever is answering a player (`Stimulus.byPlayer`) goes ahead in the line for a slot: `BrainSlots` ranks waiters by when they asked less a head start, 10 real minutes said to them alone (`oneToOne`), 2 with others there. Settings → Context → Answer players first overrides it live. |
| `maxBatchSize`        | `16`    | Maximum stimuli consolidated and admitted together into a single brain turn.                                                                                                                                                                                                               |

_Note_: The decision model provider and routing are configured centrally via
OpenClaw's model runtime (`openclaw.json`), not duplicated in plugin
configuration.

### 9.2 Categorical Attention Decisions

Instead of arbitrary numerical hysteresis bands, Perception respects Jev's
discrete categorical attention decisions directly:

- **Idle State**: `WAKE` (deliver after the scored `response_latency`, often
  immediately), `DEFER` (hold until the current activity ends) or `IGNORE` (drop
  from attention).
- **Busy State**: `STEER` (immediate mid-turn injection via `mode: "steer"`,
  interrupting any in-progress `send_message`), `QUEUE_NEXT` (accumulate for a
  single consolidated wake upon turn completion), `DEFER` (hold until the
  current activity ends), or `IGNORE` (drop from attention).
- See §12 for readiness, task boundaries and paced speech.

---

## 10. Required Interleavings & State Machine Verification

| Interleaving                            | Expected Outcome                                                                                  |
| :-------------------------------------- | :------------------------------------------------------------------------------------------------ |
| Arrival while character is sleeping     | Jev evaluates against `sleep` task; routine chatter returns `IGNORE`; brain remains asleep.       |
| Urgent emergency while sleeping         | Jev evaluates `WAKE`; wakes brain immediately with raw stimulus.                                  |
| Two individually minor arrivals (A+B)   | Coalesced into a bundle; evaluated collectively; combination elevates salience to `STEER`/`WAKE`. |
| Arrival during low-focus task           | Jev evaluates `STEER`; easily steers ongoing run.                                                 |
| Arrival during high-focus task          | Jev evaluates `QUEUE_NEXT`; resists distraction; deferred to `QUEUE_NEXT` instead.                |
| Multiple stimuli in `QUEUE_NEXT`        | When brain run completes, all queued items drained in a **single consolidated wake turn**.        |
| Urgent B arrives while routine A queued | Collective evaluation promotes both A and B to steer the active turn together.                    |
| Task deadline arrives while busy        | Coalesced flag set; delivered together with queued chats on next brain turn.                      |
| Task extended during active turn        | If `delay_task` was called, stale deadline check is dropped when turn finishes.                   |
| Decision model unavailable / error      | `QUEUE_NEXT` (group chat `DEFER`): delivered now if idle, after the turn if busy; never dropped.  |
| Process restart                         | Retained stimuli in `"inbox"` store recovered; re-evaluates against live clock and task.          |
| Restart mid-turn                        | Custody reconciled with the brain transcript; a tombstoned `:brain` is cleared and retried once.  |
| Deferred chat when the task ends        | Delivered in the same turn as the deadline check-in (§12).                                        |
| `STEER` while `send_message` is pacing  | Remaining bubbles are dropped; the tool returns said/unsaid before the steer is injected (§12.5). |
| Explicit operator stop                  | Retains pending stimuli in store without immediately triggering an auto-wake.                     |

---

## 11. Architectural Boundaries

- **Perception owns**: Stimulus intake, debouncing/coalescing, Jev decision
  evaluation, collective salience, consolidated queue draining, and `:brain`
  wake/steer triggering. Chat producers own ledger persistence and sender
  attribution.
- **Taskman owns**: Lease state (`tasks`), task duration clamping, and the wake
  at each lease's end.
- **ContextEngine owns**: Assembling admitted context and stream tails for
  `:brain`. Assembly is strictly read-only and idempotent.
- **Brain (`agent:<id>:brain`) owns**: Qualitative consciousness, tool execution
  (`start_task`, `delay_task`, `send_message`), and narrative reasoning.

### 11.1 Development Human Player Ingress (`before_dispatch`)

Default WebChat is a development bridge, not the production UI. Its hook only
notifies the selected session owner; it does not provide human group fan-out or
guarantee a simulation-timestamped ledger commit before attention. A different
frontend using the same native `chat.send` RPC retains those backend semantics.
See [messaging](messaging.md#human-conversations-and-the-custom-client) for the
required conversation-level production ingress and persistence caveat.
Perception remains responsible only for attention; chat producers own writes.

When a development input arrives on `agent:<id>:chat:direct:user:<userId>`:

1. `before_dispatch` claims the message (`{ handled: true }`), preventing
   default unmanaged LLM auto-replies.
2. Identifies the sender as `user:<userId>` (resolving the direct-chat peer or
   plugin config `user.id`), stamps in-world simulation time from Clock, and
   builds a deterministic SHA-256 ID (a resend while the first still waits in
   the inbox is dropped).
3. Forwards the stimulus to `perception.receive(agentId, stimulus)` for
   attention evaluation against the character's active task.
4. If admitted, the character's decision model and brain evaluate the human's
   message in the context of their relationship card in the Personal Wiki
   (`workspaces/<id>/wiki/entities/characters/sensei.md`).

---

## 12. Human Reply Timing, Task Boundaries & Paced Speech

The design target is a person with a phone. A notification does not mean the
message is read now, and reading it does not mean replying now. People finish
what they are doing, check at natural breaks, and once they pick up the phone
they see everything waiting. Section 3's WAKE/IGNORE gate had two gaps: an
`IGNORE` during a task was never brought back, and two characters woken by the
same group message replied at the same instant.

### 12.0 Scored texts (`reply-score.ts`)

Texts, private and in groups, are scored by the perception rubric's `reply` part
instead of asking `wake_decision`. What a world's own rubric leaves out of it,
down to one weight or one level of a question, is Kazusa's, and so is all of it
when it can't be read. The numbers are defaults in the code; `reply.weights` and
`reply.again` change them without a restart, and `reply.habits` names who floods
or is slow with their phone. A busy group, or their own recent lines there, tire
them.

Private banter (`need` TALK) that isn't answered at once rests, instead of
waiting for a break, when they are busy, in a chat they wrote in during the last
30 minutes. The first line after a quiet spell, a real need, a player and
whoever `COMPELS` them still wait for the break.

A text let go is marked read, so they keep what it said. For `weights.closed`
sim minutes, or until something new arrives there, `send_message` from another
of their turns into that chat is held back `weights.holds` times with a
reminder, and logged; sent again, it goes. Never while a person, or a real
question, is newer than their own last line there, and never for the desk they
hold.

Someone outside the world (`isOutsider`) is no `player`: a visitor chat has
hundreds of their lines an hour. A group line of theirs that names a character
counts `pull` as at least `FRIEND`; the room's noise and their other chats don't
tire them, only their own lines there past `weights.outsiderOwn`. Unnamed, it is
weighed like any other. No visitor's line closes a chat, and what a character
was let through to answer there is not held back. A crude line is the rubric's
to rate `NOTHING`.

### 12.1 Decision questions

One `DecisionBatch` carries every question; this adds no Jev latency.

| Brain | Choice question                                                  | Extra question                        |
| :---- | :--------------------------------------------------------------- | :------------------------------------ |
| Idle  | `wake_decision`: `WAKE`, `DEFER`, `IGNORE`                       | `response_latency` (score, see below) |
| Busy  | `attention_allocation`: `STEER`, `QUEUE_NEXT`, `DEFER`, `IGNORE` | —                                     |
| Both  | —                                                                | `still_following` (see below)         |

- **Silence first.** The rubric (version 16) asks first whether the character
  would stay silent, and lists `IGNORE` before the other choices: silence is the
  default. Lines that only confirm, accept or acknowledge ("ok", "deal", "see
  you then", a sticker), report status nobody asked for ("on my way"), restate a
  known plan, keep score or record, or carry on a point already answered or a
  joke already landed are `IGNORE`, in direct chats too. The lines are still in
  their records; only the turn is saved. Live (2026-11-13), the brain model
  almost never chose silence once woken, and a prompt alone didn't change that;
  the gate already runs on every line, so this costs no call.
- `IGNORE` is final for that stimulus: it leaves the inbox and never reaches the
  brain, so it is not read and the inbox never shows its words (read receipts,
  `markRead`). Nothing remembers it: the same stimulus arriving again is judged
  again. The one repeat Perception refuses is a task check-in: the record's
  `checkedIn` names the last one taken in, since unpausing re-arms every lease,
  ended ones too. "Maybe later" is `DEFER`. A future cheap pre-filter (e.g.
  large-group chatter that never mentions the character) could skip Jev
  entirely; it is not built.
- `response_latency` is a `score` question whose ordered criteria are objects
  `{ minutes, description }` from the perception rubric (default anchors 0, 1,
  5, 20, 60, 180 simulated minutes). Perception reads the same criteria from the
  batch, interpolates the fractional score in `log(1 + minutes)` space, and
  applies ±20% jitter so characters with the same score do not reply in
  lockstep. It is used only when the choice is `WAKE`.
- `still_following` (`FOLLOWING`, `TUNED_OUT`) is asked only of an idle brain,
  whenever the incoming lines include the character's own conversation in
  person, a pair included; the state then carries `quietIn` (how long quiet
  there, how long in it). `TUNED_OUT` takes them out of it (silently from a
  group, in the open from one other) and discards what was said there as
  ignored, unless the main answer wakes them for lines all from there; see
  [conversations](conversations.md) §4.
- A failed or missing latency answer means zero delay, matching the fail-open
  policy.
- Task deadlines and idle check-ins still bypass Jev when the brain is idle.

**Evidence for timing.** A person deciding how soon to answer weighs who they
are, what they are doing, who is asking, where the conversation stands, and what
it says. The decision state carries each:

| Factor                       | Field                                                                                                           | Source                                  |
| :--------------------------- | :-------------------------------------------------------------------------------------------------------------- | :-------------------------------------- |
| Temperament, recorded mood   | `character.identity`, `soul`, `memory`                                                                          | workspace files                         |
| Activity and absorption      | `currentActivity` (`type`, `description`, `elapsedMinutes`, `remainingMinutes`)                                 | Taskman lease                           |
| Time of day                  | `simulationTime`                                                                                                | Clock                                   |
| Relationship with the sender | `personalWiki` (sender cards first)                                                                             | personal wiki                           |
| Conversation state           | `conversations[]`: `kind`, `title`, `members`, `youLastSpokeMinutesAgo`, `unansweredMessages`, `waitingMinutes` | Messaging canonical store (`chatFacts`) |
| Content and addressing       | `incomingBundle`, `recentChannelContext`                                                                        | stimuli, ledgers                        |
| Mid-speech                   | `currentSpeech` (busy only)                                                                                     | Messaging outbox                        |

Desires and mood are not modelled yet; when they are, they belong in `character`
next to identity, and the rubric already tells Jev to weigh mood.

### 12.2 Waiting items and readiness

Approved-but-not-yet-delivered stimuli stay in `state.pending` with
`action: "QUEUE_NEXT"` and an optional `until`:

| Outcome                | `until`                                   |
| :--------------------- | :---------------------------------------- |
| Busy `QUEUE_NEXT`      | none: ready when the current thought ends |
| Idle `WAKE`, delay > 0 | `{ notBefore, taskId? }`                  |
| `DEFER` with a task    | `{ taskId }`                              |
| `DEFER` without a task | none (behaves like `WAKE`/`QUEUE_NEXT`)   |

An item is **ready** when it has no `until`, its `notBefore` has passed, or its
bound task is over (the lease is gone, replaced, or past `endAt`). The boundary
binds to the task **id**, not `endAt`: `delay_task` keeps the wait ("study ran
over"), `start_task` ends it ("gave up and checked my phone").

When the brain is idle and **any** approved item is ready, Perception reserves
one followup containing **all** approved items: picking up the phone shows
everything. A fresh `WAKE` with no delay, or an idle deadline, does the same.
Readiness is reached through existing events (deadline wake → `receive`, brain
end → `ended`) plus one per-agent timer for the earliest `notBefore`. The timer
re-checks at most every 30 real seconds, so clock speed changes, pauses, and
`clock_advance` need no extra subscription. `pending` is retained, so waits
survive restarts; `recover()` and the next drain re-arm the timer.

### 12.3 Minor characters

A character no player has written to for a while is **minor**: they keep living,
but others interrupt them at most once every so often. It saves tokens where
nobody is looking.

- `Pace` (`perception/pace.ts`), kept with the character's perception state,
  holds `playerAt` (a player last wrote something they heard, in private, in a
  group or in person; Discord guests count as players here) and `turnAt` (their
  last turn). `slowedUntil` gives the sim time of their next turn, or nothing at
  full pace. Asleep, that is never before they wake.
- **Two settings**, live from Settings → Simulation (`simulation/settings.ts`):
  `slowAfterHours` (6 by default, or `"never"`) and `slowTurnMinutes` (90), both
  in world time. A character met for the first time starts at full pace.
- **What waits**: anything else that reaches them is queued as `QUEUE_NEXT`
  until that turn, without asking Jev, and read together then. Unread lines of a
  conversation in person still go stale after `staleChatterMs`, all but its
  newest.
- **What never waits**: the end of their activity, and a check-in without one
  (§8.6). They choose what to do next at once, as anyone does, and what waited
  comes with that turn. When it had to wait too, 64 of v8's 172 characters stood
  idle at one moment, for up to 71 minutes.
- **What gets through** (`PendingItem.prompt`), judged as usual: a player's
  message, one from a character who isn't minor, and the first 10 lines of an
  in-person conversation (`OPENING_LINES`), so people who meet still talk.
- A player's message puts them back at full pace, and what waited joins that
  turn. A character's own lines never do, so two minor characters can't keep
  each other awake.
- A look at a text nobody answered waits for the turn of a slowed friend, whose
  silence means nothing before it, and for their own when they are slowed. It is
  then judged as usual, which is what ends the looking.
- Turned off, everything that waited is judged at once.
- A turn that failed, was cut off or never began doesn't count: they are tried
  again as usual.

### 12.4 Scenarios

| Situation                                       | Outcome                                                                                                  |
| :---------------------------------------------- | :------------------------------------------------------------------------------------------------------- |
| Studying until 15:00, user texts at 14:20       | `DEFER`. At 15:00 the deadline turn carries "Incoming chats" + "Activity check-in" together.             |
| Character extends the study at that check-in    | The deferred chats were already in that turn; replying briefly or holding off is the brain's choice.     |
| `WAKE` after 20 min, but the task ends in 5     | The task boundary makes it ready first; delivered with the check-in.                                     |
| Items waiting, an urgent message arrives        | Fresh `WAKE` with no delay pulls in every waiting item.                                                  |
| Items waiting, a minor message arrives          | It is `DEFER`red or ignored for good; earlier waits are unaffected.                                      |
| Mid-task reaction turn, another message arrives | Busy `DEFER` keeps it for the task boundary instead of forcing another turn right after this one.        |
| Sleeping 23:00–07:00, message at 02:00          | `DEFER`; the character wakes up to their messages.                                                       |
| A group message wakes two characters            | Different latency scores (plus jitter) stagger them; the later one sees the earlier reply in its ledger. |
| Idle supervisor tick while items wait           | Activity still on: skipped. Activity over: an idle check-in, and what waited comes with it.              |
| Clock paused                                    | `notBefore` cannot pass and tasks cannot end; nothing fires.                                             |

### 12.5 Paced speech and steering

`send_message({ sessionKey, text })` keeps the tool call open while Messaging
delivers each bubble as its own canonical message, each one, the first included,
after its simulated typing or speaking time (thinking is not typing; see
[messaging](messaging.md), Paced speech). While the call is open the brain is
busy, so new stimuli go through `attention_allocation`; the wait costs none of
the run's thinking time. Jev's state includes
`currentSpeech: { chat, said, unsaid }` so it can tell that a reply contradicts
what the character is about to say.

OpenClaw's steer queue injects only at the next tool boundary. Mid-speech, that
boundary is the open `send_message`, so the steer rides back on its result:
`SpeechSource.interrupt(agentId, { message, atPause })` aborts the send and
returns whether one was under way; if so the delivery never goes to the host. It
waits in `state.carried` (its keys in custody): read on `model_call_started`
(`thinking`), adopted on a completed `model_call_ended` (`thought`), and put
back for the next turn by `ended` if no call completed. Live, adopting at once
lost lines: 3 of 4 runs that hit their limit ended with a handed-back result no
model call read. Interrupting first and handing the steer to the host after lost
a race live: the aborted tool returned, the next model call started about 0.4 s
before the steer arrived, and the character resent its unsaid bubbles, seeing
the steer only after that send (1-11 minutes). A send that begins while a steer
waits in host custody calls `speaking(agentId)`, which takes the steer back so
it rides on that send.

When a send is under way, incoming lines in that same chat still go through Jev
with `currentSpeech` (`medium: "typing" | "speaking"`,
`state: "composing" | "waiting_for_floor"`, `said`, `unsaid`):

- A text in the chat being typed into (`onScreen`) coalesces over a 2.5 s
  phone-reading window (5 s while the peer's typing indicator is active) instead
  of 10 s, then Jev decides (`IGNORE` / `QUEUE_NEXT` / `DEFER` / `STEER`).
- In a huddle, `QUEUE_NEXT` stays queued until `send_message` finishes (letting
  `Floors` and `queuedReview` handle turn-taking cleanly); only `STEER`
  interrupts `send_message`. `atPause` remains available on
  `SpeechSource.interrupt` for callers that explicitly request yielding after
  the spoken line.

Interrupted bubbles were never committed, so no ledger or human ever saw them.
The tool result lists what was said and unsaid, then the interrupting text.
