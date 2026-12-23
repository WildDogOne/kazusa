"use client";

import {
  WORLD_MAX_PICTURE_BYTES,
  WORLD_PICTURE_TYPES,
  type CharacterSummary,
  type GeneralSettings as General,
  type GeneralSettingsSavePayload,
  type WorldPictureKind,
} from "@kazusa/client";
import { EyeIcon, TerminalIcon, UsersIcon } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useCast } from "@/hooks/use-characters";
import { useGeneral } from "@/hooks/use-general";
import { usePageName } from "@/hooks/use-wiki";
import { firstName } from "@/lib/format";
import { worldPictureUrl } from "@/lib/source/general/http";
import { useSources } from "@/lib/source/provider";
import { Button } from "@/ui/button";
import { Dialog, DialogClose, DialogPanel } from "@/ui/dialog";
import { TextareaField, TextField } from "@/ui/field";
import { Note } from "@/ui/note";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";
import {
  Callout,
  SaveBar,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from "@/ui/settings";
import { toast } from "@/ui/toast";
import { CharacterAvatar } from "../characters/character-avatar";
import {
  CharacterChooser,
  NOBODY,
  NobodyMark,
  type Nobody,
} from "../characters/character-chooser";
import { CastPicker } from "../setup/cast-picker";
import { DropTile, PictureTile } from "../wiki/pictures";
import { Unavailable } from "./unavailable";

const LABEL = "text-sm font-bold text-ui-ink";

const WORLD_PICTURES = {
  types: WORLD_PICTURE_TYPES,
  maxBytes: WORLD_MAX_PICTURE_BYTES,
};

const PICTURES = [
  { kind: "cover", name: "Cover", aspect: "aspect-video" },
  { kind: "avatar", name: "Display picture", aspect: "aspect-square" },
] as const;

/**
 * The world's cover, which setup shows it by, and its square display picture:
 * each replaced or removed in place, or dropped into an empty slot.
 */
function WorldPictures({
  pictures,
  onChange,
}: {
  pictures: General["pictures"];
  onChange: (kind: WorldPictureKind, file: Blob | null) => Promise<void>;
}) {
  const { canManage } = useAccess();
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-[minmax(0,1fr)_7rem] items-start gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
        {PICTURES.map(({ kind, name, aspect }) => {
          const version = pictures[kind];
          return version ? (
            <PictureTile
              key={kind}
              url={worldPictureUrl(kind, version)}
              name={name}
              what={`the world's ${name.toLowerCase()}`}
              aspect={aspect}
              editable={canManage}
              limits={WORLD_PICTURES}
              onReplace={(file) => onChange(kind, file)}
              onRemove={() => onChange(kind, null)}
            />
          ) : canManage ? (
            <DropTile
              key={kind}
              label={`Add a ${name.toLowerCase()}`}
              aspect={aspect}
              limits={WORLD_PICTURES}
              onFile={(file) => onChange(kind, file)}
            />
          ) : null;
        })}
      </div>
      <p className="text-xs leading-relaxed text-pretty text-ui-soft">
        Setup shows the cover before the world is downloaded. A WebP, PNG, JPEG
        or AVIF of at most 1 MB.
      </p>
    </div>
  );
}

/** What `draft` changes of `saved`, under the payload's names. */
export function generalChanges(
  saved: General,
  draft: General,
): GeneralSettingsSavePayload {
  const change: Record<string, unknown> = {};
  for (const key of [
    "displayName",
    "description",
    "systemAgent",
    "language",
    "defaultUserCharacter",
    "defaultGroups",
    "defaultCharacters",
  ] as const)
    if (JSON.stringify(saved[key]) !== JSON.stringify(draft[key]))
      change[key] = draft[key];
  return change;
}

/** The groups a new game can start with: two or more of the cast in each. */
export function castGroups(
  cast: readonly Pick<CharacterSummary, "id" | "groups">[],
): Map<string, string[]> {
  const members = new Map<string, string[]>();
  for (const one of cast)
    for (const ref of one.groups ?? [])
      members.set(ref, [...(members.get(ref) ?? []), one.id]);
  return new Map([...members].filter(([, ids]) => ids.length > 1));
}

/**
 * A manifest's starting group as a group's page id: templates may name it
 * (`"Prefect Team"`) as setup accepts. Unknown ones stay as written.
 */
export function groupRef(
  entry: string,
  groups: ReadonlyMap<string, readonly string[]>,
  nameOf: (ref: string) => string,
): string {
  if (groups.has(entry)) return entry;
  const wanted = entry.trim().toLowerCase();
  return (
    [...groups.keys()].find((ref) => nameOf(ref).toLowerCase() === wanted) ??
    entry
  );
}

/**
 * `groups`, also under each entry a template names one by: the form keeps what
 * the manifest says, so a late wiki or cast load never changes the draft.
 */
export function namedGroups(
  groups: ReadonlyMap<string, readonly string[]>,
  entries: readonly string[],
  nameOf: (ref: string) => string,
): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>(groups);
  for (const entry of entries) {
    const members = groups.get(groupRef(entry, groups, nameOf));
    if (members) out.set(entry, members);
  }
  return out;
}

/** Everyone a new game starts active: its groups' members and the others. */
export function startingCast(
  draft: Pick<General, "defaultGroups" | "defaultCharacters">,
  groups: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  return new Set([
    ...draft.defaultGroups.flatMap((ref) => groups.get(ref) ?? []),
    ...draft.defaultCharacters,
  ]);
}

const CONSOLE: Nobody = {
  group: "Console",
  label: "Nobody",
  sub: "A plain console",
  summary: "A console with no character's face or memories.",
  icon: <TerminalIcon />,
};

const OBSERVER: Nobody = {
  group: "Watch",
  label: "Observer",
  sub: "Watch without playing anyone",
  summary: "See everything, everywhere, and talk to nobody but the console.",
  icon: <EyeIcon />,
};

/**
 * A setting picked in a dialog: the row says what it is now, Change opens the
 * picker on a copy, and Confirm keeps it.
 */
function DialogRow<T>({
  label,
  icon,
  title,
  detail,
  value,
  disabled,
  dialog,
  blocked = () => false,
  onChoose,
  children,
}: {
  label: string;
  icon: ReactNode;
  title: string;
  detail: string;
  value: T;
  disabled: boolean;
  dialog: { readonly title: string; readonly description: string };
  blocked?: (picked: T) => boolean;
  onChoose: (picked: T) => void;
  children: (picked: T, pick: (next: T) => void) => ReactNode;
}) {
  const [picked, setPicked] = useState<{ readonly value: T } | null>(null);
  return (
    <>
      <SettingsGroup>
        <SettingsRow
          icon={icon}
          title={title}
          detail={detail}
          action={
            <Button
              size="sm"
              disabled={disabled}
              aria-label={`Change ${label.toLowerCase()}`}
              onClick={() => setPicked({ value })}
            >
              Change
            </Button>
          }
        />
      </SettingsGroup>
      <Dialog
        open={picked !== null}
        onOpenChange={(open) => {
          if (!open) setPicked(null);
        }}
      >
        {picked ? (
          <DialogPanel
            title={dialog.title}
            description={dialog.description}
            size="lg"
            full
            className="sm:h-[min(34rem,90dvh)]"
            footer={
              <>
                <DialogClose render={<Button tone="ghost" />}>
                  Cancel
                </DialogClose>
                <Button
                  tone="primary"
                  disabled={blocked(picked.value)}
                  onClick={() => {
                    onChoose(picked.value);
                    setPicked(null);
                  }}
                >
                  Confirm
                </Button>
              </>
            }
          >
            {children(picked.value, (next) => setPicked({ value: next }))}
          </DialogPanel>
        ) : null}
      </Dialog>
    </>
  );
}

/** One of the cast, or nobody, in the chooser Play as uses. */
function CharacterRow({
  label,
  description,
  nobody,
  value,
  detail,
  you,
  blocked,
  outcome,
  disabled,
  onChoose,
}: {
  label: string;
  description: string;
  nobody: Nobody;
  value: string | null;
  detail: (chosen: CharacterSummary | undefined) => string;
  /** Who the person plays now, marked You. */
  you: string | undefined;
  /** Whether they can't be chosen here; `outcome` says why. */
  blocked: (chosen: CharacterSummary | undefined) => boolean;
  outcome: (chosen: CharacterSummary | undefined) => string;
  disabled: boolean;
  onChoose: (id: string | null) => void;
}) {
  const cast = useCast();
  const find = (id: string) => cast.find((one) => one.id === id);
  const chosen = value === null ? undefined : find(value);
  return (
    <DialogRow
      label={label}
      icon={
        chosen ? (
          <CharacterAvatar
            id={chosen.id}
            name={chosen.name}
            avatarUrl={chosen.avatarUrl}
            kind={chosen.kind}
            size="sm"
            decorative
          />
        ) : (
          <NobodyMark icon={nobody.icon} />
        )
      }
      title={chosen ? chosen.name : nobody.label}
      detail={detail(chosen)}
      value={chosen?.id ?? NOBODY}
      disabled={disabled}
      dialog={{ title: label, description }}
      blocked={(id) => blocked(find(id))}
      onChoose={(id) => onChoose(id === NOBODY ? null : id)}
    >
      {(picked, pick) => (
        <CharacterChooser
          label={label}
          group="Characters"
          nobody={nobody}
          cast={cast}
          value={picked}
          onValueChange={pick}
          you={you}
          outcome={outcome}
        />
      )}
    </DialogRow>
  );
}

/**
 * Who a new game starts active as `package.json` keeps it: the groups it had
 * that are still whole, then everyone else by name.
 */
export function splitStart(
  cast: ReadonlySet<string>,
  groups: ReadonlyMap<string, readonly string[]>,
  before: Pick<General, "defaultGroups" | "defaultCharacters">,
): Pick<General, "defaultGroups" | "defaultCharacters"> {
  const defaultGroups = before.defaultGroups.filter((ref) => {
    const members = groups.get(ref);
    return members !== undefined && members.every((id) => cast.has(id));
  });
  const inGroups = new Set(
    defaultGroups.flatMap((ref) => groups.get(ref) ?? []),
  );
  const rest = [...cast].filter((id) => !inGroups.has(id));
  return {
    defaultGroups,
    defaultCharacters: [
      ...before.defaultCharacters.filter((id) => rest.includes(id)),
      ...rest.filter((id) => !before.defaultCharacters.includes(id)),
    ],
  };
}

function StartsActive({
  draft,
  disabled,
  set,
}: {
  draft: General;
  disabled: boolean;
  set: (next: Partial<General>) => void;
}) {
  const cast = useCast();
  const nameOf = usePageName();
  const groups = namedGroups(castGroups(cast), draft.defaultGroups, nameOf);
  const active = startingCast(draft, groups);
  const groupNames = Object.fromEntries(
    [...new Set(cast.flatMap((one) => one.groups ?? []))].map((ref) => [
      ref,
      nameOf(ref),
    ]),
  );
  return (
    <DialogRow<ReadonlySet<string>>
      label="Starts active"
      icon={<NobodyMark icon={<UsersIcon />} />}
      title={active.size === 1 ? "1 character" : `${active.size} characters`}
      detail="The rest stay inactive until you make them active."
      value={active}
      disabled={disabled}
      dialog={{
        title: "Starts active",
        description: "Who lives and talks on their own when a new game starts.",
      }}
      onChoose={(picked) => set(splitStart(picked, groups, draft))}
    >
      {(picked, pick) => (
        <CastPicker
          characters={cast}
          groupNames={groupNames}
          cast={picked}
          onChange={pick}
        />
      )}
    </DialogRow>
  );
}

/** The languages offered; a world's `package.json` may name any other. */
const CHARACTER_LANGUAGES = [
  "en",
  "zh-Hans",
  "zh-Hant",
  "ja",
  "ko",
  "es",
  "fr",
  "de",
  "pt-BR",
  "ru",
];
const NOT_PICKED = "none";

function CharacterLanguage({
  value,
  disabled,
  onChange,
}: {
  value: string | null;
  disabled: boolean;
  onChange: (language: string | null) => void;
}) {
  const t = useTranslations("general.language");
  const names = new Intl.DisplayNames([useLocale()], { type: "language" });
  const nameOf = (code: string) => {
    try {
      return names.of(code) ?? code;
    } catch {
      // A creator wrote the language's name, not its code.
      return code;
    }
  };
  const codes =
    value === null || CHARACTER_LANGUAGES.includes(value)
      ? CHARACTER_LANGUAGES
      : [value, ...CHARACTER_LANGUAGES];
  const items = [
    { value: NOT_PICKED, label: t("none") },
    ...codes.map((code) => ({ value: code, label: nameOf(code) })),
  ];
  return (
    <SettingsSection title={t("title")} description={t("description")}>
      <Select
        items={items}
        value={value ?? NOT_PICKED}
        disabled={disabled}
        onValueChange={(next) => {
          if (next) onChange(next === NOT_PICKED ? null : next);
        }}
      >
        <SelectTrigger aria-label={t("title")} />
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingsSection>
  );
}

function GeneralForm({
  saved,
  onSave,
  pictures,
}: {
  saved: General;
  onSave: (change: GeneralSettingsSavePayload) => Promise<void>;
  /** The world's pictures, saved on their own as they change. */
  pictures?: ReactNode;
}) {
  const { canManage } = useAccess();
  const { player, watching } = useSources();
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  // Nothing changes while a save is out: its answer replaces the form.
  const locked = !canManage || saving;
  const change = generalChanges(saved, draft);
  const dirty = Object.keys(change).length > 0;
  const playing = watching ? undefined : player.id;
  const set = (next: Partial<General>) => setDraft({ ...draft, ...next });
  const cast = useCast();
  const nameOf = (one: CharacterSummary) => firstName(one.name);
  const face = cast.find((one) => one.id === saved.systemAgent);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || !dirty || saving) return;
    setSaving(true);
    try {
      await onSave(change);
      toast.success("Saved");
    } catch (caught) {
      toast.error("Couldn't save", {
        description: caught instanceof Error ? caught.message : String(caught),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      noValidate
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-7"
    >
      <SettingsSection
        title="World"
        action={
          saved.version ? (
            <span className="text-xs font-bold text-ui-soft">
              Version {saved.version}
            </span>
          ) : undefined
        }
      >
        <TextField
          label="Name"
          value={draft.displayName}
          disabled={locked}
          onValueChange={(displayName) => set({ displayName })}
        />
        <TextareaField
          label="Description"
          rows={3}
          value={draft.description}
          disabled={locked}
          onValueChange={(description) => set({ description })}
        />
        {pictures}
      </SettingsSection>

      <CharacterLanguage
        value={draft.language}
        disabled={locked}
        onChange={(language) => set({ language })}
      />

      <SettingsSection
        title="System console"
        description="The console lets you create a new world or make broad changes to an existing world."
      >
        <div className="flex flex-col gap-1.5">
          <span className={LABEL}>Console operator</span>
          <CharacterRow
            label="Console operator"
            description="Who you talk with in the console."
            nobody={CONSOLE}
            value={draft.systemAgent}
            disabled={locked}
            detail={(chosen) =>
              chosen
                ? `The same ${nameOf(chosen)} who lives in the world.`
                : "No character. It remembers only its console chats."
            }
            you={playing}
            blocked={(chosen) =>
              chosen !== undefined &&
              (chosen.id === playing ||
                chosen.id === draft.defaultUserCharacter)
            }
            outcome={(chosen) => {
              if (chosen && chosen.id === playing)
                return `You're already playing as ${nameOf(chosen)}.`;
              if (chosen && chosen.id === draft.defaultUserCharacter)
                return `New games play ${nameOf(chosen)}. Change that below first.`;
              const unknown = "Nobody in the world knows what you say to it.";
              if ((chosen?.id ?? null) === saved.systemAgent)
                return chosen
                  ? `${nameOf(chosen)} already has console access.`
                  : "The plain console already has console access.";
              const from = face ? ` from ${nameOf(face)}` : "";
              return [
                chosen
                  ? `${nameOf(chosen)} takes over the console${from}. It's the same ${nameOf(chosen)} who lives in the world.`
                  : `A plain console takes over${from}. ${unknown}`,
                face
                  ? `Your console chat with ${nameOf(face)} stays with ${nameOf(face)}, read-only.`
                  : "Your chat with the plain console stays with it, read-only.",
              ].join(" ");
            }}
            onChoose={(systemAgent) => set({ systemAgent })}
          />
        </div>
      </SettingsSection>

      <SettingsSection
        title="New games"
        description="How the world starts in a new game. The game you're in stays as it is."
      >
        <div className="flex flex-col gap-1.5">
          <span className={LABEL}>Play as</span>
          <CharacterRow
            label="Play as"
            description="Who you are when a new game starts."
            nobody={OBSERVER}
            value={draft.defaultUserCharacter}
            disabled={locked}
            detail={(chosen) =>
              chosen ? `You start as ${nameOf(chosen)}.` : "You start watching."
            }
            you={playing}
            blocked={(chosen) =>
              chosen !== undefined && chosen.id === draft.systemAgent
            }
            outcome={(chosen) =>
              chosen && chosen.id === draft.systemAgent
                ? `${nameOf(chosen)} is the console operator. Pick someone else for that above first.`
                : chosen
                  ? `New games start with you as ${nameOf(chosen)}.`
                  : "New games start with you watching."
            }
            onChoose={(defaultUserCharacter) => set({ defaultUserCharacter })}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className={LABEL}>Starts active</span>
          <StartsActive draft={draft} disabled={locked} set={set} />
        </div>
      </SettingsSection>

      <SaveBar
        dirty={dirty}
        saving={saving}
        onDiscard={() => setDraft(saved)}
      />
    </form>
  );
}

export function GeneralSettings() {
  const { enabled, data, error, save, setPicture } = useGeneral();
  return (
    <SettingsPage
      title="General"
      description="What this world is called, who answers in its console, and how a new game starts."
    >
      {!enabled ? (
        <Unavailable
          requires={["general"]}
          title="General settings need a live Gateway"
        />
      ) : data ? (
        <GeneralForm
          // A new picture leaves the form's unsaved edits alone.
          key={JSON.stringify({ ...data, pictures: undefined })}
          saved={data}
          onSave={save}
          pictures={
            <WorldPictures pictures={data.pictures} onChange={setPicture} />
          }
        />
      ) : error ? (
        <Callout tone="danger" title="Couldn't load these settings">
          {error.message}
        </Callout>
      ) : (
        <Note>Loading…</Note>
      )}
    </SettingsPage>
  );
}
