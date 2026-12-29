import { ownerSignInUrl } from "./auth/owner-session";

/**
 * Whether chats say that AI writes their messages. Laws on AI companions ask
 * that of whoever runs one for others, so a world a host signs its owner in to
 * (Kazusa Cloud) always does. Any other does with `KAZUSA_AI_NOTICE=1`.
 */
export function showsAiNotice(): boolean {
  return process.env.KAZUSA_AI_NOTICE === "1" || ownerSignInUrl() !== undefined;
}
