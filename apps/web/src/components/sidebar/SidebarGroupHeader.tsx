import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronDownIcon } from "lucide-react";
import { useGT } from "gt-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";

export function SidebarGroupHeader(props: {
  readonly rowId: string;
  readonly testId?: string;
  readonly parentRowId?: string | undefined;
  readonly label: string;
  readonly collapsed: boolean;
  readonly count: number;
  readonly countIsLowerBound?: boolean;
  readonly icon?: ReactNode;
  readonly indicator?: ReactNode;
  readonly actions?: ReactNode;
  readonly selected?: boolean;
  readonly contextOnly?: boolean;
  readonly onToggle: () => void;
  readonly onOpen?: (() => void) | undefined;
  readonly onContextMenu?:
    | ((position: { x: number; y: number }, source: ContextMenuSource) => void)
    | undefined;
}) {
  const gt = useGT();
  const disclosureId = `disclosure:${props.rowId}`;
  return (
    <li
      className="group/project-folder relative mt-2 list-none first:mt-0"
      data-testid={props.testId ?? "sidebar-group"}
    >
      <div
        className={cn(
          "flex h-8 items-center rounded-(--control-radius) hover:bg-sidebar-row-hover",
          props.selected && "bg-sidebar-row-active",
        )}
      >
        <button
          type="button"
          data-sidebar-row={props.rowId}
          data-sidebar-parent={props.parentRowId}
          data-sidebar-disclosure={disclosureId}
          aria-expanded={!props.collapsed}
          aria-label={props.label}
          aria-current={props.selected ? "page" : undefined}
          onClick={props.onOpen ?? props.onToggle}
          onContextMenu={
            props.onContextMenu
              ? (event) => {
                  event.preventDefault();
                  props.onContextMenu?.(
                    { x: event.clientX, y: event.clientY },
                    contextMenuSourceOf(event),
                  );
                }
              : undefined
          }
          className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {props.icon}
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90">
            {props.label}
          </span>
          {props.contextOnly ? (
            <span className="text-xs text-sidebar-muted-foreground">{gt("Ancestor")}</span>
          ) : null}
          {props.indicator}
          {props.collapsed && props.count > 0 ? (
            <span className="text-xs tabular-nums text-sidebar-muted-foreground">
              {props.count}
              {props.countIsLowerBound ? "+" : ""}
            </span>
          ) : null}
        </button>
        {props.actions}
        <button
          id={disclosureId}
          type="button"
          data-sidebar-action-for={props.rowId}
          aria-label={
            props.collapsed
              ? gt("Expand {name}", { name: props.label })
              : gt("Collapse {name}", { name: props.label })
          }
          aria-expanded={!props.collapsed}
          onClick={props.onToggle}
          className="flex size-8 shrink-0 items-center justify-center rounded-(--control-radius) outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 text-sidebar-muted-foreground", props.collapsed && "-rotate-90")}
          />
        </button>
      </div>
    </li>
  );
}
