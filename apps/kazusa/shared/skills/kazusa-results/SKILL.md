---
name: kazusa-results
description:
  "What a character is told when a tool call is refused, and what an activity
  change says (its record and its result). Each section is one result. Override
  only the sections you change."
user-invocable: false
disable-model-invocation: true
---

Plain factual notices filled by code. `{placeholders}` are interpolated at
runtime (`{until}` is a clock time, with the day only when it isn't today).

The `ledger-*` sections are what the activity log keeps of each change, which a
character reads back under Recent activities: what they did and who with on the
first line, their own words for it on the lines after, which only recent rows
show (`DIALOGUE.activityWordsHours`). The first line is `ledger-finished`,
`ledger-with` and `ledger-started`, as far as each applies; `ledger-went` and
`ledger-now` are the lines after. An extension is logged with no text. The
`task-*` sections are the tool's result, read once: what they finished, what
they started, location and travel details, then `task-until`. The `chat-read`
sections head the chat's lines, and `recall-yours` and `recall-everyone` one
entry each.

## lookup-limit

That is all you can find right now.

## recall-yours

You remember:

## recall-everyone

Everyone knows:

## recall-chats

What was said, from your chats:

## recall-nothing

Nothing comes to mind.

## second-activity

This did not run: you've already chosen what you're doing, and at {now} it has
only just begun. When it ends, or something new comes up, you'll choose again.

## out-of-time

This call did not run: you're nearly out of time to act now. You can still
speak, and choose what you do next if you haven't yet.

## context-full

This call did not run: this run has almost no room left. Save where the job
stands in its project file, call `continue_work` with the next step, then end
your turn. A fresh run takes it from there.

## hard-limit

This reaction turn is over, so this call did not run.

## aloud-on-the-way

You've set off, so nobody is close enough to hear you until you get there.

## aloud-alone-texted

Nobody is here with you, so nobody would hear that. What you're answering came
by text: reply in `{chat}` with `send_message`, or say it once you're with them.

## aloud-not-here

{who} isn't here with you, so they can't hear you. Text them with
`send_message`, or go where they are.

## aloud-gone

{who} has already left, so they can't hear you. Text them with `send_message`,
or go after them.

## aloud-gone-toward

{who} has already left, heading toward {place}, so they can't hear you. Text
them with `send_message`, or go after them.

## aloud-not-there

You aren't there, so nobody in it can hear you.

## aloud-unheard

{who} didn't hear you: they're in another conversation over there.

## aloud-self

You named yourself, so this did not run. Name the people you are talking to, or
leave `to` out.

## conversation-over

That conversation is over. `speak` to start a new one here.

## talk-ended

The conversation ended while you were speaking: the lines after the last one
said weren't heard. `speak` to start a new one here if they still fit.

## text-only

That's a conversation in person, so this did not run. Say it with `speak`.

## console-elsewhere

As the system admin you talk only with the operator, in your chat with them, so
this did not run.

## persons-chat

That chat isn't one you write in, so nothing was sent. Answer people where they
wrote to you.

## left-chat

Not sent yet: you already read the latest messages in that chat and chose not to
reply. If you have news, an answer or a question for them, send this again and
it will go through. If it's only chatter, leave it.

## chats-none

No chats found. To text a few people at once, make a group with `create_group`.

## chat-read

{count} new in {chat}:

## chat-read-newest

{count} new in {chat}, the newest {shown}:

## chat-read-nothing-new

Nothing new in {chat} since you last read it. The last lines there:

## chat-read-row

{who}, {time}: {text}

## chat-read-you

You

## chat-read-empty

Nothing has been said in {chat} yet.

## chat-read-aloud

{chat} is a conversation in person: what was said there is not kept to read.

## chat-read-none

You are not in that chat. `list_chats` without an address lists the ones you are
in.

## speak-empty

There was nothing to say in that, so nothing was said.

## speak-sticker

Stickers are for texting, so nothing was said.

## speak-repeat

You said exactly that a moment ago, so it wasn't said again. If there's
something new to add, say that; if not, it's fine to say nothing.

## speak-nudge

Nothing new was said since your last line here; they haven't answered yet, so
this wasn't said. This turn is for choosing what's next: `start_task`, or keep
going with `delay_task`.

## speak-replay

Most of that you already said a moment ago, so none of it was said. Look at
where the conversation is now and answer that: if something new is worth saying,
say only that; if not, it's fine to say nothing.

## speak-gesture

You've done that again and again just now, so this time it wasn't done. Show how
you feel another way, with words or something new, or let it be.

## speech-lines

That's more than {maxBubbles} lines at once, so none of it went out. Say the
part that matters now; the rest can follow once they've answered.

## conversation-leave-only

An in-person conversation can only be left, so this did not run.

## guest-unreachable

{who} writes in from outside and can only be reached inside the chats they
message into.

## friend-needed

You and {who} aren't friends, so this did not go through. Send a friend request
with `manage_friend` (`{id}`).

## friend-waiting

{who} hasn't accepted your friend request yet, so this did not go through.

## friend-unanswered

You haven't accepted {who}'s friend request, so this did not go through. Accept
it with `manage_friend` (action `add`, `{id}`) to send them a message.

## friend-gone

You're not on {who}'s friends list any more, so this did not go through.

## friend-asked

Your friend request to {who} is sent.

## friend-accepted

You and {who} are now friends. Message them at `chat:direct:{id}`.

## friend-already-friends

You and {who} are already friends.

## friend-already-asked

{who} still hasn't answered your last request.

## friend-deleted

You deleted {who} from your friends list.

## friend-declined

You declined {who}'s friend request.

## friend-withdrawn

You cancelled your friend request to {who}.

## friend-not-friends

{who} isn't on your friends list.

## chat-not-joinable

That chat isn't open to join, so this did not run.

## chat-leave

Leave this group? You can't come back unless someone adds you. Call again to
confirm.

## chat-leave-open

Leave this group? Call again to confirm.

## chat-join-first

You aren't in that group, so this did not run. It's open to anyone: join it with
`manage_chat` (action `join`) first.

## chat-unavailable

That chat is gone or you aren't in it, so this did not run. `list_chats` shows
the chats you are in.

## outside-repository

{path} is outside the Kazusa repository, so this did not run.

## secret-file

{path} holds protected data, so this did not run.

## task-started

It's {now}, and you've started {type}: "{description}".

## task-until

It lasts until about {until}.

## state-changed

Your {name} is now {value}.

## state-unchanged

Your {name} is already {value}.

## state-not-yours

{name} cannot be changed directly by you.

## night-dreamt

You dreamt: {dream}

## night-slept

You slept on it.

## looked-back

You looked back on the last hours.

## reflect-awake

You only go over things like this as you fall asleep for the night, so this did
not run. If something can't wait, note it with `remember`.

## reflect-unread

Nothing updated yet. Here is how you currently see {name}:

{view}

To rewrite a line, give it word for word as `replace`.

## reflect-replace-missing

That line isn't in how you see {name}: "{line}". Copy a line word for word as it
stands in your view, or `add` instead.

## reflect-replace-with

That line of how you see {name} is kept: give what it is now as `with`, or an
empty `with` to let it go.

## reflect-replace-thread

That's one of your open threads with {name}, not your view. Give `openThreads`
as they stand now to settle it.

## reflect-replace-note

That's a note from an earlier day: it stays as the record of that day. To say
what's true now, `replace` the line of your view it bears on, or `add` it.

## reflect-view-kept

Your view of {name} stays as it was. To change it, `add` what today showed you,
or `replace` a line that stopped being true.

## reflect-kept

Kept, about {name}.

## reflect-self

Kept.

## reflect-states

Now {states}.

## reflect-states-left

Left as they were: {states}.

## reflect-no-day

Reflecting on `today` needs a `view` of how the day felt in a few natural
sentences.

## reflect-day

The day is kept. You're asleep. End this turn now with `NO_REPLY`.

## page-unknown

Nothing kept under {name} yet. Closest matches:

{pages}

If it's one of those, call again with the id in backticks. Otherwise call again
with `new`: true.

## task-finished

Finished {type}.

## task-stopped

Stopped {type}: "{description}".

## task-redescribed

Still {type}, now: "{description}" (was "{before}").

## task-finished-summary

Finished {type}: "{summary}".

## task-delayed

It's {now}; you carry on until about {until}.

## task-delayed-reason

It's {now}; you carry on until about {until}. {reason}

## ledger-started

Started {type}.

## ledger-finished

Finished {type}.

## ledger-went

- How it went: "{summary}"

## ledger-now

- Now: "{description}"

## ledger-with

With {people}.

## task-no-estimate

Activity unchanged. Pass `minutesLeft` with your estimate from now.

## where-which

More than one place you know could be "{where}": {places}. Say which one.
