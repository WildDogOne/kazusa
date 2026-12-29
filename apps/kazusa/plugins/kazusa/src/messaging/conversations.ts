import { createHash, randomInt } from "node:crypto";
import { z } from "zod";
import { isOutsider } from "../identity.ts";
import { PICTURE_NAME } from "../pictures.ts";

export const AGENT_ID = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/)
  .max(128);

export const PARTICIPANT_ID = z
  .string()
  .regex(/^(?:user:|guest:)?[a-z0-9][a-z0-9_-]*$/, {
    // A model reads this back: say what an ID looks like, not the pattern.
    message:
      "Not someone's ID. Use the ID in backticks next to their name, like `aru-rikuhachima`.",
  })
  .max(128);

export const CHAT_SESSION = z
  .string()
  .max(512)
  .regex(
    /^(?:agent:(?:user:)?[a-z0-9][a-z0-9_-]*:)?chat:(?:direct|group|huddle):(?:user:)?[a-z0-9][a-z0-9_-]*$/,
    {
      message:
        "Not a chat's address. Use one as shown, like `chat:group:abc123` or `chat:direct:aru-rikuhachima`.",
    },
  );
export const TYPING = z.strictObject({
  sessionKey: CHAT_SESSION,
  isTyping: z.boolean(),
});
const MEMBERS = z
  .array(PARTICIPANT_ID)
  .min(1)
  .max(99)
  .refine(
    (members) => new Set(members).size === members.length,
    "Members must be distinct.",
  );
const TITLE = z.string().trim().min(1).max(160);

const CHAT_TARGET = z.strictObject({
  aloud: z.boolean().optional(),
  sessionKey: CHAT_SESSION.optional(),
  members: MEMBERS.optional(),
  title: TITLE.nullable().optional(),
});
const HAS_TARGET = [
  // Said aloud with no one named: in the conversation they're in here, or to
  // themselves.
  (params: z.infer<typeof CHAT_TARGET>) =>
    Boolean(params.sessionKey) ||
    Boolean(params.members) ||
    params.aloud === true,
  { message: "Supply either a sessionKey or members for a chat." },
] as const;
const TEXT = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((text) => text.trim().length > 0);

/** What a message is: words, or something done where others can see it. */
export const MESSAGE_TYPE = z.enum(["speech", "action"]);
/**
 * ...or, sent by a character, a sticker from its own set or a voice message;
 * or, sent by a person, a picture, which everyone reads as its description.
 */
const DELIVERED_TYPE = z.enum([
  "speech",
  "action",
  "sticker",
  "picture",
  "voice",
]);
export type MessageType = z.infer<typeof DELIVERED_TYPE>;

/** A sent sticker: its name in the sender's set and that file's version. */
export const STICKER_REF = z.strictObject({
  name: PICTURE_NAME,
  v: z
    .string()
    .regex(/^[a-z0-9]+$/)
    .max(16),
});
export type StickerRef = z.infer<typeof STICKER_REF>;

/** A sent picture: the hash of its bytes, which names its file, and its type. */
export const PICTURE_REF = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  ext: z.enum(["webp", "png", "jpg", "gif", "avif"]),
});
export type PictureRef = z.infer<typeof PICTURE_REF>;

/**
 * The face a line was said with, face to face only (§6.3): the picture's name
 * in the speaker's portrait set, and what everyone reads of it (`faceTag`), set
 * only when it changed from that speaker's previous face.
 */
export const FACE_REF = z.strictObject({
  name: PICTURE_NAME,
  seen: z.string().trim().min(1).max(4_000).optional(),
});
export type FaceRef = z.infer<typeof FACE_REF>;

/** The longest `sound` kept: what a line's voice takes as its mood. */
const MAX_SOUND = 40;
/**
 * A voice message: what is said into the phone is its text, and how it sounds,
 * in the sender's words (`trying not to laugh`). Nothing is heard yet: its
 * audio is made when someone plays it.
 */
export const VOICE_REF = z.strictObject({
  sound: z.string().trim().min(1).max(MAX_SOUND).optional(),
});
export type VoiceRef = z.infer<typeof VOICE_REF>;

/** The longest one bubble may be, in characters. */
const MAX_LINE = 4_000;

const TEXT_BUBBLE = z.strictObject({
  text: TEXT(MAX_LINE),
  type: MESSAGE_TYPE.optional(),
});
/** A bubble as the speaker sends it, its face (if any) already resolved. */
const SAID_BUBBLE = TEXT_BUBBLE.extend({ face: FACE_REF.optional() });
/** A sticker as delivered: what everyone reads, frozen when it is sent. */
const STICKER_BUBBLE = z.strictObject({
  text: TEXT(MAX_LINE),
  type: z.literal("sticker"),
  sticker: STICKER_REF,
});
const VOICE_BUBBLE = z.strictObject({
  text: TEXT(MAX_LINE),
  type: z.literal("voice"),
  voice: VOICE_REF,
});
/**
 * One bubble as a plain string (speech), with its type, a sticker resolved from
 * the sender's set, or a voice message.
 */
export type Bubble =
  | string
  | z.infer<typeof TEXT_BUBBLE>
  | z.infer<typeof SAID_BUBBLE>
  | z.infer<typeof STICKER_BUBBLE>
  | z.infer<typeof VOICE_BUBBLE>;

/** Absolute ceiling; the tool offers `messaging.maxBubbles`. */
const MAX_BUBBLES = 32;

/**
 * An ID or chat address as the prompt shows it: in backticks, or in the quotes
 * a model puts round a value. The marks are not part of it.
 */
const shown = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) =>
      typeof value === "string"
        ? value.trim().replace(/^[`"']+|[`"']+$/g, "")
        : value,
    schema,
  );

/**
 * What a character says or texts in one call: one string, a bubble per line
 * (the tool caps how many: `maxBubbles`). A list of lines was the one shape
 * Gemma 4 kept getting wrong (v6 run, 2026-12-05): nested lists, lines quoted
 * with backticks that its parser split at the commas, the whole list written
 * into one string, an address swallowed after it. Each was repaired in turn and
 * the next appeared.
 */
const SAID = z
  .string()
  // Room for every bubble a send can hold, at their longest.
  .max(MAX_BUBBLES * MAX_LINE)
  .refine((text) => lines(text).length > 0, "Nothing was written.")
  .refine(
    (text) => lines(text).every((line) => line.length <= MAX_LINE),
    `A line is at most ${MAX_LINE.toLocaleString("en")} characters.`,
  );

/**
 * OpenClaw's word for ending a turn without a reply, quoted or not. Models are
 * told to end a turn with it and write it into what they say as well: live,
 * Midori's speak ended "…Get some sleep, Aris.\n\nNO_REPLY" and the word went
 * out as a bubble of its own (2026-12-22, Gemma 4).
 */
const SILENT = /[`"'*]*\bNO_REPLY\b[`"'*.]*/g;
const HAS_SILENT = /\bNO_REPLY\b/;

/**
 * A `|` standing alone between words, or at a line's start or end: a line
 * break. Gemma 4 with thinking on wrote its bubbles as "_chuckles_ | Heh,
 * careful, Arona-chan. |" (2026-12-23, up to 40% of an hour's lines), and each
 * one read in the chat taught the next. A `|` inside a word (`a|b`) is kept.
 */
const PIPE_BREAK = /(?:^|\s)\|(?=\s|$)/;

/**
 * An HTML line break, read as one: Gemma 4 with thinking on wrote "_gives a
 * lazy wave_ <br> Checking the perimeter…" (26 lines in a day, 2026-12-25).
 */
const HTML_BREAK = /\s*<br\s*\/?>\s*/giu;

/**
 * Gemma 4's own control tokens (`<|"|>`, `<|turn>`), leaked into what was said
 * (live: Momoi's line ended `✧<|"|>`). Never anything a character writes.
 */
const CONTROL_TOKEN = /<\|[^|<>\s]{0,24}\|?>|<\|[^\s<>]{0,24}>/gu;

/**
 * A line split at its stand-alone pipes, each part trimmed; unchanged without
 * one.
 */
function unpiped(line: string): string[] {
  if (!PIPE_BREAK.test(line)) return [line];
  return line
    .split(new RegExp(PIPE_BREAK.source, "g"))
    .map((part) => part.trim());
}

/**
 * The bubbles a said or texted string means: its lines with words in them, a
 * stand-alone `|` or a `<br>` read as a line break, without the word that ends
 * a turn or the model's control tokens.
 */
export function lines(text: string): string[] {
  return text
    .replace(CONTROL_TOKEN, "")
    .replace(HTML_BREAK, "\n")
    .split(/\r?\n/)
    .flatMap(unpiped)
    .map((line) =>
      HAS_SILENT.test(line) ? line.replace(SILENT, "").trimEnd() : line,
    )
    .filter((line) => line.trim().length > 0);
}

/**
 * The `send_message` tool's arguments: where it goes and what is typed, a
 * bubble per line. There is nothing else to fill in: a sticker is written into
 * the text the way every character reads it (`written`, `readAs`), and the
 * field's wording lists which stickers this character has. A field beside the
 * text was filled as well as the text (2026-11-13). It only ever writes into a
 * chat: one is started by `create_group`, so the address is always required (an
 * optional one was left out on 41% of follow-up sends, 2026-11-05). What is
 * said in person is `speak`'s.
 */
export const sendMessageSchema = z.strictObject({
  sessionKey: shown(CHAT_SESSION),
  text: SAID,
});

/**
 * The `speak` tool's arguments: lines said aloud where the speaker is, an
 * action or a face written into a line as `send_message`'s sticker is, and who
 * they turn to. Nobody named: the conversation they are in, or none. One person
 * talks in one conversation at a time, so there is no address: texting and
 * talking shared `send_message` and its addresses, and characters wrote
 * in-person scenes into their group texts (2026-12-02, 7-11% of chat lines).
 */
export const speakSchema = z.strictObject({
  text: SAID,
  // An empty list is no `to`: models send `[]` for "nobody in particular".
  to: z
    .array(shown(PARTICIPANT_ID))
    .max(99)
    .refine(
      (members) => new Set(members).size === members.length,
      "Members must be distinct.",
    )
    .optional(),
  // What they are doing now, when the talk moved them on (`redescribe`).
  doing: z.string().trim().min(1).max(200).optional(),
});
/** A paced multi-bubble send; the host adapter supplies its identity. */
export const SPEECH_REQUEST = CHAT_TARGET.extend({
  messages: z
    .array(z.union([TEXT(MAX_LINE), SAID_BUBBLE, STICKER_BUBBLE, VOICE_BUBBLE]))
    .min(1)
    .max(MAX_BUBBLES),
  requestId: z.string().trim().min(1).max(128),
}).refine(...HAS_TARGET);

/** A bubble's words and type, its sticker or voice if it has one, its face. */
export function bubbleOf(bubble: Bubble): {
  readonly text: string;
  readonly type: MessageType;
  readonly sticker?: StickerRef;
  readonly voice?: VoiceRef;
  readonly face?: FaceRef;
} {
  if (typeof bubble === "string") return { text: bubble, type: "speech" };
  if (bubble.type === "sticker" || bubble.type === "voice") return bubble;
  return {
    text: bubble.text,
    type: bubble.type ?? "speech",
    ...("face" in bubble && bubble.face ? { face: bubble.face } : {}),
  };
}

/**
 * A bubble that opens and closes with one asterisk: `*sets the bag down*`.
 * Asterisks inside are part of what is done; `**bold**` is not an action.
 */
const ACTION = /^\*(?![\s*])(.+)(?<![\s*])\*$/s;
/** Words between asterisks in a line. */
const ASTERISKED = /\*{1,2}(?![\s*])([^*\n]+?)(?<![\s*])\*{1,2}/g;
/** Whole words: `hum` is not in `human`. */
const SOUND_MADE =
  /\b(?:(?:sigh|gasp|pant|laugh|yawn|sniff|cough|groan|hum)(?:s|ed|ing)?|humm(?:ed|ing)|laughter|giggly|breathy|(?:giggl|chuckl|sniffl|breath)(?:es?|ed|ing)|breaths?|breathless(?:ly)?|footsteps?)\b|^(?:ため息|溜息|笑い?|泣く?|咳|あくび|深呼吸|足音|叹气|嘆氣|한숨|웃음|하품|기침)$/i;
/*
 * An emoji as drawn, joined ones whole. Signs that are text unless asked for,
 * like ♪ and ♡, are left.
 */
const PICTURE = String.raw`\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*`;
const EMOJI = String.raw`(?:(?=\p{Emoji_Presentation}|\p{Extended_Pictographic}[\uFE0F\u200D\p{Emoji_Modifier}])${PICTURE}(?:\u200D${PICTURE})*|[\p{Regional_Indicator}\p{Emoji_Modifier}]|\uFE0F?\u20E3)`;
/**
 * Emoji in a row, with the space before them. What follows is looked at apart
 * (`WORDS_OVER`): in one pattern, a long row took minutes to give up on.
 */
const EMOJI_ROW = new RegExp(String.raw`(?:[ \t]*${EMOJI})+`, "gu");
const WORDS_OVER = /^[ \t]*(?:[!?.,…。、！？]|$)/;
const EMOJIS = new RegExp(EMOJI, "gu");
/**
 * A voice message's words without its stage directions and emoji, which would
 * be shown and read aloud. A stressed word keeps its place and loses its
 * asterisks. Empty when nothing is said.
 */
export function spokenWords(text: string): string {
  const words = text
    .replace(ASTERISKED, (all: string, inner: string, at: number) => {
      const before = text.slice(0, at).trimEnd();
      const after = text.slice(at + all.length).trimStart();
      const alone =
        !/[\p{L}\p{N}]$/u.test(before) && !/^[\p{Ll}\p{Lo}\p{N}]/u.test(after);
      return alone || SOUND_MADE.test(inner) || inner.split(/\s+/).length > 2
        ? ""
        : inner;
    })
    .replace(EMOJI_ROW, (row: string, at: number, all: string) =>
      WORDS_OVER.test(all.slice(at + row.length)) ? "" : row,
    )
    .replace(EMOJIS, "")
    .replace(/(\.{3}|…)\s*(?:\.{3}|…)/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return /[\p{L}\p{N}]/u.test(words) ? words : "";
}

/** `[face=annoyed]` at the start of a bubble. */
const FACE = /^\[face=([^\][]+)\]\s*/;
/** A bubble that is only `[sticker=maid-happy]`. */
const STICKER = /^\[sticker=([^\][]+)\]$/;

/** `[voice=whispering]` at the start of a bubble. */
const VOICE = /^\[voice(?:=([^\][]*))?\]\s*/;

/** A line that opens with a tag of ours, not words in brackets. */
const OWN_TAG = /^\[(?:face=|sticker=|voice[=\]])/;

/**
 * A bubble as it was meant: quote marks around the whole bubble, with none
 * inside, taken off (`"Good morning, Sensei."`): models wrap lines in quotes as
 * if writing dialogue.
 */
export function tidyBubble(line: string): string {
  const quoted = /^\s*["“]([^"“”]+)["”]\s*$/.exec(line);
  return quoted ? quoted[1] : line;
}

/** A bubble that is only `[face=<mood>]`. */
const FACE_ONLY = /^\[face=[^\][]+\]$/;
/** Every `[voice=<sound>]` in a line. */
const VOICES = /\[voice(?:=[^\][]*)?\]\s*/g;
/** A bubble that is only `[voice=<sound>]`. */
const VOICE_ONLY = /^\[voice(?:=[^\][]*)?\]$/;

/**
 * The bubbles as meant: each tidied (`tidyBubble`), a face starting a line
 * wherever it is written (`faceLines`), a sticker at a line's start or end in a
 * bubble of its own (`stickerBubbles`), and a face written as a bubble of its
 * own put on the bubble after it (`aloud`) or left out (a text shows no face).
 * How a voice message sounds, written on a line of its own, goes on the line
 * after it the same way in a text, over any face; said aloud it is left out.
 */
export function tidyBubbles(
  lines: readonly string[],
  aloud: boolean,
): string[] {
  const out: string[] = [];
  let tag: string | undefined;
  for (const line of lines
    .map((line) => tidyBubble(aloud ? line.replace(VOICES, "") : line))
    .flatMap(faceLines)
    .flatMap(stickerBubbles)) {
    const whole = line.trim();
    if (FACE_ONLY.test(whole)) {
      if (aloud) tag = whole;
      continue;
    }
    if (VOICE_ONLY.test(whole)) {
      tag = whole;
      continue;
    }
    if (!whole) continue;
    const words = aloud || !tag ? whole : whole.replace(FACE, "");
    out.push(tag && !OWN_TAG.test(words) ? `${tag} ${words}` : line);
    tag = undefined;
  }
  return out;
}

/** `[<name>]`, a tag written without its `face=` or `sticker=`. */
const BARE_TAG = /\[([^\][=:]{1,32})\]/g;

/**
 * A face or sticker written as a bare `[<name>]`, in the form the skills ask
 * for: alone in a text, one of the writer's stickers is that sticker; anywhere
 * else, one of their moods is that face. Gemma 4 wrote `[laughing]` and
 * `[smug]` 22 times as a bubble of their own and 62 times inside lines, all
 * shown as words (live: Shinon and Mai, 2026-12-24). Any other bracket stays.
 */
export function bareTags(
  line: string,
  {
    moods,
    stickers = [],
    aloud,
  }: {
    readonly moods: readonly string[];
    readonly stickers?: readonly string[];
    readonly aloud: boolean;
  },
): string {
  const name = (value: string): string =>
    value
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, "-");
  const alone = /^\s*\[([^\][=:]{1,32})\]\s*$/.exec(line);
  if (alone && !aloud && stickers.includes(name(alone[1])))
    return `[sticker=${name(alone[1])}]`;
  return line.replace(BARE_TAG, (tag, inner: string) =>
    moods.includes(name(inner)) ? `[face=${name(inner)}]` : tag,
  );
}

/**
 * A line without a leading `[<speaker>]`: a history label copied into a text.
 * History shows lines as `[{who} {time}]`, the writer's own as `{id} (you)`
 * (kazusa-deliveries `record`), and Qwen4 sent `[sensei] The claw loot
 * receipts…` and `[asuna-ichinose (you)] Say where Midori-san is…` (live:
 * Momoi, Asuna, 2026-12-29). A tag goes when it names someone in the chat or
 * the writer, by id or name, with or without `(you)` and a time, or is just
 * `[you]`/`[me]`. Any other bracket stays: `[dont tell mido]` is an aside the
 * writer meant.
 */
export function withoutSpeakerTag(
  line: string,
  speakers: readonly string[],
): string {
  const known = new Set(
    [...speakers, "you", "me"].map((name) => name.trim().toLowerCase()),
  );
  const match =
    /^(\s*)\[([^\][=:]{1,60}(?::\d{2}[^\][]*)?)\]\s*(\S[\s\S]*)$/.exec(line);
  if (!match) return line;
  const who = match[2]
    .toLowerCase()
    .replace(/\s*\((?:you|me)\)/gu, "")
    .replace(/(?:\s+[a-z]{3})?(?:\s+\d{4}-\d{2}-\d{2})?\s+\d{1,2}:\d{2}$/u, "")
    .replace(/^user:/u, "")
    .trim();
  return known.has(who) ? `${match[1]}${match[3]}` : line;
}

/** A `[face=<mood>]` or `[voice=<sound>]` after the start of a line. */
const LATER_TAG = /(?<=\S)\s*(?=\[(?:face=[^\][]+|voice(?:=[^\][]*)?)\])/;

/**
 * A line with a face or a voice written inside it, as the lines it means:
 * either starts a line. Characters wrote `Haha... [face=thinking] *peels one
 * eye open*` in 1% of spoken lines (one-string replay, 2026-12-09), and
 * everyone then read the tag as words.
 */
export function faceLines(line: string): string[] {
  return line.split(LATER_TAG);
}

/** `[sticker=<name>]` opening or closing a line with words beside it. */
const STICKER_EDGE =
  /^(\[sticker=[^\][]+\])\s*(\S[\s\S]*)$|^([\s\S]*\S)\s*(\[sticker=[^\][]+\])$/;

/**
 * A line with a sticker at its start or end, as the two bubbles it means: the
 * sticker on its own, and the words. Characters often write `Thanks!!
 * [sticker=happy]` in one line (Gemma 4, 2026-12-03). One inside the words
 * stays as typed.
 */
export function stickerBubbles(line: string): string[] {
  const edge = STICKER_EDGE.exec(line.trim());
  if (!edge) return [line];
  return edge[1] !== undefined
    ? [edge[1], ...stickerBubbles(edge[2])]
    : [...stickerBubbles(edge[3]), edge[4]];
}

/**
 * A bubble as a character wrote it: something said or done, a voice message, or
 * a sticker.
 */
export type Written =
  | {
      readonly text: string;
      readonly type?: "action";
      /** One of the writer's moods. */
      readonly face?: string;
    }
  | {
      readonly text: string;
      readonly type: "voice";
      readonly voice: VoiceRef;
    }
  | { readonly sticker: string };

/**
 * What a character meant by one bubble of text, the inverse of `readAs` and
 * `heardAs`, so whatever they read they can write:
 *
 * - A bubble that is only `[sticker=<name>]` is a sticker;
 * - `[voice=<sound>]` opening a texted bubble makes it a voice message;
 * - `[face=<mood>]` opening a bubble is the face the line is said with when it is
 *   one of `moods`, and is not said either way;
 * - `aloud`, what then opens and closes with an asterisk is an action, whole.
 *
 * Only these exact forms, which the skills ask for. Anything else is speech as
 * typed: a bubble that mixes them is the writer's to get right, not ours to
 * guess at. A name may be written with spaces or `_` for `-`.
 */
export function written(
  line: string,
  moods: readonly string[] = [],
  aloud = true,
): Written {
  const name = (value: string): string =>
    value
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, "-");
  const whole = line.trim();
  const sticker = STICKER.exec(whole)?.[1];
  if (sticker !== undefined) return { sticker: name(sticker) };
  const spoken = aloud ? null : VOICE.exec(whole);
  if (spoken) {
    const text = whole.slice(spoken[0].length);
    if (!text) return { text: line };
    const sound = spoken[1]?.trim().slice(0, MAX_SOUND).trim();
    return { text, type: "voice", voice: sound ? { sound } : {} };
  }
  const tag = FACE.exec(whole);
  const text = tag ? whole.slice(tag[0].length) : line;
  // A face with nothing said or done is not a face shown: as typed.
  if (!text) return { text: line };
  const mood = tag?.[1] === undefined ? undefined : name(tag[1]);
  const action = aloud ? ACTION.exec(text.trim())?.[1] : undefined;
  return {
    ...(action === undefined ? { text } : { text: action, type: "action" }),
    ...(mood !== undefined && moods.includes(mood) ? { face: mood } : {}),
  };
}

/**
 * A line as characters read it, which is exactly how they write one: an action
 * as `*text*`, a sticker as `[sticker=<name>]`, a voice message as
 * `[voice=<sound>] text`. Characters copy what they read, so nothing is shown
 * that `written` would not take back as the same thing. The one exception is a
 * person's picture, `[picture: <description>]`: no character can send one, and
 * `written` keeps that wording as plain words.
 */
export function readAs(params: {
  readonly text: string;
  readonly type?: MessageType;
  readonly sticker?: StickerRef;
  readonly voice?: VoiceRef;
}): string {
  if (params.type === "voice") {
    const sound = params.voice?.sound;
    return `[voice${sound ? `=${sound}` : ""}] ${params.text}`;
  }
  if (params.type === "action") return `*${params.text}*`;
  if (params.type === "sticker")
    return `[sticker=${params.sticker?.name ?? params.text}]`;
  if (params.type === "picture") return `[picture: ${params.text}]`;
  return params.text;
}
/** A face as it is read and written, before the line it is shown with. */
export const faceTag = (mood: string): string => `[face=${mood}]`;
/**
 * A line as its listeners read it: the speaker's face when it changed, then
 * `readAs`. The face stays outside an action's asterisks.
 */
export function heardAs(params: {
  readonly text: string;
  readonly type?: MessageType;
  readonly sticker?: StickerRef;
  readonly voice?: VoiceRef;
  readonly face?: FaceRef;
}): string {
  const seen = params.face?.seen;
  const line = readAs(params);
  return seen === undefined ? line : `${seen} ${line}`;
}
export type SpeechParams = z.infer<typeof SPEECH_REQUEST>;

const MESSAGE = CHAT_TARGET.extend({
  text: TEXT(32_000),
  /** Absent: speech. */
  type: MESSAGE_TYPE.optional(),
  requestId: z.string().trim().min(1).max(128),
});
/**
 * One message as a person sends it. Delivery identity is supplied by the host
 * adapter, never the model.
 */
export const DELIVERY_REQUEST = MESSAGE.refine(...HAS_TARGET);
/**
 * One canonical message, which may also be a character's sticker or voice
 * message.
 */
export const DELIVERY = MESSAGE.extend({
  type: DELIVERED_TYPE.optional(),
  sticker: STICKER_REF.optional(),
  picture: PICTURE_REF.optional(),
  voice: VOICE_REF.optional(),
  face: FACE_REF.optional(),
})
  .refine(...HAS_TARGET)
  .refine((params) => (params.type === "sticker") === Boolean(params.sticker), {
    message: "A sticker message carries its sticker, and only it does.",
  })
  .refine((params) => params.type !== "sticker" || !params.face, {
    message: "A sticker has no face of its own.",
  })
  .refine((params) => (params.type === "picture") === Boolean(params.picture), {
    message: "A picture message carries its picture, and only it does.",
  })
  .refine((params) => (params.type === "voice") === Boolean(params.voice), {
    message: "A voice message carries how it sounds, and only it does.",
  });
export type SendMessageParams = z.infer<typeof DELIVERY>;

/** `create_group`: a text chat with others; one other is your direct chat. */
export const CREATE_GROUP = z.strictObject({
  members: MEMBERS,
  title: TITLE.optional(),
});
export const LIST_CHATS = z.strictObject({
  query: z.string().trim().min(1).max(256).optional(),
  /** Open this chat and read what is new there. */
  sessionKey: CHAT_SESSION.optional(),
});
export const MANAGE_CHAT = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("rename"),
    sessionKey: CHAT_SESSION,
    title: TITLE,
    members: z.unknown().optional(),
  }),
  z.strictObject({
    action: z.literal("add_members"),
    sessionKey: CHAT_SESSION,
    members: MEMBERS,
    title: z.unknown().optional(),
  }),
  z.strictObject({
    action: z.literal("remove_members"),
    sessionKey: CHAT_SESSION,
    members: MEMBERS,
    title: z.unknown().optional(),
  }),
  z.strictObject({
    action: z.literal("leave"),
    sessionKey: CHAT_SESSION,
    title: z.unknown().optional(),
    members: z.unknown().optional(),
  }),
  z.strictObject({
    action: z.literal("join"),
    sessionKey: CHAT_SESSION,
    title: z.unknown().optional(),
    members: z.unknown().optional(),
  }),
]);
export type ManageChatParams = z.infer<typeof MANAGE_CHAT>;

/** `manage_friend`: add someone (or say yes to them), or delete them. */
export const MANAGE_FRIEND = z.strictObject({
  action: z.enum(["add", "delete"]),
  who: shown(AGENT_ID),
  /** Goes with a request. */
  message: z.string().trim().max(200).optional(),
});
export type ManageFriendParams = z.infer<typeof MANAGE_FRIEND>;

/**
 * `huddle`: a face-to-face conversation among people at one place. It forms
 * when someone speaks aloud, people join by speaking into it, walking away
 * leaves it, and it dissolves when the last one goes.
 */
export type ChatKind = "direct" | "group" | "huddle";

/** Shared routing metadata only; every member's transcript remains private. */
export interface ChatConversation {
  readonly id: string;
  readonly kind: ChatKind;
  readonly members: readonly string[];
  readonly title: string | null;
  /** A huddle's place. */
  readonly placeId?: string;
  /** A huddle merged into another (by speaking aloud across groups). */
  readonly mergedInto?: string;
  /**
   * A huddle's members, by when they last joined it (sim time): someone's
   * silence there counts from joining, not from before they left and came
   * back.
   */
  readonly joinedAt?: Readonly<Record<string, number>>;
  /**
   * A group anyone can join by its address (`manage_chat` `join`), like a
   * server channel; the owner sets it. Empty, it is still open.
   */
  readonly joinable?: true;
  readonly needsProjection: boolean;
}

/** A caller's address and current membership, without anyone else's history. */
export interface ChatSummary {
  readonly sessionKey: string;
  readonly kind: ChatKind;
  /** Null for an untitled group: it is shown by who is in it. */
  readonly title: string | null;
  readonly members: readonly string[];
  /** A huddle's place. */
  readonly placeId?: string;
  /** A group anyone can join by its address. */
  readonly joinable?: true;
}

/** Stable identities scope send retries and canonical direct conversations. */
export function messagingId(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

const CHAT_ID_CHARS = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * A new group's or huddle's id. Characters copy it into every reply, so it is
 * short: a 64-character hash cost tokens and was miscopied (2026-11-05).
 */
export function newChatId(): string {
  return Array.from(
    { length: 10 },
    () => CHAT_ID_CHARS[randomInt(CHAT_ID_CHARS.length)],
  ).join("");
}

export interface ParsedChatSession {
  readonly owner?: string;
  readonly kind: ChatKind;
  readonly peerOrGroupId: string;
}

export function parseChatSession(sessionKey: string): ParsedChatSession {
  CHAT_SESSION.parse(sessionKey);
  const match = sessionKey.match(
    /^(?:agent:((?:user:)?[a-z0-9][a-z0-9_-]*):)?chat:(direct|group|huddle):((?:user:)?[a-z0-9][a-z0-9_-]*)$/,
  );
  if (!match) throw new Error("Invalid chat session key.");
  return {
    owner: match[1],
    kind: match[2] as ChatKind,
    peerOrGroupId: match[3],
  };
}

/** Resolve context-header shorthand while rejecting another owner's ledger. */
export function ownChatSession(
  participantId: string,
  sessionKey: string,
): string {
  const parsed = parseChatSession(sessionKey);
  if (parsed.owner && parsed.owner !== participantId)
    throw new Error("Use your own chat session key.");
  return isOutsider(participantId)
    ? `chat:${parsed.kind}:${parsed.peerOrGroupId}`
    : `agent:${participantId}:chat:${parsed.kind}:${parsed.peerOrGroupId}`;
}

/** Direct pairs share one registry entry; groups and huddles keep their own. */
export function conversationId(
  participantId: string,
  sessionKey: string,
): string {
  const parsed = parseChatSession(sessionKey);
  if (parsed.owner && parsed.owner !== participantId)
    throw new Error("Use your own chat session key.");
  return parsed.kind === "direct"
    ? `direct:${messagingId([participantId, parsed.peerOrGroupId].sort())}`
    : `${parsed.kind}:${parsed.peerOrGroupId}`;
}

/**
 * The address a character writes: their ledger key without `agent:<id>:`, which
 * only costs tokens (the tools accept either).
 */
export function chatAddress(sessionKey: string): string {
  return sessionKey.replace(
    /^agent:(?:user:)?[a-z0-9][a-z0-9_-]*:(?=chat:)/,
    "",
  );
}

/** The shorthand address of a huddle, the same for everyone. */
export function huddleAddress(chatId: string): string {
  return `chat:huddle:${chatId.slice("huddle:".length)}`;
}

/** Project shared routing metadata into this participant's private ledger key. */
export function chatSummary(
  chat: ChatConversation,
  participantId: string,
): ChatSummary {
  const peer = chat.members.find((member) => member !== participantId);
  const suffix =
    chat.kind === "direct" ? peer : chat.id.slice(`${chat.kind}:`.length);
  if (!suffix) throw new Error("Direct chat is missing its peer.");
  return {
    sessionKey: isOutsider(participantId)
      ? `chat:${chat.kind}:${suffix}`
      : `agent:${participantId}:chat:${chat.kind}:${suffix}`,
    kind: chat.kind,
    title: chat.title ?? (chat.kind === "group" ? null : (peer ?? null)),
    members: [...chat.members],
    ...(chat.placeId ? { placeId: chat.placeId } : {}),
    ...(chat.joinable ? { joinable: true as const } : {}),
  };
}
