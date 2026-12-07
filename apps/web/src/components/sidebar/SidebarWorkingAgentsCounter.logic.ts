import {
  isThreadActivelyWorking,
  type ThreadActivelyWorkingInput,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";

import type { ProviderInstanceEntry } from "../../providerInstances";

export type WorkingAgentThreadInput = ThreadActivelyWorkingInput & {
  readonly environmentId: EnvironmentId;
  readonly modelSelection: { readonly instanceId: ProviderInstanceId };
};

export type WorkingAgentProviderEntry = Pick<
  ProviderInstanceEntry,
  "driverKind" | "displayName" | "accentColor" | "acpRegistryAgentId" | "acpRegistryIconUrl"
>;

export interface ActiveWorkingProviderCounter {
  readonly key: string;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly count: number;
}

function providerCounterKey(entry: WorkingAgentProviderEntry): string {
  if (entry.driverKind === "acpRegistry") {
    return `${entry.driverKind}:${entry.acpRegistryAgentId ?? entry.acpRegistryIconUrl ?? entry.displayName}`;
  }
  return entry.driverKind;
}

/**
 * Counts currently actively-executing agents grouped by provider.
 * Threads waiting on scheduled/background tasks, thread waits, or user input are excluded.
 */
export function deriveActiveWorkingProviderCounters(
  threads: ReadonlyArray<WorkingAgentThreadInput>,
  providerEntriesByEnvironment: ReadonlyMap<string, ReadonlyMap<string, WorkingAgentProviderEntry>>,
): ReadonlyArray<ActiveWorkingProviderCounter> {
  const byKey = new Map<string, ActiveWorkingProviderCounter>();

  for (const thread of threads) {
    if (!isThreadActivelyWorking(thread)) continue;
    const instanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
    const providerEntry =
      providerEntriesByEnvironment.get(thread.environmentId)?.get(instanceId) ?? null;
    if (providerEntry === null) continue;

    const key = providerCounterKey(providerEntry);
    const existing = byKey.get(key);
    if (existing) {
      byKey.set(key, { ...existing, count: existing.count + 1 });
    } else {
      byKey.set(key, {
        key,
        driverKind: providerEntry.driverKind,
        displayName: providerEntry.displayName,
        accentColor: providerEntry.accentColor,
        acpRegistryAgentId: providerEntry.acpRegistryAgentId,
        acpRegistryIconUrl: providerEntry.acpRegistryIconUrl,
        count: 1,
      });
    }
  }

  return [...byKey.values()].sort(
    (left, right) =>
      left.displayName.localeCompare(right.displayName) || left.key.localeCompare(right.key),
  );
}
