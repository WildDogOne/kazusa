"use client";

import type { CharacterPastResponse } from "@kazusa/client";
import { HistoryIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslations } from "use-intl";
import { fetchCharacterPast } from "@/lib/source/characters/http";
import { Callout } from "@/ui/settings";

const READING_MS = 500;

/**
 * Warns before a new character takes an id someone had: others' memories and
 * old chats go by it. `mayTake` is false the first time, which shows `warning`,
 * and true once it has been seen.
 */
export function useIdPast(id: string): {
  warning: ReactNode;
  mayTake: () => Promise<boolean>;
} {
  const [found, setFound] = useState<CharacterPastResponse & { id: string }>();
  // The answer can come after the id was changed, so it's timed once shown.
  const seen = useRef<{ id: string; at: number }>(undefined);
  const onShown = useCallback((shown: string) => {
    if (seen.current?.id !== shown)
      seen.current = { id: shown, at: Date.now() };
  }, []);
  const past = found?.id === id ? found : undefined;
  return {
    warning: past ? (
      <PastWarning id={id} name={past.name} onShown={onShown} />
    ) : null,
    async mayTake() {
      // The second tap of a double tap hasn't read it.
      if (past)
        return (
          seen.current?.id === id && Date.now() - seen.current.at > READING_MS
        );
      const answer = await fetchCharacterPast(id);
      if (answer.used) setFound({ ...answer, id });
      return !answer.used;
    },
  };
}

function PastWarning({
  id,
  name,
  onShown,
}: {
  id: string;
  name?: string;
  onShown: (id: string) => void;
}) {
  const t = useTranslations("characters.idPast");
  useEffect(() => onShown(id), [id, onShown]);
  return (
    <Callout
      icon={<HistoryIcon />}
      title={name ? t("named", { name }) : t("unnamed")}
    >
      {t("body")}
    </Callout>
  );
}
