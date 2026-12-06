import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_threads_lineage_parent_idx
    ON orchestration_v2_projection_threads(json_extract(payload_json, '$.lineage.parentThreadId'), thread_id)
    WHERE deleted_at IS NULL AND archived_at IS NULL AND json_valid(payload_json)`;
  yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_threads_dispatch_parent_idx
    ON orchestration_v2_projection_threads(json_extract(payload_json, '$.dispatchedFrom.threadId'), json_extract(payload_json, '$.dispatchedFrom.environmentId'), thread_id)
    WHERE deleted_at IS NULL AND archived_at IS NULL AND json_valid(payload_json)`;
  yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_threads_delegation_parent_idx
    ON orchestration_v2_projection_threads(json_extract(payload_json, '$.delegatedFrom.threadId'), json_extract(payload_json, '$.delegatedFrom.environmentId'), thread_id)
    WHERE deleted_at IS NULL AND archived_at IS NULL AND json_valid(payload_json)`;
});
