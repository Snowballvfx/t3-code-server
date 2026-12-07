import { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveActiveWorkingProviderCounters,
  type WorkingAgentProviderEntry,
  type WorkingAgentThreadInput,
} from "./SidebarWorkingAgentsCounter.logic";

const envLocal = EnvironmentId.make("env-local");
const envRemote = EnvironmentId.make("env-remote");

function thread(
  overrides: Partial<WorkingAgentThreadInput> & {
    readonly instanceId?: string;
    readonly status?: NonNullable<WorkingAgentThreadInput["runtime"]>["status"];
  } = {},
): WorkingAgentThreadInput {
  const instanceId = ProviderInstanceId.make(overrides.instanceId ?? "claude");
  const status = overrides.status ?? "running";
  return {
    environmentId: overrides.environmentId ?? envLocal,
    archivedAt: null,
    deletedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    blockedOnThreadWait: false,
    connectionPhase: "connected",
    modelSelection: { instanceId },
    runtime: {
      status,
      activeRunId: null,
      providerInstanceId: instanceId,
      providerName: null,
      lastError: null,
      updatedAt: "2026-12-07T00:00:00.000Z",
    },
    ...overrides,
  };
}

const providerMap: ReadonlyMap<string, ReadonlyMap<string, WorkingAgentProviderEntry>> = new Map([
  [
    envLocal,
    new Map<string, WorkingAgentProviderEntry>([
      [
        "claude",
        {
          driverKind: ProviderDriverKind.make("claudeAgent"),
          displayName: "Claude",
        },
      ],
      [
        "codex",
        {
          driverKind: ProviderDriverKind.make("codex"),
          displayName: "Codex",
        },
      ],
      [
        "antigravity",
        {
          driverKind: ProviderDriverKind.make("antigravity"),
          displayName: "Antigravity",
        },
      ],
      [
        "acp-opencode",
        {
          driverKind: ProviderDriverKind.make("acpRegistry"),
          displayName: "OpenCode",
          acpRegistryAgentId: "opencode",
        },
      ],
      [
        "acp-goose",
        {
          driverKind: ProviderDriverKind.make("acpRegistry"),
          displayName: "Goose",
          acpRegistryAgentId: "goose",
        },
      ],
    ]),
  ],
  [
    envRemote,
    new Map<string, WorkingAgentProviderEntry>([
      [
        "claude",
        {
          driverKind: ProviderDriverKind.make("claudeAgent"),
          displayName: "Claude",
        },
      ],
    ]),
  ],
]);

describe("deriveActiveWorkingProviderCounters", () => {
  it("groups active working agents by provider across environments", () => {
    const counters = deriveActiveWorkingProviderCounters(
      [
        thread({ instanceId: "claude", status: "running", environmentId: envLocal }),
        thread({ instanceId: "claude", status: "starting", environmentId: envRemote }),
        thread({ instanceId: "codex", status: "queued", environmentId: envLocal }),
        thread({ instanceId: "antigravity", status: "preparing", environmentId: envLocal }),
      ],
      providerMap,
    );

    expect(counters.map((c) => ({ key: c.key, count: c.count }))).toEqual([
      { key: "antigravity", count: 1 },
      { key: "claudeAgent", count: 2 },
      { key: "codex", count: 1 },
    ]);
  });

  it("excludes idle/waiting (scheduled/background tasks), blocked, paused, and finished threads", () => {
    const counters = deriveActiveWorkingProviderCounters(
      [
        thread({ instanceId: "claude", status: "running" }),
        thread({ instanceId: "claude", status: "idle" }),
        thread({ instanceId: "claude", status: "waiting" }),
        thread({ instanceId: "claude", status: "completed" }),
        thread({ instanceId: "codex", status: "running", blockedOnThreadWait: true }),
        thread({ instanceId: "codex", status: "running", hasPendingApprovals: true }),
        thread({ instanceId: "codex", status: "running", hasPendingUserInput: true }),
        thread({
          instanceId: "antigravity",
          status: "running",
          archivedAt: "2026-12-07T00:00:00Z",
        }),
        thread({ instanceId: "antigravity", status: "running", connectionPhase: "offline" }),
        thread({ instanceId: "antigravity", runtime: null }),
      ],
      providerMap,
    );

    expect(counters).toEqual([
      {
        key: "claudeAgent",
        driverKind: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude",
        accentColor: undefined,
        acpRegistryAgentId: undefined,
        acpRegistryIconUrl: undefined,
        count: 1,
      },
    ]);
  });

  it("keeps distinct ACP registry agents separate", () => {
    const counters = deriveActiveWorkingProviderCounters(
      [
        thread({ instanceId: "acp-opencode", status: "running" }),
        thread({ instanceId: "acp-opencode", status: "running" }),
        thread({ instanceId: "acp-goose", status: "running" }),
      ],
      providerMap,
    );

    expect(
      counters.map((c) => ({ key: c.key, displayName: c.displayName, count: c.count })),
    ).toEqual([
      { key: "acpRegistry:goose", displayName: "Goose", count: 1 },
      { key: "acpRegistry:opencode", displayName: "OpenCode", count: 2 },
    ]);
  });

  it("returns an empty array when no agents are actively working", () => {
    expect(deriveActiveWorkingProviderCounters([], providerMap)).toEqual([]);
  });
});
