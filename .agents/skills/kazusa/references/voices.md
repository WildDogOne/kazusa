# Voices

Characters' lines heard aloud in scenes (every agent, the system agent too),
through OpenClaw's speech providers: a hosted one, or speech.cpp, which someone
runs and connects under Providers like Ollama. Kazusa never starts a server.

Settings has the pieces where each belongs: Providers connects speech.cpp (its
address and an optional key) and hosted keys (ElevenLabs among them); Models
picks the voice model and the translation model, each with a None; the Voice tab
shows the model in force and why it can't be heard (speech.cpp not running, with
the command to start it), and the spoken language and translation.

## Who hears what

- **When voices are made** (Settings → Voice, "Make voices", `voiceWhen`), each
  widening the one before: `asked` (only when someone presses play), `players`
  (default: as players watch a scene), `anyone` (visitors hear too, and may
  press play) and `always` (every character's line said face to face is made as
  it is said, watched or not, one at a time: `followLines` on messaging's
  events). `voice/speak` and `voice/cast` are `observe` routes that check it:
  `voice/cast` gives a viewer who may not hear no one, and says whether new
  lines are heard unasked (`auto`). A voice is made once and kept. There is no
  mute: voices are turned off by picking None.
- Every open scene (`SceneView`) says each new speech line as it goes on screen
  (`useSceneVoice`): not lines read from history, not the player's own, not
  actions. A line being said and its commit are one line. One voice is heard at
  a time app-wide; at most one line waits behind it.
- Any line said face to face can be heard again: "Read aloud" among a huddle
  line's actions in the transcript (after Copy, before Screenshot), and a
  speaker button on the scene's dialogue panel, both for speakers in
  `voice/cast` (who has a voice on the model in force; `play`). It plays the
  kept clip, or one is made then: a line's clip is keyed by its words and face,
  so the scene, the transcript and what was heard live share it. Scenes ask only
  for speakers in the cast.
- The plugin speaks a line when a voice model is on and the speaker has a voice
  on it; otherwise `204`. No line is filtered by language: what a model speaks
  is shown on the Voice tabs (`languages`, where its provider says).
- **Translation:** with a language picked (`voiceLanguage`; Settings → Voice
  "Translate lines into", whose first choice is "Not translated"), a line is
  translated into it before it is spoken, once per clip:
  `api.runtime.llm.complete` with the `translation` model, else the world's chat
  model, and the `voice-translation` skill's `prompt` (in
  `apps/kazusa/shared/skills`). Naming the model needs
  `plugins.entries.kazusa.llm.allowModelOverride`, which `base.json` sets and
  `allowKazusaModelCalls` (start-up) adds to older worlds. What is read stays as
  written. speech.cpp is sent `language` only when its model lists it.

## Models

- **Hosted:** OpenClaw's speech providers among Kazusa's `PROVIDERS` (`HOSTED`:
  openai, google, xai, openrouter, elevenlabs, …). Their models and voices are
  what each provider declares (`getSpeechProvider`,
  `api.runtime.tts.listVoices`); the key is the provider's Kazusa auth profile.
  ElevenLabs is a speech-only provider (`speech: true`): its key is saved
  unchecked, since no chat catalog lists it. Each call sets both `voice`/`model`
  and `voiceId`/`modelId`, as providers read one or the other.
- **ElevenLabs** (`elevenlabs.ts`), one of two providers Kazusa asks itself, since
  speech providers share no API for this: its models come live from `/v1/models`
  (OpenClaw's plugin lists a fixed few, without `eleven_v4`), and its voices are
  any of its Voice Library's. Kazusa builds no voice browser: the Voice tab
  links to the library (`library`), where people search and preview for free
  with a free account, and takes a pasted voice id or link (resolved through the
  account's voices, else `/v1/shared-voices?search=<id>`, since an unused
  library voice isn't found by id). Speaking with a library voice adds it to the
  account and uses no custom-voice slot. The system agent searches one page of
  the library at a time (`character_voice` `search`: `search`, `language`, most
  used first). Premade and library voices only: no cloning on hosted models.
  OpenRP forwards the same library search (openrp-ai/openrp#734).
- **OpenRP** (`openrp.ts`): its OpenClaw plugin (`@openrp-ai/openclaw-provider`)
  registers speech provider `openrp`, OpenAI's `/audio/speech` at
  `openrp.ai/api/v1`, with the models OpenRP lists now and each model's own
  voices (`/audio/voices?model=`). Kazusa reads the same listing for their names
  (models whose `output_modalities` has `audio`). Its models are other makers'
  (`elevenlabs/eleven_v4`, `fish-audio/drama-3`), whose voice ids don't cross
  over, so a character's pick is kept per maker (`keptAs`: `openrp/elevenlabs`),
  not per provider. Each maker's library is linked (`libraryOf`); a pasted id or
  link (ElevenLabs' 20-character ids, Fish Audio's 32-hex ids or
  `fish.audio/m/<id>` links) is named through OpenRP's `/audio/voices/<id>`
  where it knows it (ElevenLabs'), else taken as is; the provider refuses a
  wrong one when it speaks.
  Library search is ElevenLabs' own models only. A model clones when the
  listing says it takes audio in (`input_modalities` has `audio`, from
  LiteLLM's `supports_audio_input`, as Drama 3): its `clone` is set, and the
  character's recording goes with every new line as `inputReferences`, which
  the plugin sends as `input_references`, in place of a voice.
- **speech.cpp** (`speech-cpp.ts`, provider `speechcpp`): connected under
  Providers with an address (default `127.0.0.1:8080`, kept in the selection's
  `addresses`) and an optional key (sent as a bearer token). One `speech serve`
  holds one synthesis model but offers every synthesis model of its catalog it
  has fetched (`GET /speech/models`), each a choice
  (`speechcpp/<catalog name>`). Picking one has the server load it
  (`POST /speech/load`, at pick time, not on the first line), so there is no
  need for one server per model. Kazusa never offers or starts a download:
  fetching a model is its owner's job (`speech pull <name>`). A server that
  keeps its catalog to itself offers only what it holds (`/v1/models`). The held
  model says its languages, voices, `voice_recordings` and the options it takes
  (`seed`, `instructions`, `language`, `voice_caption`, … sent only when
  listed); recordings go to `POST /speech/voices` and are forgotten on restart
  or when another model loads, so a failed line looks again, gives the recording
  again and retries once. No other self-hosted server is offered.
- **Synthesis:** every call hands `synthesizeSpeech`
  (`openclaw/plugin-sdk/ tts-runtime`) a config with `tts.providers.<id>` laid
  over the world's, so nothing is written to `openclaw.json`. speech.cpp is
  OpenClaw's OpenAI provider at `<address>/v1` (custom URLs skip OpenAI's model
  and voice checks; the SSRF guard allows the configured host), with
  `responseFormat: wav` and a fixed seed where its model takes one.
- **Moods:** a cue that opens the line, `[style, mood]` (`speakingCue`:
  `[cheerful, shy] べ、別に…`), added after any translation. The style goes only
  with a provider's voice, which it steers. A recording or a designed voice
  already sounds like them and opens with the mood alone: words about the voice
  (`low`) fight the recording, and can turn a short line into someone else's.
  Expressive models read a short English cue in square brackets and don't say
  it (ElevenLabs v3 and v4, Irodori v5, Fish); Gemini's cues are in angle
  brackets, the one exception (`gemini` in the model ref). ElevenLabs
  multilingual v2 and older say it aloud, and OpenAI's speech models take only
  `instructions` and shut down 6 January 2027: both are let go. The mood is the
  face's portrait's (`swimsuit-shy` is `shy`), looked up by the face's name,
  never read from it; an unknown face gives no mood. Nothing is sent as
  `instructions`.

## Profiles

A voice is any of three things, and each model says which it takes, as a chat
model says whether it sees pictures (`presets`, `clone`, `describe` on
`VoiceModelOption`, from what its provider or server reports; no list of ours):

- **A provider's voice**, by id: `voice.json` keeps `voices` by provider, since
  a provider's ids hold on all its models (an ElevenLabs id on v3 and v4) and
  mean nothing to another provider.
- **A recording**, `reference.wav`: uploaded to any model that clones on first
  use as `kazusa-<id>-<version>`. Cloning turns a few seconds of audio into a
  speaker embedding (numbers for timbre and manner), never text.
- **Words**: a model that designs voices (Irodori's `voice_caption`) speaks a
  sample in a new voice, which becomes their recording, so it then works on any
  model that clones. A new recording replaces it.

On a model they are heard in their pick for its provider, else their recording
where it clones, else not at all. Switching models within a provider keeps every
pick; Settings warns on a switch how many characters with a voice would be
silent (`voiced` per model, `withVoice`).

Routes (`access.ts`): `models/voice` (with `picked` and `problem` while the pick
can't speak), `models/voice/select` (`MODEL_OFF` for none), `voice/settings` and
`voice/settings/save` (language, translation model), `voice?id=`, `voice/pick`,
`voice/record?id=` (WAVE), `voice/describe`, `voice/style`, `voice/delete`
(`manage`: their voice on the model in force only, the one picked there, else on
a model that clones their recording); `voice/speak` (`play`, audio or 204; a
`face` is said with its portrait's mood, a `mood` alone, as the Voice tab's test
does, with that). Clips are kept in `.state/kazusa/voice-clips/` by model,
voice, text, style and the language it was translated into. The system agent's
`character_voice` tool does `show`, `search`, `pick`, `describe`, `style` and
`remove`; the how-to is in `world-building`.

The character Voice tab, top to bottom: their voice (hear it; a menu removes it,
after asking), one field that finds one of the model's voices or takes a pasted
library id or link, recording and words where the model takes them, then
speaking style (its note says whether the voice in use takes it: a recording or
a designed voice doesn't) and a test line with moods (their faces' moods, else a
few defaults).

## Provider addresses

Providers with a default `address` in `PROVIDERS` (Ollama, LM Studio, LiteLLM,
speech.cpp) take another in the Providers form, with the key; empty goes back to
the default. OpenClaw's own keep it in `openclaw.json`
(`models.providers.<id>.baseUrl`, a `models` change OpenClaw 10.5 takes hot,
without reloading plugins); speech.cpp's is in Kazusa's selection. A save is
checked like a key (OpenClaw's catalog, or `speechCppProblem`) and the old
address and key go back when it fails.
