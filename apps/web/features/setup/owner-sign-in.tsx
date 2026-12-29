"use client";

import { useTranslations } from "use-intl";

/** Where whoever hosts this world signs its owner in (`KAZUSA_SIGN_IN_URL`). */
export function OwnerSignIn({
  url,
  setup = false,
}: {
  url: string;
  setup?: boolean;
}) {
  const t = useTranslations("setup.accessGate");
  return (
    <p className="text-sm text-ui-soft">
      {t.rich(setup ? "setupSignIn" : "ownerSignIn", {
        host: new URL(url).host,
        link: (chunks) => (
          <a
            href={url}
            className="font-bold text-ui-primary underline-offset-2 hover:underline"
          >
            {chunks}
          </a>
        ),
      })}
    </p>
  );
}
