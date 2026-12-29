import { MachineResponseSchema, type MachineResource } from "@kazusa/client";
import { buildUrl, request } from "../http";

export const MACHINE_KEY = "kazusa/machine";

export async function fetchMachine(): Promise<readonly MachineResource[]> {
  const data = await request<unknown>(buildUrl("/kazusa/machine"));
  return MachineResponseSchema.parse(data).resources;
}
