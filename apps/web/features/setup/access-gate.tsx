"use client";

import { useTranslations } from "use-intl";
import { AccessCodeForm } from "./access-code-form";
import { OwnerSignIn } from "./owner-sign-in";
import { SetupFrame } from "./setup-frame";

/**
 * What someone the world doesn't know sees: a private world, or a server with
 * no world yet, which only its owner may set up. `signInUrl` is where a host
 * signs its owner in (`KAZUSA_SIGN_IN_URL`), who then never sees a token.
 */
export function AccessGate({
  setup = false,
  signInUrl,
}: {
  setup?: boolean;
  signInUrl?: string;
}) {
  const t = useTranslations("setup.accessGate");
  const hosted = setup && signInUrl !== undefined;
  return (
    <SetupFrame>
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-extrabold tracking-[-0.015em] text-ui-ink">
          {setup ? t("setupTitle") : t("title")}
        </h1>
        {hosted ? null : (
          <p className="text-sm text-ui-soft">
            {setup ? t("setupHint") : signInUrl ? t("askHint") : t("hint")}
          </p>
        )}
      </div>
      {hosted ? null : (
        <AccessCodeForm label={setup ? t("setupLabel") : undefined} />
      )}
      {signInUrl ? <OwnerSignIn url={signInUrl} setup={setup} /> : null}
    </SetupFrame>
  );
}
