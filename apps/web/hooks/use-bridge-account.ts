"use client";

import useSWR from "swr";
import type { BridgeAccountResponse } from "@kazusa/client";
import { useAccess } from "@/hooks/use-access";
import {
  BRIDGE_ACCOUNT_KEY,
  fetchBridgeAccount,
} from "@/lib/source/bridges/http";

/**
 * The Discord account of whoever plays. Looks again every few seconds while
 * something is on its way: `waiting`, a code to be sent from Discord, or the
 * bot, whose connecting someone invited sees only here.
 */
export function useBridgeAccount(waiting = false) {
  const { canManage, canPlay } = useAccess();
  return useSWR<BridgeAccountResponse, Error>(
    canPlay ? ([BRIDGE_ACCOUNT_KEY] as const) : null,
    () => fetchBridgeAccount(),
    {
      revalidateOnFocus: true,
      refreshInterval: (data) =>
        waiting ? 3_000 : data && !data.bot && !canManage ? 5_000 : 0,
    },
  );
}
