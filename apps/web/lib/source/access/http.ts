import type { WorldAccess } from "@kazusa/client";
import type { AccessChange } from "@/lib/auth/world-access";
import { buildUrl, postJson, request } from "../http";

export type { WorldAccess };

/** This server's own route: who may enter is decided here, not in the world. */
const url = () => buildUrl("/access");

export const fetchWorldAccess = () => request<WorldAccess>(url());

export const changeWorldAccess = (change: AccessChange) =>
  postJson<WorldAccess>(url(), change);
