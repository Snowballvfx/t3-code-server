import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";
import { backfillLineage } from "./backfill-thread-lineage.mjs";

function fixture() {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  db.exec(`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items(thread_id TEXT,type TEXT,payload_json TEXT);
    CREATE TABLE orchestration_events(event_id TEXT UNIQUE,aggregate_kind TEXT,stream_id TEXT,stream_version INTEGER,
      event_type TEXT,occurred_at TEXT,command_id TEXT,causation_event_id TEXT,correlation_id TEXT,actor_kind TEXT,
      payload_json TEXT,metadata_json TEXT,application_event_version INTEGER);`);
  const thread = (id, extra = {}) => {
    const value = {
      id,
      createdBy: "agent",
      creationSource: "mcp",
      createdAt: "2026-12-01T00:00:00.500Z",
      updatedAt: "2026-12-01T00:00:00.600Z",
      lineage: { parentThreadId: null, rootThreadId: id, relationshipToParent: null },
      ...extra,
    };
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?)").run(
      id,
      JSON.stringify(value),
    );
    return value;
  };
  const call = (parent, child, extra = {}) => {
    const value = {
      id: "call:" + parent + ":" + child,
      type: "dynamic_tool",
      toolName: "t3-code.t3_thread_launch",
      status: "completed",
      startedAt: "2026-12-01T00:00:00.000Z",
      completedAt: "2026-12-01T00:00:01.000Z",
      input: {},
      output: { threadId: child },
      ...extra,
    };
    db.prepare(
      "INSERT INTO orchestration_v2_projection_turn_items VALUES (?,'dynamic_tool',?)",
    ).run(parent, JSON.stringify(value));
  };
  thread("parent", { createdAt: "2026-11-01T00:00:00.000Z" });
  thread("child");
  return { db, thread, call };
}

NodeTest.test(
  "dry run is read-only; apply appends a replayable event, preserves activity, and is idempotent",
  () => {
    const { db, call } = fixture();
    call("parent", "child", { toolName: "mcp__t3-code__t3_thread_launch" });
    NodeAssert.equal(backfillLineage(db, "local").recovered, 1);
    NodeAssert.equal(db.prepare("SELECT count(*) n FROM orchestration_events").get().n, 0);
    NodeAssert.equal(backfillLineage(db, "local", true).recovered, 1);
    const event = db.prepare("SELECT * FROM orchestration_events").get();
    NodeAssert.equal(event.event_type, "thread.metadata-updated");
    NodeAssert.equal(
      JSON.parse(event.metadata_json).lineageBackfill.sourceTurnItemId,
      "call:parent:child",
    );
    const thread = JSON.parse(event.payload_json);
    NodeAssert.deepEqual(thread.dispatchedFrom, { environmentId: "local", threadId: "parent" });
    NodeAssert.equal(thread.updatedAt, "2026-12-01T00:00:00.600Z");
    NodeAssert.equal(thread.lineage.parentThreadId, null);
    NodeAssert.equal(thread.lineage.rootThreadId, "child");
    NodeAssert.equal(backfillLineage(db, "local", true).recovered, 0);
    db.close();
  },
);

NodeTest.test("excludes failed, foreign, unstructured, and later retry calls", () => {
  for (const extra of [
    { status: "failed" },
    { input: { environmentId: "remote" } },
    { output: "not json" },
    { startedAt: "2026-12-02T00:00:00.000Z", completedAt: "2026-12-02T00:00:01.000Z" },
    { output: { threadId: "child", link: "[Child](t3-thread://v2/remote/child)" } },
    { toolName: "unrelated_t3_thread_launch" },
  ]) {
    const { db, call } = fixture();
    call("parent", "child", extra);
    NodeAssert.equal(backfillLineage(db, "local").recovered, 0, JSON.stringify(extra));
    db.close();
  }
});

NodeTest.test("preserves existing ancestry and rejects conflicting parents and cycles", () => {
  for (const extra of [
    { dispatchedFrom: { environmentId: "local", threadId: "original" } },
    { lineage: { parentThreadId: "original" } },
    { delegatedFrom: { environmentId: "local", threadId: "original" } },
    { createdBy: "user" },
    { creationSource: "import" },
  ]) {
    const { db, thread, call } = fixture();
    thread("existing", extra);
    call("parent", "existing");
    NodeAssert.equal(backfillLineage(db, "local").recovered, 0);
    db.close();
  }
  const { db, thread, call } = fixture();
  thread("other", { createdAt: "2026-11-01T00:00:00.000Z" });
  call("parent", "child");
  call("other", "child");
  NodeAssert.equal(backfillLineage(db, "local").skipped.conflicting_parents, 1);
  db.exec("DELETE FROM orchestration_v2_projection_turn_items");
  thread("a");
  thread("b");
  call("a", "b");
  call("b", "a");
  NodeAssert.equal(backfillLineage(db, "local").skipped.cycle, 2);
  db.close();
});

NodeTest.test("supports structured MCP envelopes and create_threads batches", () => {
  const { db, thread, call } = fixture();
  thread("second");
  call("parent", "child", {
    toolName: "t3-code.create_threads",
    output: {
      content: [
        {
          type: "text",
          text: JSON.stringify({ threads: [{ threadId: "child" }, { threadId: "second" }] }),
        },
      ],
    },
  });
  NodeAssert.equal(backfillLineage(db, "local", true).recovered, 2);
  db.close();
});

NodeTest.test("rolls back the whole backfill if an event cannot be appended", () => {
  const { db, call } = fixture();
  call("parent", "child");
  db.prepare("INSERT INTO orchestration_events(event_id) VALUES (?)").run(
    "lineage-backfill:v1:child",
  );
  NodeAssert.throws(() => backfillLineage(db, "local", true));
  NodeAssert.equal(
    JSON.parse(
      db
        .prepare(
          "SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id='child'",
        )
        .get().payload_json,
    ).dispatchedFrom,
    undefined,
  );
  db.close();
});
