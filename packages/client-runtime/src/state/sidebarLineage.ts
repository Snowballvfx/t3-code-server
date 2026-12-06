import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { scopedThreadKey } from "../environment/index.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { isThreadWorking } from "./threadInbox.ts";

export function sidebarLineageAttention(thread: EnvironmentThreadShell): number {
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null
  )
    return 4;
  if (thread.latestRun?.status === "failed") return 3;
  if (
    thread.latestRun?.completedAt &&
    (thread.lastVisitedAt == null || thread.latestRun.completedAt > thread.lastVisitedAt)
  )
    return 2;
  return isThreadWorking(thread) ? 1 : 0;
}

export interface SidebarLineageThread {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly archivedAt?: string | null;
  readonly settledOverride?: OrchestrationV2ThreadShell["settledOverride"];
  readonly lineage: OrchestrationV2ThreadShell["lineage"];
  readonly dispatchedFrom?: OrchestrationV2ThreadShell["dispatchedFrom"];
  readonly delegatedFrom?: OrchestrationV2ThreadShell["delegatedFrom"] | null;
  readonly handoff?: OrchestrationV2ThreadShell["handoff"] | null;
}

function isSettledOrArchivedLineageThread(thread: SidebarLineageThread | null): boolean {
  return thread !== null && (thread.archivedAt != null || thread.settledOverride === "settled");
}

export function activeSidebarLineageThreads<
  T extends SidebarLineageThread & { readonly archivedAt: string | null },
>(primary: readonly T[], shells: readonly T[], needsAttention: (thread: T) => boolean): T[] {
  const result = [...primary];
  const keys = new Set(
    primary.map((thread) =>
      scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id }),
    ),
  );
  const children = new Map<string, T[]>();
  for (const thread of shells) {
    if (
      thread.archivedAt !== null ||
      thread.settledOverride === "settled" ||
      thread.lineage.sideChat ||
      thread.lineage.workflowStep
    )
      continue;
    if (thread.lineage.relationshipToParent !== "subagent" && thread.delegatedFrom == null)
      continue;
    const key = scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
    if (keys.has(key)) continue;
    const parent = sidebarLineageParent(thread);
    if (parent === null) continue;
    const parentKey = scopedThreadKey(parent);
    const list = children.get(parentKey) ?? [];
    list.push(thread);
    children.set(parentKey, list);
    if (needsAttention(thread)) {
      keys.add(key);
      result.push(thread);
    }
  }
  for (let index = 0; index < result.length; index++) {
    const thread = result[index]!;
    for (const child of children.get(
      scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id }),
    ) ?? []) {
      const key = scopedThreadKey({ environmentId: child.environmentId, threadId: child.id });
      if (!keys.has(key)) {
        keys.add(key);
        result.push(child);
      }
    }
  }
  return result;
}

function sidebarLineageParent(thread: SidebarLineageThread): ScopedThreadRef | null {
  if (thread.lineage.parentThreadId !== null) {
    return { environmentId: thread.environmentId, threadId: thread.lineage.parentThreadId };
  }
  return thread.dispatchedFrom ?? thread.delegatedFrom ?? null;
}

export interface SidebarLineageNode<T> {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly thread: T | null;
  readonly contextOnly: boolean;
  readonly children: SidebarLineageNode<T>[];
  descendantCount: number;
  attention: number;
}

export interface SidebarLineageRow<T> {
  readonly node: SidebarLineageNode<T>;
  readonly parentKey: string | null;
  readonly depth: number;
  readonly hiddenCount: number;
}

/** Primary rows define eligibility and activity order; other shells supply ancestry only. */
export function buildSidebarLineage<T extends SidebarLineageThread>(
  primary: readonly T[],
  shells: readonly T[],
  attention: (thread: T) => number = () => 0,
): SidebarLineageNode<T>[] {
  const byKey = new Map(
    shells.map((thread) => [
      scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id }),
      thread,
    ]),
  );
  const primaryKeys = new Set<string>();
  for (const thread of primary) {
    const key = scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
    primaryKeys.add(key);
    byKey.set(key, thread);
  }
  const aliases = new Map<string, ScopedThreadRef>();
  for (const [key, thread] of byKey) {
    if (thread.handoff?.state === "departed") {
      const target = {
        environmentId: thread.handoff.environmentId,
        threadId: thread.handoff.threadId,
      };
      if (byKey.has(scopedThreadKey(target))) aliases.set(key, target);
    }
  }
  const resolveParent = (current: T | null): ScopedThreadRef | null => {
    if (current === null) return null;
    let parent = sidebarLineageParent(current);
    const seen = new Set<string>();
    while (parent !== null) {
      let parentKey = scopedThreadKey(parent);
      const seenAliases = new Set<string>();
      while (aliases.has(parentKey) && !seenAliases.has(parentKey)) {
        seenAliases.add(parentKey);
        parent = aliases.get(parentKey)!;
        parentKey = scopedThreadKey(parent);
      }
      if (seen.has(parentKey)) return null;
      seen.add(parentKey);
      const parentThread = byKey.get(parentKey) ?? null;
      // Never materialize settled or archived threads as ancestor headers in Active.
      if (!primaryKeys.has(parentKey) && isSettledOrArchivedLineageThread(parentThread)) {
        parent = parentThread === null ? null : sidebarLineageParent(parentThread);
        continue;
      }
      return parent;
    }
    return null;
  };
  const nodes = new Map<string, SidebarLineageNode<T>>();
  const parents = new Map<string, string>();
  for (const thread of primary) {
    let ref: ScopedThreadRef | null = { environmentId: thread.environmentId, threadId: thread.id };
    while (ref !== null) {
      const key = scopedThreadKey(ref);
      if (nodes.has(key)) break;
      const current = byKey.get(key) ?? null;
      nodes.set(key, {
        key,
        ref,
        thread: current,
        contextOnly: !primaryKeys.has(key),
        children: [],
        descendantCount: 0,
        attention: current === null ? 0 : attention(current),
      });
      const parent = resolveParent(current);
      if (parent !== null) parents.set(key, scopedThreadKey(parent));
      ref = parent;
    }
  }
  // Cut one edge per cycle, deterministically, before linking any children.
  const done = new Set<string>();
  for (const key of [...nodes.keys()].sort()) {
    const path = new Set<string>();
    let cursor: string | undefined = key;
    while (cursor !== undefined && !done.has(cursor)) {
      if (path.has(cursor)) {
        parents.delete(cursor);
        break;
      }
      path.add(cursor);
      cursor = parents.get(cursor);
    }
    for (const seen of path) done.add(seen);
  }
  const roots: SidebarLineageNode<T>[] = [];
  for (const node of nodes.values()) {
    const parent = nodes.get(parents.get(node.key) ?? "");
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  // Insertion follows primary activity order, including ancestors first encountered through a child.
  const ordered: SidebarLineageNode<T>[] = [];
  const pending = [...roots];
  while (pending.length > 0) {
    const node = pending.pop()!;
    ordered.push(node);
    pending.push(...node.children);
  }
  for (const node of [...ordered].reverse()) {
    node.descendantCount = node.children.reduce(
      (count, child) => count + (child.contextOnly ? 0 : 1) + child.descendantCount,
      0,
    );
    for (const child of node.children) node.attention = Math.max(node.attention, child.attention);
  }
  return roots;
}

export function flattenSidebarLineage<T>(
  roots: readonly SidebarLineageNode<T>[],
  options: {
    readonly collapsed: ReadonlySet<string>;
    readonly showAll: ReadonlySet<string>;
    readonly selectedKey: string | null;
    readonly previewCount?: number;
  },
): SidebarLineageRow<T>[] {
  const parents = new Map<string, string>();
  const scan = [...roots];
  while (scan.length > 0) {
    const node = scan.pop()!;
    for (const child of node.children) parents.set(child.key, node.key);
    scan.push(...node.children);
  }
  const revealed = new Set<string>();
  let selected = options.selectedKey;
  while (selected !== null && !revealed.has(selected)) {
    revealed.add(selected);
    selected = parents.get(selected) ?? null;
  }
  const rows: SidebarLineageRow<T>[] = [];
  const stack = [...roots]
    .reverse()
    .map((node) => ({ node, parentKey: null as string | null, depth: 0 }));
  while (stack.length > 0) {
    const row = stack.pop()!;
    const limit = options.collapsed.has(row.node.key)
      ? 0
      : options.showAll.has(row.node.key)
        ? Infinity
        : (options.previewCount ?? 6);
    const children = row.node.children.filter(
      (child, index) => index < limit || revealed.has(child.key),
    );
    rows.push({ ...row, hiddenCount: row.node.children.length - children.length });
    for (const node of [...children].reverse())
      stack.push({ node, parentKey: row.node.key, depth: row.depth + 1 });
  }
  return rows;
}
