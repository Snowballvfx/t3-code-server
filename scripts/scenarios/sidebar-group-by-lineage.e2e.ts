import { expect } from "e2e";
import * as Effect from "effect/Effect";
import { CommandId, ThreadId, ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts";
import { T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

test(
  "Lineage grouping nests descendants and keeps parent navigation separate from disclosure",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("lineage-demo");
    const parent = await t3.thread({ project, title: "Lineage parent", messages: ["Start"] });
    await runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const rpc = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
          for (const [source, target, title] of [
            [parent.threadId, "lineage-child", "Lineage child"],
            ["lineage-child", "lineage-grandchild", "Lineage grandchild"],
          ]) {
            yield* rpc[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
              type: "thread.fork",
              commandId: CommandId.make("fork:" + target),
              sourceThreadId: ThreadId.make(source!),
              targetThreadId: ThreadId.make(target!),
              title,
              sourcePoint: { type: "latest_stable" },
              createdBy: "user",
              creationSource: "web",
            });
            yield* makeState(T3_HOME).cli([
              "thread",
              "send",
              target!,
              "Continue",
              "--wait",
              "--json",
            ]);
          }
        }),
      ),
    );
    await t3.open("/settings/labs");
    await screen.getByRole("combobox", "Sidebar grouping").tap();
    await screen.getByRole("option", "Group by lineage", { exact: true }).tap();
    await t3.open(parent);
    await expect(
      screen.getByRole("button", "Collapse Lineage parent", { exact: true }),
    ).toBeVisible();
    await expect(
      screen.getByRole("button", "Collapse Lineage child", { exact: true }),
    ).toBeVisible();
    await app.screenshot("lineage-expanded");
    await screen.getByRole("button", "Collapse Lineage parent", { exact: true }).tap();
    await expect(
      screen.getByRole("button", "Collapse Lineage child", { exact: true }),
    ).not.toBeVisible();
    await screen.getByRole("button", "Expand Lineage parent", { exact: true }).tap();
    await screen.getByRole("button", "Lineage child", { exact: true }).tap();
    await expect(screen.getByRole("button", "Lineage child", { exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await screen.getByRole("button", "Collapse Lineage parent", { exact: true }).tap();
    await expect(screen.getByRole("button", "Lineage child", { exact: true })).toBeVisible();
    await app.screenshot("selected-child-in-collapsed-lineage");
  },
);
