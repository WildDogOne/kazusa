"use client";

import { CloudIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useSources } from "@/lib/source/provider";
import {
  closeVisitorWelcome,
  openVisitorWelcome,
  useUiStore,
} from "@/lib/state/ui-store";
import { Button, IconButton } from "@/ui/button";
import { Dialog, DialogClose, DialogPanel } from "@/ui/dialog";
import { AiNotice } from "../chats/ai-notice";
import {
  KAZUSA_CLOUD,
  SocialGlyph,
  socialLink,
  type SocialLink,
} from "./social-links";

/**
 * Said once per browser, and once more for each new note this install has for
 * visitors; "an observer" in the status bar opens it again.
 */
const SEEN_KEY = "kazusa.visitor-welcome.seen";

/** `said`: this install's note, or nothing for the welcome every world has. */
function seen(said: string | undefined): boolean {
  try {
    const last = window.localStorage.getItem(SEEN_KEY);
    return said === undefined ? last !== null : last === said;
  } catch {
    // Storage is blocked: better said every visit than never.
    return false;
  }
}

function markSeen(said: string | undefined) {
  try {
    window.localStorage.setItem(SEEN_KEY, said ?? "1");
  } catch {
    // Said again next time; harmless.
  }
}

/**
 * Where a visitor reads the code or talks about it: glyphs only, beside the
 * answers, so the row holds four without spilling.
 */
const COMMUNITY: readonly SocialLink[] = [
  socialLink("github"),
  socialLink("discord"),
];

/**
 * What a visitor to someone's public world is told on arriving: that it is
 * live, that they only watch, and where to get a world of their own. This
 * install's own note to visitors, when it has one, leads.
 */
export function VisitorWelcome() {
  const t = useTranslations("shell.visitorWelcome");
  const tSocial = useTranslations("shell.social");
  const { open } = useUiStore((state) => state.visitorWelcome);
  const { access, isReadOnly, isLoading } = useAccess();
  const { world } = useSources();
  const visitor = isReadOnly && !isLoading;
  // Someone the owner let in by name knows whose world it is.
  const stranger = visitor && !access.person;
  const known = world !== undefined;
  const note = world?.visitorNote;
  const said = note && JSON.stringify([note.title, note.text]);

  useEffect(() => {
    if (stranger && known && !seen(said)) openVisitorWelcome();
  }, [stranger, known, said]);

  const close = () => {
    markSeen(said);
    closeVisitorWelcome();
  };

  return (
    <Dialog open={open && visitor} onOpenChange={(next) => !next && close()}>
      <DialogPanel
        title={
          note?.title ??
          (world?.title
            ? t("watchingWorld", { world: world.title })
            : t("watchingLive"))
        }
        description={note ? note.text : t("defaultDescription")}
        footer={
          <>
            <div className="flex gap-1 max-sm:justify-center sm:me-auto">
              {COMMUNITY.map((link) => (
                <IconButton
                  key={link.id}
                  label={tSocial(`links.${link.id}`)}
                  render={
                    <a
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  }
                >
                  <SocialGlyph link={link} />
                </IconButton>
              ))}
            </div>
            <Button
              tone="primary"
              icon={<CloudIcon aria-hidden />}
              render={
                <a
                  href={KAZUSA_CLOUD.href}
                  target="_blank"
                  rel="noopener noreferrer"
                />
              }
            >
              {t("runOnCloud", { cloud: tSocial("cloud") })}
            </Button>
            <DialogClose render={<Button tone="soft" />}>
              {t("explore")}
            </DialogClose>
          </>
        }
      >
        {note?.link ? (
          <Button
            tone="primary"
            className="self-start"
            icon={<ExternalLinkIcon aria-hidden />}
            render={
              <a
                href={note.link.href}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
          >
            {note.link.label}
          </Button>
        ) : null}
        <AiNotice />
      </DialogPanel>
    </Dialog>
  );
}
