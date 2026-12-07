import {
  MAX_FALLBACK_MODEL_SELECTIONS,
  type ModelSelection,
  type ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  resolveFallbackRowQuotaStatus,
  sharesQuotaPoolWithEarlierSelection,
  type FallbackRowQuotaStatus,
} from "@t3tools/client-runtime/state/fallback-chain";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import {
  dedupeFallbackModelSelections,
  fallbackModelSelectionKey,
  resolveFallbackModelSelections,
} from "@t3tools/shared/serverSettings";
import { useGT } from "gt-react";

import { useNowMinute } from "./useNowMinute";
import { getCustomModelOptionsByInstance } from "../modelSelection";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "../providerInstances";
import { useEnvironmentProviders, useEnvironments } from "../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../state/server";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { useScopedModelDisabledReason } from "../components/settings/useScopedModelAvailability";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../components/settings/useScopedSettings";

export interface FallbackModelChainItem {
  readonly key: string;
  readonly index: number;
  readonly selection: ModelSelection;
  readonly entry: ProviderInstanceEntry | undefined;
  readonly modelOptions: ReturnType<typeof getCustomModelOptionsByInstance>;
  readonly quotaStatus: FallbackRowQuotaStatus;
  readonly sharesQuotaPool: boolean;
  readonly disabledReason: string | null;
}

export interface UseFallbackModelChainResult {
  readonly items: ReadonlyArray<FallbackModelChainItem>;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly environmentId: ReturnType<typeof useSettingsScope>["target"] extends infer T
    ? T extends { readonly environmentId: infer E }
      ? E | null
      : null
    : null;
  readonly mixed: boolean;
  readonly canAdd: boolean;
  readonly maxItems: number;
  readonly isModified: boolean;
  readonly modelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
  readonly suggestNextCandidate: () => ModelSelection | null;
  readonly append: (selection?: ModelSelection) => { readonly error?: string };
  readonly updateModel: (
    index: number,
    instanceId: ProviderInstanceId,
    model: string,
  ) => { readonly error?: string };
  readonly updateOptions: (
    index: number,
    options: ReadonlyArray<ProviderOptionSelection> | undefined,
  ) => void;
  readonly move: (fromIndex: number, toIndex: number) => void;
  readonly remove: (index: number) => void;
  readonly reset: () => void;
}

/**
 * Manages the ordered quota fallback model chain (with per-entry effort/trait options)
 * for the active Settings scope (environment or project).
 */
export function useFallbackModelChain(options?: {
  readonly primarySelection?: ModelSelection | null;
  readonly nowMs?: number;
}): UseFallbackModelChainResult {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const { target } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();

  const representative = target
    ? environments.find((environment) => environment.environmentId === target.environmentId)
    : undefined;
  const providers =
    (representative?.serverConfig
      ? providersByEnvironment.get(representative.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const projectId = target?.projectId ?? null;
  const entries = providerInstanceEntriesFor(providers, settings, projectId);
  const modelDisabledReason = useScopedModelDisabledReason(settings, entries);
  const mixed = useScopedSettingsMixed(["fallbackModelSelections", "fallbackModelSelection"]);
  const chain = resolveFallbackModelSelections(settings);
  const nowMs = options?.nowMs ?? Date.parse(`${nowMinute}:00Z`);
  const primarySelection = options?.primarySelection ?? settings.defaultModelSelection ?? null;

  const items: ReadonlyArray<FallbackModelChainItem> = chain.map((selection, index) => {
    const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
    const earlier = [...(primarySelection ? [primarySelection] : []), ...chain.slice(0, index)];
    return {
      key: fallbackModelSelectionKey(selection),
      index,
      selection,
      entry,
      modelOptions: getCustomModelOptionsByInstance(
        settings,
        providers,
        selection.instanceId,
        selection.model,
      ),
      quotaStatus: resolveFallbackRowQuotaStatus({
        selection,
        providers,
        settings,
        projectId,
        nowMs,
      }),
      sharesQuotaPool: sharesQuotaPoolWithEarlierSelection(selection, earlier, providers),
      disabledReason: modelDisabledReason(selection.instanceId, selection.model),
    };
  });

  const commit = (next: ReadonlyArray<ModelSelection>) => {
    const normalized = dedupeFallbackModelSelections(next);
    updateSettings({
      fallbackModelSelections: normalized,
      fallbackModelSelection: normalized[0] ?? null,
    });
  };

  const suggestNextCandidate = (): ModelSelection | null => {
    const usedKeys = new Set<string>(chain.map(fallbackModelSelectionKey));
    const usedInstances = new Set<string>(chain.map((selection) => selection.instanceId));
    if (primarySelection) {
      usedKeys.add(fallbackModelSelectionKey(primarySelection));
      usedInstances.add(primarySelection.instanceId);
    }

    // Prefer a healthy model on a different provider instance first, then any remaining usable model.
    const passes = [true, false] as const;
    for (const preferDistinctInstance of passes) {
      for (const entry of entries) {
        if (preferDistinctInstance && usedInstances.has(entry.instanceId)) continue;
        for (const model of entry.models) {
          const candidate: ModelSelection = {
            instanceId: entry.instanceId,
            model: model.slug,
          };
          if (usedKeys.has(fallbackModelSelectionKey(candidate))) continue;
          if (modelDisabledReason(candidate.instanceId, candidate.model) !== null) continue;
          return candidate;
        }
      }
    }
    return null;
  };

  const append = (selection?: ModelSelection): { readonly error?: string } => {
    if (chain.length >= MAX_FALLBACK_MODEL_SELECTIONS) {
      return {
        error: gt`Maximum of ${{ max: MAX_FALLBACK_MODEL_SELECTIONS }} fallback models reached.`,
      };
    }
    const nextCandidate = selection ?? suggestNextCandidate();
    if (!nextCandidate) {
      return { error: gt`No additional enabled models are available to add.` };
    }
    const reason = modelDisabledReason(nextCandidate.instanceId, nextCandidate.model);
    if (reason) return { error: reason };
    const candidateKey = fallbackModelSelectionKey(nextCandidate);
    if (chain.some((existing) => fallbackModelSelectionKey(existing) === candidateKey)) {
      return { error: gt`This model is already in the fallback chain.` };
    }
    commit([...chain, nextCandidate]);
    return {};
  };

  const updateModel = (
    index: number,
    instanceId: ProviderInstanceId,
    model: string,
  ): { readonly error?: string } => {
    const current = chain[index];
    if (!current) return {};
    const reason = modelDisabledReason(instanceId, model);
    if (reason) return { error: reason };
    const nextKey = fallbackModelSelectionKey({ instanceId, model });
    const duplicateIndex = chain.findIndex(
      (existing, existingIndex) =>
        existingIndex !== index && fallbackModelSelectionKey(existing) === nextKey,
    );
    if (duplicateIndex !== -1) {
      return { error: gt`This model is already listed in the fallback chain.` };
    }
    const updated = pickModelSelection(current, instanceId, model);
    const next = [...chain];
    next[index] = updated;
    commit(next);
    return {};
  };

  const updateOptions = (
    index: number,
    nextOptions: ReadonlyArray<ProviderOptionSelection> | undefined,
  ) => {
    const current = chain[index];
    if (!current) return;
    const next = [...chain];
    next[index] = createModelSelection(current.instanceId, current.model, nextOptions);
    commit(next);
  };

  const move = (fromIndex: number, toIndex: number) => {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= chain.length ||
      toIndex >= chain.length
    ) {
      return;
    }
    const next = [...chain];
    const [moved] = next.splice(fromIndex, 1);
    if (!moved) return;
    next.splice(toIndex, 0, moved);
    commit(next);
  };

  const remove = (index: number) => {
    if (index < 0 || index >= chain.length) return;
    commit(chain.filter((_, itemIndex) => itemIndex !== index));
  };

  const reset = () => {
    commit([]);
  };

  return {
    items,
    entries,
    providers,
    environmentId: representative?.environmentId ?? null,
    mixed,
    canAdd: chain.length < MAX_FALLBACK_MODEL_SELECTIONS && suggestNextCandidate() !== null,
    maxItems: MAX_FALLBACK_MODEL_SELECTIONS,
    isModified: mixed || chain.length > 0,
    modelDisabledReason,
    suggestNextCandidate,
    append,
    updateModel,
    updateOptions,
    move,
    remove,
    reset,
  };
}
