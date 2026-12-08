import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  FORK_SIDEBAR_LINEAGE_INDEX_NAMES,
  reconciledForkMigrationHistory,
} from "./forkMigrations.ts";
import { hasPendingMigrations, migrationManifest, runMigrations } from "./Migrations.ts";

describe("forkMigrations", () => {
  it("strips only the legacy 131_SidebarLineageIndexes row from migration history", () => {
    const legacy = reconciledForkMigrationHistory([
      { id: 130, name: "CleanMessageSearchIndex" },
      { id: 131, name: "SidebarLineageIndexes" },
    ]);
    assert.deepStrictEqual(legacy, [{ id: 130, name: "CleanMessageSearchIndex" }]);

    // Upstream 0.1.15 claims id 131 for WorkflowRunResultPreviews; never strip it.
    const upstream = reconciledForkMigrationHistory([
      { id: 130, name: "CleanMessageSearchIndex" },
      { id: 131, name: "WorkflowRunResultPreviews" },
    ]);
    assert.deepStrictEqual(upstream, [
      { id: 130, name: "CleanMessageSearchIndex" },
      { id: 131, name: "WorkflowRunResultPreviews" },
    ]);
  });

  it.effect("creates sidebar lineage indexes without recording a numbered migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();

      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        history.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      assert.strictEqual(
        history.some((row) => row.name === "SidebarLineageIndexes"),
        false,
      );

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index'
          AND name IN (
            'orchestration_v2_threads_lineage_parent_idx',
            'orchestration_v2_threads_dispatch_parent_idx',
            'orchestration_v2_threads_delegation_parent_idx'
          )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        indexes.map((row) => row.name),
        [...FORK_SIDEBAR_LINEAGE_INDEX_NAMES].toSorted(),
      );
      assert.strictEqual(yield* hasPendingMigrations(), false);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("reconciles legacy 131_SidebarLineageIndexes rows on startup", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();

      // Simulate a database written by an earlier 0.1.14 lineage build.
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (131, 'SidebarLineageIndexes')
      `;
      yield* sql`DROP INDEX orchestration_v2_threads_lineage_parent_idx`;

      assert.strictEqual(yield* hasPendingMigrations(), true);

      assert.deepStrictEqual(yield* runMigrations(), []);

      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        history.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index'
          AND name IN (
            'orchestration_v2_threads_lineage_parent_idx',
            'orchestration_v2_threads_dispatch_parent_idx',
            'orchestration_v2_threads_delegation_parent_idx'
          )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        indexes.map((row) => row.name),
        [...FORK_SIDEBAR_LINEAGE_INDEX_NAMES].toSorted(),
      );
      assert.strictEqual(yield* hasPendingMigrations(), false);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
