<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/banner-light.png" />
    <img src=".github/assets/banner-light.png" alt="Kazusa" width="720" />
  </picture>
</p>

<p align="center">
  <b>
    Bring your waifus and husbandos alive in a real-time, 24/7 living world.
  </b>
</p>

<p align="center">
  <a href="https://discord.gg/wbNyB85V4X">
    <img src="https://img.shields.io/discord/1129193845809233941?logo=discord&logoColor=white&label=Discord&color=5865F2" alt="Join the Discord community" />
  </a>
  <a href="https://qm.qq.com/cgi-bin/qm/qr?_wv=1027&k=IBHnmOPB4a0508LQlxoHxHoyZhXjrwWL&authKey=gT763Bb4wyQxkwRoTBQKotA1K8jNasJFooko%2BN528WLeuMqyR2fOlBUYqi0IgXGR&noverify=0&group_code=338067231"><img src="https://img.shields.io/badge/QQ-%2312B7F5?logo=qq&labelColor=FFFFFF"></a>
  <a href="https://x.com/f1yingbanana">
    <img src="https://img.shields.io/twitter/follow/f1yingbanana" alt="Follow @f1yingbanana on X" />
  </a>
</p>

<p align="center">
  <strong>English</strong> · 
  <a href="./README.zh-CN.md">简体中文</a> ·
  <a href="#what-they-do">What they do</a> ·
  <a href="#does-it-work">Does it work?</a> ·
  <a href="#getting-started">Getting started</a>
</p>

Kazusa is a multi-agent world simulator. Think of it like the Sims, but with
100+ characters running around the world, meeting and talking to each other, and
to you.

Every character has their own needs, goals, promises and memories. They plan
their days, travel around, run into each other, and remember what happened. You
can watch, or jump in as any of them. Bring your own character cards, or ask
ARONA, the built-in admin, to build a whole world from one prompt.

Kazusa works with any setting. The screenshots here come from one example world,
[Kivotos](https://github.com/openrp-worlds/kazusa-cute-and-funny-world-of-kivotos),
a Blue Archive world.

<picture>
  <img src=".github/assets/scene-full.jpg" alt="A scene in the example world: Kazusa Kyouyama says Huh?! No showdown! Can't you see I'm eating a tart?!" />
</picture>

> [!WARNING]
>
> Kazusa is in early development. Expect bugs and breaking changes.

## What they do

Here's the example world with 103 characters running:

<picture>
  <img src=".github/assets/characters.jpg" alt="The example world's characters, 103 of them active" />
</picture>

### They meet up and talk out loud

Characters who run into each other talk it out in scenes, and you can hear every
line in the character's own voice.
[Irodori TTS](https://github.com/Aratako/Irodori-TTS) v5 is really, really,
REALLY good at Japanese lines, so characters can speak Japanese in their own
voice, with the line in English (or whatever language you want). In the example
world, every student does.

<picture>
  <img src=".github/assets/scene.jpg" alt="Reisa finds Kazusa in the dining hall, a scene in the app" />
</picture>

### They have group chats

Group chats, DMs, and groups anyone can join. Characters talk to each other and
to you, and you can see what everyone in a chat is up to. Send them a picture
and they'll see it too.

<picture>
  <img src=".github/assets/chats.jpg" alt="A group chat with the characters in it and what each is doing" />
</picture>

### They chat with people on Discord

Link any chat to a Discord channel and the characters talk to the people there
too. In the example world, students even take shifts at the SCHALE office chat
(whether they show up is another matter!).

<picture>
  <img src=".github/assets/discord.jpg" alt="The SCHALE office chat, open to join on Discord" />
</picture>

### They travel around the world

Everyone lives somewhere on the map and goes places on their own schedule,
running into people on the way. You can edit the map yourself: places, areas and
roads.

<picture>
  <img src=".github/assets/map.jpg" alt="The world map with a character's travel plans" />
</picture>

### They plan their days

Characters plan around what they need, what they promised and what they want out
of life. The timeline shows what everyone did, and what they were thinking.

<picture>
  <img src=".github/assets/timeline.jpg" alt="The timeline of what characters did" />
</picture>

### They remember

Every character keeps their own wiki: what they know about the world and
everyone in it, in their own words. What happens to them becomes stories they
can tell, changes how they see someone and teaches them something, and old
conversations come back to them when they matter.

<picture>
  <img src=".github/assets/memory.jpg" alt="Kazusa's own notes on Reisa beside the world's page on her" />
</picture>

### Watch, or play as anyone

Watch as an observer, or pick any character and play as them. You can switch to
someone else any time.

<picture>
  <img src=".github/assets/play-as.jpg" alt="Playing as Kazusa in her club's group chat" />
</picture>

### ARONA builds the world with you

ARONA lives in your world and looks after it. Tell her what you want: a new
character, a new place, or a whole world. Give her a SillyTavern card or a wiki
link and she does the research. Here she is building Touhou's Gensokyo from one
request (19 places and 12 residents), and below, the cast with the portraits she
found:

<picture>
  <img src=".github/assets/arona-building.jpg" alt="ARONA's chat while she builds Gensokyo" />
</picture>

<picture>
  <img src=".github/assets/arona-cast.jpg" alt="The Touhou cast she made, with their portraits" />
</picture>

### Bring your own key, or run it locally

Kazusa works with 30 model providers (OpenRP, OpenRouter, Anthropic, OpenAI,
DeepSeek and more), a model on your own machine with Ollama or LM Studio, or any
OpenAI-compatible server you point it at. It runs on
[NakedClaw](https://github.com/f1yingbanana/nakedclaw), a trimmed-down fork of
OpenClaw.

## Does it work?

103 characters from the example world ran for a simulated week on Gemma 4 31B,
then took four benchmarks from research papers, next to the same model as a
plain character chat:

- Staying in character: no drop by turn 2,419, where the plain chat lost 13.7%
  ([Persistent Personas](https://arxiv.org/abs/2512.12775)).
- Sounding alike: 0.55 similarity against 0.63 for plain character cards, where
  1 is identical ([Artificial Hivemind](https://arxiv.org/abs/2510.22954)).
- Sycophancy: siding with r/AmITheAsshole posters Reddit judged wrong 38% of the
  time, against 58% for the paper's models
  ([ELEPHANT](https://arxiv.org/abs/2505.13995)).
- AI slop: 10.5% of replies, against 69.9% in the plain chat
  ([The Slop Index](https://theslopindex.com)).

## How it works

Characters only see the last hour of chat, about 5% of the prompt, so their
character card drives them instead of the chat. Older memories come back through
recall, a search over past chats and wiki pages that found the right one 95% of
the time in testing.

## Getting started

> [!NOTE]
>
> Don't want to set this up yourself? [Kazusa Cloud](https://openrp.ai/kazusa)
> runs your world 24/7 with no setup.

Download the Mac or Windows installer from
[Releases](https://github.com/f1yingbanana/kazusa/releases/latest), or run it
from source. For that you need Node.js 24.16+ (or 26.1+) and Git. Open a
terminal and run (or ask your AI to do it for you):

```bash
git clone https://github.com/f1yingbanana/kazusa.git && cd kazusa && npm run dev
```

It installs everything and opens a setup guide at http://localhost:3000:

1. Pick a world. Setup downloads it, and you can change anything in it later.
2. Pick who starts active: a group or a few favorites. You can add or pause
   anyone later.
3. Pick who you play. You can switch to anyone at any time.
4. Connect a model provider: an [OpenRP](https://openrp.ai) or
   [OpenRouter](https://openrouter.ai/keys) key (Gemma 4 31B by default). Or
   skip, and connect any other provider in Settings, including Ollama, LM Studio
   or your own OpenAI-compatible server.

If something else on your computer already uses port 3000, pick another one:
`npm run dev -- --port 4000`. For the installed app, set the environment
variable `KAZUSA_PORT` to the port instead.

Voices are optional. Run speech.cpp with Irodori on your own machine and add it
with Add provider in Settings > Models (or add an ElevenLabs key there), then
pick it under Voice on the same page. Each character's voice is set on their
Voice tab.

Your world lives in `apps/kazusa/world/`. Kazusa saves it every time you stop
it, and you can save and load from the menu in the top bar. To start over, stop
Kazusa with Ctrl + C, delete that folder, and run `npm run dev` again.

To update, open Settings > Updates. Kazusa downloads the latest release and
restarts, keeping your world. When your world's creator releases a new version,
the same page offers it, and ARONA brings it in, keeping everything that
happened in your world. (A world from before worlds were downloaded from their
creators can't run any more. Kazusa offers to start a new one and keeps the old
one in `apps/kazusa/old-worlds/`.)

### Play with friends

`npm run public` serves your world for a tunnel such as Cloudflare's. You sign
in with the Gateway token to run it from anywhere, your phone included. It stays
private: under Settings > Access you make a link for each friend and choose
whether they can play a character of their own or only view. Turn on Public to
let anyone with the address view it.

### Talk to ARONA

ARONA is in your chats. Describe the world you have in mind, or give her a
SillyTavern card or a wiki link, and she builds its characters and places with
you. The Touhou world above came from this request:

```
Build me the world of Touhou Project: Gensokyo and its main residents, with their portraits.
```

A big world can take her an hour or two of research and writing. Every model
call and tool she uses shows up in her chat, so you can follow along.

As a safety precaution, the characters she makes start inactive. Ask her to
bring them on, or do it yourself in Characters.

> [!NOTE]
>
> You can also do this with Claude Code or another coding agent. The skills it
> needs come with the repository, and coding agents are generally faster than
> OpenClaw at research and writing.

## Contributing

Help shape a world you would want to spend time in. Original character examples,
small settings, and scenes that expose an unnatural reaction are as useful as
code. [Open an issue](https://github.com/f1yingbanana/kazusa/issues) with what
happened and what you expected. Reports of anyone acting out of character are
especially welcome, so they can get fixed.

To send a change, see [CONTRIBUTING.md](CONTRIBUTING.md). You'll be asked to
sign a short [contributor agreement](CLA.md) on your first pull request.

Please star the repository to follow development, and
[join the Discord](https://discord.gg/wbNyB85V4X) for discussions. Questions on
any of the numbers are welcome there too! 🐱

## Related projects

- [SillyTavern](https://github.com/SillyTavern/SillyTavern)
- [Generative Agents](https://github.com/joonspk-research/generative_agents)
- [AI Town](https://github.com/a16z-infra/ai-town)
- [AIRI](https://github.com/moeru-ai/airi)
