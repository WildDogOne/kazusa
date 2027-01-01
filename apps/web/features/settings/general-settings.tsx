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
import { shortName, shortVersion } from "@/lib/format";
import { worldPictureUrl } from "@/lib/source/general/http";
import { useSources } from "@/lib/source/provider";
import { Button } from "@/ui/button";
import { Dialog, DialogClose, DialogPanel } from "@/ui/dialog";
import { DateField, TextareaField, TextField } from "@/ui/field";
import { Note } from "@/ui/note";
import { Segmented, SegmentedItem } from "@/ui/segmented";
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
import { startNow } from "../setup/start-time-picker";
import { DropTile, PictureTile } from "../wiki/pictures";
import { Unavailable } from "./unavailable";

const LABEL = "text-sm font-bold text-ui-ink";

export const WORLD_PICTURES = {
  types: WORLD_PICTURE_TYPES,
  maxBytes: WORLD_MAX_PICTURE_BYTES,
};

const PICTURES = [
  { kind: "cover", aspect: "aspect-video" },
  { kind: "avatar", aspect: "aspect-square" },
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
  const t = useTranslations("settingsPages.general");
  const { canManage } = useAccess();
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-[minmax(0,1fr)_7rem] items-start gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
        {PICTURES.map(({ kind, aspect }) => {
          const version = pictures[kind];
          return version ? (
            <PictureTile
              key={kind}
              url={worldPictureUrl(kind, version)}
              name={t(`world.pictures.${kind}.name`)}
              what={t(`world.pictures.${kind}.what`)}
              aspect={aspect}
              editable={canManage}
              limits={WORLD_PICTURES}
              onReplace={(file) => onChange(kind, file)}
              onRemove={() => onChange(kind, null)}
            />
          ) : canManage ? (
            <DropTile
              key={kind}
              label={t(`world.pictures.${kind}.add`)}
              aspect={aspect}
              limits={WORLD_PICTURES}
              onFile={(file) => onChange(kind, file)}
            />
          ) : null;
        })}
      </div>
      <p className="text-xs leading-relaxed text-pretty text-ui-soft">
        {t("world.picturesHint")}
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
    "defaultStartDate",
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

/**
 * A setting picked in a dialog: the row says what it is now, Change opens the
 * picker on a copy, and Confirm keeps it.
 */
function DialogRow<T>({
  changeLabel,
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
  changeLabel: string;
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
  const t = useTranslations("settingsPages.general");
  const ui = useTranslations("ui");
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
              aria-label={changeLabel}
              onClick={() => setPicked({ value })}
            >
              {t("change")}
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
                  {ui("cancel")}
                </DialogClose>
                <Button
                  tone="primary"
                  disabled={blocked(picked.value)}
                  onClick={() => {
                    onChoose(picked.value);
                    setPicked(null);
                  }}
                >
                  {ui("confirm")}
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
  changeLabel,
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
  changeLabel: string;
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
  const t = useTranslations("settingsPages.general");
  const cast = useCast();
  const find = (id: string) => cast.find((one) => one.id === id);
  const chosen = value === null ? undefined : find(value);
  return (
    <DialogRow
      changeLabel={changeLabel}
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
          group={t("charactersGroup")}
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
  const t = useTranslations("settingsPages.general");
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
      changeLabel={t("newGames.startsActiveChangeAriaLabel")}
      icon={<NobodyMark icon={<UsersIcon />} />}
      title={t("newGames.startsActiveCount", { count: active.size })}
      detail={t("newGames.startsActiveDetail")}
      value={active}
      disabled={disabled}
      dialog={{
        title: t("newGames.startsActiveLabel"),
        description: t("newGames.startsActiveDescription"),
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

const STARTS = ["today", "year", "date"] as const;

/** The day a new game starts on. Its time is never asked: the player's own. */
function StartDate({
  value,
  disabled,
  onChange,
}: {
  value: string | null;
  disabled: boolean;
  onChange: (day: string | null) => void;
}) {
  const t = useTranslations("settingsPages.general.newGames.startDate");
  const kind = value === null ? "today" : value.length > 4 ? "date" : "year";
  /** The day in the field when another kind was picked, to come back to. */
  const [left, setLeft] = useState<string>();
  /** The day itself: `value`, or the rest of it from `left`, else today. */
  const day =
    value === null && left
      ? left
      : startNow(
          value ?? undefined,
          left ? new Date(`${left}T12:00`) : undefined,
        ).split("T")[0];
  return (
    <div className="flex flex-col gap-1.5">
      <span className={LABEL}>{t("label")}</span>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented<(typeof STARTS)[number]>
          aria-label={t("label")}
          value={kind}
          disabled={disabled}
          onValueChange={(next) => {
            if (value !== null) setLeft(day);
            if (next === "today") onChange(null);
            else if (next) onChange(next === "year" ? day.slice(0, 4) : day);
          }}
        >
          {STARTS.map((one) => (
            <SegmentedItem key={one} value={one}>
              {t(`kinds.${one}.label`)}
            </SegmentedItem>
          ))}
        </Segmented>
        {kind === "today" ? null : (
          <DateField
            // Another kind is another field: neither keeps what was half typed.
            key={kind}
            label={t(`kinds.${kind}.label`)}
            labelHidden
            yearOnly={kind === "year"}
            value={kind === "year" ? `${value}-01-01` : value}
            disabled={disabled}
            onValueChange={(date) => {
              if (date) onChange(kind === "year" ? date.slice(0, 4) : date);
            }}
          />
        )}
      </div>
      <p className="text-xs leading-relaxed text-pretty text-ui-soft">
        {t(`kinds.${kind}.hint`)}
      </p>
    </div>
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
  const t = useTranslations("settingsPages.general");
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
  const nameOf = (one: CharacterSummary) => shortName(one);
  const face = cast.find((one) => one.id === saved.systemAgent);

  const consoleNobody: Nobody = {
    group: t("console.nobody.group"),
    label: t("console.nobody.label"),
    sub: t("console.nobody.sub"),
    summary: t("console.nobody.summary"),
    icon: <TerminalIcon />,
  };

  const observerNobody: Nobody = {
    group: t("newGames.observer.group"),
    label: t("newGames.observer.label"),
    sub: t("newGames.observer.sub"),
    summary: t("newGames.observer.summary"),
    icon: <EyeIcon />,
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || !dirty || saving) return;
    setSaving(true);
    try {
      await onSave(change);
      toast.success(t("savedToast"));
    } catch (caught) {
      toast.error(t("saveFailedToast"), {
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
        title={t("world.title")}
        action={
          saved.version ? (
            <span className="text-xs font-bold text-ui-soft">
              {t("world.version", { version: shortVersion(saved.version) })}
            </span>
          ) : undefined
        }
      >
        <TextField
          label={t("world.nameLabel")}
          value={draft.displayName}
          disabled={locked}
          onValueChange={(displayName) => set({ displayName })}
        />
        <TextareaField
          label={t("world.descriptionLabel")}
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
        title={t("console.title")}
        description={t("console.description")}
      >
        <div className="flex flex-col gap-1.5">
          <span className={LABEL}>{t("console.operatorLabel")}</span>
          <CharacterRow
            label={t("console.operatorLabel")}
            changeLabel={t("console.changeAriaLabel")}
            description={t("console.operatorDescription")}
            nobody={consoleNobody}
            value={draft.systemAgent}
            disabled={locked}
            detail={(chosen) =>
              chosen
                ? t("console.detailChosen", { name: nameOf(chosen) })
                : t("console.detailNobody")
            }
            you={playing}
            blocked={(chosen) =>
              chosen !== undefined &&
              (chosen.id === playing ||
                chosen.id === draft.defaultUserCharacter)
            }
            outcome={(chosen) => {
              if (chosen && chosen.id === playing)
                return t("console.outcomeAlreadyPlaying", {
                  name: nameOf(chosen),
                });
              if (chosen && chosen.id === draft.defaultUserCharacter)
                return t("console.outcomeDefaultPlayer", {
                  name: nameOf(chosen),
                });
              if ((chosen?.id ?? null) === saved.systemAgent)
                return chosen
                  ? t("console.outcomeSameChosen", { name: nameOf(chosen) })
                  : t("console.outcomeSamePlain");
              if (chosen) {
                return face
                  ? t("console.outcomeTakeoverChosenFrom", {
                      name: nameOf(chosen),
                      previous: nameOf(face),
                    })
                  : t("console.outcomeTakeoverChosenFromPlain", {
                      name: nameOf(chosen),
                    });
              }
              return face
                ? t("console.outcomeTakeoverPlainFrom", {
                    previous: nameOf(face),
                  })
                : t("console.outcomeTakeoverPlainFromPlain");
            }}
            onChoose={(systemAgent) => set({ systemAgent })}
          />
        </div>
      </SettingsSection>

      <SettingsSection
        title={t("newGames.title")}
        description={t("newGames.description")}
      >
        <div className="flex flex-col gap-1.5">
          <span className={LABEL}>{t("newGames.playAsLabel")}</span>
          <CharacterRow
            label={t("newGames.playAsLabel")}
            changeLabel={t("newGames.playAsChangeAriaLabel")}
            description={t("newGames.playAsDescription")}
            nobody={observerNobody}
            value={draft.defaultUserCharacter}
            disabled={locked}
            detail={(chosen) =>
              chosen
                ? t("newGames.playAsDetailChosen", { name: nameOf(chosen) })
                : t("newGames.playAsDetailObserver")
            }
            you={playing}
            blocked={(chosen) =>
              chosen !== undefined && chosen.id === draft.systemAgent
            }
            outcome={(chosen) =>
              chosen && chosen.id === draft.systemAgent
                ? t("newGames.playAsOutcomeBlocked", { name: nameOf(chosen) })
                : chosen
                  ? t("newGames.playAsOutcomeChosen", { name: nameOf(chosen) })
                  : t("newGames.playAsOutcomeObserver")
            }
            onChoose={(defaultUserCharacter) => set({ defaultUserCharacter })}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className={LABEL}>{t("newGames.startsActiveLabel")}</span>
          <StartsActive draft={draft} disabled={locked} set={set} />
        </div>
        <StartDate
          value={draft.defaultStartDate}
          disabled={locked}
          onChange={(defaultStartDate) => set({ defaultStartDate })}
        />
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
  const t = useTranslations("settingsPages.general");
  const { enabled, data, error, save, setPicture } = useGeneral();
  return (
    <SettingsPage title={t("title")} description={t("description")}>
      {!enabled ? (
        <Unavailable requires={["general"]} title={t("unavailableTitle")} />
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
        <Callout tone="danger" title={t("loadErrorTitle")}>
          {error.message}
        </Callout>
      ) : (
        <Note>{t("loading")}</Note>
      )}
    </SettingsPage>
  );
}
