import {
  isProviderAvailable,
  resolveProjectProviderInstanceEnabled,
  type ModelSelection,
  type OrchestrationV2FallbackExhaustedEntry,
  type OrchestrationV2LimitRecovery,
  type OrchestrationV2LimitRecoveryFallback,
  type ProjectId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { exhaustedUsageWindow, pickEarliestQuotaReset } from "@t3tools/shared/usageLimits";

export interface ThreadFallbackPresentation {
  readonly phase: "active_hop" | "exhausted";
  readonly originModelSelection: ModelSelection;
  readonly hopCount: number;
  readonly totalFallbacks: number;
  readonly exhausted: ReadonlyArray<OrchestrationV2FallbackExhaustedEntry>;
  readonly resumeModelSelection: ModelSelection | null;
  readonly earliestResetAt: string | null;
}

/**
 * Derive display state for a thread's quota fallback wave (either actively continuing on a
 * fallback hop or exhausted and waiting/snoozed until the earliest reset).
 */
export function deriveThreadFallbackState(input: {
  readonly limitRecovery?: OrchestrationV2LimitRecovery | null | undefined;
  readonly limitFallback?: OrchestrationV2LimitRecoveryFallback | null | undefined;
  readonly fallbackChainLength: number;
  readonly nowMs: number;
}): ThreadFallbackPresentation | null {
  const wave = input.limitFallback ?? input.limitRecovery?.fallback ?? null;
  if (wave === null) return null;
  const earliest = pickEarliestQuotaReset(wave.exhausted, input.nowMs);
  const earliestResetAt = earliest?.resetAt ?? input.limitRecovery?.resetAt ?? null;
  const resumeModelSelection =
    wave.resumeModelSelection ?? earliest?.modelSelection ?? wave.originModelSelection;
  return {
    phase: wave.chainExhausted ? "exhausted" : "active_hop",
    originModelSelection: wave.originModelSelection,
    hopCount: wave.hopCount,
    totalFallbacks: Math.max(input.fallbackChainLength, wave.hopCount),
    exhausted: wave.exhausted,
    resumeModelSelection,
    earliestResetAt,
  };
}

export type FallbackRowQuotaStatus =
  | { readonly kind: "available"; readonly maxUsedPercent: number | null }
  | {
      readonly kind: "near_limit";
      readonly maxUsedPercent: number;
      readonly resetsAt: string | null;
    }
  | { readonly kind: "exhausted"; readonly resetsAt: string | null }
  | { readonly kind: "disabled" }
  | { readonly kind: "unavailable" };

const NEAR_LIMIT_THRESHOLD_PERCENT = 85;

/** Compute a live status indicator for one row in the fallback chain editor. */
export function resolveFallbackRowQuotaStatus(input: {
  readonly selection: ModelSelection;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: ServerSettings;
  readonly projectId: ProjectId | null;
  readonly nowMs: number;
}): FallbackRowQuotaStatus {
  const { selection, providers, settings, projectId, nowMs } = input;
  if (!resolveProjectProviderInstanceEnabled(settings, projectId, selection.instanceId)) {
    return { kind: "disabled" };
  }
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  if (
    !provider ||
    !provider.enabled ||
    !provider.installed ||
    provider.auth.status === "unauthenticated" ||
    !isProviderAvailable(provider)
  ) {
    return { kind: "unavailable" };
  }
  const exhausted = exhaustedUsageWindow(provider, nowMs, selection.model);
  if (exhausted) {
    return { kind: "exhausted", resetsAt: exhausted.resetsAt ?? null };
  }
  const matchingWindows = (provider.usageLimits?.windows ?? []).filter(
    (window) =>
      (window.modelIds === undefined || window.modelIds.includes(selection.model)) &&
      (window.providerIds === undefined ||
        window.providerIds.includes(selection.model.split("/")[0] ?? "")),
  );
  let highestPercent: number | null = null;
  let highestResetsAt: string | null = null;
  for (const window of matchingWindows) {
    if (typeof window.usedPercent !== "number") continue;
    if (highestPercent === null || window.usedPercent > highestPercent) {
      highestPercent = window.usedPercent;
      highestResetsAt = window.resetsAt ?? null;
    }
  }
  if (highestPercent !== null && highestPercent >= NEAR_LIMIT_THRESHOLD_PERCENT) {
    return {
      kind: "near_limit",
      maxUsedPercent: Math.round(highestPercent),
      resetsAt: highestResetsAt,
    };
  }
  return {
    kind: "available",
    maxUsedPercent: highestPercent === null ? null : Math.round(highestPercent),
  };
}

function quotaPoolSignature(provider: ServerProvider | undefined, model: string): string {
  const instance = provider?.instanceId ?? "unknown";
  switch (provider?.driver) {
    case "antigravity": {
      const family = model.match(/^(gemini|claude|gpt)-/)?.[1];
      return `${instance}:${family === "gemini" ? "gemini" : "3p"}`;
    }
    case "cursor":
      return `${instance}:${/^(auto|default|grok|composer)/.test(model) ? "auto" : "api"}`;
    case "opencode":
      return `${instance}:${model.startsWith("opencode-go/") ? "go" : "default"}`;
    default:
      return instance;
  }
}

/**
 * Returns true if `candidate` shares the same provider instance and quota pool as an earlier
 * model (such as the primary default model or an earlier fallback row).
 */
export function sharesQuotaPoolWithEarlierSelection(
  candidate: ModelSelection,
  earlier: ReadonlyArray<ModelSelection>,
  providers: ReadonlyArray<ServerProvider>,
): boolean {
  const provider = providers.find((entry) => entry.instanceId === candidate.instanceId);
  if (!provider) return false;
  const targetPool = quotaPoolSignature(provider, candidate.model);
  return earlier.some((previous) => {
    if (previous.instanceId !== candidate.instanceId) return false;
    return quotaPoolSignature(provider, previous.model) === targetPool;
  });
}
