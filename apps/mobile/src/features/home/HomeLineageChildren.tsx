import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { useGT } from "gt-react-native";
import { threadFamilies } from "../../state/threads";
import { useEnvironmentQuery } from "../../state/query";
import { appAtomRegistry } from "../../state/atom-registry";
import { RowPressable } from "../../components/ui/RowPressable";
import { AppText } from "../../components/ui/AppText";

export function HomeLineageChildren({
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
        <HomeLineageChildPage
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

function HomeLineageChildPage(props: {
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the expanded group's page in the shared shell registry
  useEffect(
    () => threadFamilies.mountChildren(appAtomRegistry, environmentId, threadId, props.cursor),
    [environmentId, threadId, props.cursor],
  );
  if (result.error)
    return (
      <RowPressable
        accessibilityRole="button"
        onPress={() =>
          threadFamilies.refreshChildren(appAtomRegistry, environmentId, threadId, props.cursor)
        }
        className="min-h-11 justify-center px-3"
      >
        <AppText>{gt("Retry loading child threads")}</AppText>
      </RowPressable>
    );
  if (result.isPending)
    return (
      <AppText accessibilityRole="text" className="px-3 py-2">
        {gt("Loading child threads…")}
      </AppText>
    );
  const next = result.data?.nextCursor;
  return next == null || !props.canLoadMore ? null : (
    <RowPressable
      accessibilityRole="button"
      onPress={() => props.onMore(next)}
      className="min-h-11 justify-center px-3"
    >
      <AppText>{gt("Load more child threads")}</AppText>
    </RowPressable>
  );
}
