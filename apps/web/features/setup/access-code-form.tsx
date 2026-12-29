"use client";

import { useState } from "react";
import { useTranslations } from "use-intl";
import { setEntry, useUiStore } from "@/lib/state/ui-store";
import { Button } from "@/ui/button";
import { PasswordField } from "@/ui/field";
import { enter } from "./enter";

/** One box for everyone's access code. A link that carries one fills it in. */
export function AccessCodeForm({
  label,
  labelHidden,
}: {
  /** What the box is called where only one code works. */
  label?: string;
  /** For a section whose title already says it. */
  labelHidden?: boolean;
}) {
  const t = useTranslations("setup.accessCode");
  const entry = useUiStore((state) => state.entry);
  const [typed, setTyped] = useState<string>();
  const code = typed ?? entry?.code ?? "";
  const entering = entry?.state === "entering";

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (code.trim() && !entering) void enter(code);
      }}
    >
      <PasswordField
        label={label ?? t("label")}
        labelHidden={labelHidden}
        autoComplete="current-password"
        value={code}
        disabled={entering}
        error={entry && !entering ? t(entry.state) : undefined}
        onValueChange={(next) => {
          setTyped(next);
          setEntry(null);
        }}
      />
      <Button
        type="submit"
        tone="primary"
        className="self-start"
        pending={entering}
        disabled={!code.trim()}
      >
        {t("enter")}
      </Button>
    </form>
  );
}
