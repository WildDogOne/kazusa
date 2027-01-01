import { ArrowUpRightIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Callout } from "@/ui/settings";

const KAZUSA_RELEASE = "https://github.com/f1yingbanana/kazusa/releases/latest";

/**
 * What to know before taking a world or its new version: that it was made with
 * a `newerKazusa` than this one, and what of it acts on its own (`own`). That's
 * a warning to trust its creator, until a page has `explained` what it does.
 */
export function WorldWarning({
  newerKazusa,
  own,
  linked = false,
}: {
  newerKazusa?: string | null;
  own?: {
    readonly title: string;
    readonly trust: string;
    readonly explained?: string | null;
  } | null;
  /** Links to the newest Kazusa, where the app can't update itself. */
  linked?: boolean;
}) {
  const t = useTranslations("ui");
  if (!newerKazusa && !own) return null;
  return (
    <div className="flex flex-col gap-2">
      {newerKazusa ? (
        <Callout
          icon={<TriangleAlertIcon />}
          title={t("newerKazusa.title", { version: newerKazusa })}
        >
          {t.rich("newerKazusa.body", {
            link: (text) =>
              linked ? <PageLink href={KAZUSA_RELEASE}>{text}</PageLink> : text,
          })}
        </Callout>
      ) : null}
      {own ? (
        <Callout
          icon={own.explained ? <InfoIcon /> : <TriangleAlertIcon />}
          title={own.title}
        >
          {own.explained
            ? t.rich("explained", {
                link: (text) => (
                  <PageLink href={own.explained ?? undefined}>{text}</PageLink>
                ),
              })
            : own.trust}
        </Callout>
      ) : null}
    </div>
  );
}

function PageLink({ href, children }: { href?: string; children: ReactNode }) {
  return (
    <a
      // The plain colour is too light to read on a callout in the light theme.
      className="font-semibold text-[color-mix(in_oklch,var(--ui-primary),var(--ui-ink)_20%)] underline underline-offset-2"
      href={href}
      target="_blank"
      rel="noreferrer"
    >
      {children}
      <ArrowUpRightIcon
        aria-hidden
        className="ms-0.5 inline size-3 align-baseline"
      />
    </a>
  );
}
