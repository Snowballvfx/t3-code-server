import { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { SidebarWorkingAgentsCounter } from "./SidebarWorkingAgentsCounter";
import type {
  WorkingAgentProviderEntry,
  WorkingAgentThreadInput,
} from "./SidebarWorkingAgentsCounter.logic";

const envId = EnvironmentId.make("env-local");

const state = vi.hoisted(() => ({
  threads: [] as WorkingAgentThreadInput[],
  providersByEnv: new Map<string, ReadonlyMap<string, WorkingAgentProviderEntry>>(),
}));

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => state.providersByEnv,
}));

vi.mock("../../state/entities", () => ({
  useThreadShells: () => state.threads,
}));

vi.mock("./sidebarProviderEntriesAtom", () => ({
  sidebarProviderEntriesAtom: {},
}));

function makeThread(
  instanceId: string,
  status: NonNullable<WorkingAgentThreadInput["runtime"]>["status"],
  overrides: Partial<WorkingAgentThreadInput> = {},
): WorkingAgentThreadInput {
  const providerInstanceId = ProviderInstanceId.make(instanceId);
  return {
    environmentId: envId,
    archivedAt: null,
    deletedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    blockedOnThreadWait: false,
    connectionPhase: "connected",
    modelSelection: { instanceId: providerInstanceId },
    runtime: {
      status,
      activeRunId: null,
      providerInstanceId,
      providerName: null,
      lastError: null,
      updatedAt: "2026-12-07T00:00:00.000Z",
    },
    ...overrides,
  };
}

function setupProviders() {
  state.providersByEnv = new Map([
    [
      envId,
      new Map<string, WorkingAgentProviderEntry>([
        ["claude", { driverKind: ProviderDriverKind.make("claudeAgent"), displayName: "Claude" }],
        ["codex", { driverKind: ProviderDriverKind.make("codex"), displayName: "Codex" }],
      ]),
    ],
  ]);
}

describe("SidebarWorkingAgentsCounter", () => {
  it("renders nothing when there are no actively working agents", async () => {
    setupProviders();
    state.threads = [
      makeThread("claude", "idle"),
      makeThread("codex", "waiting"),
      makeThread("claude", "completed"),
    ];
    await using screen = await render(<SidebarWorkingAgentsCounter />);
    expect(screen.container.querySelector("[data-working-agent-provider]")).toBeNull();
  });

  it("renders one pill per provider with active working agent counts and updates live", async () => {
    setupProviders();
    state.threads = [
      makeThread("claude", "running"),
      makeThread("claude", "starting"),
      makeThread("claude", "idle"),
      makeThread("codex", "running"),
      makeThread("codex", "running", { blockedOnThreadWait: true }),
    ];

    await using screen = await render(<SidebarWorkingAgentsCounter />);
    const claudePill = screen.container.querySelector(
      '[data-working-agent-provider="claudeAgent"]',
    );
    const codexPill = screen.container.querySelector('[data-working-agent-provider="codex"]');

    expect(claudePill?.getAttribute("data-working-agent-count")).toBe("2");
    expect(claudePill?.textContent).toContain("2");
    expect(codexPill?.getAttribute("data-working-agent-count")).toBe("1");
    expect(codexPill?.textContent).toContain("1");

    state.threads = [makeThread("claude", "completed"), makeThread("codex", "idle")];
    await screen.rerender(<SidebarWorkingAgentsCounter />);
    expect(screen.container.querySelector("[data-working-agent-provider]")).toBeNull();
  });
});
