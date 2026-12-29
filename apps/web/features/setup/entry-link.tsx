"use client";

import { useEffect } from "react";
import { codeIn, enter } from "./enter";

/**
 * A link that lets someone in: `/#code=<their access code>`, copied from
 * Settings → Access, or the owner's `/#owner=<the Gateway token>`. The code
 * stays in the fragment, which never reaches a server or a log, and leaves the
 * address bar before anything else happens.
 */
export function EntryLink() {
  useEffect(() => {
    const code = codeIn(window.location.hash);
    if (!code) return;
    window.history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search,
    );
    void enter(code);
  }, []);
  return null;
}
