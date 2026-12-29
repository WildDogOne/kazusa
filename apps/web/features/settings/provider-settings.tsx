"use client";

import {
  CUSTOM_PROVIDER_IDS,
  type ModelProviderStatus,
  type ProviderSummary,
} from "@kazusa/client";
import {
  EllipsisIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import {
  useDecisionModels,
  useEmbeddingModels,
  useVoiceModels,
} from "@/hooks/use-model-roles";
import { useModels } from "@/hooks/use-models";
import { useProviders } from "@/hooks/use-providers";
import { useFormatters } from "@/lib/i18n/format";
import { lookUpModels } from "@/lib/source/models/http";
import { Button, IconButton } from "@/ui/button";
import { CommandDialog, CommandGroup, CommandItem } from "@/ui/command";
import { AlertDialog, AlertPanel } from "@/ui/dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/ui/menu";
import { Note } from "@/ui/note";
import {
  Callout,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from "@/ui/settings";
import { SwitchRow } from "@/ui/switch";
import { toast } from "@/ui/toast";
import { CustomProviderDialog } from "./custom-provider-dialog";
import { failureText } from "./model-labels";
import { ProviderKeyDialog, shortAddress } from "./provider-key-dialog";
import { ProviderMark } from "./provider-mark";
import { removalNote, runsLine, useProviderUses } from "./provider-uses";

const FRESH_MS = 1600;

type Status = ModelProviderStatus["status"];

interface Row {
  readonly provider: ProviderSummary;
  readonly models: number;
  readonly status: Status | undefined;
}

export interface ProviderProblemMessages {
  readonly authRejectedLabel: string;
  readonly authRejectedDetail: string;
  readonly unavailableLabel: string;
  readonly unavailableDetail: string;
  readonly unavailableDetailAt: (address: string) => string;
  readonly noModelsLabel: string;
  readonly noModelsLocal: (label: string) => string;
  readonly noModelsLocalAt: (label: string, address: string) => string;
  readonly noModelsRemote: string;
}

/** What's wrong with a provider, in a word or two and in full. */
export function providerProblem(
  { provider, models, status }: Row,
  messages: ProviderProblemMessages,
): readonly [label: string, detail: string] | undefined {
  const address = provider.address ? shortAddress(provider.address) : undefined;
  if (status === "auth-rejected")
    return [messages.authRejectedLabel, messages.authRejectedDetail];
  if (status === "unavailable")
    return [
      messages.unavailableLabel,
      address
        ? messages.unavailableDetailAt(address)
        : messages.unavailableDetail,
    ];
  if (models > 0) return undefined;
  return [
    messages.noModelsLabel,
    provider.local
      ? address
        ? messages.noModelsLocalAt(provider.label, address)
        : messages.noModelsLocal(provider.label)
      : messages.noModelsRemote,
  ];
}

function ConnectedRow({
  row,
  uses,
  fresh,
  onEdit,
  onRemove,
}: {
  row: Row;
  uses: readonly string[] | undefined;
  fresh: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const t = useTranslations("settingsPages.providers");
  const { list } = useFormatters();
  const { provider, models } = row;
  const problem = providerProblem(row, {
    authRejectedLabel: t("problem.authRejectedLabel"),
    authRejectedDetail: t("problem.authRejectedDetail"),
    unavailableLabel: t("problem.unavailableLabel"),
    unavailableDetail: t("problem.unavailableDetail"),
    unavailableDetailAt: (address) =>
      t("problem.unavailableDetailAt", { address }),
    noModelsLabel: t("problem.noModelsLabel"),
    noModelsLocal: (label) => t("problem.noModelsLocal", { label }),
    noModelsLocalAt: (label, address) =>
      t("problem.noModelsLocalAt", { label, address }),
    noModelsRemote: t("problem.noModelsRemote"),
  });

  const originText = (() => {
    if (provider.key === "env") return t("row.originEnv");
    if (provider.key === "config") return t("row.originConfig");
    if (provider.key === "none") return t("row.originNone");
    const address = provider.address && shortAddress(provider.address);
    return address?.startsWith(provider.label) ? undefined : address;
  })();

  const runs = runsLine(uses, {
    runs: (names) => t("uses.runs", { uses: names }),
    notUsedYet: t("uses.notUsedYet"),
    list,
  });

  return (
    <SettingsRow
      fresh={fresh}
      icon={
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-ui-tint text-ui-ink">
          <ProviderMark provider={provider.id} className="size-4" />
        </span>
      }
      title={provider.label}
      detail={problem?.[1] ?? [runs, originText].filter(Boolean).join(" · ")}
      action={
        <>
          {problem ? (
            <span className="text-xs font-semibold text-ui-danger">
              {problem[0]}
            </span>
          ) : (
            <span className="text-xs text-ui-soft tabular-nums">
              {t("row.modelsCount", { count: models })}
            </span>
          )}
          {provider.key === "profile" ? (
            <Menu>
              <MenuTrigger
                render={
                  <IconButton
                    label={t("row.optionsAriaLabel", { label: provider.label })}
                    size="sm"
                  />
                }
              >
                <EllipsisIcon aria-hidden />
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem icon={<PencilIcon aria-hidden />} onSelect={onEdit}>
                  {t("row.edit")}
                </MenuItem>
                <MenuItem
                  danger
                  icon={<Trash2Icon aria-hidden />}
                  onSelect={onRemove}
                >
                  {t("row.remove")}
                </MenuItem>
              </MenuContent>
            </Menu>
          ) : null}
        </>
      }
    />
  );
}

/** Every provider not connected yet, found by typing, or one by its address. */
function AddProviderDialog({
  open,
  onOpenChange,
  providers,
  onPick,
  onCustom,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providers: readonly ProviderSummary[];
  onPick: (provider: ProviderSummary) => void;
  /** Absent when there is no room for another. */
  onCustom: (() => void) | undefined;
}) {
  const t = useTranslations("settingsPages.providers.addDialog");
  const groups = [
    [t("groupLocal"), providers.filter((provider) => provider.local)],
    [t("groupOnline"), providers.filter((provider) => !provider.local)],
  ] as const;
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("title")}
      label={t("searchLabel")}
      placeholder={t("searchPlaceholder")}
      empty={
        <span className="flex flex-col items-center gap-3">
          {t("empty")}
          {onCustom ? (
            <Button
              type="button"
              tone="soft"
              size="sm"
              icon={<ServerIcon aria-hidden />}
              onClick={onCustom}
            >
              {t("addByAddress")}
            </Button>
          ) : null}
        </span>
      }
    >
      {onCustom ? (
        <CommandGroup label={t("groupOwn")}>
          <CommandItem
            value="custom"
            label={t("customLabel")}
            keywords={[
              "custom",
              "own",
              "local",
              "server",
              "vllm",
              "llama.cpp",
              "koboldcpp",
              "tabbyapi",
              "endpoint",
              "proxy",
            ]}
            hint={t("customHint")}
            icon={<ServerIcon aria-hidden />}
            onSelect={onCustom}
          >
            {t("customLabel")}
          </CommandItem>
        </CommandGroup>
      ) : null}
      {groups.map(([label, group]) =>
        group.length ? (
          <CommandGroup key={label} label={label}>
            {group.map((provider) => (
              <CommandItem
                key={provider.id}
                value={provider.id}
                label={provider.label}
                keywords={[provider.id]}
                hint={provider.speech ? t("voicesHint") : undefined}
                icon={
                  <ProviderMark
                    provider={provider.id}
                    className="text-ui-soft"
                  />
                }
                onSelect={() => onPick(provider)}
              >
                {provider.label}
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null,
      )}
    </CommandDialog>
  );
}

type Shown =
  | { readonly dialog: "add" | "custom" }
  | {
      readonly dialog: "key" | "custom" | "remove";
      readonly provider: ProviderSummary;
    };

/**
 * Every provider with its models, and those connected. `phase` is `none` once
 * it is certain there are none, so nothing invites a first one for a moment.
 */
export function useProviderRows() {
  const providers = useProviders();
  const { data: catalog, error } = useModels();
  const decision = useDecisionModels();
  const embedding = useEmbeddingModels();
  const voice = useVoiceModels();

  const rows = useMemo(() => {
    const counts = new Map<string, Set<string>>();
    for (const model of [
      ...(catalog?.models ?? []),
      ...(decision.data?.options ?? []),
      ...(embedding.data?.options ?? []),
      ...(voice.data?.options ?? []),
    ]) {
      if (!model.available) continue;
      const refs = counts.get(model.provider);
      if (refs) refs.add(model.ref);
      else counts.set(model.provider, new Set([model.ref]));
    }
    const statuses = new Map(
      catalog?.providers.map((entry) => [entry.provider, entry.status]),
    );
    return (providers.data?.providers ?? []).map((provider): Row => ({
      provider,
      models: counts.get(provider.id)?.size ?? 0,
      status: statuses.get(provider.id),
    }));
  }, [catalog, decision.data, embedding.data, voice.data, providers.data]);

  const connected = rows.filter(
    (row) => row.provider.key !== "none" || row.models > 0,
  );
  // A provider written by hand in openclaw.json has no row, only its models.
  const usable = catalog?.models.some((model) => model.available);
  const phase: "loading" | "none" | "ready" =
    connected.length || usable || (providers.error && !providers.data)
      ? "ready"
      : providers.data && (catalog || error)
        ? "none"
        : "loading";
  return { rows, connected, phase };
}

export function ProviderSettings() {
  const t = useTranslations("settingsPages.providers");
  const { list } = useFormatters();
  const providers = useProviders();
  const { refreshing, refresh } = useModels();
  const { rows, connected, phase } = useProviderRows();
  const uses = useProviderUses();
  const [shown, setShown] = useState<Shown>();
  const [fresh, setFresh] = useState<string>();
  const [pausing, setPausing] = useState(false);

  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => setFresh(undefined), FRESH_MS);
    return () => clearTimeout(timer);
  }, [fresh]);

  const addable = rows
    .filter((row) => !connected.includes(row))
    .map((row) => row.provider);
  const roomForOwn =
    rows.filter((row) => row.provider.custom).length <
    CUSTOM_PROVIDER_IDS.length;
  const provider = shown && "provider" in shown ? shown.provider : undefined;
  const close = (open: boolean) => {
    if (!open) setShown(undefined);
  };

  const remove = async (gone: ProviderSummary) => {
    setShown(undefined);
    try {
      await providers.removeKey(gone.id);
    } catch (error) {
      toast.error(t("removeFailed", { label: gone.label }), {
        description: failureText(error),
      });
    }
  };

  const addButton = (
    <Button
      tone="primary"
      size="sm"
      icon={<PlusIcon aria-hidden />}
      onClick={() => setShown({ dialog: "add" })}
    >
      {t("addButton")}
    </Button>
  );

  return (
    <SettingsSection
      title={t("title")}
      description={t("description")}
      action={
        connected.length ? (
          <div className="flex items-center gap-1.5">
            <IconButton
              label={t("refreshModels")}
              size="sm"
              pending={refreshing}
              onClick={() => void refresh()}
            >
              <RefreshCwIcon aria-hidden />
            </IconButton>
            {addButton}
          </div>
        ) : undefined
      }
    >
      {providers.error && !providers.data ? (
        <Callout tone="danger" title={t("loadErrorTitle")}>
          {providers.error.message}
        </Callout>
      ) : !providers.data || phase === "loading" ? (
        <Note>{t("loading")}</Note>
      ) : connected.length ? (
        <SettingsGroup>
          {connected.map((row) => (
            <ConnectedRow
              key={row.provider.id}
              row={row}
              uses={uses.get(row.provider.id)}
              fresh={fresh === row.provider.id}
              onEdit={() =>
                setShown({
                  dialog: row.provider.custom ? "custom" : "key",
                  provider: row.provider,
                })
              }
              onRemove={() =>
                setShown({ dialog: "remove", provider: row.provider })
              }
            />
          ))}
          <li>
            <SwitchRow
              grouped
              label={t("pauseOnProblem.label")}
              hint={t("pauseOnProblem.hint")}
              checked={providers.data.pauseOnProblem}
              // One write at a time, so the last press is the one that stays.
              disabled={pausing}
              onCheckedChange={(enabled) => {
                setPausing(true);
                void providers
                  .setPause(enabled)
                  .catch((error: unknown) =>
                    toast.error(t("pauseOnProblem.error"), {
                      description: failureText(error),
                    }),
                  )
                  .finally(() => setPausing(false));
              }}
            />
          </li>
        </SettingsGroup>
      ) : (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-ui-line px-4 py-8 text-center">
          <p className="text-sm text-balance text-ui-soft">
            {phase === "none" ? t("emptyNone") : t("emptyByHand")}
          </p>
          {addButton}
        </div>
      )}

      <AddProviderDialog
        open={shown?.dialog === "add"}
        onOpenChange={close}
        providers={addable}
        onPick={(picked) => setShown({ dialog: "key", provider: picked })}
        onCustom={roomForOwn ? () => setShown({ dialog: "custom" }) : undefined}
      />
      <ProviderKeyDialog
        open={shown?.dialog === "key"}
        provider={provider}
        onOpenChange={close}
        onSave={async (connection) => {
          if (!provider) return;
          await providers.saveKey({ provider: provider.id, ...connection });
          setFresh(provider.id);
        }}
      />
      <CustomProviderDialog
        open={shown?.dialog === "custom"}
        provider={provider}
        onOpenChange={close}
        onLookUp={lookUpModels}
        onSave={async (payload) => {
          setFresh((await providers.saveCustom(payload)).id);
        }}
      />
      <AlertDialog open={shown?.dialog === "remove"} onOpenChange={close}>
        <AlertPanel
          danger
          title={
            provider
              ? t("removeDialog.title", { label: provider.label })
              : t("removeDialog.titleFallback")
          }
          description={
            provider
              ? removalNote(
                  uses.get(provider.id),
                  provider.custom !== undefined,
                  {
                    removalRuns: (names) =>
                      t("uses.removalRuns", { uses: names }),
                    removalRunsOwn: (names) =>
                      t("uses.removalRunsOwn", { uses: names }),
                    removalUnused: t("uses.removalUnused"),
                    removalUnusedOwn: t("uses.removalUnusedOwn"),
                    list,
                  },
                )
              : ""
          }
          agentConfirm={
            provider
              ? t("removeDialog.agentConfirm", { label: provider.label })
              : t("removeDialog.agentConfirmFallback")
          }
          onConfirm={() => provider && void remove(provider)}
        />
      </AlertDialog>
    </SettingsSection>
  );
}
