import { setEntry } from "@/lib/state/ui-store";

/** What a link carries a code in: `#owner=` is the one hosts give owners. */
const LINK = /#(?:code|owner)=(.+)$/;

/** The code in a link, whatever characters it has. */
export function codeIn(link: string): string | undefined {
  return LINK.exec(link)?.[1];
}

/** Enters the world with an access code, or a whole link pasted for one. */
export async function enter(text: string): Promise<void> {
  const code = (codeIn(text) ?? text).trim();
  setEntry({ code, state: "entering" });
  const response = await fetch("/sign-in", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  }).catch(() => null);
  if (response?.ok) window.location.reload();
  else
    setEntry({
      code,
      state: response?.status === 401 ? "refused" : "unreachable",
    });
}
