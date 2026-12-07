import {
  type ModelSelection,
  type OrchestrationV2FallbackExhaustedEntry,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { fallbackModelSelectionKey } from "@t3tools/shared/serverSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

export interface FallbackSwitchHookContext {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly originRunId: RunId;
  readonly failedRunId: RunId;
  readonly from: ModelSelection;
  readonly candidate: ModelSelection;
  readonly hopIndex: number;
  readonly chainLength: number;
  readonly failedResetAt: string | null;
  readonly exhausted: ReadonlyArray<OrchestrationV2FallbackExhaustedEntry>;
}

export interface FallbackSwitchedHookContext extends FallbackSwitchHookContext {
  readonly to: ModelSelection;
  readonly skipped: ReadonlyArray<OrchestrationV2FallbackExhaustedEntry>;
}

export interface FallbackExhaustedHookContext {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly originRunId: RunId;
  readonly latestRunId: RunId;
  readonly exhausted: ReadonlyArray<OrchestrationV2FallbackExhaustedEntry>;
  readonly earliestResetAt: string | null;
  readonly resumeModelSelection: ModelSelection | null;
  readonly willSnooze: boolean;
  readonly willAutoResume: boolean;
}

export interface QuotaResetWakeHookContext {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly originRunId: RunId;
  readonly from: ModelSelection;
  readonly to: ModelSelection;
  readonly resetAt: string;
}

export type FallbackSwitchHookDecision =
  | { readonly action: "proceed" }
  | { readonly action: "skip"; readonly reason: string }
  | { readonly action: "override"; readonly modelSelection: ModelSelection }
  | { readonly action: "snooze"; readonly reason: string };

export interface QuotaFallbackHookHandler {
  readonly id: string;
  readonly beforeFallbackSwitch?: (
    ctx: FallbackSwitchHookContext,
  ) => Effect.Effect<FallbackSwitchHookDecision>;
  readonly afterFallbackSwitch?: (ctx: FallbackSwitchedHookContext) => Effect.Effect<void>;
  readonly onFallbackChainExhausted?: (ctx: FallbackExhaustedHookContext) => Effect.Effect<void>;
  readonly onQuotaResetWake?: (ctx: QuotaResetWakeHookContext) => Effect.Effect<void>;
}

export interface QuotaFallbackHooksShape {
  /** Register an additional handler dynamically (returns an unregister effect). */
  readonly register: (handler: QuotaFallbackHookHandler) => Effect.Effect<Effect.Effect<void>>;
  /** Run all beforeFallbackSwitch hooks in registration order until one vetoes/overrides or all proceed. */
  readonly beforeFallbackSwitch: (
    ctx: FallbackSwitchHookContext,
  ) => Effect.Effect<FallbackSwitchHookDecision>;
  /** Notify all afterFallbackSwitch hooks (isolated; handler defects never block dispatch). */
  readonly afterFallbackSwitch: (ctx: FallbackSwitchedHookContext) => Effect.Effect<void>;
  /** Notify all onFallbackChainExhausted hooks immediately before entering snooze/manual-retry. */
  readonly onFallbackChainExhausted: (ctx: FallbackExhaustedHookContext) => Effect.Effect<void>;
  /** Notify all onQuotaResetWake hooks when a snoozed thread wakes at quota reset. */
  readonly onQuotaResetWake: (ctx: QuotaResetWakeHookContext) => Effect.Effect<void>;
  /** Record a runtime quota limit for `(instanceId, model)` so peer threads skip it pre-flight. */
  readonly recordQuotaCooldown: (
    selection: Pick<ModelSelection, "instanceId" | "model">,
    resetAt: string | null,
    nowMs: number,
  ) => Effect.Effect<void>;
  /** Snapshot currently active runtime cooldowns keyed by `fallbackModelSelectionKey`. */
  readonly getActiveCooldowns: (nowMs: number) => Effect.Effect<ReadonlyMap<string, string | null>>;
}

export class QuotaFallbackHooks extends Context.Service<
  QuotaFallbackHooks,
  QuotaFallbackHooksShape
>()("t3/orchestration-v2/QuotaFallbackHooks") {}

const UNKNOWN_RESET_COOLDOWN_MS = 2 * 60 * 1000;

interface CooldownRecord {
  readonly resetAt: string | null;
  readonly expiresAtMs: number;
}

const telemetryHookHandler: QuotaFallbackHookHandler = {
  id: "builtin.telemetry",
  afterFallbackSwitch: (ctx) =>
    Effect.logInfo("orchestration-v2.quota-fallback.switched", {
      threadId: ctx.threadId,
      originRunId: ctx.originRunId,
      failedRunId: ctx.failedRunId,
      fromInstanceId: ctx.from.instanceId,
      fromModel: ctx.from.model,
      toInstanceId: ctx.to.instanceId,
      toModel: ctx.to.model,
      hopIndex: ctx.hopIndex,
      chainLength: ctx.chainLength,
    }),
  onFallbackChainExhausted: (ctx) =>
    Effect.logInfo("orchestration-v2.quota-fallback.exhausted", {
      threadId: ctx.threadId,
      originRunId: ctx.originRunId,
      latestRunId: ctx.latestRunId,
      exhaustedCount: ctx.exhausted.length,
      earliestResetAt: ctx.earliestResetAt,
      willSnooze: ctx.willSnooze,
      willAutoResume: ctx.willAutoResume,
    }),
  onQuotaResetWake: (ctx) =>
    Effect.logInfo("orchestration-v2.quota-fallback.restored", {
      threadId: ctx.threadId,
      originRunId: ctx.originRunId,
      fromModel: ctx.from.model,
      toModel: ctx.to.model,
      resetAt: ctx.resetAt,
    }),
};

export const make = Effect.fn("QuotaFallbackHooks.make")(function* (
  initialHandlers: ReadonlyArray<QuotaFallbackHookHandler> = [telemetryHookHandler],
) {
  const handlersRef = yield* Ref.make<ReadonlyArray<QuotaFallbackHookHandler>>([
    ...initialHandlers,
  ]);
  const cooldownsRef = yield* Ref.make<ReadonlyMap<string, CooldownRecord>>(new Map());

  const runObserver = Effect.fn("QuotaFallbackHooks.runObserver")(function* <Ctx>(
    phase: string,
    pick: (handler: QuotaFallbackHookHandler) => ((ctx: Ctx) => Effect.Effect<void>) | undefined,
    ctx: Ctx,
  ) {
    const handlers = yield* Ref.get(handlersRef);
    for (const handler of handlers) {
      const fn = pick(handler);
      if (!fn) continue;
      yield* fn(ctx).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.quota-fallback.hook-failed", {
            handlerId: handler.id,
            phase,
            cause,
          }),
        ),
      );
    }
  });

  return QuotaFallbackHooks.of({
    register: Effect.fn("QuotaFallbackHooks.register")(function* (handler) {
      yield* Ref.update(handlersRef, (current) => [
        ...current.filter((item) => item.id !== handler.id),
        handler,
      ]);
      return Ref.update(handlersRef, (current) => current.filter((item) => item.id !== handler.id));
    }),
    beforeFallbackSwitch: Effect.fn("QuotaFallbackHooks.beforeFallbackSwitch")(function* (ctx) {
      const handlers = yield* Ref.get(handlersRef);
      let currentCandidate = ctx.candidate;
      for (const handler of handlers) {
        if (!handler.beforeFallbackSwitch) continue;
        const decision = yield* handler
          .beforeFallbackSwitch({ ...ctx, candidate: currentCandidate })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.quota-fallback.hook-failed", {
                handlerId: handler.id,
                phase: "beforeFallbackSwitch",
                cause,
              }).pipe(Effect.as<FallbackSwitchHookDecision>({ action: "proceed" })),
            ),
          );
        if (decision.action === "skip" || decision.action === "snooze") {
          return decision;
        }
        if (decision.action === "override") {
          currentCandidate = decision.modelSelection;
        }
      }
      if (currentCandidate !== ctx.candidate) {
        return { action: "override", modelSelection: currentCandidate };
      }
      return { action: "proceed" };
    }),
    afterFallbackSwitch: Effect.fn("QuotaFallbackHooks.afterFallbackSwitch")(function* (ctx) {
      yield* runObserver("afterFallbackSwitch", (handler) => handler.afterFallbackSwitch, ctx);
    }),
    onFallbackChainExhausted: Effect.fn("QuotaFallbackHooks.onFallbackChainExhausted")(
      function* (ctx) {
        yield* runObserver(
          "onFallbackChainExhausted",
          (handler) => handler.onFallbackChainExhausted,
          ctx,
        );
      },
    ),
    onQuotaResetWake: Effect.fn("QuotaFallbackHooks.onQuotaResetWake")(function* (ctx) {
      yield* runObserver("onQuotaResetWake", (handler) => handler.onQuotaResetWake, ctx);
    }),
    recordQuotaCooldown: Effect.fn("QuotaFallbackHooks.recordQuotaCooldown")(
      function* (selection, resetAt, nowMs) {
        yield* Ref.update(cooldownsRef, (current) => {
          const parsedMs = resetAt !== null ? Date.parse(resetAt) : NaN;
          const expiresAtMs =
            Number.isFinite(parsedMs) && parsedMs > nowMs
              ? parsedMs
              : nowMs + UNKNOWN_RESET_COOLDOWN_MS;
          const next = new Map(current);
          next.set(fallbackModelSelectionKey(selection), { resetAt, expiresAtMs });
          return next;
        });
      },
    ),
    getActiveCooldowns: Effect.fn("QuotaFallbackHooks.getActiveCooldowns")(function* (nowMs) {
      return yield* Ref.modify(cooldownsRef, (current) => {
        let changed = false;
        const next = new Map<string, CooldownRecord>();
        const active = new Map<string, string | null>();
        for (const [key, record] of current) {
          if (record.expiresAtMs > nowMs) {
            next.set(key, record);
            active.set(key, record.resetAt);
          } else {
            changed = true;
          }
        }
        return [active, changed ? next : current];
      });
    }),
  });
});

export const layer: Layer.Layer<QuotaFallbackHooks> = Layer.effect(QuotaFallbackHooks, make());
