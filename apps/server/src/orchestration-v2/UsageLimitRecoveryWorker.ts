import {
  CommandId,
  MessageId,
  NonNegativeInt,
  type ModelSelection,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2FallbackExhaustedEntry,
  type OrchestrationV2LimitRecoveryFallback,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  fallbackModelSelectionKey,
  resolveFallbackModelSelections,
} from "@t3tools/shared/serverSettings";
import {
  pickEarliestQuotaReset,
  resolveModelFallbackChain,
  type SkippedFallbackCandidate,
} from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as QuotaFallbackHooks from "./QuotaFallbackHooks.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

export type QuotaFallbackStepPlan =
  | {
      readonly kind: "fallback_switch";
      readonly target: ModelSelection;
      readonly hopIndex: number;
      readonly chainLength: number;
      readonly nextWave: OrchestrationV2LimitRecoveryFallback;
      readonly skipped: ReadonlyArray<OrchestrationV2FallbackExhaustedEntry>;
    }
  | {
      readonly kind: "fallback_exhausted";
      readonly exhaustedWave: OrchestrationV2LimitRecoveryFallback;
      readonly earliestResetAt: string | null;
      readonly resumeModelSelection: ModelSelection | null;
    }
  | {
      readonly kind: "none";
    };

function skippedToExhaustedEntries(
  skipped: ReadonlyArray<SkippedFallbackCandidate>,
  recordedAt: string,
): ReadonlyArray<OrchestrationV2FallbackExhaustedEntry> {
  const entries: Array<OrchestrationV2FallbackExhaustedEntry> = [];
  for (const item of skipped) {
    if (item.reason === "same_as_primary" || item.reason === "already_tried") continue;
    entries.push({
      modelSelection: item.modelSelection,
      resetAt: item.resetAt,
      reason: item.reason,
      recordedAt,
    });
  }
  return entries;
}

function appendUniqueExhausted(
  existing: ReadonlyArray<OrchestrationV2FallbackExhaustedEntry>,
  additions: ReadonlyArray<OrchestrationV2FallbackExhaustedEntry>,
): ReadonlyArray<OrchestrationV2FallbackExhaustedEntry> {
  const byKey = new Map<string, OrchestrationV2FallbackExhaustedEntry>();
  for (const entry of existing) {
    byKey.set(fallbackModelSelectionKey(entry.modelSelection), entry);
  }
  for (const entry of additions) {
    const key = fallbackModelSelectionKey(entry.modelSelection);
    const prev = byKey.get(key);
    // Prefer runtime_limit over preflight/skip entries and prefer a concrete resetAt over null.
    if (
      prev === undefined ||
      (entry.reason === "runtime_limit" && prev.reason !== "runtime_limit") ||
      (prev.resetAt === null && entry.resetAt !== null)
    ) {
      byKey.set(key, entry);
    }
  }
  return [...byKey.values()];
}

/**
 * Pure planner for one quota-fallback step on a failed `usage_limit` thread.
 * Returns `fallback_switch` while an eligible untried fallback remains, `fallback_exhausted`
 * once every candidate in the chain has been exhausted or skipped, or `none` when auto-fallback
 * is disabled or the wave is already exhausted.
 */
export function planQuotaFallbackStep(input: {
  readonly thread: ProjectionStore.ProjectionLimitRecoveryCandidate;
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly nowMs: number;
  readonly runtimeCooldowns?: ReadonlyMap<string, string | null>;
  readonly extraExcludedKeys?: ReadonlySet<string>;
  readonly extraExhaustedEntries?: ReadonlyArray<OrchestrationV2FallbackExhaustedEntry>;
}): QuotaFallbackStepPlan {
  const { thread, settings, providers, nowMs } = input;
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null ||
    !settings.autoFallbackLimitedThreads ||
    thread.fallbackPolicy === "disabled"
  ) {
    return { kind: "none" };
  }
  const chain = resolveFallbackModelSelections(settings);
  if (chain.length === 0) return { kind: "none" };

  const existingWave = thread.limitFallback ?? thread.limitRecovery?.fallback ?? null;
  if (existingWave?.chainExhausted === true) {
    return { kind: "none" };
  }

  const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
  const originRunId = existingWave?.originRunId ?? thread.latestRunId;
  const originModelSelection = existingWave?.originModelSelection ?? thread.modelSelection;
  const currentHopCount = existingWave?.hopCount ?? 0;

  const currentFailedEntry: OrchestrationV2FallbackExhaustedEntry = {
    modelSelection: thread.modelSelection,
    resetAt: thread.usageLimitResetAt ?? null,
    runId: thread.latestRunId,
    reason: "runtime_limit",
    recordedAt: nowIso,
  };
  let exhausted = appendUniqueExhausted(existingWave?.exhausted ?? [], [
    currentFailedEntry,
    ...(input.extraExhaustedEntries ?? []),
  ]);

  const excludedKeys = new Set<string>(
    exhausted.map((entry) => fallbackModelSelectionKey(entry.modelSelection)),
  );
  if (input.extraExcludedKeys) {
    for (const key of input.extraExcludedKeys) excludedKeys.add(key);
  }

  const resolved = resolveModelFallbackChain({
    primarySelection: originModelSelection,
    fallbackSelections: chain,
    providers,
    now: nowMs,
    settings,
    projectId: thread.projectId,
    excludedKeys,
    ...(input.runtimeCooldowns === undefined ? {} : { runtimeCooldowns: input.runtimeCooldowns }),
  });

  const newlySkipped = skippedToExhaustedEntries(resolved.skipped, nowIso);
  exhausted = appendUniqueExhausted(exhausted, newlySkipped);

  if (resolved.selected !== null && currentHopCount < chain.length) {
    const nextHop = currentHopCount + 1;
    return {
      kind: "fallback_switch",
      target: resolved.selected,
      hopIndex: nextHop,
      chainLength: chain.length,
      nextWave: {
        originRunId,
        originModelSelection,
        hopCount: NonNegativeInt.make(nextHop),
        exhausted,
        chainExhausted: false,
      },
      skipped: newlySkipped,
    };
  }

  const completedMs = DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);
  // Priority order for ties: primary first, then configured fallbacks in order.
  const orderedForTieBreak = [
    ...exhausted.filter(
      (entry) =>
        fallbackModelSelectionKey(entry.modelSelection) ===
        fallbackModelSelectionKey(originModelSelection),
    ),
    ...exhausted.filter(
      (entry) =>
        fallbackModelSelectionKey(entry.modelSelection) !==
        fallbackModelSelectionKey(originModelSelection),
    ),
  ];
  const earliest = pickEarliestQuotaReset(orderedForTieBreak, nowMs, completedMs);
  const resumeModelSelection =
    earliest === null
      ? null
      : settings.restorePrimaryModelOnReset &&
          earliest.resetAt ===
            orderedForTieBreak.find(
              (entry) =>
                fallbackModelSelectionKey(entry.modelSelection) ===
                fallbackModelSelectionKey(originModelSelection),
            )?.resetAt
        ? originModelSelection
        : earliest.modelSelection;

  return {
    kind: "fallback_exhausted",
    exhaustedWave: {
      originRunId,
      originModelSelection,
      hopCount: NonNegativeInt.make(currentHopCount),
      exhausted,
      ...(resumeModelSelection === null ? {} : { resumeModelSelection }),
      chainExhausted: true,
    },
    earliestResetAt: earliest?.resetAt ?? null,
    resumeModelSelection,
  };
}

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;

  const recovery = thread.limitRecovery;
  const chainExhaustedRecovery =
    recovery?.runId === thread.latestRunId && recovery.fallback?.chainExhausted === true;
  const effectiveResetAt = chainExhaustedRecovery ? recovery.resetAt : thread.usageLimitResetAt;
  if (!effectiveResetAt) return null;

  const resetMs = Date.parse(effectiveResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;

  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const matchesArmed =
    recovery?.runId === thread.latestRunId &&
    (recovery.resetAt === effectiveResetAt || chainExhaustedRecovery);
  if (!matchesArmed) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: effectiveResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  const resumeModelSelection = recovery.fallback?.resumeModelSelection;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    ...(resumeModelSelection === undefined ? {} : { modelSelection: resumeModelSelection }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettingsService.ServerSettingsService;
  const providerRegistryOption = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const hooksOption = yield* Effect.serviceOption(QuotaFallbackHooks.QuotaFallbackHooks);
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      Effect.gen(function* () {
        if (
          event.type === "run.updated" &&
          event.payload.status === "completed" &&
          event.payload.usageLimitFallbackOfRunId !== undefined
        ) {
          yield* orchestrator
            .autoArmLimitRecovery({
              commandId: CommandId.make(
                `limit-fallback-clear:${event.threadId}:${event.payload.id}`,
              ),
              threadId: event.threadId,
              limitFallback: null,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.quota-fallback.clear-on-complete-failed", {
                  threadId: event.threadId,
                  runId: event.payload.id,
                  cause,
                }),
              ),
            );
        }
        if (affectsLimitRecovery(event)) yield* due.invalidate;
      }),
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const anyProjectAutoFallback =
      preferences.autoFallbackLimitedThreads ||
      Object.values(preferences.projectSettingsOverrides ?? {}).some(
        (entry) => entry.autoFallbackLimitedThreads === true,
      );
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      ...(anyProjectAutoFallback ? { autoFallback: true } : {}),
    });
    const providers =
      candidates.length > 0 && anyProjectAutoFallback && Option.isSome(providerRegistryOption)
        ? yield* providerRegistryOption.value.getProviders
        : [];
    const hooks = Option.getOrUndefined(hooksOption);
    let acted = false;

    for (const thread of candidates) {
      const effectiveSettings =
        thread.projectId !== undefined
          ? resolveProjectSettings(preferences, thread.projectId).settings
          : preferences;

      // Record observed runtime quota exhaustion into the shared cooldown store so peer threads
      // skip the exhausted (instanceId, model) pre-flight.
      if (hooks && thread.modelSelection !== undefined) {
        yield* hooks.recordQuotaCooldown(
          thread.modelSelection,
          thread.usageLimitResetAt ?? null,
          nowMs,
        );
      }

      if (effectiveSettings.autoFallbackLimitedThreads && thread.latestRunId !== null) {
        const extraExcludedKeys = new Set<string>();
        const extraExhaustedEntries: Array<OrchestrationV2FallbackExhaustedEntry> = [];
        const cooldowns = hooks ? yield* hooks.getActiveCooldowns(nowMs) : undefined;
        let resolvedFallbackAction = false;

        // Bounded loop allows beforeFallbackSwitch hooks to skip candidates cleanly in one pass.
        for (let attempt = 0; attempt < 16; attempt += 1) {
          const plan = planQuotaFallbackStep({
            thread,
            settings: effectiveSettings,
            providers,
            nowMs,
            ...(cooldowns === undefined ? {} : { runtimeCooldowns: cooldowns }),
            extraExcludedKeys,
            extraExhaustedEntries,
          });
          if (plan.kind === "none") break;

          if (plan.kind === "fallback_switch") {
            let target = plan.target;
            if (hooks) {
              const decision = yield* hooks.beforeFallbackSwitch({
                threadId: thread.id,
                projectId: thread.projectId,
                originRunId: plan.nextWave.originRunId,
                failedRunId: thread.latestRunId,
                from: thread.modelSelection,
                candidate: target,
                hopIndex: plan.hopIndex,
                chainLength: plan.chainLength,
                failedResetAt: thread.usageLimitResetAt ?? null,
                exhausted: plan.nextWave.exhausted,
              });
              if (decision.action === "skip") {
                extraExcludedKeys.add(fallbackModelSelectionKey(target));
                extraExhaustedEntries.push({
                  modelSelection: target,
                  resetAt: null,
                  reason: "hook_skipped",
                  recordedAt: DateTime.formatIso(now),
                });
                continue;
              }
              if (decision.action === "snooze") {
                for (const candidate of resolveFallbackModelSelections(effectiveSettings)) {
                  extraExcludedKeys.add(fallbackModelSelectionKey(candidate));
                }
                continue;
              }
              if (decision.action === "override") {
                target = decision.modelSelection;
              }
            }

            acted = true;
            resolvedFallbackAction = true;
            const fallbackCommandId = CommandId.make(
              `limit-fallback:${thread.id}:${thread.latestRunId}:${plan.hopIndex}`,
            );
            const fallbackMessageId = MessageId.make(
              `limit-fallback:${thread.id}:${thread.latestRunId}:${plan.hopIndex}`,
            );
            const dispatched = yield* threads
              .dispatch({
                type: "message.dispatch",
                commandId: fallbackCommandId,
                messageId: fallbackMessageId,
                threadId: thread.id,
                modelSelection: target,
                usageLimitFallbackOfRunId: thread.latestRunId,
                usageLimitFallbackHop: NonNegativeInt.make(plan.hopIndex),
                limitFallback: plan.nextWave,
                text: "Continue where you left off.",
                attachments: [],
                dispatchMode: { type: "start_immediately" },
                createdBy: "agent",
                creationSource: "server",
              })
              .pipe(
                Effect.as(true),
                Effect.catchCause((cause) =>
                  Effect.logWarning("orchestration-v2.quota-fallback.dispatch-failed", {
                    threadId: thread.id,
                    targetInstanceId: target.instanceId,
                    targetModel: target.model,
                    cause,
                  }).pipe(Effect.as(false)),
                ),
              );

            if (dispatched) {
              if (hooks) {
                yield* hooks.afterFallbackSwitch({
                  threadId: thread.id,
                  projectId: thread.projectId,
                  originRunId: plan.nextWave.originRunId,
                  failedRunId: thread.latestRunId,
                  from: thread.modelSelection,
                  candidate: plan.target,
                  to: target,
                  hopIndex: plan.hopIndex,
                  chainLength: plan.chainLength,
                  failedResetAt: thread.usageLimitResetAt ?? null,
                  exhausted: plan.nextWave.exhausted,
                  skipped: plan.skipped,
                });
              }
              break;
            }
            // Dispatch rejected (e.g. background work blocked switch): record and try next candidate.
            extraExcludedKeys.add(fallbackModelSelectionKey(target));
            extraExhaustedEntries.push({
              modelSelection: target,
              resetAt: null,
              reason: "switch_rejected",
              recordedAt: DateTime.formatIso(now),
            });
            resolvedFallbackAction = false;
            continue;
          }

          // plan.kind === "fallback_exhausted": all fallbacks exhausted; now arm snooze/auto-resume.
          acted = true;
          resolvedFallbackAction = true;
          const earliestMs =
            plan.earliestResetAt !== null ? Date.parse(plan.earliestResetAt) : Number.NaN;
          const willSnooze =
            effectiveSettings.snoozeLimitedThreads &&
            Number.isFinite(earliestMs) &&
            earliestMs > nowMs;
          const willAutoResume =
            effectiveSettings.autoResumeLimitedThreads && Number.isFinite(earliestMs);

          if (hooks) {
            yield* hooks.onFallbackChainExhausted({
              threadId: thread.id,
              projectId: thread.projectId,
              originRunId: plan.exhaustedWave.originRunId,
              latestRunId: thread.latestRunId,
              exhausted: plan.exhaustedWave.exhausted,
              earliestResetAt: plan.earliestResetAt,
              resumeModelSelection: plan.resumeModelSelection,
              willSnooze,
              willAutoResume,
            });
          }

          const armIdentity = `${thread.id}:${thread.latestRunId}:${plan.earliestResetAt ?? "no-reset"}`;
          yield* orchestrator
            .autoArmLimitRecovery({
              commandId: CommandId.make(`limit-exhausted:${armIdentity}`),
              threadId: thread.id,
              limitFallback: plan.exhaustedWave,
              ...(plan.earliestResetAt !== null && Number.isFinite(earliestMs)
                ? {
                    limitRecovery: {
                      runId: thread.latestRunId,
                      resetAt: plan.earliestResetAt,
                      autoResume: willAutoResume,
                      snooze: willSnooze,
                      fallback: plan.exhaustedWave,
                    },
                  }
                : {}),
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.quota-fallback.arm-exhausted-failed", {
                  threadId: thread.id,
                  cause,
                }),
              ),
            );
          break;
        }

        if (resolvedFallbackAction) continue;
      }

      const command = limitRecoveryCommand(
        thread,
        effectiveSettings.autoResumeLimitedThreads,
        nowMs,
        effectiveSettings.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
          if (
            hooks &&
            command.type === "message.dispatch" &&
            thread.limitRecovery?.fallback !== undefined &&
            thread.modelSelection !== undefined
          ) {
            yield* hooks.onQuotaResetWake({
              threadId: thread.id,
              projectId: thread.projectId,
              originRunId: thread.limitRecovery.fallback.originRunId,
              from: thread.modelSelection,
              to: command.modelSelection ?? thread.modelSelection,
              resetAt: thread.limitRecovery.resetAt,
            });
          }
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
