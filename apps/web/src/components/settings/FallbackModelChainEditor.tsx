import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type {
  ModelSelection,
  ProviderInstanceId,
  ProviderOptionSelection,
} from "@t3tools/contracts";
import type { FallbackRowQuotaStatus } from "@t3tools/client-runtime/state/fallback-chain";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  GripVerticalIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";

import { useFallbackModelChain, type FallbackModelChainItem } from "~/hooks/useFallbackModelChain";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function QuotaStatusPill(props: {
  readonly status: FallbackRowQuotaStatus;
  readonly sharesQuotaPool: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((current) => current.timestampFormat);
  const { status, sharesQuotaPool } = props;

  if (status.kind === "exhausted") {
    const formatted = status.resetsAt
      ? formatUpcomingTimestamp(status.resetsAt, timestampFormat, undefined, undefined, m)
      : null;
    return (
      <Badge variant="warning" size="sm">
        {formatted ? gt`Exhausted · resets ${{ time: formatted }}` : gt`Exhausted`}
      </Badge>
    );
  }
  if (status.kind === "near_limit") {
    return (
      <Badge variant="warning" size="sm">
        {gt`${{ percent: status.maxUsedPercent }}% used`}
      </Badge>
    );
  }
  if (status.kind === "disabled") {
    return (
      <Badge variant="outline" size="sm">
        <T>Disabled</T>
      </Badge>
    );
  }
  if (status.kind === "unavailable") {
    return (
      <Badge variant="outline" size="sm">
        <T>Unavailable</T>
      </Badge>
    );
  }
  if (sharesQuotaPool) {
    return (
      <Badge
        variant="secondary"
        size="sm"
        title={gt`Shares the same provider quota pool as an earlier model in this chain.`}
      >
        <AlertTriangleIcon className="size-3 shrink-0" />
        <T>Shared pool</T>
      </Badge>
    );
  }
  if (status.maxUsedPercent !== null) {
    return (
      <span className="text-2xs tabular-nums text-muted-foreground">
        {gt`${{ percent: Math.max(0, 100 - status.maxUsedPercent) }}% left`}
      </span>
    );
  }
  return (
    <span className="text-2xs text-muted-foreground">
      <T>Ready</T>
    </span>
  );
}

function FallbackModelRow(props: {
  readonly item: FallbackModelChainItem;
  readonly count: number;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly environmentId: ReturnType<typeof useFallbackModelChain>["environmentId"];
  readonly modelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
  readonly onModelChange: (instanceId: ProviderInstanceId, model: string) => void;
  readonly onOptionsChange: (options: ReadonlyArray<ProviderOptionSelection> | undefined) => void;
  readonly onMove: (steps: number) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { item, count, entries, environmentId, modelDisabledReason } = props;
  const position = item.index + 1;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.key });

  const modelLabel =
    item.entry?.models.find((candidate) => candidate.slug === item.selection.model)?.name ??
    item.selection.model;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-testid={`fallback-chain-row-${item.index}`}
      className={cn(
        "flex flex-wrap items-center gap-2 px-3 py-2",
        isDragging && "relative z-10 rounded-lg bg-background shadow-md",
      )}
    >
      <span className="w-5 shrink-0 text-center text-xs font-medium tabular-nums text-muted-foreground">
        {position}
      </span>
      <span
        ref={setActivatorNodeRef}
        {...listeners}
        aria-hidden
        className="hidden size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 hover:text-foreground active:cursor-grabbing sm:flex"
      >
        <GripVerticalIcon className="size-3.5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <ProviderModelPicker
          environmentId={environmentId}
          activeInstanceId={item.selection.instanceId}
          model={item.selection.model}
          lockedProvider={null}
          instanceEntries={entries}
          modelOptionsByInstance={item.modelOptions}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          triggerAriaLabel={gt`Fallback model ${{ position }}`}
          getModelDisabledReason={modelDisabledReason}
          onInstanceModelChange={props.onModelChange}
        />
        {item.entry && !item.disabledReason ? (
          <TraitsPicker
            provider={item.entry.driverKind}
            models={item.entry.models}
            model={item.selection.model}
            modelOptions={item.selection.options ?? []}
            allowPromptInjectedEffort={false}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            onModelOptionsChange={props.onOptionsChange}
          />
        ) : null}
        <QuotaStatusPill status={item.quotaStatus} sharesQuotaPool={item.sharesQuotaPool} />
      </div>
      <span className="flex shrink-0 items-center gap-0.5">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={item.index === 0}
          aria-label={gt`Move ${{ model: modelLabel }} up`}
          onClick={() => props.onMove(-1)}
        >
          <ArrowUpIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={item.index === count - 1}
          aria-label={gt`Move ${{ model: modelLabel }} down`}
          onClick={() => props.onMove(1)}
        >
          <ArrowDownIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Remove ${{ model: modelLabel }}`}
          onClick={props.onRemove}
        >
          <XIcon />
        </Button>
      </span>
    </li>
  );
}

/**
 * Ordered list editor for concatenating fallback models & effort/trait options.
 * When the active model runs out of quota, T3 walks this list in order before snoozing.
 */
export function FallbackModelChainEditor(props: {
  readonly primarySelection?: ModelSelection | null;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const chain = useFallbackModelChain({ primarySelection: props.primarySelection ?? null });
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const keys = chain.items.map((item) => item.key);

  const handleDragEnd = (event: DragEndEvent) => {
    if (event.over === null || event.active.id === event.over.id) return;
    const from = keys.indexOf(String(event.active.id));
    const to = keys.indexOf(String(event.over.id));
    if (from !== -1 && to !== -1) chain.move(from, to);
  };

  const handleAdd = () => {
    const result = chain.append();
    if (result.error) {
      toastManager.add({
        type: "error",
        title: gt`Fallback model not added`,
        description: result.error,
      });
    }
  };

  const handleModelChange = (index: number, instanceId: ProviderInstanceId, model: string) => {
    const result = chain.updateModel(index, instanceId, model);
    if (result.error) {
      toastManager.add({
        type: "error",
        title: gt`Fallback model not saved`,
        description: result.error,
      });
    }
  };

  return (
    <SettingsRow
      serverScoped
      settingKeys={["fallbackModelSelections", "fallbackModelSelection"]}
      mixed={chain.mixed}
      {...searchableSetting("fallback-model")}
      description={gt`Ordered list of fallback models and effort levels. When a model hits its quota limit, T3 switches down this chain before snoozing until the earliest reset.`}
      resetAction={
        chain.isModified ? (
          <SettingResetButton ariaLabel={gt`Clear fallback models`} onClick={() => chain.reset()} />
        ) : null
      }
      control={
        <div className="flex items-center gap-2">
          <span className="text-2xs tabular-nums text-muted-foreground">
            <T>
              <Var>{chain.items.length}</Var> / <Var>{chain.maxItems}</Var>
            </T>
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!chain.canAdd}
            onClick={handleAdd}
          >
            <PlusIcon className="size-3.5" />
            <T>Add fallback model</T>
          </Button>
        </div>
      }
    >
      <div className="mt-2 flex w-full flex-col gap-2">
        {chain.mixed ? (
          <p className="text-xs text-muted-foreground">
            <T>
              Fallback chains differ across selected environments. Add a model or clear to replace
              them with one shared chain.
            </T>
          </p>
        ) : null}
        {chain.items.length > 0 ? (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis, restrictToParentElement]}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={keys} strategy={verticalListSortingStrategy}>
              <ol
                aria-label={gt`Fallback models, in priority order`}
                className="divide-y divide-border/60 rounded-lg border border-border/60 bg-background/40"
              >
                <li className="flex items-center gap-2 bg-muted/25 px-3 py-1.5 text-xs text-muted-foreground">
                  <span className="w-5 text-center font-medium">0</span>
                  <span>
                    <T>Current thread / default model (starts chain)</T>
                  </span>
                </li>
                {chain.items.map((item) => (
                  <FallbackModelRow
                    key={item.key}
                    item={item}
                    count={chain.items.length}
                    entries={chain.entries}
                    environmentId={chain.environmentId}
                    modelDisabledReason={chain.modelDisabledReason}
                    onModelChange={(instanceId, model) =>
                      handleModelChange(item.index, instanceId, model)
                    }
                    onOptionsChange={(options) => chain.updateOptions(item.index, options)}
                    onMove={(steps) => chain.move(item.index, item.index + steps)}
                    onRemove={() => chain.remove(item.index)}
                  />
                ))}
              </ol>
            </SortableContext>
          </DndContext>
        ) : (
          <div className="rounded-lg border border-dashed border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
            <T>
              No fallback models configured. Add one or more models to automatically fail over when
              a provider runs out of quota.
            </T>
          </div>
        )}
      </div>
    </SettingsRow>
  );
}
