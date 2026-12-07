import { useAtomValue } from "@effect/atom-react";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { memo } from "react";

import { useThreadShells } from "../../state/entities";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuItem } from "../ui/sidebar";
import { sidebarProviderEntriesAtom } from "./sidebarProviderEntriesAtom";
import { deriveActiveWorkingProviderCounters } from "./SidebarWorkingAgentsCounter.logic";

const WORKING_AGENT_TOOLTIP = ({
  provider,
  count,
}: {
  readonly provider: string;
  readonly count: number;
}) =>
  msg`${plural(
    { count },
    {
      "=1": part`${provider}: 1 working agent`,
      other: part`${provider}: ${{ count }} working agents`,
    },
  )}`;

/** Shows compact per-provider pills for agents actively executing right now. */
export const SidebarWorkingAgentsCounter = memo(function SidebarWorkingAgentsCounter() {
  const gt = useGT();
  const messages = useMessages();
  const threads = useThreadShells();
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const counters = deriveActiveWorkingProviderCounters(threads, providerEntriesByEnvironment);

  if (counters.length === 0) return null;

  return (
    <SidebarMenuItem className="flex min-w-0 shrink items-center">
      <div
        className="flex min-w-0 items-center gap-1 overflow-x-auto pl-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        aria-label={gt`Active working agents`}
      >
        {counters.map((counter) => {
          const tooltipLabel = messages(
            WORKING_AGENT_TOOLTIP({ provider: counter.displayName, count: counter.count }),
          );
          return (
            <SharedTooltipTrigger
              key={counter.key}
              render={
                <span
                  role="status"
                  aria-label={tooltipLabel}
                  data-working-agent-provider={counter.key}
                  data-working-agent-count={counter.count}
                  className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-sidebar-control-surface px-1.5 text-sidebar-foreground"
                />
              }
              label={tooltipLabel}
            >
              <ProviderInstanceIcon
                driverKind={counter.driverKind}
                displayName={counter.displayName}
                accentColor={counter.accentColor}
                acpRegistryAgentId={counter.acpRegistryAgentId}
                acpRegistryIconUrl={counter.acpRegistryIconUrl}
                showBadge={false}
                iconClassName="size-3.5 shrink-0"
              />
              <span className="text-2xs leading-none font-medium tabular-nums">
                {counter.count}
              </span>
            </SharedTooltipTrigger>
          );
        })}
      </div>
    </SidebarMenuItem>
  );
});
