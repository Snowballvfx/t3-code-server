import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey } from "../environment/index.ts";
import {
  buildSidebarLineage,
  activeSidebarLineageThreads,
  flattenSidebarLineage,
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
});
