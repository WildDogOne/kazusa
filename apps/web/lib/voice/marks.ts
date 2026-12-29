import { composingMs } from "@kazusa/client";

/** How a voice message is drawn: its bars, 0 to 1, and its length. */
export interface VoiceLook {
  readonly bars: readonly number[];
  readonly seconds: number;
}

const SEGMENTS = new Intl.Segmenter(undefined, { granularity: "word" });
/** Said without a breath: quotes, apostrophes, hyphens. */
const UNHEARD = /^[\s"'“”‘’「」『』()*-]+$/;
const FULL_STOP = /[.!?…。！？\n]/;
const BREATH_MS = 180;
const STOP_MS = 380;
/** A word this long, in milliseconds, is as loud as one gets. */
const LONG_WORD_MS = 550;
const LEAST_BARS = 16;
const MOST_BARS = 34;
/** A silence, which still shows as a dot. */
const SILENT = 0;

interface Said {
  readonly from: number;
  readonly to: number;
  readonly loud: number;
}

/** When each word is said, in milliseconds, and how loud, by how it is written. */
function sayingTimes(text: string): { words: Said[]; total: number } {
  const words: Said[] = [];
  let now = 0;
  let sentence: number[] = [];
  const close = (mark: string) => {
    // A sentence starts strong and trails off; one shouted hardly does.
    const shouted = /[!！]/.test(mark);
    sentence.forEach((word, index) => {
      const said = words[word];
      const fade = 1 - (shouted ? 0.15 : 0.45) * (index / sentence.length);
      words[word] = { ...said, loud: said.loud * fade };
    });
    sentence = [];
  };
  for (const { segment, isWordLike } of SEGMENTS.segment(text)) {
    if (isWordLike) {
      const ms = composingMs(segment, "speaking");
      sentence.push(words.length);
      words.push({
        from: now,
        to: now + ms,
        loud: 0.4 + 0.6 * Math.min(1, ms / LONG_WORD_MS),
      });
      now += ms;
    } else if (FULL_STOP.test(segment)) {
      if (sentence.length) now += STOP_MS;
      close(segment);
    } else if (words.length && !UNHEARD.test(segment)) now += BREATH_MS;
  }
  close("");
  return { words, total: words.at(-1)?.to ?? 0 };
}

/**
 * What a voice message looks like before it is played: the audio isn't made
 * until then, so its bars are how the words would rise and fall, with a dot
 * where the speaker breathes. Longer ones have more bars.
 */
export function expectedLook(text: string): VoiceLook {
  const { words, total } = sayingTimes(text);
  const seconds = Math.max(1, Math.round(total / 1_000));
  const count = Math.min(MOST_BARS, LEAST_BARS + seconds);
  const levels = Array.from({ length: count }, (_, index) => {
    const at = ((index + 0.5) / count) * total;
    const word = words.find(({ from, to }) => at >= from && at < to);
    if (!word) return SILENT;
    const through = (at - word.from) / (word.to - word.from);
    return word.loud * Math.sin(Math.PI * (0.2 + 0.6 * through));
  });
  return { bars: ofLoudest(levels), seconds };
}

/** Each level as a share of the loudest, in two digits, as they are kept. */
function ofLoudest(levels: readonly number[]): number[] {
  const top = Math.max(...levels);
  return levels.map((level) =>
    top > 0 ? Math.round((level / top) * 100) / 100 : SILENT,
  );
}

/** How loud a clip is along its length, in `count` bars, the loudest 1. */
export function loudness(samples: Float32Array, count: number): number[] {
  const size = samples.length / count;
  const levels = Array.from({ length: count }, (_, index) => {
    const part = samples.subarray(
      Math.floor(index * size),
      Math.floor((index + 1) * size),
    );
    let sum = 0;
    for (const sample of part) sum += sample * sample;
    return Math.sqrt(sum / Math.max(1, part.length));
  });
  return ofLoudest(levels);
}

/** What a clip looks like, or nothing where the browser can't read it. */
export async function heardLook(
  clip: Blob,
  count: number,
): Promise<VoiceLook | undefined> {
  try {
    const audio = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(
      await clip.arrayBuffer(),
    );
    return {
      bars: loudness(audio.getChannelData(0), count),
      seconds: audio.duration,
    };
  } catch {
    return undefined;
  }
}
