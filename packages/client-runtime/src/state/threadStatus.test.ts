import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { isThreadActivelyWorking, type ThreadActivelyWorkingInput } from "./threadStatus.ts";

function makeThread(
  overrides: Partial<ThreadActivelyWorkingInput> = {},
): ThreadActivelyWorkingInput {
  return {
    archivedAt: null,
    deletedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    blockedOnThreadWait: false,
    connectionPhase: "connected",
    runtime: {
      status: "running",
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("claude"),
      providerName: "Claude",
      lastError: null,
      updatedAt: "2026-12-07T00:00:00.000Z",
    },
    ...overrides,
  };
}

describe("isThreadActivelyWorking", () => {
  it.each(["preparing", "queued", "starting", "running"] as const)(
    "returns true for actively executing runtime status %s",
    (status) => {
      const thread = makeThread({
        runtime: {
          status,
          activeRunId: null,
          providerInstanceId: ProviderInstanceId.make("claude"),
          providerName: "Claude",
          lastError: null,
          updatedAt: "2026-12-07T00:00:00.000Z",
        },
      });
      expect(isThreadActivelyWorking(thread)).toBe(true);
    },
  );

  it.each(["idle", "waiting", "completed", "failed", "interrupted", "cancelled"] as const)(
    "returns false for non-executing runtime status %s (e.g. waiting on scheduled/background tasks)",
    (status) => {
      const thread = makeThread({
        runtime: {
          status,
          activeRunId: null,
          providerInstanceId: ProviderInstanceId.make("claude"),
          providerName: "Claude",
          lastError: null,
          updatedAt: "2026-12-07T00:00:00.000Z",
        },
      });
      expect(isThreadActivelyWorking(thread)).toBe(false);
    },
  );

  it("returns false when runtime is null", () => {
    expect(isThreadActivelyWorking(makeThread({ runtime: null }))).toBe(false);
  });

  it("returns false when blocked waiting on another thread", () => {
    expect(isThreadActivelyWorking(makeThread({ blockedOnThreadWait: true }))).toBe(false);
  });

  it("returns false when paused for user approval, user input, or subagent request", () => {
    expect(isThreadActivelyWorking(makeThread({ hasPendingApprovals: true }))).toBe(false);
    expect(isThreadActivelyWorking(makeThread({ hasPendingUserInput: true }))).toBe(false);
    expect(isThreadActivelyWorking(makeThread({ pendingSubagentRequest: "approval" }))).toBe(false);
    expect(isThreadActivelyWorking(makeThread({ pendingSubagentRequest: "user_input" }))).toBe(
      false,
    );
  });

  it("returns false when archived or deleted", () => {
    expect(isThreadActivelyWorking(makeThread({ archivedAt: "2026-12-07T00:00:00.000Z" }))).toBe(
      false,
    );
    expect(isThreadActivelyWorking(makeThread({ deletedAt: "2026-12-07T00:00:00.000Z" }))).toBe(
      false,
    );
  });

  it.each(["connecting", "reconnecting", "offline", "error"] as const)(
    "returns false when environment connection phase is %s",
    (connectionPhase) => {
      expect(isThreadActivelyWorking(makeThread({ connectionPhase }))).toBe(false);
    },
  );
});
