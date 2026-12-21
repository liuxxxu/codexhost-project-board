import { execFile } from "node:child_process";
import { open, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { absoluteCwd, cleanTitle, expandHome, readText, session } from "./common.mjs";

const execFileAsync = promisify(execFile);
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
let resolvedSqliteCli = "";
const SQLITE_ROW_LIMIT = 5000;

export const codexAdapter = {
  id: "codex",
  name: "Codex",
  describe({ home, settings }) {
    const configured = typeof settings.codexHome === "string" ? settings.codexHome.trim() : "";
    const root = expandHome(
      configured || process.env.CODEX_HOME || path.join(home, ".codex"),
      home,
    );
    return [path.join(root, "state_5.sqlite")];
  },
  async discover({ home, settings, sources }) {
    const configured = typeof settings.codexHome === "string" ? settings.codexHome.trim() : "";
    const root = expandHome(
      configured || process.env.CODEX_HOME || path.join(home, ".codex"),
      home,
    );
    const records = new Map();
    const status = await readSqlite(root, records);
    if (status) {
      await applyRecency(records);
    }
    if (!status) {
      sources.push({ adapter: "codex", warning: "sqlite unavailable, used rollout fallback" });
      await scanRollouts(path.join(root, "sessions"), false, records, sources);
      await scanRollouts(path.join(root, "archived_sessions"), true, records, sources);
    }
    // session_index.jsonl keeps the latest renamed title, which state_5.sqlite
    // does not always update. Apply it on both the sqlite and fallback paths.
    await readSessionIndex(root, records);
    await applyOfficialRoleSnapshots(records, settings.hostDataDir);
    sources.push({
      adapter: "codex",
      root,
      count: records.size,
      backend: status ? "sqlite" : "jsonl",
      ...(status?.limited ? { limited: true, limit: SQLITE_ROW_LIMIT } : {}),
    });
    return [...records.values()];
  },
};

const recencyCache = new Map();

async function applyRecency(records) {
  const items = [...records.values()].filter((record) => record.rolloutPath);
  for (let index = 0; index < items.length; index += 24) {
    await Promise.all(
      items.slice(index, index + 24).map(async (record) => {
        try {
          const stamp = await rolloutRecency(record.rolloutPath);
          if (stamp > 0) {
            record.updatedAtMs = stamp;
          }
        } catch {
          // Keep the sqlite timestamp when the transcript cannot be read.
        }
      }),
    );
  }
}

async function rolloutRecency(file) {
  const info = await stat(file);
  const cached = recencyCache.get(file);
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
    return cached.value;
  }
  const length = Math.min(info.size, 64 * 1024);
  const start = Math.max(0, info.size - length);
  const handle = await open(file, "r");
  let value = 0;
  try {
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    const lines = buffer.toString("utf8").split("\n");
    if (start > 0) {
      lines.shift();
    }
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      try {
        const event = JSON.parse(lines[index]);
        if (event?.type === "event_msg" && event?.payload?.type === "thread_settings_applied") {
          continue;
        }
        const stamp = Date.parse(event?.timestamp || "");
        if (Number.isFinite(stamp) && stamp > 0) {
          value = stamp;
          break;
        }
      } catch {
        // Torn or partial JSONL lines are skipped.
      }
    }
  } finally {
    await handle.close();
  }
  recencyCache.set(file, { size: info.size, mtimeMs: info.mtimeMs, value });
  return value;
}

async function applyOfficialRoleSnapshots(records, hostDataDir) {
  if (typeof hostDataDir !== "string" || !hostDataDir) {
    return;
  }
  const directory = path.join(hostDataDir, "mapping-store", "official-role-snapshots");
  let files;
  try {
    files = await readdir(directory);
  } catch {
    return;
  }
  for (const name of files) {
    if (!name.endsWith(".json")) {
      continue;
    }
    const record = records.get(name.slice(0, -".json".length));
    if (!record || record.roleSnapshot) {
      continue;
    }
    try {
      const value = JSON.parse(await readFile(path.join(directory, name), "utf8"));
      if (!value || typeof value !== "object") {
        continue;
      }
      record.roleSnapshot = {
        slug: typeof value.slug === "string" ? value.slug : "",
        name: typeof value.name === "string" ? value.name : "",
        avatar: typeof value.avatar === "string" ? value.avatar : "",
        accentColor: typeof value.accentColor === "string" ? value.accentColor : "",
      };
    } catch {
      // Ignore a partially-written role snapshot.
    }
  }
}

function codexThreadSpawn(source) {
  if (typeof source !== "string" || !source.trim().startsWith("{")) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(source);
    return parsed?.subagent?.thread_spawn;
  } catch {
    return undefined;
  }
}

function applySqliteThreadRows(rows, records) {
  for (const row of rows || []) {
    if (typeof row?.id !== "string" || !row.id) {
      continue;
    }
    const spawn = codexThreadSpawn(row.source);
    const title = [row.title, row.first_user_message, spawn?.agent_nickname].find(
      (value) => typeof value === "string" && value.trim(),
    );
    const record = session({
      harnessId: "codex",
      nativeId: row.id,
      title: title ? title.trim() : row.id,
      cwd: absoluteCwd(row.cwd),
      updatedAtMs: (Number(row.updated_at) || 0) * 1000,
      createdAtMs: (Number(row.created_at) || 0) * 1000,
      archived: Number(row.archived) === 1,
      gitBranch: typeof row.git_branch === "string" ? row.git_branch : "",
      source: "sqlite",
    });
    if (typeof row.rollout_path === "string" && row.rollout_path) {
      record.rolloutPath = row.rollout_path;
    }
    if (spawn && typeof spawn.parent_thread_id === "string" && spawn.parent_thread_id) {
      record.parentThreadId = spawn.parent_thread_id;
      record.subagent = true;
    }
    if (
      typeof spawn?.agent_nickname === "string" &&
      spawn.agent_nickname.trim() &&
      !record.agentNickname
    ) {
      record.agentNickname = spawn.agent_nickname.trim();
    }
    records.set(row.id, record);
  }
}

function applySqliteRoleRows(rows, records) {
  for (const row of rows || []) {
    const record = records.get(row?.id);
    if (!record) {
      continue;
    }
    if (typeof row.agent_nickname === "string" && row.agent_nickname.trim()) {
      record.agentNickname = row.agent_nickname.trim().slice(0, 120);
    }
    if (typeof row.agent_role === "string" && row.agent_role.trim()) {
      record.agentRole = row.agent_role.trim().slice(0, 120);
    }
  }
}

function applySqliteEdgeRows(rows, records) {
  for (const row of rows || []) {
    const record = records.get(row?.child_thread_id);
    if (!record) {
      continue;
    }
    if (!record.parentThreadId && typeof row.parent_thread_id === "string") {
      record.parentThreadId = row.parent_thread_id;
    }
    record.subagent = true;
  }
}

async function querySqliteInWorker(database, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    let worker;
    const finish = (value) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        worker?.terminate();
      } catch {
        // Ignore worker shutdown errors.
      }
      resolve(value);
    };
    try {
      worker = new Worker(new URL("./codex-sqlite-worker.mjs", import.meta.url), {
        workerData: { database, rowLimit: SQLITE_ROW_LIMIT },
        resourceLimits: { maxOldGenerationSizeMb: 64 },
      });
    } catch {
      resolve(null);
      return;
    }
    timer = setTimeout(() => finish(false), timeoutMs);
    worker.once("message", (message) => {
      if (!message || message.unavailable) {
        finish(null);
        return;
      }
      if (message.ok) {
        finish(message);
        return;
      }
      finish(false);
    });
    worker.once("error", () => finish(false));
    worker.once("exit", (code) => {
      if (!settled) {
        finish(code === 0 ? false : false);
      }
    });
  });
}

async function readSqliteWithNode(database, records) {
  const result = await querySqliteInWorker(database, 2000);
  if (result === null) {
    return null;
  }
  if (!result || !result.ok) {
    return false;
  }
  return applySqliteRows(result, records);
}

function applySqliteRows({ threads, roles, edges }, records) {
  applySqliteThreadRows(threads.slice(0, SQLITE_ROW_LIMIT), records);
  applySqliteRoleRows(roles.slice(0, SQLITE_ROW_LIMIT), records);
  applySqliteEdgeRows(edges.slice(0, SQLITE_ROW_LIMIT), records);
  return {
    limited: [threads, roles, edges].some((rows) => rows.length > SQLITE_ROW_LIMIT),
  };
}

function sqliteCliCandidates() {
  const candidates = [];
  if (typeof process.env.SQLITE3_PATH === "string" && process.env.SQLITE3_PATH.trim()) {
    candidates.push(process.env.SQLITE3_PATH.trim());
  }
  if (process.platform === "win32") {
    candidates.push("sqlite3.exe", "sqlite3");
  } else {
    candidates.push(
      "sqlite3",
      "/usr/bin/sqlite3",
      "/usr/local/bin/sqlite3",
      "/opt/homebrew/bin/sqlite3",
    );
  }
  return [...new Set(candidates)];
}

async function runSqliteCli(database, query) {
  const candidates = [
    ...(resolvedSqliteCli ? [resolvedSqliteCli] : []),
    ...sqliteCliCandidates(),
  ].filter((command, index, list) => list.indexOf(command) === index);
  for (const command of candidates) {
    try {
      const { stdout } = await execFileAsync(command, ["-readonly", "-json", database, query], {
        maxBuffer: 64 * 1024 * 1024,
        timeout: 5000,
        windowsHide: true,
      });
      resolvedSqliteCli = command;
      return stdout;
    } catch {
      if (resolvedSqliteCli === command) {
        resolvedSqliteCli = "";
      }
      // Try the next SQLite CLI candidate.
    }
  }
  return null;
}

async function readSqliteWithCli(database, records) {
  const columnsRaw = await runSqliteCli(database, "SELECT name FROM pragma_table_info('threads')");
  if (columnsRaw === null) {
    return false;
  }
  let columnRows;
  try {
    columnRows = JSON.parse(columnsRaw || "[]");
  } catch {
    return false;
  }
  const columns = new Set(
    (Array.isArray(columnRows) ? columnRows : [])
      .map((row) => row?.name)
      .filter((name) => typeof name === "string"),
  );
  if (!columns.has("id")) {
    return false;
  }
  const selected = THREAD_COLUMNS.filter((name) => columns.has(name));
  const order = columns.has("updated_at") ? " ORDER BY updated_at DESC" : "";
  const rowsRaw = await runSqliteCli(
    database,
    `SELECT ${selected.map((name) => `"${name}"`).join(", ")} FROM threads${order} LIMIT ${SQLITE_ROW_LIMIT + 1}`,
  );
  if (rowsRaw === null) {
    return false;
  }
  let threads;
  try {
    threads = JSON.parse(rowsRaw || "[]");
  } catch {
    return false;
  }
  let roles = [];
  const roleColumns = ["id", "agent_nickname", "agent_role"].filter((name) =>
    name === "id" ? columns.has("id") : columns.has(name),
  );
  if (roleColumns.includes("agent_nickname") || roleColumns.includes("agent_role")) {
    const rolesRaw = await runSqliteCli(
      database,
      `SELECT ${roleColumns.map((name) => `"${name}"`).join(", ")} FROM threads WHERE ${[
        columns.has("agent_nickname")
          ? "(agent_nickname IS NOT NULL AND agent_nickname <> '')"
          : "",
        columns.has("agent_role") ? "(agent_role IS NOT NULL AND agent_role <> '')" : "",
      ]
        .filter(Boolean)
        .join(" OR ")} LIMIT ${SQLITE_ROW_LIMIT + 1}`,
    );
    if (rolesRaw !== null) {
      try {
        roles = JSON.parse(rolesRaw || "[]");
      } catch {
        // Ignore unparseable optional metadata.
      }
    }
  }
  let edges = [];
  const edgesRaw = await runSqliteCli(
    database,
    `SELECT parent_thread_id, child_thread_id FROM thread_spawn_edges LIMIT ${SQLITE_ROW_LIMIT + 1}`,
  );
  if (edgesRaw !== null) {
    try {
      edges = JSON.parse(edgesRaw || "[]");
    } catch {
      // Older Codex state schemas have no spawn-edge table.
    }
  }
  return applySqliteRows({ threads, roles, edges }, records);
}

async function readSqlite(root, records) {
  const database = path.join(root, "state_5.sqlite");
  try {
    const info = await stat(database);
    if (!info.isFile()) {
      return false;
    }
  } catch {
    return false;
  }
  const withNode = await readSqliteWithNode(database, records);
  if (withNode) {
    return withNode;
  }
  return readSqliteWithCli(database, records);
}

async function readFirstLine(file, maxBytes = 4 * 1024 * 1024) {
  const handle = await open(file, "r");
  const chunks = [];
  let total = 0;
  let position = 0;
  try {
    const buffer = Buffer.alloc(64 * 1024);
    while (total < maxBytes) {
      const toRead = Math.min(buffer.length, maxBytes - total);
      const { bytesRead } = await handle.read(buffer, 0, toRead, position);
      if (!bytesRead) {
        break;
      }
      position += bytesRead;
      const piece = buffer.subarray(0, bytesRead);
      const newline = piece.indexOf(0x0a);
      if (newline >= 0) {
        chunks.push(Buffer.from(piece.subarray(0, newline)));
        total += newline;
        break;
      }
      chunks.push(Buffer.from(piece));
      total += bytesRead;
    }
    if (!chunks.length) {
      return "";
    }
    return Buffer.concat(chunks).toString("utf8").replace(/\r$/u, "");
  } finally {
    await handle.close();
  }
}

async function scanRollouts(directory, archived, records, sources) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await scanRollouts(file, archived, records, sources);
      continue;
    }
    if (!entry.isFile() || !/^rollout-.*\.jsonl$/u.test(entry.name)) {
      continue;
    }
    try {
      const info = await stat(file);
      const first = await readFirstLine(file);
      if (!first) {
        continue;
      }
      const metadata = JSON.parse(first);
      const payload = metadata.payload;
      if (
        metadata.type !== "session_meta" ||
        typeof payload?.id !== "string" ||
        typeof payload?.cwd !== "string"
      ) {
        continue;
      }
      records.set(
        payload.id,
        session({
          harnessId: "codex",
          nativeId: payload.id,
          title: payload.id,
          cwd: absoluteCwd(payload.cwd),
          updatedAtMs: info.mtimeMs,
          archived,
          source: "rollout",
        }),
      );
    } catch {
      sources.push({ adapter: "codex", warning: "unreadable rollout transcript" });
    }
  }
}

async function readSessionIndex(root, records) {
  const text = await readText(path.join(root, "session_index.jsonl"), 16 * 1024 * 1024);
  if (!text) {
    return;
  }
  for (const line of text.split("\n")) {
    try {
      const item = JSON.parse(line);
      const itemRecord = records.get(item.id);
      if (itemRecord && typeof item.thread_name === "string" && item.thread_name.trim()) {
        itemRecord.title = cleanTitle(item.thread_name, 120);
      }
    } catch {
      // The index is append-only; a torn line is ignored.
    }
  }
}
