import { ArrowUpRightIcon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "use-intl";
import { Callout } from "@/ui/settings";

const KAZUSA_RELEASE = "https://github.com/f1yingbanana/kazusa/releases/latest";

/**
 * What to know before taking a world or its new version: that it was made with
 * a `newerKazusa` than this one, and what of it acts on its own (`own`).
 */
export function WorldWarning({
  newerKazusa,
  own,
  linked = false,
}: {
  newerKazusa?: string | null;
  own?: { readonly title: string; readonly body: string } | null;
  /** Links to the newest Kazusa, where the app can't update itself. */
  linked?: boolean;
}) {
  const t = useTranslations("ui.newerKazusa");
  const newer = newerKazusa
    ? {
        title: t("title", { version: newerKazusa }),
        body: t.rich("body", {
          link: (text) =>
            linked ? (
              <a
                className="font-semibold text-ui-primary underline underline-offset-2"
                href={KAZUSA_RELEASE}
                target="_blank"
                rel="noreferrer"
              >
                {text}
                <ArrowUpRightIcon
                  aria-hidden
                  className="ms-0.5 inline size-3 align-baseline"
                />
              </a>
            ) : (
              text
            ),
        }),
      }
    : null;
  const first = newer ?? own;
  if (!first) return null;
  return (
    <Callout icon={<TriangleAlertIcon />} title={first.title}>
      {first.body}
      {newer && own ? (
        <div className="mt-2 flex flex-col gap-1">
          <p className="text-sm font-bold text-ui-ink">{own.title}</p>
          <p>{own.body}</p>
        </div>
      ) : null}
    </Callout>
  );
}
