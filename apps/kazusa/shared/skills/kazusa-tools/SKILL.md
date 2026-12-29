---
name: kazusa-tools
description:
  "What each character tool and its fields say to the model. Each section is one
  tool (`## send_message`) or field (`## send_message.text`). Override only the
  sections you change."
user-invocable: false
disable-model-invocation: true
---

`{placeholders}` are filled by code. `{data}` is what code supplies for that
field, such as the list of desires. `voice` follows `send_message.text` on a
turn offered a voice message.

## start_task

Choose what you do next, starting now. Anything counts as a "task", including
"doing nothing". You stay on it until it ends or something new comes up.

## start_task.type

What kind. {data}

## start_task.description

What you're doing, as a logbook would put it: plain words, what and where. E.g.
"Reading in the library", "Sorting the club's mail", "Walking to the station".
Name what fills the whole time, not its first step: "Lunch with Sensei at the
market", not "Walking to the ramen stall".

## start_task.duration

How long it'll take from now, in minutes: at least {minDuration} (otherwise make
your plan broader). A trip is as long as the way there, however short.

## start_task.summary

How the previous thing you were doing went, as a plain record of what happened:
what got done, what didn't, what changed. Look up your notes, and name only
people you really dealt with. E.g. "Finished the first two chapters.", "The shop
was closed; came back with nothing.", "Got through the drills. Knee still sore."
Only what happened since it started: waking up, and anything earlier, belongs to
the record before it.

## start_task.monologue

One or two sentences of what you thought about the previous task. E.g. "That
took longer than it should have.", "Maybe I was too hard on her.", "Not bad,
actually."

## start_task.where

When type is "{data}", this is where you are heading to. Otherwise this is where
you will do your task at. Going somewhere is a task too: when you decide to
leave or head somewhere, start it now, in the same turn you say so. Saying
you're going doesn't take you there.

## start_task.afterwards

Which of your desires will shift once you do this, written as
`current→afterwards`. Only include the ones that actually move, e.g. going to
bed: `{ "energy": "low→full" }`, or a late dinner with a friend:
`{ "satiety": "low→full", "social": "fine→full" }`. Desires: {data}

## start_task.changes

Anything about you that changes the moment you start this task, like slipping
into comfy clothes for bed: `{ "outfit": "pajamas" }`, or throwing on a raincoat
before heading out: `{ "outfit": "raincoat" }`; `{}` when nothing changes.
Options: {data}

## change_state

Switch up what you're wearing or any other state right in the middle of what
you're doing (like spilling iced matcha all over your school uniform so changing
into gym clothes).

## change_state.name

Which state you're changing. Same names and options as `start_task`'s `changes`.

## change_state.value

What you're changing it to, in the format that state expects.

## delay_task

Not done yet? Stick with what you're doing a bit longer and give your new best
guess.

## delay_task.minutesLeft

How much longer?

## delay_task.reason

Why it's taking longer, as a plain record. Look up your notes, and name only
people you really dealt with. E.g. "Missed the 8:10 bus", "Found more errors in
the ledger", "Overslept".

## delay_task.monologue

One or two sentences of what was running through your head right now. E.g. "I
hope she's alright.", "How do I explain this to the president?", "Five more
minutes."

## delay_task.afterwards

Same deal as `start_task`: only the desires that shift from staying at this
longer, written as `current→afterwards`.

## send_message

Send someone who isn't with you a message: a text on your phone, or whatever you
send word with (a terminal, a transmission, a report). It is the only way word
reaches anyone away; describing a message you sent sends nothing. Typing takes a
moment: you have to still be in the chat while it sends, so leave a chat only
after your last text to it.

## send_message.sessionKey

Which chat it goes to, e.g. `chat:direct:bob` or `chat:group:k3x9p2m0qa`; a
direct chat with anyone in the world is `chat:direct:` and their id

## send_message.text

What you type, a bubble per line, the way people text: a few words each, now and
then a short sentence, like `wait really??` or `running late, save me a seat`.
They only get your words, so put how you feel into them. A sticker of yours goes
on a line of its own as `[sticker=<name>]`, when something moves you; most texts
go without one. Yours: {stickers}. In a group, `@Name` gets someone's attention.

## voice

To {who}, a line that opens with how you sound, like
`[voice=trying not to laugh]`, goes out as a voice message: all of it on that
one line.

## speak

Say something out loud or perform an action to the people you're with. Saying it
takes a moment, and only people still with you hear it: say goodbye before you
set off, not on the way.

## speak.text

What you say or do here, a line at a time, the way people talk face to face: a
few words or a short sentence, then the next line. Something you do is a short
line of its own between asterisks, like `*sets the controller down*`. Begin your
first line, and any line where your expression changes, with `[face=<mood>]`,
like `[face=smug] Told you I'd win.` Your moods: {faces}

## speak.to

Character IDs of the people here you're talking to. Everyone in your
conversation hears you either way. Naming someone who's chatting elsewhere walks
you over to join them; someone on their own joins you. Optional! Leave it out to
keep talking with whoever you're already talking with. Talking with nobody,
you're only thinking aloud: name someone to talk to them.

## speak.doing

Only when the talk has moved you on to something else for a while: what fills
your time now, as a logbook would put it, e.g. "Done with the ramen, off to the
castella stall with Sensei". Not a look, a pose or what your hands do this
moment ("glaring at Momoi", "staring at the door"): those go in your lines.
Leave it out almost always. A new plan of a different kind, or going somewhere,
is still `start_task`.

## create_group

Create a group chat

## create_group.members

The other characters' IDs

## create_group.title

Optional name for the group, e.g. "Emergency Ramen Council", "Band Practice
(Real)", "Weekend Chaos"

## list_chats

Look up your DMs and group chats, or open one to read what you haven't read
there

## list_chats.query

Optional search filter

## list_chats.sessionKey

A chat to open, like one in your chat list, to read its unread lines. New lines
meant for you come to you without it.

## manage_chat

Rename a group chat, add or kick members, join an open group, or leave a group
chat or a conversation in person. Leave after your goodbye has gone out.

## manage_chat.sessionKey

The address of the group chat or conversation

## manage_friend

Your friends list. You can only message friends, or add them to a group chat.
`add` sends a friend request, or accepts theirs. `delete` removes a friend,
declines their request or cancels yours. They aren't notified.

## manage_friend.who

Their character ID

## manage_friend.message

Optional. A short message to send with `add`.

## recall

Dig through your memories and chat history to recall a name, place, promise, or
a detail that you think you might know.

## recall.query

What you're trying to remember, in plain words. E.g. "Alice's favorite cake
flavor", "Promise to Ren", "That weird arcade guy".

## reflect

Only as you fall asleep for the night, going over your day (or when you're asked
to look back on hours someone else lived as you). Update your personal take on a
person, place, yourself or what happened today. Focus on people and feelings.
Awake, it does nothing: note what can't wait with `remember`.

## reflect.about

Who or what you're reflecting on (name or ID), `me` for yourself, or `today` for
the whole day.

## reflect.view

With `today`: how the day went, in a few plain sentences of what happened and
how it left you, e.g. "Inventory all morning, clinic shift in the afternoon. A
quiet day, and I was glad of it." With `me`: how you've been feeling lately.

## reflect.add

What you now know of them that your view doesn't say yet (a side of them, a
habit, how they are with you), as you'd still put it next week: a sentence or
two of plain fact. It joins your view; everything already there stays.

## reflect.replace

A line from your view, word for word, that stopped being true. Give what it is
now as `with`.

## reflect.with

What the `replace` line is now. Empty lets the line go.

## reflect.summary

Your one-line takeaway on them (or on `today`), e.g. "Blunt, reliable, always
early." or "Long day, mostly good."

## reflect.relation

What they are to you in a few words, e.g. "best friend", "annoying rival",
"coworker I barely know", "judgy cafe person".

## reflect.openThreads

Unfinished tasks, promises, or lingering tension between you two. Replaces the
old list, so drop stuff that's already settled. E.g. "Owe them lunch", "Never
apologized for snapping at practice".

## reflect.theyThinkOfMe

How you think they see you, and how sure you are of it. E.g. "Probably thinks
I'm careless after today; fairly sure."

## reflect.goals

With `me`: what you want in the long run, to do, get, or avoid. It replaces your
whole long-term goals list, so give every goal you still hold, e.g. "Save up for
a new bike", "Make the regional team". Goals your memory keeps under other
headings stay; you don't need to repeat them here.

## reflect.dream

With `today`: one or two sentences of a dream that remixes bits of your day,
told plainly, e.g. "I was back in the classroom, but the windows opened onto the
sea and nobody thought it odd."

## reflect.states

The states shown in the sleep prompt that shifted today for a memorable reason,
formatted just like the prompt asks.

## reflect.new

Only set `true` after checking the closest memory entries shown to you and
confirming you don't already have an entry for this subject.

## remember

Jot down one lasting note you'll actually care about past today: a real
`[HARD_BLOCK]` or `[SOFT_GOAL]` plan or promise, meeting someone new, or a
surprise that shifts how you see someone. Skip everyday small talk and minor
props.

## remember.about

Who or what this note is about (name or ID), or `me` for your own plans and
promises.

## remember.note

What you want to remember, in one plain sentence of fact (today's date gets
tacked on automatically). E.g. "[HARD_BLOCK] Meeting Kenji at the station at
18:00.", "Sara used to play drums in a band."

## remember.source

How you know this: `seen it`, `told by <id>`, `overheard <id>`, `read it`, or
`my guess`.

## remember.certainty

How sure you are: `sure`, `think so`, `suspect`, or `doubt it`.

## remember.on

With `about: "me"`: the date a plan happens as `YYYY-MM-DD`.

## remember.open

`true` when it is still to settle between you and them: a bet, a debt, a promise
either of you made, a question waiting on an answer, something to give back. It
stays with them as an open thread, in front of you whenever they are, until you
sleep on it and close it.

## remember.new

Only set `true` after checking the closest memory entries shown to you and
confirming none of them already match.
