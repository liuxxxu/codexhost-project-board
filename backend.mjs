import { execFile } from "node:child_process";
import { lstat, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { cleanTitle, expandHome } from "./shared/discover/common.mjs";
import { discoverAll, probe, registry, unsupported } from "./shared/discover/index.mjs";

const execFileAsync = promisify(execFile);

const ASSET_BUDGET_BYTES = 512 * 1024;
const MAX_ICON_BYTES = 64 * 1024;
const SNAPSHOT_MAX_BYTES = 1800 * 1024;
const META_BUDGET_BYTES = 512 * 1024;
const TAIL_META_BUDGET_BYTES = 128 * 1024;
const DISCOVERY_BUDGET_MS = 6500;
const SNAPSHOT_BUDGET_MS = 8000;
const PROBE_BUDGET_MS = 7000;
const META_READ_TIMEOUT_MS = 1500;
const SETTINGS_READ_TIMEOUT_MS = 1000;
const ACTIVITY_READ_TIMEOUT_MS = 1000;
const HOST_STATUS_TTL_MS = 10000;
const HOST_STATUS_FAILURE_TTL_MS = 30000;
const HOST_STATUS_TIMEOUT_MS = 2500;
const MAX_SEEN_ENTRIES = 5000;
const MAX_OPEN_QUEUE = 16;
const OPEN_REQUEST_TTL_MS = 15000;
const SAFE_ASSET_ID = /^[a-z0-9][a-z0-9._-]*$/iu;

const hostStatusCache = { at: 0, statuses: new Map(), failureAt: 0 };
const hostRunningSeen = new Map();
const hostUnread = new Set();
const harnessIcons = new Map();
const bundledIcons = new Map();
const roleAvatars = new Map();

function withTimeout(promise, timeoutMs, fallback) {
  if (!(timeoutMs > 0)) {
    return promise;
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(fallback);
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

function canonicalKey(item) {
  return item?.hostThreadId || item?.nativeId || item?.threadId || item?.id || "";
}

function aliasOwnersOf(items) {
  const owners = new Map();
  for (const item of items) {
    for (const id of [item.hostThreadId, item.threadId, item.nativeId, item.id]) {
      if (typeof id !== "string" || !id) {
        continue;
      }
      let set = owners.get(id);
      if (!set) {
        set = new Set();
        owners.set(id, set);
      }
      set.add(item);
    }
  }
  return owners;
}

function sharedAliasIds(records) {
  const shared = new Set();
  for (const [id, set] of aliasOwnersOf(records.values())) {
    if (set.size > 1) {
      shared.add(id);
    }
  }
  return shared;
}

function aliasIndexFromOwners(owners) {
  const index = new Map();
  for (const [id, set] of owners) {
    if (set.size === 1) {
      index.set(id, set.values().next().value);
      continue;
    }
    const hostOwners = [...set].filter((item) => item.hostThreadId === id);
    if (hostOwners.length === 1) {
      index.set(id, hostOwners[0]);
    }
  }
  return index;
}

function hostCliPath() {
  const value = process.env.CODEXHOST_CLI_PATH;
  if (typeof value !== "string" || !value.trim()) {
    return "";
  }
  const cli = value.trim();
  if (process.platform === "darwin" && /\.app\/Contents\/MacOS\//u.test(cli)) {
    return "";
  }
  return cli;
}

async function readHostStatuses(timeoutMs = HOST_STATUS_TIMEOUT_MS) {
  if (process.env.CODEXHOST_EXTENSION_TEST === "1") {
    return new Map();
  }
  const cli = hostCliPath();
  if (!cli) {
    return new Map();
  }
  const now = Date.now();
  if (now - hostStatusCache.at < HOST_STATUS_TTL_MS) {
    return hostStatusCache.statuses;
  }
  if (hostStatusCache.failureAt && now - hostStatusCache.failureAt < HOST_STATUS_FAILURE_TTL_MS) {
    return new Map();
  }
  hostStatusCache.at = now;
  try {
    const args = [
      "thread",
      "list",
      "--cwd-prefix",
      process.platform === "win32" ? "C:\\" : "/",
      "--limit",
      "1000",
      "--sort",
      "updated-desc",
      "--format",
      "json",
    ];
    const options = {
      maxBuffer: 16 * 1024 * 1024,
      timeout: Math.min(HOST_STATUS_TIMEOUT_MS, Math.max(250, timeoutMs)),
      windowsHide: true,
    };
    if (process.platform === "win32" && /\.(?:cmd|bat)$/iu.test(cli)) {
      options.shell = true;
    }
    const { stdout } = await execFileAsync(cli, args, options);
    const parsed = JSON.parse(stdout || "{}");
    const statuses = new Map();
    for (const item of parsed.threads || []) {
      if (typeof item?.threadId === "string" && typeof item?.status === "string") {
        statuses.set(item.threadId, item.status);
      }
    }
    hostStatusCache.statuses = statuses;
    hostStatusCache.failureAt = 0;
    return statuses;
  } catch {
    hostStatusCache.statuses = new Map();
    hostStatusCache.failureAt = now;
    return new Map();
  }
}

async function applyHostStatuses(records, timeoutMs = HOST_STATUS_TIMEOUT_MS) {
  const statuses = await readHostStatuses(timeoutMs);
  if (!statuses.size) {
    return;
  }
  const sharedIds = sharedAliasIds(records);
  for (const item of records.values()) {
    const key = canonicalKey(item);
    if (!key) {
      continue;
    }
    const lookup = [item.hostThreadId, item.threadId, item.nativeId].find(
      (id) =>
        typeof id === "string" &&
        id &&
        (id === item.hostThreadId || !sharedIds.has(id)) &&
        statuses.has(id),
    );
    if (!lookup) {
      continue;
    }
    const status = statuses.get(lookup);
    const running = status === "running";
    const previous = hostRunningSeen.get(key) === true;
    if (running) {
      if (item.state !== "waiting") {
        item.state = "running";
      }
    } else if (previous) {
      if (item.state !== "waiting") {
        item.state = "idle";
      }
      hostUnread.add(key);
    }
    hostRunningSeen.set(key, running);
    if (hostUnread.has(key)) {
      item.unread = true;
    }
  }
}

function insideDirectory(directory, file) {
  const root = path.resolve(directory);
  const resolved = path.resolve(file);
  return resolved === root || resolved.startsWith(`${root}${path.sep}`);
}

async function readBundledIcon(extensionDir, id) {
  if (bundledIcons.has(id)) {
    return bundledIcons.get(id);
  }
  if (!extensionDir || !SAFE_ASSET_ID.test(id) || id.includes("..")) {
    return "";
  }
  const directory = path.join(extensionDir, "docs", "harness");
  for (const extension of [".svg", ".png", ".jpg", ".webp"]) {
    try {
      const file = path.join(directory, `${id}${extension}`);
      if (!insideDirectory(directory, file)) {
        continue;
      }
      const bytes = await readFile(file);
      const mime =
        extension === ".svg"
          ? "image/svg+xml"
          : extension === ".png"
            ? "image/png"
            : extension === ".jpg"
              ? "image/jpeg"
              : "image/webp";
      const icon = `data:${mime};base64,${bytes.toString("base64")}`;
      if (icon.length > MAX_ICON_BYTES) {
        continue;
      }
      bundledIcons.set(id, icon);
      return icon;
    } catch {
      // Try the next bundled format.
    }
  }
  bundledIcons.set(id, "");
  return "";
}

async function readRoleAvatars(ids, extensionDir, budget) {
  const result = {};
  if (!extensionDir || !budget) {
    return result;
  }
  const directory = path.join(extensionDir, "docs", "role-avatars");
  for (const id of ids) {
    if (!id || !SAFE_ASSET_ID.test(id) || id.includes("..")) {
      continue;
    }
    if (!roleAvatars.has(id)) {
      try {
        const file = path.join(directory, `${id}.webp`);
        if (!insideDirectory(directory, file)) {
          roleAvatars.set(id, "");
          continue;
        }
        const bytesValue = await readFile(file);
        const data = `data:image/webp;base64,${bytesValue.toString("base64")}`;
        roleAvatars.set(id, data.length <= MAX_ICON_BYTES ? data : "");
      } catch {
        roleAvatars.set(id, "");
      }
    }
    const icon = roleAvatars.get(id);
    if (icon && icon.length <= budget.remaining) {
      result[id] = icon;
      budget.remaining -= icon.length;
    }
  }
  return result;
}

async function readHarnessIcons(service, ids, extensionDir, budget, deadline) {
  if (service?.describe) {
    for (let index = 0; index < ids.length; index += 16) {
      if (Date.now() >= deadline) {
        break;
      }
      const batch = ids.slice(index, index + 16);
      await Promise.all(
        batch.map(async (id) => {
          if (harnessIcons.has(id)) {
            return;
          }
          try {
            const presentation = await withTimeout(
              service.describe(id),
              Math.max(250, deadline - Date.now()),
              null,
            );
            if (presentation) {
              harnessIcons.set(id, presentation);
            }
          } catch {
            // Fall back to the bundled icon below.
          }
        }),
      );
    }
  }
  const result = {};
  for (const id of ids) {
    const presentation = harnessIcons.get(id);
    const name = typeof presentation?.name === "string" ? cleanTitle(presentation.name, 120) : "";
    let icon = presentation?.icon;
    if (typeof icon !== "string" || !icon.startsWith("data:image/")) {
      icon = await readBundledIcon(extensionDir, id);
    }
    if (
      typeof icon === "string" &&
      icon.startsWith("data:image/") &&
      icon.length <= MAX_ICON_BYTES &&
      icon.length <= budget.remaining
    ) {
      result[id] = { name, icon };
      budget.remaining -= icon.length;
    } else {
      result[id] = { name };
    }
  }
  return result;
}

async function readDelegationParents(dataDir) {
  const directory = path.join(dataDir, "mapping-store", "delegations");
  const parents = new Map();
  let files;
  try {
    files = await readdir(directory);
  } catch {
    return parents;
  }
  for (const name of files) {
    if (!name.endsWith(".json")) {
      continue;
    }
    try {
      const value = JSON.parse(await readFile(path.join(directory, name), "utf8"));
      if (
        typeof value?.parentHostThreadId === "string" &&
        typeof value?.childHostThreadId === "string"
      ) {
        parents.set(value.childHostThreadId, value.parentHostThreadId);
      }
    } catch {
      // A half-written delegation is retried on the next snapshot.
    }
  }
  return parents;
}

async function readThreadMappings(dataDir) {
  const roots = [path.resolve(dataDir, "..", "..", "mapping-store", "thread-metadata")];
  if (process.env.CODEXHOST_DATA_DIR) {
    roots.push(path.join(process.env.CODEXHOST_DATA_DIR, "mapping-store", "thread-metadata"));
  }
  const mappings = new Map();
  for (const directory of roots) {
    let files;
    try {
      files = await readdir(directory);
    } catch {
      continue;
    }
    for (const name of files) {
      if (!name.endsWith(".json")) {
        continue;
      }
      try {
        const value = JSON.parse(await readFile(path.join(directory, name), "utf8"));
        const ref = value?.usageMeasurements?.nativeSessionRef;
        if (
          typeof value?.hostThreadId !== "string" ||
          typeof ref?.harnessId !== "string" ||
          typeof ref?.nativeSessionId !== "string"
        ) {
          continue;
        }
        mappings.set(`${ref.harnessId}:${ref.nativeSessionId}`, value.hostThreadId);
      } catch {
        // A half-written metadata file is skipped; the next snapshot retries.
      }
    }
  }
  return mappings;
}

async function readGroupRooms(dataDir) {
  const directory = path.join(path.resolve(dataDir, "..", ".."), "mapping-store", "groups");
  let files;
  try {
    files = await readdir(directory);
  } catch {
    return [];
  }
  const rooms = [];
  for (const name of files) {
    if (!name.endsWith(".json") || name.endsWith(".messages.json")) {
      continue;
    }
    try {
      const value = JSON.parse(await readFile(path.join(directory, name), "utf8"));
      if (typeof value?.roomId !== "string" || !Array.isArray(value?.members)) {
        continue;
      }
      const members = value.members
        .filter(
          (member) =>
            member &&
            member.status !== "removed" &&
            typeof member.threadId === "string" &&
            member.threadId,
        )
        .map((member) => {
          const entry = {
            threadId: member.threadId,
            displayName: typeof member.displayName === "string" ? member.displayName : "",
            status: typeof member.status === "string" ? member.status : "active",
          };
          if (member.roleSnapshot && typeof member.roleSnapshot === "object") {
            entry.roleSnapshot = member.roleSnapshot;
          }
          return entry;
        });
      if (!members.length) {
        continue;
      }
      let lastMessageAtMs;
      try {
        const messages = await stat(
          path.join(directory, `${value.roomId}.messages.jsonl`),
        );
        lastMessageAtMs = Math.round(messages.mtimeMs);
      } catch {
        // A room without messages has no message timestamp.
      }
      rooms.push({
        roomId: value.roomId,
        title: typeof value.title === "string" && value.title.trim() ? value.title : "",
        avatar: typeof value.avatar === "string" ? value.avatar : "mosaic",
        defaultCwd: typeof value.defaultCwd === "string" ? value.defaultCwd : "",
        updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : "",
        lastMessageAtMs,
        lastSeq: Number.isFinite(value.lastSeq) ? value.lastSeq : 0,
        pinned: value.pinned === true,
        members,
      });
    } catch {
      // One bad room file must not hide the rest.
    }
  }
  return rooms;
}

/** The Host's configured root for prompt-named, project-less sessions. */
async function readProjectlessRoot(hostDataDir, home) {
  const fallback = path.join(home, "Documents", "Codex");
  try {
    const value = JSON.parse(
      await readFile(path.join(hostDataDir, "projectless-workspace-settings-v1.json"), "utf8"),
    );
    if (value?.root === null || value?.root === undefined) {
      return fallback;
    }
    if (typeof value.root === "string" && path.isAbsolute(value.root)) {
      return path.normalize(value.root);
    }
  } catch {
    // Missing or malformed settings fall back to the Host default.
  }
  return fallback;
}

async function readDesktopGlobalState(codexHome) {
  const sqliteFile = path.join(codexHome, ".codex-global-state.sqlite");
  let sqliteInfo = null;
  try {
    sqliteInfo = await lstat(sqliteFile);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
  if (sqliteInfo) {
    if (!sqliteInfo.isFile() || sqliteInfo.size > 32 * 1024 * 1024) {
      throw new Error("Invalid Desktop global state file");
    }
    let DatabaseSync;
    try {
      ({ DatabaseSync } = await import("node:sqlite"));
    } catch {
      throw new Error("Desktop global state sqlite is unavailable");
    }
    const db = new DatabaseSync(sqliteFile, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 3000");
      const version = db.prepare("PRAGMA user_version").get()?.user_version;
      if (version !== 0) {
        if (version !== 1) {
          throw new Error(`Unsupported Desktop global state version: ${version}`);
        }
        const rows = db.prepare("SELECT scope, key, value FROM settings").all();
        const state = {};
        for (const row of rows) {
          if (
            row?.scope !== "global" ||
            typeof row.key !== "string" ||
            typeof row.value !== "string"
          ) {
            continue;
          }
          try {
            state[row.key] = JSON.parse(row.value);
          } catch {
            // Ignore an unrelated malformed entry.
          }
        }
        return state;
      }
    } finally {
      db.close();
    }
  }
  const legacy = path.join(codexHome, ".codex-global-state.json");
  try {
    const text = await readFile(legacy, "utf8");
    if (Buffer.byteLength(text) > 32 * 1024 * 1024) {
      throw new Error("Desktop global state exceeds its read limit");
    }
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid Desktop global state");
    }
    return parsed;
  } catch (error) {
    if (error.code === "ENOENT") {
      return {};
    }
    throw error;
  }
}

function nativeProjectWorkspaces(state) {
  if (!state || typeof state !== "object") {
    return [];
  }
  const local = state["local-projects"];
  if (!local || typeof local !== "object" || Array.isArray(local)) {
    return [];
  }
  const orderedIds = [];
  const order = Array.isArray(state["project-order"]) ? state["project-order"] : [];
  for (const id of order) {
    if (
      typeof id === "string" &&
      id &&
      Object.prototype.hasOwnProperty.call(local, id) &&
      !orderedIds.includes(id)
    ) {
      orderedIds.push(id);
    }
  }
  for (const [id, project] of Object.entries(local)) {
    if (id && project && typeof project === "object" && !orderedIds.includes(id)) {
      orderedIds.push(id);
    }
  }
  const members = new Map();
  const assignments = state["thread-project-assignments"];
  if (assignments && typeof assignments === "object" && !Array.isArray(assignments)) {
    for (const [threadId, value] of Object.entries(assignments)) {
      if (!threadId || !value || typeof value !== "object") {
        continue;
      }
      if (value.projectKind !== "local" || typeof value.projectId !== "string") {
        continue;
      }
      const list = members.get(value.projectId) || [];
      list.push(threadId);
      members.set(value.projectId, list);
    }
  }
  const workspaces = [];
  for (const id of orderedIds) {
    const project = local[id];
    if (!project || typeof project !== "object") {
      continue;
    }
    const roots = Array.isArray(project.rootPaths)
      ? project.rootPaths.filter((item) => typeof item === "string" && item.trim())
      : [];
    const rootPath = roots[0] || "";
    if (!rootPath) {
      continue;
    }
    workspaces.push({
      path: rootPath,
      title: typeof project.name === "string" ? project.name : "",
      workspaceId: `codex-project:${id}`,
      createdAt: "",
      updatedAt: "",
      sessionIds: members.get(id) || [],
    });
  }
  return workspaces;
}

async function readWorkspaceRegistry(dataDir, home) {
  const candidates = [path.resolve(dataDir, "..", "..", "web", "workspaces.json")];
  if (process.env.CODEXHOST_DATA_DIR) {
    candidates.push(path.join(process.env.CODEXHOST_DATA_DIR, "web", "workspaces.json"));
  }
  let itemsRead = false;
  let items = [];
  let pinned = new Set();
  let archived = new Set();
  const ids = (list) =>
    new Set(
      (Array.isArray(list) ? list : []).filter((id) => typeof id === "string" && id.length > 0),
    );
  for (const file of candidates) {
    try {
      const value = JSON.parse(await readFile(file, "utf8"));
      const rawItems = Array.isArray(value?.items) ? value.items : [];
      items = rawItems.flatMap((item) => {
        if (!item || typeof item.path !== "string" || !item.path.trim()) {
          return [];
        }
        return [
          {
            path: item.path,
            title: typeof item.title === "string" ? item.title : "",
            workspaceId: typeof item.workspaceId === "string" ? item.workspaceId : "",
            createdAt: typeof item.createdAt === "string" ? item.createdAt : "",
            updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
            sessionIds: Array.isArray(item.sessionIds)
              ? item.sessionIds.filter((id) => typeof id === "string" && id.length > 0)
              : [],
          },
        ];
      });
      pinned = ids(value?.pinnedSessionIds);
      archived = ids(value?.archivedSessionIds);
      itemsRead = true;
      break;
    } catch (error) {
      if (error.code !== "ENOENT" && error.name !== "SyntaxError") {
        continue;
      }
    }
  }
  let nativeWorkspaces = [];
  let nativeRead = false;
  try {
    const codexHome = process.env.CODEX_HOME || path.join(home, ".codex");
    const state = await readDesktopGlobalState(codexHome);
    nativeWorkspaces = nativeProjectWorkspaces(state);
    nativeRead = true;
  } catch {
    nativeRead = false;
  }
  return {
    available: itemsRead && nativeRead,
    workspaces: nativeWorkspaces.length ? nativeWorkspaces : items,
    pinned,
    archived,
  };
}

function resolveIdentities(records, workspaceRegistry, threadMappings, delegationParents) {
  const sharedIds = sharedAliasIds(records);
  for (const item of records.values()) {
    const mapped = threadMappings.get(`${item.harnessId}:${item.nativeId}`);
    item.hostThreadId = item.hostThreadId || item.threadId || mapped || item.nativeId || "";
    if (workspaceRegistry.available) {
      const hostThreadId = item.hostThreadId || "";
      const threadId = item.threadId || "";
      const nativeId = item.nativeId || "";
      const matches = (set) => {
        if (hostThreadId && set.has(hostThreadId)) {
          return true;
        }
        if (threadId && !sharedIds.has(threadId) && set.has(threadId)) {
          return true;
        }
        return Boolean(nativeId && !sharedIds.has(nativeId) && set.has(nativeId));
      };
      item.hostPinned = matches(workspaceRegistry.pinned);
      if (matches(workspaceRegistry.archived)) {
        item.archived = true;
      }
    }
    const parent = delegationParents.get(item.hostThreadId || "");
    if (parent) {
      item.parentThreadId = parent;
    }
  }
}

function buildAliasIndex(records) {
  return aliasIndexFromOwners(aliasOwnersOf(records.values()));
}

function normalizeCwd(cwd, home) {
  if (!cwd || typeof cwd !== "string") {
    return "";
  }
  return expandHome(cwd.trim(), home);
}

function sanitizeRoleSnapshot(role) {
  if (!role || typeof role !== "object") {
    return undefined;
  }
  return {
    slug: typeof role.slug === "string" ? role.slug.slice(0, 80) : "",
    name: cleanTitle(typeof role.name === "string" ? role.name : "", 120),
    avatar: typeof role.avatar === "string" ? role.avatar.slice(0, 120) : "",
    accentColor: typeof role.accentColor === "string" ? role.accentColor.slice(0, 40) : "",
  };
}

function sanitizeSession(item) {
  item.title = cleanTitle(item.title || "", 120) || item.nativeId || item.id || "";
  if (typeof item.cwd === "string") {
    item.cwd = item.cwd.slice(0, 2048);
  }
  if (typeof item.gitBranch === "string") {
    item.gitBranch = item.gitBranch.slice(0, 120);
  }
  if (typeof item.agentNickname === "string") {
    item.agentNickname = cleanTitle(item.agentNickname, 120);
  }
  if (typeof item.agentRole === "string") {
    item.agentRole = cleanTitle(item.agentRole, 120);
  }
  if (item.roleSnapshot) {
    item.roleSnapshot = sanitizeRoleSnapshot(item.roleSnapshot);
  }
  delete item.rolloutPath;
}

function snapshotByteLength(snapshot) {
  return Buffer.byteLength(JSON.stringify(snapshot));
}

function trimWorkspaceEntry(item, sessionIdLimit) {
  const entry = item && typeof item === "object" ? item : {};
  return {
    path: typeof entry.path === "string" ? entry.path.slice(0, 512) : String(entry.path || ""),
    title: cleanTitle(typeof entry.title === "string" ? entry.title : "", 120),
    workspaceId: typeof entry.workspaceId === "string" ? entry.workspaceId.slice(0, 128) : "",
    createdAt: typeof entry.createdAt === "string" ? entry.createdAt.slice(0, 64) : "",
    updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt.slice(0, 64) : "",
    sessionIds: Array.isArray(entry.sessionIds)
      ? entry.sessionIds
          .filter((id) => typeof id === "string")
          .slice(0, sessionIdLimit)
          .map((id) => id.slice(0, 256))
      : [],
  };
}

function trimGroupEntry(item, memberLimit) {
  const entry = item && typeof item === "object" ? item : {};
  const members = Array.isArray(entry.members) ? entry.members : [];
  const trimmed = {
    roomId: typeof entry.roomId === "string" ? entry.roomId.slice(0, 256) : "",
    title: cleanTitle(typeof entry.title === "string" ? entry.title : "", 120),
    avatar: typeof entry.avatar === "string" ? entry.avatar.slice(0, 80) : "mosaic",
    defaultCwd: typeof entry.defaultCwd === "string" ? entry.defaultCwd.slice(0, 2048) : "",
    updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt.slice(0, 64) : "",
    lastSeq: Number.isFinite(entry.lastSeq) ? entry.lastSeq : 0,
    pinned: entry.pinned === true,
    members: members.slice(0, memberLimit).map((member) => {
      const output = {
        threadId: typeof member?.threadId === "string" ? member.threadId.slice(0, 256) : "",
        displayName: cleanTitle(
          typeof member?.displayName === "string" ? member.displayName : "",
          120,
        ),
        status: typeof member?.status === "string" ? member.status.slice(0, 32) : "active",
      };
      if (member?.roleSnapshot && typeof member.roleSnapshot === "object") {
        output.roleSnapshot = sanitizeRoleSnapshot(member.roleSnapshot);
      }
      return output;
    }),
  };
  if (Number.isFinite(entry.lastMessageAtMs)) {
    trimmed.lastMessageAtMs = entry.lastMessageAtMs;
  }
  return trimmed;
}

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== "object") {
    return;
  }
  if (Array.isArray(meta.workspaces)) {
    meta.workspaces = meta.workspaces.slice(0, 1000).map((item) => trimWorkspaceEntry(item, 1000));
  }
  if (Array.isArray(meta.groups)) {
    meta.groups = meta.groups.slice(0, 200).map((item) => trimGroupEntry(item, 100));
  }
  if (Array.isArray(meta.unsupported)) {
    meta.unsupported = meta.unsupported.slice(0, 100).map((item) => ({
      ...item,
      reason: typeof item?.reason === "string" ? item.reason.slice(0, 300) : item?.reason,
    }));
  }
  if (Array.isArray(meta.registry)) {
    meta.registry = meta.registry.slice(0, 200).map((item) => ({
      id: String(item?.id || "").slice(0, 128),
      name: String(item?.name || "").slice(0, 120),
      supported: Boolean(item?.supported),
      ...(typeof item?.reason === "string" ? { reason: item.reason.slice(0, 300) } : {}),
    }));
  }
  if (Array.isArray(meta.incompleteSources)) {
    meta.incompleteSources = meta.incompleteSources
      .slice(0, 50)
      .map((id) => String(id).slice(0, 128));
  }
}

function pruneMetaTo(meta, targetBytes) {
  const limits = [
    [500, 500],
    [200, 200],
    [50, 50],
    [10, 10],
    [0, 0],
  ];
  for (const [workspaceLimit, sessionIdLimit] of limits) {
    if (Buffer.byteLength(JSON.stringify(meta)) <= targetBytes) {
      return;
    }
    meta.workspaces = Array.isArray(meta.workspaces)
      ? meta.workspaces
          .slice(0, workspaceLimit)
          .map((item) => trimWorkspaceEntry(item, sessionIdLimit))
      : [];
    meta.groups = Array.isArray(meta.groups)
      ? meta.groups
          .slice(0, Math.min(workspaceLimit, 200))
          .map((item) => trimGroupEntry(item, sessionIdLimit))
      : [];
  }
  if (Buffer.byteLength(JSON.stringify(meta)) <= targetBytes) {
    return;
  }
  meta.workspaces = [];
  meta.groups = [];
  meta.registry = [];
  meta.unsupported = [];
  meta.adapters = [];
  meta.harnessIcons = {};
  meta.roleAvatars = {};
  meta.incompleteSources = [];
}

function sessionKeepPriority(session) {
  const active = session.state === "running" || session.state === "waiting";
  if (active) {
    return 3;
  }
  if (session.hostPinned === true) {
    return 2;
  }
  return 1;
}

function dropSessionsForBudget(snapshot, maxBytes) {
  const sessions = snapshot.sessions;
  const keyOf = (session) => session?.hostThreadId || session?.threadId || session?.nativeId || "";
  const byId = buildAliasIndex(new Map(sessions.map((session, index) => [index, session])));
  const parentOf = (session) =>
    session.parentThreadId ? byId.get(session.parentThreadId) : undefined;
  const keep = new Set();
  for (const session of sessions) {
    if (session.state === "running" || session.state === "waiting" || session.hostPinned === true) {
      keep.add(session);
    }
  }
  for (const session of [...keep]) {
    let parent = parentOf(session);
    let guard = 0;
    while (parent && guard < 64) {
      if (!keep.has(parent)) {
        keep.add(parent);
      }
      parent = parentOf(parent);
      guard += 1;
    }
  }
  const children = new Map();
  for (const session of sessions) {
    if (!session.parentThreadId) {
      continue;
    }
    const parent = parentOf(session);
    const parentKey = parent ? keyOf(parent) : session.parentThreadId;
    if (!parentKey) {
      continue;
    }
    if (!children.has(parentKey)) {
      children.set(parentKey, []);
    }
    children.get(parentKey).push(session);
  }
  const dropped = new Set();
  const collectDrop = (session, ignoreKeep = false) => {
    if (dropped.has(session)) {
      return;
    }
    if (!ignoreKeep && keep.has(session)) {
      return;
    }
    dropped.add(session);
    const id = keyOf(session);
    if (!id) {
      return;
    }
    for (const child of children.get(id) || []) {
      collectDrop(child, ignoreKeep);
    }
  };
  let candidates = sessions
    .filter((session) => !keep.has(session))
    .sort((left, right) => (Number(left.updatedAtMs) || 0) - (Number(right.updatedAtMs) || 0));
  while (snapshotByteLength(snapshot) > maxBytes && candidates.length) {
    const batchSize = Math.max(1, Math.ceil(candidates.length * 0.1));
    const before = dropped.size;
    for (const session of candidates.slice(0, batchSize)) {
      collectDrop(session, false);
    }
    if (dropped.size === before) {
      break;
    }
    snapshot.sessions = snapshot.sessions.filter((session) => !dropped.has(session));
    snapshot.meta.truncated = true;
    candidates = candidates.filter((session) => !dropped.has(session));
  }
  if (snapshotByteLength(snapshot) <= maxBytes) {
    return;
  }
  let keepList = snapshot.sessions
    .slice()
    .sort(
      (left, right) =>
        sessionKeepPriority(left) - sessionKeepPriority(right) ||
        (Number(left.updatedAtMs) || 0) - (Number(right.updatedAtMs) || 0),
    );
  while (snapshotByteLength(snapshot) > maxBytes && keepList.length) {
    const batchSize = Math.max(1, Math.ceil(keepList.length * 0.1));
    const before = dropped.size;
    for (const session of keepList.slice(0, batchSize)) {
      collectDrop(session, true);
    }
    if (dropped.size === before) {
      break;
    }
    snapshot.sessions = snapshot.sessions.filter((session) => !dropped.has(session));
    snapshot.meta.truncated = true;
    keepList = keepList.filter((session) => !dropped.has(session));
  }
}

function fitSnapshot(snapshot) {
  sanitizeMeta(snapshot.meta);
  if (Buffer.byteLength(JSON.stringify(snapshot.meta)) > META_BUDGET_BYTES) {
    pruneMetaTo(snapshot.meta, META_BUDGET_BYTES);
    snapshot.meta.truncated = true;
  }
  if (snapshotByteLength(snapshot) <= SNAPSHOT_MAX_BYTES) {
    return snapshot;
  }
  let prunedAssets = false;
  for (const item of Object.values(snapshot.meta.harnessIcons || {})) {
    if (item && Object.prototype.hasOwnProperty.call(item, "icon")) {
      delete item.icon;
      prunedAssets = true;
    }
  }
  if (snapshot.meta.roleAvatars && Object.keys(snapshot.meta.roleAvatars).length) {
    snapshot.meta.roleAvatars = {};
    prunedAssets = true;
  }
  if (prunedAssets) {
    snapshot.meta.truncated = true;
  }
  if (snapshotByteLength(snapshot) <= SNAPSHOT_MAX_BYTES) {
    return snapshot;
  }
  if (Buffer.byteLength(JSON.stringify(snapshot.meta)) > TAIL_META_BUDGET_BYTES) {
    pruneMetaTo(snapshot.meta, TAIL_META_BUDGET_BYTES);
    snapshot.meta.truncated = true;
  }
  if (snapshotByteLength(snapshot) <= SNAPSHOT_MAX_BYTES) {
    return snapshot;
  }
  dropSessionsForBudget(snapshot, SNAPSHOT_MAX_BYTES);
  if (snapshotByteLength(snapshot) <= SNAPSHOT_MAX_BYTES) {
    return snapshot;
  }
  pruneMetaTo(snapshot.meta, 32 * 1024);
  snapshot.meta.truncated = true;
  if (snapshotByteLength(snapshot) > SNAPSHOT_MAX_BYTES) {
    snapshot.sessions = [];
    snapshot.meta = {
      truncated: true,
      index: "adapters",
      adapters: [],
      unsupported: [],
      registry: [],
      workspaces: [],
      workspaceRegistryAvailable: false,
      harnessIcons: {},
      roleAvatars: {},
      incompleteSources: [],
    };
  }
  snapshot.meta.truncated = true;
  return snapshot;
}

function emptyWorkspaceRegistry() {
  return {
    available: false,
    workspaces: [],
    pinned: new Set(),
    archived: new Set(),
  };
}

export async function activate(ctx) {
  const home = homedir();
  const seenPath = path.join(ctx.dataDir, "seen.json");
  try {
    await unlink(path.join(ctx.dataDir, "last-seen.json"));
  } catch {
    // The legacy file is no longer read.
  }
  const pendingOpens = new Map();
  const recentOpenRequests = new Map();
  let snapshotInFlight = null;
  let lastSnapshot = null;
  let lastAliases = new Map();
  let seen = {};
  let seenWriteQueue = Promise.resolve();
  let seenWriteSeq = 0;
  const recentActiveActivity = new Map();
  try {
    const value = JSON.parse(await readFile(seenPath, "utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) {
      seen = value;
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      try {
        await rename(seenPath, `${seenPath}.corrupt-${Date.now()}`);
      } catch {
        // A corrupt read should never block extension activation.
      }
    }
    seen = {};
  }

  function noticeIsUnread(notice, item, sharedIds) {
    if (!notice) {
      return false;
    }
    const canonical = canonicalKey(item);
    const markers = [seen[canonical]];
    for (const id of [item.hostThreadId, item.threadId, item.nativeId, item.id]) {
      if (typeof id !== "string" || !id || id === canonical || sharedIds.has(id)) {
        continue;
      }
      markers.push(seen[id]);
    }
    if (notice.key) {
      return !markers.some((marker) => marker && marker.key === notice.key);
    }
    return Number(notice.revision) > Math.max(0, ...markers.map((marker) => Number(marker) || 0));
  }

  function noticeFor(notificationRevisions, item, sharedIds) {
    const hostId = typeof item.hostThreadId === "string" ? item.hostThreadId : "";
    if (hostId) {
      const exact = notificationRevisions.get(hostId);
      if (exact) {
        return exact;
      }
    }
    let best = null;
    for (const id of [item.threadId, item.nativeId]) {
      if (typeof id !== "string" || !id || sharedIds.has(id)) {
        continue;
      }
      const notice = notificationRevisions.get(id);
      if (notice && (!best || notice.revision >= best.revision)) {
        best = notice;
      }
    }
    return best;
  }

  function mergeActivity(records, activity, mappings) {
    const sharedIds = sharedAliasIds(records);
    const byThreadId = buildAliasIndex(records);
    const byTitle = new Map();
    for (const item of records.values()) {
      if (!item.cwd || !item.title) {
        continue;
      }
      const key = `${item.harnessId}|${cleanTitle(item.title, 120).toLocaleLowerCase()}|${item.cwd}`;
      if (!byTitle.has(key)) {
        byTitle.set(key, []);
      }
      byTitle.get(key).push(item);
    }
    const notificationRevisions = new Map();
    for (const notice of activity?.notifications || []) {
      if (typeof notice?.threadId !== "string") {
        continue;
      }
      const current = notificationRevisions.get(notice.threadId) || {
        revision: 0,
        kind: "",
        key: "",
      };
      if (Number(notice.revision) >= current.revision) {
        notificationRevisions.set(notice.threadId, {
          revision: Number(notice.revision) || 0,
          kind: String(notice.kind || ""),
          key: String(notice.key || ""),
        });
      }
    }
    for (const item of activity?.sessions || []) {
      if (!item?.threadId) {
        continue;
      }
      const harnessId = item.harness?.id || "";
      const title = cleanTitle(item.title || "", 120);
      const cwd = normalizeCwd(item.project, home);
      const candidates = byTitle.get(`${harnessId}|${title.toLocaleLowerCase()}|${cwd}`) || [];
      const target =
        byThreadId.get(item.threadId) ||
        candidates.find((entry) => !entry.threadId) ||
        candidates[0];
      const notice = noticeFor(notificationRevisions, target || { threadId: item.threadId }, sharedIds);
      if (target) {
        target.threadId = item.threadId;
        const mergedState =
          item.state === "waiting" ? "waiting" : item.state === "running" ? "running" : "idle";
        const newUnreadNotice = Boolean(
          notice &&
            (notice.kind === "completed" || notice.kind === "failed") &&
            noticeIsUnread(notice, target, sharedIds),
        );
        const activityKey =
          canonicalKey(target) || target.hostThreadId || target.threadId || "";
        if (mergedState !== "idle") {
          target.state = mergedState;
          if (activityKey) {
            recentActiveActivity.set(activityKey, {
              state: mergedState,
              at: Date.now(),
              updatedAtMs: Number(item.updatedAt || 0) * 1000,
            });
          }
        } else if (newUnreadNotice) {
          target.state = "idle";
          recentActiveActivity.delete(activityKey);
        } else if (target.state !== "running" && target.state !== "waiting") {
          const active = recentActiveActivity.get(activityKey);
          if (active && Date.now() - active.at <= 30000) {
            target.state = active.state;
            target.updatedAtMs = Math.max(
              Number(target.updatedAtMs) || 0,
              Number(active.updatedAtMs) || 0,
            );
          } else {
            target.state = "idle";
          }
        }
        // Loading an older sidebar row prewarms it as an idle activity entry with
        // a fresh updatedAt. Only active work, an attention notice, or a genuinely
        // new unread completion advances recency.
        if (
          mergedState !== "idle" ||
          notice?.kind === "approval" ||
          notice?.kind === "question" ||
          newUnreadNotice
        ) {
          target.updatedAtMs = Math.max(
            target.updatedAtMs || 0,
            Number(item.updatedAt || 0) * 1000,
          );
        }
        if (notice?.kind === "approval" || notice?.kind === "question") {
          target.state = "waiting";
          target.waitKind = notice.kind;
        } else if (target.state !== "waiting") {
          target.waitKind = "";
        }
        if (
          item.threadId &&
          (!sharedIds.has(item.threadId) || target.hostThreadId === item.threadId)
        ) {
          byThreadId.set(item.threadId, target);
        }
        continue;
      }
      const fallbackId = `activity:${item.threadId}`;
      const mappedHost = mappings.get(`${harnessId}:${item.threadId}`);
      const fallback = {
        id: fallbackId,
        harnessId: harnessId || "unknown",
        nativeId: item.threadId,
        hostThreadId: mappedHost || item.threadId,
        threadId: item.threadId,
        title: cleanTitle(title || item.threadId, 120),
        cwd,
        updatedAtMs: Number(item.updatedAt || 0) * 1000,
        createdAtMs: 0,
        archived: false,
        state: item.state === "waiting" ? "waiting" : item.state === "running" ? "running" : "idle",
        waitKind:
          item.state === "waiting" && (notice?.kind === "approval" || notice?.kind === "question")
            ? notice.kind
            : "",
        source: "activity",
      };
      records.set(fallbackId, fallback);
      if (!sharedIds.has(item.threadId)) {
        byThreadId.set(item.threadId, fallback);
      }
      byThreadId.set(fallback.hostThreadId, fallback);
      byThreadId.set(fallbackId, fallback);
    }
    for (const item of records.values()) {
      const notice = noticeFor(notificationRevisions, item, sharedIds);
      item.unread = Boolean(
        notice &&
          noticeIsUnread(notice, item, sharedIds) &&
          (notice.kind === "completed" || notice.kind === "failed"),
      );
      if (item.unread && notice?.key) {
        item.completionKey = notice.key;
      }
      if (notice?.kind === "approval" || notice?.kind === "question") {
        item.state = "waiting";
        item.waitKind = notice.kind;
      } else if (item.state !== "waiting") {
        item.waitKind = "";
      }
    }
  }

  function trimSeen(value, keepIds) {
    const keys = Object.keys(value);
    if (keys.length <= MAX_SEEN_ENTRIES) {
      return value;
    }
    const keep = new Set(keepIds || []);
    const trimmed = {};
    const overflow = keys.length - MAX_SEEN_ENTRIES;
    let dropped = 0;
    for (const key of keys) {
      if (dropped < overflow && !keep.has(key)) {
        dropped += 1;
        continue;
      }
      trimmed[key] = value[key];
    }
    return trimmed;
  }

  async function persistSeen(keepIds) {
    await mkdir(ctx.dataDir, { recursive: true });
    seenWriteSeq += 1;
    const temp = `${seenPath}.${process.pid}.${Date.now()}.${seenWriteSeq}.tmp`;
    seen = trimSeen(seen, keepIds);
    await writeFile(temp, JSON.stringify(seen), { mode: 0o600 });
    await rename(temp, seenPath);
  }

  function queueSeenWrite(keepIds) {
    const task = seenWriteQueue.then(
      () => persistSeen(keepIds),
      () => persistSeen(keepIds),
    );
    seenWriteQueue = task.catch(() => {});
    return task;
  }

  function pruneOpenRequests() {
    const now = Date.now();
    for (const [clientId, queue] of pendingOpens) {
      const live = queue.filter((item) => now - item.at <= OPEN_REQUEST_TTL_MS);
      if (live.length) {
        pendingOpens.set(clientId, live);
      } else {
        pendingOpens.delete(clientId);
      }
    }
    for (const [requestId, at] of recentOpenRequests) {
      if (now - at > OPEN_REQUEST_TTL_MS + 5000) {
        recentOpenRequests.delete(requestId);
      }
    }
  }

  async function buildSnapshot() {
    const started = Date.now();
    const deadline = started + SNAPSHOT_BUDGET_MS;
    const discoveryDeadline = Math.min(deadline - 500, started + DISCOVERY_BUDGET_MS);
    const settings = await withTimeout(
      Promise.resolve().then(() => ctx.readSettings()),
      SETTINGS_READ_TIMEOUT_MS,
      {},
    );
    const hostDataDir = path.resolve(ctx.dataDir, "..", "..");
    const [
      discovered,
      workspaceRegistry,
      threadMappings,
      delegationParents,
      activity,
      groupRooms,
      projectlessRoot,
    ] = await Promise.all([
        discoverAll({
          home,
          env: process.env,
          settings: Object.assign({}, settings || {}, { hostDataDir }),
          deadline: discoveryDeadline,
        }),
        withTimeout(
          Promise.resolve().then(() => readWorkspaceRegistry(ctx.dataDir, home)),
          META_READ_TIMEOUT_MS,
          emptyWorkspaceRegistry(),
        ),
        withTimeout(
          Promise.resolve().then(() => readThreadMappings(ctx.dataDir)),
          META_READ_TIMEOUT_MS,
          new Map(),
        ),
        withTimeout(
          Promise.resolve().then(() => readDelegationParents(hostDataDir)),
          META_READ_TIMEOUT_MS,
          new Map(),
        ),
        withTimeout(
          Promise.resolve().then(() => ctx.activity?.read()),
          ACTIVITY_READ_TIMEOUT_MS,
          null,
        ),
        withTimeout(
          Promise.resolve().then(() => readGroupRooms(ctx.dataDir)),
          META_READ_TIMEOUT_MS,
          [],
        ),
        withTimeout(
          Promise.resolve().then(() => readProjectlessRoot(hostDataDir, home)),
          META_READ_TIMEOUT_MS,
          path.join(home, "Documents", "Codex"),
        ),
      ]);
    const records = new Map();
    for (const item of discovered.sessions) {
      if (!records.has(item.id)) {
        records.set(item.id, { ...item, cwd: normalizeCwd(item.cwd, home) });
      }
    }
    resolveIdentities(records, workspaceRegistry, threadMappings, delegationParents);
    mergeActivity(records, activity, threadMappings);
    resolveIdentities(records, workspaceRegistry, threadMappings, delegationParents);
    if (Date.now() < deadline - 500) {
      await applyHostStatuses(
        records,
        Math.min(HOST_STATUS_TIMEOUT_MS, Math.max(250, deadline - Date.now())),
      );
    }
    for (const item of records.values()) {
      sanitizeSession(item);
    }
    const aliases = new Map();
    for (const [id, set] of aliasOwnersOf(records.values())) {
      const owner =
        set.size === 1
          ? set.values().next().value
          : [...set].find((item) => item.hostThreadId === id);
      const canonical = owner ? canonicalKey(owner) : "";
      if (canonical) {
        aliases.set(id, canonical);
      }
    }
    lastAliases = aliases;
    const harnessIds = [
      ...new Set([...records.values()].map((item) => item.harnessId).filter(Boolean)),
    ];
    const assetBudget = { remaining: ASSET_BUDGET_BYTES };
    const harnessPresentations = await readHarnessIcons(
      ctx.harnesses,
      harnessIds,
      ctx.extensionDir,
      assetBudget,
      deadline,
    );
    const roleAvatarId = (role) =>
      typeof role?.avatar === "string" && role.avatar.startsWith("builtin:")
        ? role.avatar.slice("builtin:".length)
        : "";
    const roleAvatarIds = [
      ...new Set(
        [
          ...[...records.values()].map((item) => roleAvatarId(item.roleSnapshot)),
          ...groupRooms.flatMap((room) =>
            (Array.isArray(room?.members) ? room.members : []).map((member) =>
              roleAvatarId(member?.roleSnapshot),
            ),
          ),
        ].filter(Boolean),
      ),
    ];
    const roleAvatarIcons = await readRoleAvatars(roleAvatarIds, ctx.extensionDir, assetBudget);
    const cwdStats = new Map();
    for (const item of records.values()) {
      const key = item.harnessId || "unknown";
      const stats = cwdStats.get(key) || { total: 0, withCwd: 0, noCwd: 0 };
      stats.total += 1;
      if (item.cwd) {
        stats.withCwd += 1;
      } else {
        stats.noCwd += 1;
      }
      cwdStats.set(key, stats);
    }
    const snapshot = {
      generatedAt: Date.now(),
      sessions: [...records.values()],
      meta: {
        truncated: false,
        index: "adapters",
        adapters: discovered.sources.map((item) =>
          Object.assign({ total: 0, withCwd: 0, noCwd: 0 }, item, cwdStats.get(item.adapter) || {}),
        ),
        unsupported,
        registry: registry(),
        workspaces: workspaceRegistry.workspaces,
        groups: groupRooms,
        projectlessRoot,
        workspaceRegistryAvailable: workspaceRegistry.available,
        harnessIcons: harnessPresentations,
        roleAvatars: roleAvatarIcons,
        incompleteSources: discovered.unfinished || [],
      },
    };
    lastSnapshot = fitSnapshot(snapshot);
    return lastSnapshot;
  }

  ctx.handle("board.snapshot", async () => {
    if (snapshotInFlight) {
      return snapshotInFlight;
    }
    snapshotInFlight = buildSnapshot().finally(() => {
      snapshotInFlight = null;
    });
    return snapshotInFlight;
  });

  ctx.handle("board.cachedSnapshot", async () => lastSnapshot);

  ctx.handle("board.summary", async () => {
    const settings = await withTimeout(
      Promise.resolve().then(() => ctx.readSettings()),
      SETTINGS_READ_TIMEOUT_MS,
      {},
    );
    const activity = await withTimeout(
      Promise.resolve().then(() => ctx.activity?.read()),
      ACTIVITY_READ_TIMEOUT_MS,
      null,
    );
    if (activity === null || activity === undefined) {
      return {
        running: 0,
        waiting: 0,
        unread: 0,
        floatingStatus: settings?.floatingStatus !== false,
        unavailable: true,
      };
    }
    const running = new Set();
    const waiting = new Set();
    for (const item of activity.sessions || []) {
      if (typeof item?.threadId !== "string" || !item.threadId) {
        continue;
      }
      if (item.state === "running") {
        running.add(item.threadId);
      } else if (item.state === "waiting") {
        waiting.add(item.threadId);
      }
    }
    const unread = new Set();
    for (const notice of activity?.notifications || []) {
      if (
        typeof notice?.threadId !== "string" ||
        (notice.kind !== "completed" && notice.kind !== "failed")
      ) {
        continue;
      }
      const canonical = lastAliases.get(notice.threadId) || notice.threadId;
      if (noticeIsUnread(notice, { hostThreadId: canonical, threadId: notice.threadId }, new Set())) {
        unread.add(canonical);
      }
    }
    return {
      running: running.size,
      waiting: waiting.size,
      unread: unread.size,
      floatingStatus: settings?.floatingStatus !== false,
    };
  });

  ctx.handle("board.markSeen", async (params) => {
    if (!Array.isArray(params?.threadIds)) {
      throw new Error("threadIds must be an array");
    }
    const activity = await withTimeout(
      Promise.resolve().then(() => ctx.activity?.read()),
      ACTIVITY_READ_TIMEOUT_MS,
      null,
    );
    const keep = new Set();
    for (const notice of activity?.notifications || []) {
      if (typeof notice?.threadId === "string") {
        keep.add(notice.threadId);
      }
    }
    let expectedCount = 0;
    let markedExpected = 0;
    for (const threadId of params.threadIds.slice(0, 5000)) {
      if (typeof threadId !== "string" || threadId.length > 1024 || !threadId.trim()) {
        continue;
      }
      const canonical = lastAliases.get(threadId) || threadId;
      const previous = seen[canonical];
      let revision = Number(previous) || 0;
      let completion = null;
      for (const notice of activity?.notifications || []) {
        const noticeId = notice?.threadId;
        if (
          noticeId === canonical ||
          noticeId === threadId ||
          lastAliases.get(noticeId) === canonical
        ) {
          revision = Math.max(revision, Number(notice.revision) || 0);
          if (
            (notice.kind === "completed" || notice.kind === "failed") &&
            notice.key &&
            (!completion || Number(notice.revision) > Number(completion.revision))
          ) {
            completion = notice;
          }
        }
      }
      const expected = params.completionKeys?.[threadId];
      const hasExpected = typeof expected === "string" && expected.length > 0;
      if (hasExpected) {
        expectedCount += 1;
      }
      if (hasExpected && completion?.key !== expected) {
        continue;
      }
      delete seen[canonical];
      seen[canonical] = completion ? { key: completion.key } : previous?.key ? previous : revision;
      keep.add(canonical);
      hostUnread.delete(canonical);
      hostUnread.delete(threadId);
      if (hasExpected) {
        markedExpected += 1;
      }
    }
    await queueSeenWrite(keep);
    if (!expectedCount) {
      return { ok: true };
    }
    return { ok: true, marked: markedExpected === expectedCount };
  });

  // The standalone page has no navigate API. It leaves the requested thread here;
  // the web entry (which has api.navigate.openThread) polls and performs the jump.
  ctx.handle("board.requestOpen", async (params) => {
    const threadId = params?.threadId;
    const clientId =
      typeof params?.clientId === "string" ? params.clientId.trim().slice(0, 128) : "";
    const requestId =
      typeof params?.requestId === "string" ? params.requestId.trim().slice(0, 128) : "";
    if (typeof threadId !== "string" || !threadId || threadId.length > 1024) {
      throw new Error("threadId must be a non-empty string");
    }
    if (!clientId) {
      throw new Error("clientId must be a non-empty string");
    }
    pruneOpenRequests();
    if (requestId) {
      if (recentOpenRequests.has(requestId)) {
        return { ok: true };
      }
      recentOpenRequests.set(requestId, Date.now());
    }
    const queue = pendingOpens.get(clientId) || [];
    queue.push({ threadId, requestId, at: Date.now() });
    if (queue.length > MAX_OPEN_QUEUE) {
      queue.splice(0, queue.length - MAX_OPEN_QUEUE);
    }
    pendingOpens.set(clientId, queue);
    return { ok: true };
  });

  ctx.handle("board.takeOpen", async (params) => {
    const clientId =
      typeof params?.clientId === "string" ? params.clientId.trim().slice(0, 128) : "";
    if (!clientId) {
      return { threadId: "" };
    }
    pruneOpenRequests();
    const queue = pendingOpens.get(clientId) || [];
    while (queue.length) {
      const pending = queue.shift();
      if (pending && Date.now() - pending.at <= OPEN_REQUEST_TTL_MS) {
        if (!queue.length) {
          pendingOpens.delete(clientId);
        }
        return { threadId: pending.threadId };
      }
    }
    pendingOpens.delete(clientId);
    return { threadId: "" };
  });

  ctx.handle("board.probe", async () => {
    const settings = await withTimeout(
      Promise.resolve().then(() => ctx.readSettings()),
      SETTINGS_READ_TIMEOUT_MS,
      {},
    );
    const hostDataDir = path.resolve(ctx.dataDir, "..", "..");
    return probe({
      home,
      env: process.env,
      settings: Object.assign({}, settings || {}, { hostDataDir }),
      deadline: Date.now() + PROBE_BUDGET_MS,
    });
  });

  ctx.handle("board.registry", async () => registry());
  ctx.handle("activity", async () =>
    withTimeout(
      Promise.resolve().then(() => (ctx.activity ? ctx.activity.read() : null)),
      ACTIVITY_READ_TIMEOUT_MS,
      null,
    ),
  );
}
