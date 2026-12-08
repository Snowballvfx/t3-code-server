import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

interface MigrationHistoryRow {
  readonly id: number;
  readonly name: string;
}

/**
 * Legacy numbered migrations that earlier fork builds recorded in upstream's
 * `effect_sql_migrations` table. Upstream owns the sequential migration ID space,
 * so startup and preflight reconcile these rows out before checking or running
 * upstream migrations.
 */
const LEGACY_FORK_MIGRATIONS = [{ id: 131, name: "SidebarLineageIndexes" }] as const;

export const FORK_SIDEBAR_LINEAGE_INDEX_NAMES = [
  "orchestration_v2_threads_lineage_parent_idx",
  "orchestration_v2_threads_dispatch_parent_idx",
  "orchestration_v2_threads_delegation_parent_idx",
] as const;

function isLegacyForkMigration(row: MigrationHistoryRow): boolean {
  return LEGACY_FORK_MIGRATIONS.some((legacy) => legacy.id === row.id && legacy.name === row.name);
}

/** The migration history as startup's fork reconciliation leaves it. */
export function reconciledForkMigrationHistory(
  history: ReadonlyArray<MigrationHistoryRow>,
): ReadonlyArray<MigrationHistoryRow> {
  return history.filter((row) => !isLegacyForkMigration(row));
}

const existingForkIndexNames = Effect.fn("existingForkIndexNames")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'index'
      AND name IN (
        'orchestration_v2_threads_lineage_parent_idx',
        'orchestration_v2_threads_dispatch_parent_idx',
        'orchestration_v2_threads_delegation_parent_idx'
      )
  `;
  return new Set(rows.map((row) => row.name));
});

const hasV2ThreadsTable = Effect.fn("hasV2ThreadsTable")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'orchestration_v2_projection_threads'
  `;
  return tables.length > 0;
});

const hasLegacyForkMigrationRows = Effect.fn("hasLegacyForkMigrationRows")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return false;
  const rows = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count
    FROM effect_sql_migrations
    WHERE migration_id = 131 AND name = 'SidebarLineageIndexes'
  `;
  return (rows[0]?.count ?? 0) > 0;
});

/** Read-only check for legacy fork migration rows or missing fork-owned indexes. */
export const hasPendingForkMigrations = Effect.fn("hasPendingForkMigrations")(function* () {
  if (yield* hasLegacyForkMigrationRows()) return true;
  if (!(yield* hasV2ThreadsTable())) return false;
  const existing = yield* existingForkIndexNames();
  return existing.size < FORK_SIDEBAR_LINEAGE_INDEX_NAMES.length;
});

/**
 * Removes legacy fork migration rows from `effect_sql_migrations` so upstream
 * migrations that claim the same IDs (such as 131_WorkflowRunResultPreviews)
 * are never skipped or rejected as collisions.
 */
export const reconcileLegacyForkMigrations = Effect.fn("reconcileLegacyForkMigrations")(
  function* () {
    if (!(yield* hasLegacyForkMigrationRows())) return [] as ReadonlyArray<string>;
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          DELETE FROM effect_sql_migrations
          WHERE migration_id = 131 AND name = 'SidebarLineageIndexes'
        `;
        return ["reconcile:131_SidebarLineageIndexes"] as ReadonlyArray<string>;
      }),
    );
  },
);

/**
 * Idempotently creates fork-owned sidebar lineage indexes without recording
 * numbered entries in upstream's `effect_sql_migrations` table.
 */
export const ensureForkIndexes = Effect.fn("ensureForkIndexes")(function* () {
  if (!(yield* hasV2ThreadsTable())) return [] as ReadonlyArray<string>;
  const existing = yield* existingForkIndexNames();
  if (existing.size >= FORK_SIDEBAR_LINEAGE_INDEX_NAMES.length) {
    return [] as ReadonlyArray<string>;
  }
  const sql = yield* SqlClient.SqlClient;
  const created: Array<string> = [];
  if (!existing.has("orchestration_v2_threads_lineage_parent_idx")) {
    yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_threads_lineage_parent_idx
      ON orchestration_v2_projection_threads(json_extract(payload_json, '$.lineage.parentThreadId'), thread_id)
      WHERE deleted_at IS NULL AND archived_at IS NULL AND json_valid(payload_json)`;
    created.push("orchestration_v2_threads_lineage_parent_idx");
  }
  if (!existing.has("orchestration_v2_threads_dispatch_parent_idx")) {
    yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_threads_dispatch_parent_idx
      ON orchestration_v2_projection_threads(json_extract(payload_json, '$.dispatchedFrom.threadId'), json_extract(payload_json, '$.dispatchedFrom.environmentId'), thread_id)
      WHERE deleted_at IS NULL AND archived_at IS NULL AND json_valid(payload_json)`;
    created.push("orchestration_v2_threads_dispatch_parent_idx");
  }
  if (!existing.has("orchestration_v2_threads_delegation_parent_idx")) {
    yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_threads_delegation_parent_idx
      ON orchestration_v2_projection_threads(json_extract(payload_json, '$.delegatedFrom.threadId'), json_extract(payload_json, '$.delegatedFrom.environmentId'), thread_id)
      WHERE deleted_at IS NULL AND archived_at IS NULL AND json_valid(payload_json)`;
    created.push("orchestration_v2_threads_delegation_parent_idx");
  }
  return created as ReadonlyArray<string>;
});
