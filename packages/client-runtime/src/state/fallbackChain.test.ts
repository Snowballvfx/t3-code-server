import {
  DEFAULT_SERVER_SETTINGS,
  NonNegativeInt,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveThreadFallbackState,
  resolveFallbackRowQuotaStatus,
  sharesQuotaPoolWithEarlierSelection,
} from "./fallbackChain.ts";

const nowMs = Date.parse("2026-12-07T12:00:00.000Z");

const makeProvider = (overrides: Partial<ServerProvider>): ServerProvider => ({
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-07T11:55:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...overrides,
});

describe("fallbackChain state helpers", () => {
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
  };

  it("derives exhausted fallback presentation with earliest reset target", () => {
    const state = deriveThreadFallbackState({
      limitFallback: {
        originRunId: RunId.make("run:1"),
        originModelSelection: modelA,
        hopCount: NonNegativeInt.make(2),
        exhausted: [
          {
            modelSelection: modelA,
            resetAt: "2026-12-07T14:00:00.000Z",
            runId: RunId.make("run:1"),
            reason: "runtime_limit",
            recordedAt: "2026-12-07T12:00:00.000Z",
          },
          {
            modelSelection: modelB,
            resetAt: "2026-12-07T12:30:00.000Z",
            reason: "preflight_quota",
            recordedAt: "2026-12-07T12:00:00.000Z",
          },
          {
            modelSelection: modelC,
            resetAt: "2026-12-07T16:00:00.000Z",
            runId: RunId.make("run:2"),
            reason: "runtime_limit",
            recordedAt: "2026-12-07T12:01:00.000Z",
          },
        ],
        resumeModelSelection: modelB,
        chainExhausted: true,
      },
      fallbackChainLength: 2,
      nowMs,
    });
    expect(state).not.toBeNull();
    expect(state?.phase).toBe("exhausted");
    expect(state?.earliestResetAt).toBe("2026-12-07T12:30:00.000Z");
    expect(state?.resumeModelSelection).toEqual(modelB);
  });

  it("classifies row quota status across available, near_limit, exhausted, and disabled", () => {
    const codex = makeProvider({
      instanceId: ProviderInstanceId.make("codex"),
      usageLimits: {
        checkedAt: "2026-12-07T11:55:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 90,
            resetsAt: "2026-12-07T13:00:00.000Z",
          },
        ],
      },
    });
    const claude = makeProvider({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driver: ProviderDriverKind.make("claudeAgent"),
      usageLimits: {
        checkedAt: "2026-12-07T11:55:00.000Z",
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5h",
            usedPercent: 100,
            resetsAt: "2026-12-07T14:00:00.000Z",
          },
        ],
      },
    });

    expect(
      resolveFallbackRowQuotaStatus({
        selection: modelB,
        providers: [codex, claude],
        settings: DEFAULT_SERVER_SETTINGS,
        projectId: null,
        nowMs,
      }),
    ).toEqual({ kind: "near_limit", maxUsedPercent: 90, resetsAt: "2026-12-07T13:00:00.000Z" });

    expect(
      resolveFallbackRowQuotaStatus({
        selection: modelA,
        providers: [codex, claude],
        settings: DEFAULT_SERVER_SETTINGS,
        projectId: null,
        nowMs,
      }),
    ).toEqual({ kind: "exhausted", resetsAt: "2026-12-07T14:00:00.000Z" });
  });

  it("distinguishes shared vs separate quota pools on Antigravity", () => {
    const antigravity = makeProvider({
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
    });
    const agGemini: ModelSelection = {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-3-pro",
    };
    const agClaude: ModelSelection = {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "claude-sonnet-4-6",
    };
    const agGeminiFlash: ModelSelection = {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-3-flash",
    };

    expect(sharesQuotaPoolWithEarlierSelection(agClaude, [agGemini], [antigravity])).toBe(false);
    expect(sharesQuotaPoolWithEarlierSelection(agGeminiFlash, [agGemini], [antigravity])).toBe(
      true,
    );
  });
});
