// Offline maintenance: never open the live database for writing while T3 is running.
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";
import * as NodeURL from "node:url";
import * as NodeFS from "node:fs";

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const parse = (value) => {
  try {
    return typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    return null;
  }
};
function resultObject(value) {
  const decoded = parse(value);
  if (!object(decoded) || decoded.isError === true) return null;
  if (object(decoded.structuredContent)) return decoded.structuredContent;
  if (Array.isArray(decoded.content)) {
    if (decoded.content.length !== 1 || decoded.content[0]?.type !== "text") return null;
    const result = parse(decoded.content[0].text);
    return object(result) ? result : null;
  }
  return decoded;
}

export function planLineageBackfill(db, environmentId) {
  const threads = new Map(
    db
      .prepare("SELECT thread_id,payload_json FROM orchestration_v2_projection_threads")
      .all()
      .map((row) => [row.thread_id, parse(row.payload_json)]),
  );
  const candidates = new Map();
  const skipped = {};
  const skip = (reason) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  const add = (parentId, childId, item, toolInput, link) => {
    const parent = threads.get(parentId);
    const child = threads.get(childId);
    if (!object(parent) || !object(child) || parentId === childId) return skip("missing_or_self");
    if (child.dispatchedFrom || child.lineage?.parentThreadId || child.delegatedFrom)
      return skip("already_has_lineage");
    if (child.createdBy !== "agent" || child.creationSource !== "mcp")
      return skip("not_mcp_creation");
    if (toolInput?.environmentId !== undefined && toolInput.environmentId !== environmentId)
      return skip("foreign_environment");
    if (typeof link === "string") {
      const scoped = link.match(/t3-thread:\/\/v2\/([^/]+)\/([^\s)]+)/);
      if (scoped && (scoped[1] !== environmentId || scoped[2] !== childId))
        return skip("foreign_result");
    }
    const created = Date.parse(child.createdAt);
    const start = Date.parse(item.startedAt);
    const end = Date.parse(item.completedAt);
    if (
      ![created, start, end].every(Number.isFinite) ||
      created < start ||
      created > end ||
      Date.parse(parent.createdAt) > created
    )
      return skip("outside_creation_window");
    const list = candidates.get(childId) ?? [];
    list.push({ childId, parentId, sourceTurnItemId: item.id, thread: child });
    candidates.set(childId, list);
  };
  const rows = db.prepare(`SELECT thread_id,payload_json
    FROM orchestration_v2_projection_turn_items
    WHERE type = 'dynamic_tool' AND json_valid(payload_json)
      AND (json_extract(payload_json, '$.toolName') LIKE '%t3_thread_launch'
        OR json_extract(payload_json, '$.toolName') LIKE '%create_threads')`);
  for (const row of rows.iterate()) {
    const item = parse(row.payload_json);
    if (!object(item) || item.status !== "completed") {
      skip("unsuccessful_call");
      continue;
    }
    const tool = item.toolName;
    if (
      typeof tool !== "string" ||
      !/^(?:mcp__t3[-_]code__|t3-code\.|t3_code\.)?(?:t3_thread_launch|create_threads)$/.test(tool)
    )
      continue;
    const input = parse(item.input);
    const result = resultObject(item.output);
    if (!object(input) || !result) {
      skip("unstructured_result");
      continue;
    }
    const outputs = tool.endsWith("t3_thread_launch") ? [result] : result.threads;
    if (!Array.isArray(outputs)) {
      skip("unstructured_result");
      continue;
    }
    for (const output of outputs) {
      if (object(output) && typeof output.threadId === "string")
        add(row.thread_id, output.threadId, item, input, output.link);
    }
  }
  const proposed = new Map();
  for (const [childId, evidence] of candidates) {
    if (new Set(evidence.map((entry) => entry.parentId)).size !== 1) {
      skip("conflicting_parents");
      continue;
    }
    proposed.set(childId, evidence[0]);
  }
  const localParent = (id) => {
    const thread = threads.get(id);
    if (!object(thread)) return null;
    const scoped = thread.dispatchedFrom ?? thread.delegatedFrom;
    return (
      thread.lineage?.parentThreadId ??
      (scoped?.environmentId === environmentId ? scoped.threadId : null)
    );
  };
  const accepted = [];
  for (const candidate of proposed.values()) {
    const seen = new Set([candidate.childId]);
    let parent = candidate.parentId;
    let cycle = false;
    while (parent) {
      if (seen.has(parent)) {
        cycle = true;
        break;
      }
      seen.add(parent);
      parent = proposed.get(parent)?.parentId ?? localParent(parent);
    }
    if (cycle) skip("cycle");
    else accepted.push(candidate);
  }
  return { accepted, skipped, inspectedThreads: threads.size };
}

export function backfillLineage(db, environmentId, apply = false) {
  if (apply) db.exec("BEGIN IMMEDIATE");
  try {
    const plan = planLineageBackfill(db, environmentId);
    if (apply) {
      const insert = db.prepare(`INSERT INTO orchestration_events
        (event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,command_id,
          causation_event_id,correlation_id,actor_kind,payload_json,metadata_json,application_event_version)
        VALUES (?, 'thread', ?, (SELECT COALESCE(MAX(stream_version) + 1, 0)
          FROM orchestration_events WHERE aggregate_kind='thread' AND stream_id=?),
          'thread.metadata-updated', ?, NULL, NULL, NULL, 'server', ?, ?, 2)`);
      const update = db.prepare(`UPDATE orchestration_v2_projection_threads
        SET payload_json=? WHERE thread_id=? AND payload_json=?`);
      for (const item of plan.accepted) {
        const previous = db
          .prepare("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id=?")
          .get(item.childId).payload_json;
        const payload = JSON.stringify({
          ...item.thread,
          dispatchedFrom: { environmentId, threadId: item.parentId },
        });
        insert.run(
          `lineage-backfill:v1:${item.childId}`,
          item.childId,
          item.childId,
          new Date().toISOString(),
          payload,
          JSON.stringify({
            applicationEventVersion: 2,
            lineageBackfill: {
              version: 1,
              sourceTurnItemId: item.sourceTurnItemId,
              parentThreadId: item.parentId,
            },
          }),
        );
        if (update.run(payload, item.childId, previous).changes !== 1)
          throw new Error("Thread changed during backfill: " + item.childId);
      }
      db.exec("COMMIT");
    }
    return {
      mode: apply ? "applied" : "dry-run",
      inspectedThreads: plan.inspectedThreads,
      recovered: plan.accepted.length,
      skipped: plan.skipped,
      relationships: plan.accepted.map(({ childId, parentId, sourceTurnItemId }) => ({
        childId,
        parentId,
        sourceTurnItemId,
      })),
    };
  } catch (error) {
    if (apply) db.exec("ROLLBACK");
    throw error;
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  const { values } = NodeUtil.parseArgs({
    options: {
      database: { type: "string" },
      environment: { type: "string" },
      report: { type: "string" },
      apply: { type: "boolean", default: false },
      offline: { type: "boolean", default: false },
    },
  });
  if (!values.database || !values.environment || (values.apply && !values.offline))
    throw new Error(
      "Use --database <path> --environment <id> [--report <path>]. Stop T3 and back up its database before --apply --offline.",
    );
  const db = new NodeSqlite.DatabaseSync(values.database, { readOnly: !values.apply });
  try {
    const report = backfillLineage(db, values.environment, values.apply);
    if (values.report) NodeFS.writeFileSync(values.report, JSON.stringify(report, null, 2));
    const { relationships: _relationships, ...summary } = report;
    console.log(JSON.stringify(summary));
  } finally {
    db.close();
  }
}
