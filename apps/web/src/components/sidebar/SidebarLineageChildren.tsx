import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { useGT } from "gt-react";
import { threadFamilies } from "../../state/threads";
import { useEnvironmentQuery } from "../../state/query";
import { appAtomRegistry } from "../../rpc/atomRegistry";

export function SidebarLineageChildren({
  threadRef,
  canLoadMore,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly canLoadMore: boolean;
}) {
  const [cursors, setCursors] = useState<readonly string[]>([""]);
  return (
    <>
      {cursors.map((cursor) => (
        <SidebarLineageChildPage
          key={cursor}
          threadRef={threadRef}
          cursor={cursor}
          canLoadMore={canLoadMore}
          onMore={(next) =>
            setCursors((current) => (current.includes(next) ? current : [...current, next]))
          }
        />
      ))}
    </>
  );
}

function SidebarLineageChildPage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly cursor: string;
  readonly canLoadMore: boolean;
  readonly onMore: (cursor: string) => void;
}) {
  const gt = useGT();
  const { environmentId, threadId } = props.threadRef;
  const result = useEnvironmentQuery(
    threadFamilies.childrenAtom(environmentId, threadId, props.cursor),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts this page's summaries in the shared shell registry while the group is expanded
  useEffect(
    () => threadFamilies.mountChildren(appAtomRegistry, environmentId, threadId, props.cursor),
    [environmentId, threadId, props.cursor],
  );
  if (result.error)
    return (
      <li className="list-none">
        <button
          type="button"
          onClick={() =>
            threadFamilies.refreshChildren(appAtomRegistry, environmentId, threadId, props.cursor)
          }
          className="px-3 py-2 text-xs text-sidebar-muted-foreground"
        >
          {gt("Retry loading child threads")}
        </button>
      </li>
    );
  if (result.isPending)
    return (
      <li className="list-none px-3 py-2 text-xs text-sidebar-muted-foreground" role="status">
        {gt("Loading child threads…")}
      </li>
    );
  const next = result.data?.nextCursor;
  return next == null || !props.canLoadMore ? null : (
    <li className="list-none">
      <button
        type="button"
        onClick={() => props.onMore(next)}
        className="px-3 py-2 text-xs text-sidebar-muted-foreground"
      >
        {gt("Load more child threads")}
      </button>
    </li>
  );
}
