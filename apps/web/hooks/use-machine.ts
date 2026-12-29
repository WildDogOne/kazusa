"use client";

import type { MachineResource } from "@kazusa/client";
import { useMemo } from "react";
import useSWR from "swr";
import { useAccess } from "@/hooks/use-access";
import { fetchMachine, MACHINE_KEY } from "@/lib/source/machine/http";

const POLL_MS = 60_000;
const NONE: readonly MachineResource[] = [];

/** What the world's machine uses, for its owner. */
export function useMachine(): readonly MachineResource[] {
  const { canManage } = useAccess();
  const { data } = useSWR<readonly MachineResource[], Error>(
    canManage ? MACHINE_KEY : null,
    fetchMachine,
    // Retrying is what gets it going again: SWR stops polling at an error.
    { refreshInterval: POLL_MS, shouldRetryOnError: true },
  );
  return data ?? NONE;
}

/** What it runs short of, worst first. */
export function useShortages(): readonly MachineResource[] {
  const resources = useMachine();
  return useMemo(() => resources.filter(({ isLow }) => isLow), [resources]);
}
