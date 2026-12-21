import { parentPort, workerData } from "node:worker_threads";

let module;
try {
  module = await import("node:sqlite");
} catch {
  parentPort.postMessage({ unavailable: true });
}
const DatabaseSync = module?.DatabaseSync;
if (typeof DatabaseSync !== "function") {
  parentPort.postMessage({ unavailable: true });
}

const THREAD_COLUMNS = [
  "id",
  "rollout_path",
  "created_at",
  "updated_at",
  "source",
  "cwd",
  "title",
  "archived",
  "archived_at",
  "git_sha",
  "git_branch",
  "first_user_message",
  "has_user_event",
];
const ROW_LIMIT = workerData.rowLimit + 1;

let db;
try {
  db = new DatabaseSync(workerData.database, { readOnly: true });
  const columns = new Set(
    db
      .prepare("PRAGMA table_info(threads)")
      .all()
      .map((row) => row?.name)
      .filter((name) => typeof name === "string"),
  );
  if (!columns.has("id")) {
    parentPort.postMessage({ ok: false, error: "threads table has no id column" });
  }
  const selected = THREAD_COLUMNS.filter((name) => columns.has(name));
  const order = columns.has("updated_at") ? " ORDER BY updated_at DESC" : "";
  const threads = db
    .prepare(
      `SELECT ${selected.map((name) => `"${name}"`).join(", ")} FROM threads${order} LIMIT ${ROW_LIMIT}`,
    )
    .all()
    .map((row) => ({ ...row }));
  let roles = [];
  const roleColumns = ["id", "agent_nickname", "agent_role"].filter((name) =>
    name === "id" ? columns.has("id") : columns.has(name),
  );
  if (roleColumns.includes("agent_nickname") || roleColumns.includes("agent_role")) {
    try {
      roles = db
        .prepare(
          `SELECT ${roleColumns.map((name) => `"${name}"`).join(", ")} FROM threads WHERE ${[
            columns.has("agent_nickname")
              ? "(agent_nickname IS NOT NULL AND agent_nickname <> '')"
              : "",
            columns.has("agent_role") ? "(agent_role IS NOT NULL AND agent_role <> '')" : "",
          ]
            .filter(Boolean)
            .join(" OR ")} LIMIT ${ROW_LIMIT}`,
        )
        .all()
        .map((row) => ({ ...row }));
    } catch {
      roles = [];
    }
  }
  let edges = [];
  try {
    const table = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'thread_spawn_edges'",
      )
      .get();
    if (table) {
      edges = db
        .prepare(
          `SELECT parent_thread_id, child_thread_id FROM thread_spawn_edges LIMIT ${ROW_LIMIT}`,
        )
        .all()
        .map((row) => ({ ...row }));
    }
  } catch {
    edges = [];
  }
  parentPort.postMessage({ ok: true, threads, roles, edges });
} catch (error) {
  parentPort.postMessage({ ok: false, error: String(error?.message || error) });
} finally {
  try {
    db?.close();
  } catch {
    // Closing a failed handle must not mask the worker result.
  }
}
