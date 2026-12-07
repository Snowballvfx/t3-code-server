import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  NonNegativeInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as QuotaFallbackHooks from "./QuotaFallbackHooks.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand, planQuotaFallbackStep } from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            }),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const modelA: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-4-6",
  options: [{ id: "effort", value: "high" }],
};
const modelB: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
  options: [{ id: "reasoningEffort", value: "high" }],
};
const modelC: ModelSelection = {
  instanceId: ProviderInstanceId.make("antigravity"),
  model: "gemini-3-pro",
  options: [{ id: "effort", value: "medium" }],
};

const makeProvider = (overrides: Partial<ServerProvider>): ServerProvider => ({
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-19T11:55:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...overrides,
});

const failedThread = (
  failedAgoMs: number,
  resetAgoMs: number | null,
  overrides: Partial<ProjectionStore.ProjectionLimitRecoveryCandidate> = {},
) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    projectId: ProjectId.make("project:1"),
    modelSelection: modelA,
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt:
      resetAgoMs === null ? null : DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    limitFallback: null,
    snoozedUntil: null,
    ...overrides,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("resumes on earliest-resetting fallback model once exhausted chain wakes", () => {
    const resetAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs - 1_000));
    const thread = failedThread(HOUR_MS, -2 * HOUR_MS, {
      modelSelection: modelC,
      limitRecovery: {
        runId: RunId.make("run:limited"),
        resetAt,
        autoResume: true,
        snooze: false,
        fallback: {
          originRunId: RunId.make("run:origin"),
          originModelSelection: modelA,
          hopCount: NonNegativeInt.make(2),
          exhausted: [
            {
              modelSelection: modelA,
              resetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs + 2 * HOUR_MS)),
              runId: RunId.make("run:origin"),
              reason: "runtime_limit",
              recordedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - HOUR_MS)),
            },
            {
              modelSelection: modelB,
              resetAt,
              reason: "preflight_quota",
              recordedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - HOUR_MS)),
            },
          ],
          resumeModelSelection: modelB,
          chainExhausted: true,
        },
      },
    });
    const resume = limitRecoveryCommand(thread, true, nowMs, true);
    assert.equal(resume?.type, "message.dispatch");
    if (resume?.type === "message.dispatch") {
      assert.deepEqual(resume.modelSelection, modelB);
    }
  });
});

describe("planQuotaFallbackStep", () => {
  const providers = [
    makeProvider({
      instanceId: modelA.instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
    }),
    makeProvider({
      instanceId: modelB.instanceId,
      driver: ProviderDriverKind.make("codex"),
    }),
    makeProvider({
      instanceId: modelC.instanceId,
      driver: ProviderDriverKind.make("antigravity"),
    }),
  ];

  const settingsWithChain = {
    ...DEFAULT_SERVER_SETTINGS,
    autoFallbackLimitedThreads: true,
    autoResumeLimitedThreads: true,
    snoozeLimitedThreads: true,
    fallbackModelSelections: [modelB, modelC],
    providerInstances: {
      [modelC.instanceId]: {
        driver: ProviderDriverKind.make("antigravity"),
        enabled: true,
        config: {},
      },
    },
  };

  it("switches from Model A to Model B (preserving effort options) without snoozing", () => {
    const plan = planQuotaFallbackStep({
      thread: failedThread(10_000, -2 * HOUR_MS),
      settings: settingsWithChain,
      providers,
      nowMs,
    });
    assert.equal(plan.kind, "fallback_switch");
    if (plan.kind === "fallback_switch") {
      assert.deepEqual(plan.target, modelB);
      assert.equal(plan.hopIndex, 1);
      assert.equal(plan.nextWave.chainExhausted, false);
    }
  });

  it("still switches to Model B when Model A omits resetAt", () => {
    const plan = planQuotaFallbackStep({
      thread: failedThread(10_000, null),
      settings: settingsWithChain,
      providers,
      nowMs,
    });
    assert.equal(plan.kind, "fallback_switch");
    if (plan.kind === "fallback_switch") {
      assert.deepEqual(plan.target, modelB);
    }
  });

  it("pre-flight skips exhausted Model B and switches directly to Model C", () => {
    const exhaustedB = makeProvider({
      instanceId: modelB.instanceId,
      driver: ProviderDriverKind.make("codex"),
      usageLimits: {
        checkedAt: "2026-10-19T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 100,
            resetsAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs + 30 * 60_000)),
          },
        ],
      },
    });
    const plan = planQuotaFallbackStep({
      thread: failedThread(10_000, -2 * HOUR_MS),
      settings: settingsWithChain,
      providers: [providers[0]!, exhaustedB, providers[2]!],
      nowMs,
    });
    assert.equal(plan.kind, "fallback_switch");
    if (plan.kind === "fallback_switch") {
      assert.deepEqual(plan.target, modelC);
      assert.equal(plan.skipped.length, 1);
      assert.equal(plan.skipped[0]?.reason, "preflight_quota");
    }
  });

  it("snoozes only after all fallbacks exhaust and targets the earliest reset across A, B, C", () => {
    const resetA = DateTime.formatIso(DateTime.makeUnsafe(nowMs + 2 * HOUR_MS));
    const resetB = DateTime.formatIso(DateTime.makeUnsafe(nowMs + 30 * 60_000));
    const resetC = DateTime.formatIso(DateTime.makeUnsafe(nowMs + 4 * HOUR_MS));
    const threadOnC = failedThread(10_000, -4 * HOUR_MS, {
      modelSelection: modelC,
      latestRunId: RunId.make("run:hop-2"),
      usageLimitResetAt: resetC,
      limitFallback: {
        originRunId: RunId.make("run:origin"),
        originModelSelection: modelA,
        hopCount: NonNegativeInt.make(1),
        exhausted: [
          {
            modelSelection: modelA,
            resetAt: resetA,
            runId: RunId.make("run:origin"),
            reason: "runtime_limit",
            recordedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - 20_000)),
          },
          {
            modelSelection: modelB,
            resetAt: resetB,
            reason: "preflight_quota",
            recordedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - 20_000)),
          },
        ],
        chainExhausted: false,
      },
    });
    const plan = planQuotaFallbackStep({
      thread: threadOnC,
      settings: settingsWithChain,
      providers,
      nowMs,
    });
    assert.equal(plan.kind, "fallback_exhausted");
    if (plan.kind === "fallback_exhausted") {
      assert.equal(plan.earliestResetAt, resetB);
      assert.deepEqual(plan.resumeModelSelection, modelB);
      assert.equal(plan.exhaustedWave.chainExhausted, true);
      assert.equal(plan.exhaustedWave.exhausted.length, 3);
    }
  });

  it("respects autoFallbackLimitedThreads=false and thread fallbackPolicy=disabled", () => {
    assert.equal(
      planQuotaFallbackStep({
        thread: failedThread(10_000, -HOUR_MS),
        settings: { ...settingsWithChain, autoFallbackLimitedThreads: false },
        providers,
        nowMs,
      }).kind,
      "none",
    );
    assert.equal(
      planQuotaFallbackStep({
        thread: failedThread(10_000, -HOUR_MS, { fallbackPolicy: "disabled" }),
        settings: settingsWithChain,
        providers,
        nowMs,
      }).kind,
      "none",
    );
  });
});

describe("QuotaFallbackHooks", () => {
  it.effect("supports skip, override, cooldown sharing, and defect-isolated observers", () =>
    Effect.gen(function* () {
      const hooks = yield* QuotaFallbackHooks.make([
        {
          id: "override-to-c",
          beforeFallbackSwitch: () =>
            Effect.succeed({ action: "override", modelSelection: modelC } as const),
          afterFallbackSwitch: () => Effect.die("observer boom"),
        },
      ]);

      const decision = yield* hooks.beforeFallbackSwitch({
        threadId: ThreadId.make("thread:1"),
        projectId: ProjectId.make("project:1"),
        originRunId: RunId.make("run:1"),
        failedRunId: RunId.make("run:1"),
        from: modelA,
        candidate: modelB,
        hopIndex: 1,
        chainLength: 2,
        failedResetAt: null,
        exhausted: [],
      });
      assert.deepEqual(decision, { action: "override", modelSelection: modelC });

      // Observer defect must not fail caller.
      yield* hooks.afterFallbackSwitch({
        threadId: ThreadId.make("thread:1"),
        projectId: ProjectId.make("project:1"),
        originRunId: RunId.make("run:1"),
        failedRunId: RunId.make("run:1"),
        from: modelA,
        candidate: modelB,
        to: modelC,
        hopIndex: 1,
        chainLength: 2,
        failedResetAt: null,
        exhausted: [],
        skipped: [],
      });

      const resetAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs + 60_000));
      yield* hooks.recordQuotaCooldown(modelA, resetAt, nowMs);
      const active = yield* hooks.getActiveCooldowns(nowMs + 10_000);
      assert.equal(active.get(`${modelA.instanceId}\0${modelA.model}`), resetAt);
      const expired = yield* hooks.getActiveCooldowns(nowMs + 120_000);
      assert.equal(expired.size, 0);
    }),
  );
});
