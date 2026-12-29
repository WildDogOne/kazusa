import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  invitedId,
  MemberSchema,
  PersonSchema,
  WORLD_ACCESS_FILE,
  WorldAccessSchema,
  type Member,
  type Person,
  type WorldAccess,
} from "@kazusa/client";
import { z } from "zod";
import { cookieOf, cookieFor, same } from "./cookies";

/*
 * Who may enter this world besides its owner. A world is private until its
 * owner adds someone or makes it public.
 *
 * Only this server writes the file, beside the world's state
 * (`WORLD_ACCESS_FILE`): it holds while the Gateway starts or is down, a save's
 * load leaves it, and a new world begins without it.
 */

/** One change to it, as its owner asks for it. */
export const AccessChangeSchema = z.union([
  z.strictObject({ public: z.boolean() }),
  z.strictObject({
    add: MemberSchema.shape.name,
    role: MemberSchema.shape.role,
  }),
  z.strictObject({ member: z.uuid(), role: MemberSchema.shape.role }),
  z.strictObject({ remove: z.uuid() }),
]);
export type AccessChange = z.infer<typeof AccessChangeSchema>;

const PRIVATE: WorldAccess = { public: false, members: [] };

export const GUEST_COOKIE = "kazusa_guest";
/** As long as browsers keep one: removing someone is what ends it. */
const GUEST_MAX_AGE_S = 400 * 24 * 60 * 60;

function accessFile(): string | undefined {
  const world = process.env.KAZUSA_WORLD_DIR?.trim();
  return world
    ? path.join(/* turbopackIgnore: true */ world, WORLD_ACCESS_FILE)
    : undefined;
}

let last:
  { readonly version: string; readonly access: WorldAccess } | undefined;

/**
 * Read on every request, so the file is only opened again once it changed.
 * Throws when there is one that can't be read: a change made from nothing would
 * drop everyone in it.
 */
function storedAccess(): WorldAccess {
  const file = accessFile();
  const stat = file && statSync(file, { throwIfNoEntry: false });
  if (!stat) return PRIVATE;
  const version = `${file} ${stat.ino} ${stat.mtimeMs} ${stat.size}`;
  if (last?.version !== version)
    last = {
      version,
      access: WorldAccessSchema.parse(JSON.parse(readFileSync(file, "utf8"))),
    };
  return last.access;
}

/** Nobody but the owner when the file can't be read. */
export function readWorldAccess(): WorldAccess {
  try {
    return storedAccess();
  } catch {
    return PRIVATE;
  }
}

/** Whole or not at all, and read by nobody else on the machine. */
function write(access: WorldAccess): WorldAccess {
  const file = accessFile();
  if (!file) throw new Error("This server doesn't know where its world is.");
  mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.tmp`;
  writeFileSync(partial, JSON.stringify(access), { mode: 0o600 });
  renameSync(partial, file);
  return access;
}

export function changeAccess(change: AccessChange): WorldAccess {
  const access = storedAccess();
  if ("public" in change) return write({ ...access, public: change.public });
  if ("add" in change) {
    const added: Member = {
      id: randomUUID(),
      name: change.add,
      role: change.role,
      code: randomBytes(24).toString("base64url"),
    };
    return write({ ...access, members: [...access.members, added] });
  }
  if ("remove" in change)
    return write({
      ...access,
      members: access.members.filter(({ id }) => id !== change.remove),
    });
  return write({
    ...access,
    members: access.members.map((member) =>
      member.id === change.member ? { ...member, role: change.role } : member,
    ),
  });
}

/** Someone who plays, as the world knows them: never the owner's own id. */
export function personOf({ id, name }: Member): Person {
  return PersonSchema.parse({ id: invitedId(id), name });
}

function memberWith(code: string): Member | undefined {
  return readWorldAccess().members.find((member) => same(member.code, code));
}

/** Whoever this `Cookie` header is from, until they are removed. */
export function memberOf(cookieHeader: string | null): Member | undefined {
  const code = cookieOf(cookieHeader, GUEST_COOKIE);
  return code ? memberWith(code) : undefined;
}

/** The cookie an access code earns, or nothing for one that isn't anyone's. */
export function guestCookie(
  request: Request,
  code: string,
): string | undefined {
  const member = memberWith(code);
  return (
    member && cookieFor(request, GUEST_COOKIE, member.code, GUEST_MAX_AGE_S)
  );
}
