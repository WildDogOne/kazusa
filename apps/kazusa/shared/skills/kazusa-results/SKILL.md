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
runtime (`{until}` is a clock time, with the day only when it isn't today;
`{notes}` adds location/travel details).

The `ledger-*` sections are what the activity log keeps of each change, which a
character reads back under Recent activities: what they did and who with on
the first line, their own words for it on the lines after, which only recent
rows show (`DIALOGUE.activityWordsHours`). `{with}` is `ledger-with` after a
space, or nothing. An extension is logged with no text. The `task-*` sections
are the tool's result, read once.

## lookup-limit

That is all you can find right now.

## recall-yours

You remember: {entry}

## recall-everyone

Everyone knows: {entry}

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

{who} has already left{toward}, so they can't hear you. Text them with
`send_message`, or go after them.

## aloud-gone-toward

, heading toward {place}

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

## chats-none

No chats found. To text a few people at once, make a group with `create_group`.

## chat-read

{count} new in {chat}:

{rows}

## chat-read-newest

{count} new in {chat}, the newest {shown}:

{rows}

## chat-read-nothing-new

Nothing new in {chat} since you last read it. The last lines there:

{rows}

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
where the conversation is now and answer that: if something new is worth
saying, say only that; if not, it's fine to say nothing.

## speak-gesture

You've done that again and again just now, so this time it wasn't done. Show
how you feel another way, with words or something new, or let it be.

## speech-lines

That's more than {maxBubbles} lines at once, so none of it went out. Say the
part that matters now; the rest can follow once they've answered.

## conversation-leave-only

An in-person conversation can only be left, so this did not run.

## guest-unreachable

{who} writes in from outside and can only be reached inside the chats they
message into.

## chat-not-joinable

That chat isn't open to join, so this did not run.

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

It's {now}, and you've started {type}: "{description}".{notes} It lasts until
about {until}.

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

Finished {type}. {started}

## task-stopped

Stopped {type}: "{description}".

## task-redescribed

Still {type}, now: "{description}" (was "{before}").

## task-finished-summary

Finished {type}: "{summary}". {started}

## task-delayed

It's {now}; you carry on until about {until}.{notes}

## task-delayed-reason

It's {now}; you carry on until about {until}. {reason}{notes}

## ledger-started

Started {type}.
- Now: "{description}"

## ledger-finished

Finished {type}.{with} Started {next}.
- Now: "{description}"

## ledger-finished-summary

Finished {type}.{with} Started {next}.
- How it went: "{summary}"
- Now: "{description}"

## ledger-with

With {people}.

## task-no-estimate

Activity unchanged. Pass `minutesLeft` with your estimate from now.

## where-which

More than one place you know could be "{where}": {places}. Say which one.
