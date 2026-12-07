import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey } from "../environment/index.ts";
import {
  buildSidebarLineage,
  activeSidebarLineageThreads,
  flattenSidebarLineage,
  isSidebarLineageWorking,
  partitionSidebarLineage,
  sidebarLineageContainsKey,
  type SidebarLineagePartitionThread,
  type SidebarLineageThread,
} from "./sidebarLineage.ts";

const environmentId = EnvironmentId.make("local");
function thread(id: string, parent?: string, environment = environmentId): SidebarLineageThread {
  return {
    environmentId: environment,
    id: ThreadId.make(id),
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    ...(parent
      ? { dispatchedFrom: { environmentId: environment, threadId: ThreadId.make(parent) } }
      : {}),
  };
}
const key = (id: string) => scopedThreadKey({ environmentId, threadId: ThreadId.make(id) });
const flatten = (
  nodes: ReturnType<typeof buildSidebarLineage>,
  collapsed = new Set<string>(),
  selectedKey: string | null = null,
) => flattenSidebarLineage(nodes, { collapsed, showAll: new Set(), selectedKey });

describe("sidebar lineage", () => {
  it("keeps completed delegates under active owners and retains running orphans", () => {
    const parent = { ...thread("owner"), archivedAt: null };
    const completed = {
      ...thread("completed"),
      archivedAt: null,
      lineage: {
        ...thread("completed").lineage,
        parentThreadId: parent.id,
        relationshipToParent: "subagent" as const,
      },
    };
    const running = { ...completed, id: ThreadId.make("running") };
    expect(
      activeSidebarLineageThreads(
        [parent],
        [parent, completed, running],
        (entry) => entry.id === running.id,
      ).map((entry) => entry.id),
    ).toEqual(["owner", "running", "completed"]);
    expect(
      activeSidebarLineageThreads([], [completed, running], (entry) => entry.id === running.id).map(
        (entry) => entry.id,
      ),
    ).toEqual(["running"]);
  });
  it("follows moved parent aliases without adding a duplicate source row", () => {
    const next = thread("continued", undefined, EnvironmentId.make("remote"));
    const original = {
      ...thread("original"),
      handoff: {
        state: "departed" as const,
        handoffId: "move",
        environmentId: next.environmentId,
        threadId: next.id,
        label: "Remote",
      },
    };
    const child = thread("child", "original");
    const rows = flatten(buildSidebarLineage([child, next], [original, next, child]));
    expect(rows.map((row) => row.node.ref.threadId)).toEqual(["continued", "child"]);
  });
  it("nests immediate parents and retains filtered ancestors as context only", () => {
    const a = thread("a"),
      b = thread("b", "a"),
      c = thread("c", "b");
    const rows = flatten(buildSidebarLineage([c, b], [a, b, c]));
    expect(rows.map((row) => [row.node.ref.threadId, row.depth, row.node.contextOnly])).toEqual([
      ["a", 0, true],
      ["b", 1, false],
      ["c", 2, false],
    ]);
  });
  it("reveals the selected path through collapsed and preview-limited groups", () => {
    const a = thread("a"),
      children = Array.from({ length: 12 }, (_, index) => thread(`child-${index}`, "a"));
    const forest = buildSidebarLineage([a, ...children], [a, ...children]);
    const rows = flatten(forest, new Set([key("a")]), key("child-11"));
    expect(rows.map((row) => row.node.ref.threadId)).toEqual(["a", "child-11"]);
    expect(rows[0]?.hiddenCount).toBe(11);
  });
  it("keeps missing parents navigable as context and isolates environment identities", () => {
    const local = thread("same", "missing"),
      remote = thread("same", undefined, EnvironmentId.make("remote"));
    const rows = flatten(buildSidebarLineage([local, remote], [local, remote]));
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => row.node.key)).size).toBe(3);
    expect(rows.find((row) => row.node.ref.threadId === "missing")?.node.thread).toBeNull();
  });
  it("excludes settled subagents and never shows settled ancestors in Active", () => {
    const owner = { ...thread("owner"), archivedAt: null, settledOverride: null };
    const settledSubagent = {
      ...thread("settled-subagent"),
      archivedAt: null,
      settledOverride: "settled" as const,
      lineage: {
        ...thread("settled-subagent").lineage,
        parentThreadId: owner.id,
        relationshipToParent: "subagent" as const,
      },
    };
    const activeSubagent = {
      ...settledSubagent,
      id: ThreadId.make("active-subagent"),
      settledOverride: null,
    };
    expect(
      activeSidebarLineageThreads(
        [owner],
        [owner, settledSubagent, activeSubagent],
        () => false,
      ).map((entry) => entry.id),
    ).toEqual(["owner", "active-subagent"]);

    const settledParent = {
      ...thread("settled-parent"),
      archivedAt: null,
      settledOverride: "settled" as const,
    };
    const activeChild = {
      ...thread("active-child", "settled-parent"),
      archivedAt: null,
      settledOverride: null,
    };
    const activeMiddleChild = {
      ...thread("active-grandchild", "settled-middle"),
      archivedAt: null,
      settledOverride: null,
    };
    const settledMiddle = {
      ...thread("settled-middle", "owner"),
      archivedAt: null,
      settledOverride: "settled" as const,
    };
    const rows = flatten(
      buildSidebarLineage(
        [owner, activeChild, activeMiddleChild],
        [owner, settledParent, activeChild, settledMiddle, activeMiddleChild],
      ),
    );
    expect(rows.map((row) => [row.node.ref.threadId, row.depth, row.node.contextOnly])).toEqual([
      ["owner", 0, false],
      ["active-grandchild", 1, false],
      ["active-child", 0, false],
    ]);
  });
  it("cuts malformed cycles and handles deep chains without recursion", () => {
    const cycle = [thread("a", "b"), thread("b", "a")];
    expect(flatten(buildSidebarLineage(cycle, cycle))).toHaveLength(2);
    const deep = Array.from({ length: 10_000 }, (_, index) =>
      thread(String(index), index ? String(index - 1) : undefined),
    );
    const rows = flatten(buildSidebarLineage(deep.toReversed(), deep));
    expect(rows).toHaveLength(10_000);
    expect(rows.at(-1)?.depth).toBe(9_999);
  });

  it("buckets a lineage under working if any descendant is working, and bumps finished lineages to the top", () => {
    type Partitionable = SidebarLineageThread &
      SidebarLineagePartitionThread & { readonly working: boolean };
    const make = (
      id: string,
      opts: {
        parent?: string;
        working?: boolean;
        createdAt?: string;
        completedAt?: string | null;
        requestedAt?: string;
        settledOverride?: "settled" | null;
      } = {},
    ): Partitionable => ({
      ...thread(id, opts.parent),
      createdAt: opts.createdAt ?? "2026-01-01T00:00:00.000Z",
      unsettledAt: null,
      latestRun:
        opts.completedAt !== undefined || opts.requestedAt !== undefined
          ? {
              runId: "run-1" as never,
              status: opts.working ? "running" : "completed",
              requestedAt: opts.requestedAt ?? opts.createdAt ?? "2026-01-01T00:00:00.000Z",
              startedAt: null,
              completedAt: opts.completedAt ?? null,
              assistantMessageId: null,
            }
          : null,
      latestUserAuthoredMessageAt: opts.requestedAt ?? opts.createdAt ?? "2026-01-01T00:00:00.000Z",
      settledOverride: opts.settledOverride ?? null,
      working: opts.working === true,
    });

    // Lineage A: parent done, grandchild still working -> entire lineage in Working
    const parentA = make("parent-a", { createdAt: "2026-01-01T01:00:00.000Z" });
    const childA = make("child-a", { parent: "parent-a", createdAt: "2026-01-01T01:05:00.000Z" });
    const grandchildA = make("grandchild-a", {
      parent: "child-a",
      working: true,
      createdAt: "2026-01-01T01:10:00.000Z",
    });

    // Lineage B: parent finished earlier, but its child finished most recently -> bumped to top of Active
    const parentB = make("parent-b", {
      createdAt: "2026-01-01T00:10:00.000Z",
      completedAt: "2026-01-01T00:20:00.000Z",
    });
    const childB = make("child-b", {
      parent: "parent-b",
      createdAt: "2026-01-01T00:15:00.000Z",
      completedAt: "2026-01-01T03:00:00.000Z",
    });

    // Lineage C: standalone finished thread newer than parentB but older than childB
    const standaloneC = make("standalone-c", {
      createdAt: "2026-01-01T02:00:00.000Z",
      completedAt: "2026-01-01T02:00:00.000Z",
    });

    // Lineage D: context-only working ancestor (e.g. pinned parent) with done child -> child stays in Active
    const pinnedParentD = make("pinned-d", {
      working: true,
      createdAt: "2026-01-01T05:00:00.000Z",
    });
    const childD = make("child-d", {
      parent: "pinned-d",
      createdAt: "2026-01-01T00:30:00.000Z",
      completedAt: "2026-01-01T00:30:00.000Z",
    });

    const primary = [parentA, childA, grandchildA, parentB, childB, standaloneC, childD];
    const shells = [...primary, pinnedParentD];
    const forest = buildSidebarLineage(primary, shells);

    const { activeRoots, workingRoots } = partitionSidebarLineage(forest, {
      isWorking: (entry) => entry.working,
    });

    expect(workingRoots.map((root) => root.ref.threadId)).toEqual(["parent-a"]);
    expect(activeRoots.map((root) => root.ref.threadId)).toEqual([
      "parent-b",
      "standalone-c",
      "pinned-d",
    ]);
    expect(isSidebarLineageWorking(workingRoots[0]!, (entry) => entry.working)).toBe(true);
    expect(isSidebarLineageWorking(activeRoots[2]!, (entry) => entry.working)).toBe(false);
    expect(sidebarLineageContainsKey(workingRoots[0]!, key("grandchild-a"))).toBe(true);
    expect(sidebarLineageContainsKey(workingRoots[0]!, key("standalone-c"))).toBe(false);

    // Observed return timestamp (e.g. from inbox return grace expiry) bumps a lineage to the top
    const withObservedReturn = partitionSidebarLineage(forest, {
      isWorking: (entry) => entry.working,
      observedReturnAt: (entry) =>
        entry.id === standaloneC.id ? Date.parse("2026-01-01T06:00:00.000Z") : undefined,
    });
    expect(withObservedReturn.activeRoots.map((root) => root.ref.threadId)).toEqual([
      "standalone-c",
      "parent-b",
      "pinned-d",
    ]);
  });
});
