import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { VoiceLook } from "@/lib/voice/marks";

/** Older ones go back to unopened: nobody scrolls that far to notice. */
const MOST = 500;

interface OpenedVoices {
  /** Opened, played or read, newest last. */
  readonly ids: readonly string[];
  /** What each one played looks like, by its audio. */
  readonly looks: Readonly<Record<string, VoiceLook>>;
}

function isLook(value: unknown): value is VoiceLook {
  const look = value as Partial<VoiceLook> | null;
  return Array.isArray(look?.bars) && typeof look.seconds === "number";
}

/**
 * The voice messages opened in this browser: their words stay out, their play
 * button no longer stands out, and their bars are the voice that was heard.
 */
export const useOpenedVoices = create<OpenedVoices>()(
  persist((): OpenedVoices => ({ ids: [], looks: {} }), {
    name: "kazusa-opened-voices",
    version: 1,
    storage: createJSONStorage(() => window.localStorage),
    merge: (kept, now) => {
      const { ids, looks } = (kept ?? {}) as Partial<
        Record<keyof OpenedVoices, unknown>
      >;
      return {
        ids: Array.isArray(ids)
          ? ids.filter((id): id is string => typeof id === "string")
          : now.ids,
        looks: Object.fromEntries(
          Object.entries(looks ?? {}).filter(
            (entry): entry is [string, VoiceLook] => isLook(entry[1]),
          ),
        ),
      };
    },
  }),
);

function keep(change: (now: OpenedVoices) => Partial<OpenedVoices>): void {
  try {
    useOpenedVoices.setState(change);
  } catch {
    // Storage blocked or full: it is kept until the page is left.
  }
}

export function openVoice(id: string): void {
  if (useOpenedVoices.getState().ids.includes(id)) return;
  keep(({ ids }) => ({ ids: [...ids, id].slice(-MOST) }));
}

export function keepLook(id: string, look: VoiceLook): void {
  keep(({ looks: { [id]: _, ...others } }) => ({
    looks: Object.fromEntries(
      [...Object.entries(others), [id, look] as const].slice(-MOST),
    ),
  }));
}
