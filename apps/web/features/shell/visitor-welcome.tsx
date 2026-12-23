"use client";

import { CloudIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect } from "react";
import { useAccess } from "@/hooks/use-access";
import { useSources } from "@/lib/source/provider";
import {
  closeVisitorWelcome,
  openVisitorWelcome,
  useUiStore,
} from "@/lib/state/ui-store";
import { Button, IconButton } from "@/ui/button";
import { Dialog, DialogClose, DialogPanel } from "@/ui/dialog";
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
  socialLink("GitHub"),
  socialLink("Discord"),
];

/**
 * What a visitor to someone's public world is told on arriving: that it is
 * live, that they only watch, and where to get a world of their own. This
 * install's own note to visitors, when it has one, leads.
 */
export function VisitorWelcome() {
  const { open } = useUiStore((state) => state.visitorWelcome);
  const { isReadOnly, isLoading } = useAccess();
  const { world } = useSources();
  const visitor = isReadOnly && !isLoading;
  const known = world !== undefined;
  const note = world?.visitorNote;
  const said = note && JSON.stringify([note.title, note.text]);

  useEffect(() => {
    if (visitor && known && !seen(said)) openVisitorWelcome();
  }, [visitor, known, said]);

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
            ? `You're watching ${world.title}`
            : "You're watching a live world")
        }
        description={
          note
            ? note.text
            : "The characters here get on with their lives on their own. You can watch everything they do, but nobody here can see you."
        }
        footer={
          <>
            <div className="flex gap-1 max-sm:justify-center sm:me-auto">
              {COMMUNITY.map((link) => (
                <IconButton
                  key={link.title}
                  label={link.title}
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
              Run on {KAZUSA_CLOUD.title}
            </Button>
            <DialogClose render={<Button tone="soft" />}>Explore</DialogClose>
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
      </DialogPanel>
    </Dialog>
  );
}
