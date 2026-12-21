function baseName(value) {
  const normalized = String(value).replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function normalizeWorkspacePath(value) {
  let normalized = String(value || "")
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
  if (normalized.length > 1) {
    normalized = normalized.replace(/\/+$/, "");
  }
  return normalized;
}

function pathCaseInsensitive() {
  if (typeof process !== "undefined" && process?.platform) {
    return process.platform === "win32" || process.platform === "darwin";
  }
  return false;
}

function sameWorkspacePath(left, right) {
  const a = normalizeWorkspacePath(left);
  const b = normalizeWorkspacePath(right);
  if (!a || !b) {
    return false;
  }
  if (a === b) {
    return true;
  }
  return pathCaseInsensitive() && a.toLowerCase() === b.toLowerCase();
}

/** The registered host workspace whose path exactly matches this cwd. */
export function workspaceFor(cwd, workspaces = []) {
  const key = normalizeWorkspacePath(cwd);
  if (!key) {
    return undefined;
  }
  return workspaces.find((item) => sameWorkspacePath(item?.path, key));
}

export function indexWorkspaceMemberships(workspaces) {
  const bySession = new Map();
  for (const [rank, workspace] of workspaces.entries()) {
    const entry = { workspace, rank };
    for (const id of Array.isArray(workspace?.sessionIds) ? workspace.sessionIds : []) {
      if (!bySession.has(id)) {
        bySession.set(id, entry);
      }
    }
  }
  return bySession;
}

export function workspaceForSession(session, workspaces = [], memberships) {
  const ids = [session?.nativeId, session?.hostThreadId, session?.threadId].filter(
    (id) => typeof id === "string" && id.length > 0,
  );
  if (!ids.length) {
    return undefined;
  }
  if (memberships) {
    let first;
    for (const id of ids) {
      const entry = memberships.get(id);
      if (entry && (!first || entry.rank < first.rank)) {
        first = entry;
      }
    }
    return first?.workspace;
  }
  return workspaces.find(
    (item) => Array.isArray(item?.sessionIds) && item.sessionIds.some((id) => ids.includes(id)),
  );
}

export function isRegisteredWorkspace(cwd, workspaces = []) {
  return Boolean(workspaceFor(cwd, workspaces));
}

/** The shortest trailing path suffix that no other key shares. */
export function shortestUniqueSuffix(key, keys) {
  if (!key || !Array.isArray(keys)) {
    return "";
  }
  const parts = String(key).split("/").filter(Boolean);
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const suffix = parts.slice(-depth).join("/");
    const matches = keys.filter((other) => other === key || String(other).endsWith(`/${suffix}`));
    if (matches.length <= 1) {
      return suffix;
    }
  }
  return key;
}

const TEMP_ROOTS = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];

const SCRATCH_SEGMENTS = new Set([
  ".codex",
  ".codexhost",
  ".copilot",
  ".claude",
  ".qoder",
  ".codebuddy",
  ".pi",
  ".omp",
  ".grok",
  ".kiro",
  ".kiro-cli",
  ".dsh",
]);

const WINDOWS_TEMP_SCRATCH =
  /^[a-z]:\/(?:users\/[^/]+\/appdata\/local\/temp|windows\/temp)(?:\/|$)/iu;

const CODEX_DOCS_PROJECTLESS = /documents\/codex\/\d{4}-\d{2}-\d{2}(?:\/|$)/iu;

/** The synthetic project column that collects project-less sessions when enabled. */
export const DEFAULT_WORKSPACE_KEY = "*default*";

/** The Host's prompt-named directory for a session that had no project. */
export function isProjectlessCwd(cwd, projectlessRoot = "") {
  if (!cwd || typeof cwd !== "string") {
    return false;
  }
  const normalized = (cwd.replace(/\\/g, "/").replace(/\/+$/, "") || "/").toLowerCase();
  const root = String(projectlessRoot || "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (root && normalized.startsWith(`${root}/`)) {
    const rest = normalized.slice(root.length + 1);
    if (/^\d{4}-\d{2}-\d{2}(?:\/|$)/u.test(rest)) {
      return true;
    }
  }
  return CODEX_DOCS_PROJECTLESS.test(normalized);
}

// Machine-generated scratch workspaces: temp roots, harness data directories,
// host/CLI worktrees, and Codex's dated project-less session directories.
export function isScratchCwd(cwd, projectlessRoot = "") {
  if (!cwd || typeof cwd !== "string") {
    return false;
  }
  const normalized = (cwd.replace(/\\/g, "/").replace(/\/+$/, "") || "/").toLowerCase();
  for (const root of TEMP_ROOTS) {
    if (normalized === root || normalized.startsWith(`${root}/`)) {
      return true;
    }
  }
  if (WINDOWS_TEMP_SCRATCH.test(normalized) || isProjectlessCwd(normalized, projectlessRoot)) {
    return true;
  }
  return normalized
    .split("/")
    .some((segment) => SCRATCH_SEGMENTS.has(segment) || segment.endsWith(".worktrees"));
}

export const sections = [
  "pinned",
  "waiting",
  "running",
  "unread",
  "today",
  "yesterday",
  "twoDays",
  "week",
  "older",
];

export const ATTENTION_STATES = ["waiting", "approval", "plan", "question"];

export function stateFor(session) {
  if (ATTENTION_STATES.includes(session.state)) {
    return "waiting";
  }
  if (session.state === "running") {
    return "running";
  }
  if (session.unread) {
    return "unread";
  }
  return "idle";
}

function dayIndex(timestamp, now) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) {
    return Number.POSITIVE_INFINITY;
  }
  const today = new Date(now);
  return Math.floor(
    (Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) -
      Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())) /
      86400000,
  );
}

export function relativeTime(timestamp, locale, now = Date.now()) {
  const date = new Date(timestamp);
  if (!timestamp || !Number.isFinite(date.getTime())) {
    return "—";
  }
  const zh = String(locale).toLowerCase().startsWith("zh");
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60000));
  if (minutes < 1) {
    return zh ? "刚刚" : "just now";
  }
  if (minutes < 60) {
    return zh ? `${minutes} 分钟前` : `${minutes}m ago`;
  }
  const days = dayIndex(timestamp, now);
  if (days <= 0) {
    const hours = Math.floor(minutes / 60);
    return zh ? `${hours} 小时前` : `${hours}h ago`;
  }
  if (days === 1 || days === 2) {
    const time = new Intl.DateTimeFormat(zh ? "zh-CN" : "en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
    if (days === 1) {
      return zh ? `昨天 ${time}` : `Yesterday ${time}`;
    }
    return zh ? `前天 ${time}` : `Two days ago ${time}`;
  }
  if (days < 7) {
    const weekday = new Intl.DateTimeFormat(zh ? "zh-CN" : "en-US", { weekday: "short" }).format(
      date,
    );
    const time = new Intl.DateTimeFormat(zh ? "zh-CN" : "en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
    return `${weekday} ${time}`;
  }
  return new Intl.DateTimeFormat(zh ? "zh-CN" : "en-US", { month: "short", day: "numeric" }).format(
    date,
  );
}

export function clockTime(timestamp, locale, now = Date.now()) {
  const date = new Date(timestamp);
  if (!timestamp || !Number.isFinite(date.getTime())) {
    return "—";
  }
  if (dayIndex(timestamp, now) !== 0) {
    return new Intl.DateTimeFormat(locale, {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  }
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date);
}

export function absoluteTime(timestamp, locale) {
  const date = new Date(timestamp);
  if (!timestamp || !Number.isFinite(date.getTime())) {
    return "—";
  }
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function sectionFor(session, now = Date.now(), threadPins = []) {
  if (threadPins.includes(session.id) || session.hostPinned === true) {
    return "pinned";
  }
  const state = session.subtreeState || stateFor(session);
  if (state === "waiting") {
    return "waiting";
  }
  if (state === "running") {
    return "running";
  }
  if (state === "unread") {
    return "unread";
  }
  const days = dayIndex(session.effectiveUpdatedAtMs || session.updatedAtMs, now);
  if (days <= 0) {
    return "today";
  }
  if (days === 1) {
    return "yesterday";
  }
  if (days === 2) {
    return "twoDays";
  }
  if (days < 7) {
    return "week";
  }
  return "older";
}

const WAIT_RANKS = { approval: 0, plan: 1, question: 2 };

function waitRank(session) {
  const kind = session && session.waitKind;
  return WAIT_RANKS[kind] === undefined ? 3 : WAIT_RANKS[kind];
}

function workspaceTreeRanks(workspaces, settings, latestByKey) {
  const items = [];
  for (const [index, item] of workspaces.entries()) {
    const path = normalizeWorkspacePath(item?.path);
    if (!path || items.some((entry) => entry.path === path)) {
      continue;
    }
    items.push({
      path,
      createdAt: Date.parse(item.createdAt) || 0,
      index,
    });
  }
  if (!items.length) {
    return new Map();
  }
  const manual = settings.order || [];
  const compare = (left, right) => {
    if (settings.sort === "manual") {
      const leftIndex = manual.indexOf(left.path);
      const rightIndex = manual.indexOf(right.path);
      if (leftIndex !== rightIndex) {
        return (leftIndex < 0 ? Infinity : leftIndex) - (rightIndex < 0 ? Infinity : rightIndex);
      }
    } else if (settings.sort === "recent") {
      const leftLatest = latestByKey.get(left.path) || 0;
      const rightLatest = latestByKey.get(right.path) || 0;
      if (leftLatest !== rightLatest) {
        return rightLatest - leftLatest;
      }
    }
    if (left.createdAt !== right.createdAt) {
      return right.createdAt - left.createdAt;
    }
    return left.index - right.index;
  };
  const children = new Map();
  const roots = [];
  for (const item of items) {
    let parent = "";
    for (const candidate of items) {
      if (
        candidate !== item &&
        item.path.startsWith(`${candidate.path}/`) &&
        candidate.path.length > parent.length
      ) {
        parent = candidate.path;
      }
    }
    if (!parent) {
      roots.push(item);
      continue;
    }
    if (!children.has(parent)) {
      children.set(parent, []);
    }
    children.get(parent).push(item);
  }
  const ranks = new Map();
  const visit = (item) => {
    ranks.set(item.path, ranks.size);
    for (const child of (children.get(item.path) || []).slice().sort(compare)) {
      visit(child);
    }
  };
  for (const root of roots.slice().sort(compare)) {
    visit(root);
  }
  return ranks;
}

function treeRankFor(key, ranks) {
  if (!key) {
    return Infinity;
  }
  const exact = ranks.get(key);
  if (exact !== undefined) {
    return exact;
  }
  let best = Infinity;
  let bestLength = -1;
  for (const [path, rank] of ranks) {
    if (key.startsWith(`${path}/`) && path.length > bestLength) {
      best = rank;
      bestLength = path.length;
    }
  }
  return best;
}

function nestColumnChildren(columns, settings, now, threadPins) {
  const byAlias = new Map();
  for (const column of columns) {
    for (const section of column.sections) {
      for (const row of section.rows) {
        for (const id of [row.hostThreadId, row.threadId, row.nativeId, row.id]) {
          if (typeof id === "string" && id && !byAlias.has(id)) {
            byAlias.set(id, row);
          }
        }
      }
    }
  }
  const nested = new Set();
  const childKeys = new Map();
  for (const column of columns) {
    for (const section of column.sections) {
      for (const row of section.rows) {
        const parentId = row.parentThreadId;
        const parent = parentId ? byAlias.get(parentId) : undefined;
        if (!parent || parent === row) {
          continue;
        }
        if (!parent.children) {
          parent.children = [];
          childKeys.set(parent, new Set());
        }
        const childKey = row.hostThreadId || row.id;
        const keys = childKeys.get(parent);
        if (!keys.has(childKey)) {
          keys.add(childKey);
          parent.children.push(row);
        }
        nested.add(row.id);
      }
    }
  }
  for (const column of columns) {
    for (const section of column.sections) {
      section.rows = section.rows.filter((row) => !nested.has(row.id));
    }
    column.sections = column.sections.filter((section) => section.rows.length > 0);
  }
  const pinnedCopies = [];
  for (const column of columns) {
    const topIds = new Set();
    for (const section of column.sections) {
      for (const row of section.rows) {
        topIds.add(row.id);
      }
    }
    const collect = (row) => {
      for (const child of row.children || []) {
        if (sectionFor(child, now, threadPins) === "pinned" && !topIds.has(child.id)) {
          pinnedCopies.push({ column, row: child });
        }
        collect(child);
      }
    };
    for (const section of column.sections) {
      for (const row of section.rows) {
        collect(row);
      }
    }
  }
  for (const { column, row } of pinnedCopies) {
    let pinnedSection = column.sections.find((section) => section.id === "pinned");
    if (!pinnedSection) {
      pinnedSection = { id: "pinned", rows: [] };
      column.sections.unshift(pinnedSection);
    }
    pinnedSection.rows.push(
      Object.assign({}, row, {
        id: `${row.id}#pin-copy`,
        sourceId: row.id,
        pinCopy: true,
        children: [],
      }),
    );
  }
  const sortChildren = (row) => {
    row.children?.sort((left, right) => (right.updatedAtMs || 0) - (left.updatedAtMs || 0));
    for (const child of row.children || []) {
      sortChildren(child);
    }
  };
  for (const column of columns) {
    const counted = new Set();
    let total = 0;
    const count = (row) => {
      if (row.pinCopy) {
        return;
      }
      const key = row.id || row.hostThreadId || row.nativeId;
      if (key && counted.has(key)) {
        return;
      }
      if (key) {
        counted.add(key);
      }
      total += 1;
      for (const child of row.children || []) {
        count(child);
      }
    };
    for (const section of column.sections) {
      for (const row of section.rows) {
        sortChildren(row);
        count(row);
      }
    }
    column.total = total;
  }
}

export function effectiveProjectKey(session, workspaces = [], memberships) {
  const groupCwd = typeof session?.groupCwd === "string" ? session.groupCwd : "";
  const groupCwdValid =
    groupCwd &&
    (session.scratchGroupCwd || !workspaces.length || Boolean(workspaceFor(groupCwd, workspaces)));
  return (groupCwdValid ? groupCwd : "") ||
    workspaceForSession(session, workspaces, memberships)?.path || session?.cwd || "";
}

export function projectKeyFor(session, settings = {}) {
  if (settings.view === "list") {
    return "*";
  }
  const workspaces = settings.workspaces || [];
  const cwd = effectiveProjectKey(session, workspaces, settings.workspaceMemberships);
  if (settings.defaultWorkspace !== false && isProjectlessCwd(cwd, settings.projectlessRoot)) {
    return DEFAULT_WORKSPACE_KEY;
  }
  return cwd;
}

export function isProjectHidden(session, settings = {}, projectPath) {
  const hidden = settings.hidden || [];
  if (!hidden.length) {
    return false;
  }
  const cwd = projectPath ?? effectiveProjectKey(
    session, settings.workspaces, settings.workspaceMemberships,
  );
  const key =
    settings.defaultWorkspace !== false && isProjectlessCwd(cwd, settings.projectlessRoot)
      ? DEFAULT_WORKSPACE_KEY
      : cwd;
  if (key && hidden.includes(key)) {
    return true;
  }
  return Boolean(session?.cwd && hidden.includes(session.cwd));
}

export function filterSessions(sessions, settings, query = "") {
  const search = query.trim().toLocaleLowerCase();
  const workspaces = settings.workspaces || [];
  const memberships = settings.workspaceMemberships || indexWorkspaceMemberships(workspaces);
  const statuses = Array.isArray(settings.statuses) && settings.statuses.length
    ? settings.statuses
    : settings.status && settings.status !== "all"
      ? [settings.status]
      : [];
  const activityOnly = settings.activityOnly === true || statuses.includes("activity");
  const explicitStatuses = statuses.filter((status) => status !== "activity");
  const threadPins = new Set(settings.threadPins || []);
  const typeFilter =
    !activityOnly && Boolean(settings.onlyPinned || settings.onlyGroups || settings.onlyRegular);
  const byAlias = indexSessionsByAlias(sessions);
  const groupTreeCache = new Map();
  const inGroupTree = (session, depth = 0) => {
    if (!session || depth > 20) {
      return false;
    }
    if (groupTreeCache.has(session)) {
      return groupTreeCache.get(session);
    }
    let result = Boolean(session.isGroup || session.groupMember || session.groupRoomId);
    if (!result && session.parentThreadId) {
      const parent = byAlias.get(session.parentThreadId);
      if (parent && parent !== session) {
        result = inGroupTree(parent, depth + 1);
      }
    }
    groupTreeCache.set(session, result);
    return result;
  };
  return sessions.filter((session) => {
    const state = session.subtreeState || stateFor(session);
    const active = state === "running" || state === "waiting";
    const projectPath = effectiveProjectKey(session, workspaces, memberships);
    if (isProjectHidden(session, settings, projectPath)) {
      return false;
    }
    const projectlessShown =
      settings.defaultWorkspace !== false &&
      isProjectlessCwd(projectPath, settings.projectlessRoot);
    if (
      settings.hideScratch !== false &&
      isScratchCwd(projectPath, settings.projectlessRoot) &&
      !active &&
      !projectlessShown
    ) {
      return false;
    }
    if ((settings.filter || "hideArchived") === "hideArchived" && session.archived) {
      return false;
    }
    if (settings.filter === "onlyArchived" && !session.archived) {
      return false;
    }
    const statusMatch =
      (activityOnly && (state === "running" || state === "waiting" || state === "unread")) ||
      explicitStatuses.some((status) => {
        if (status === "attention") {
          return state === "waiting";
        }
        return state === status;
      });
    const pinKey = session.sourceId || session.id;
    const pinned = session.hostPinned === true || threadPins.has(pinKey);
    const group = typeFilter && inGroupTree(session);
    const typeMatch = typeFilter
      ? Boolean(
          (settings.onlyPinned && pinned) ||
            (settings.onlyGroups && group) ||
            (settings.onlyRegular && !group && !pinned),
        )
      : false;
    if (typeFilter && !typeMatch) {
      return false;
    }
    if ((activityOnly || explicitStatuses.length) && !statusMatch) {
      return false;
    }
    if (search) {
      const workspaceTitles = [];
      for (const candidate of [
        projectPath,
        session.groupCwd,
        session.cwd,
      ]) {
        const workspace = workspaceFor(candidate, workspaces);
        if (workspace?.title) {
          workspaceTitles.push(workspace.title);
        }
      }
      const haystack =
        `${session.title || ""} ${session.cwd || ""} ${session.harnessId || ""} ${session.gitBranch || ""} ${workspaceTitles.join(" ")}`.toLocaleLowerCase();
      if (!haystack.includes(search)) {
        return false;
      }
    }
    return true;
  });
}

function indexSessionsByAlias(sessions) {
  const byAlias = new Map();
  for (const session of sessions) {
    for (const id of [session.hostThreadId, session.threadId, session.nativeId, session.id]) {
      if (typeof id === "string" && id && !byAlias.has(id)) {
        byAlias.set(id, session);
      }
    }
  }
  return byAlias;
}

function childrenByParentSession(sessions, byAlias = indexSessionsByAlias(sessions)) {
  const children = new Map();
  for (const session of sessions) {
    if (!session.parentThreadId) {
      continue;
    }
    const parent = byAlias.get(session.parentThreadId);
    if (!parent || parent === session) {
      continue;
    }
    if (!children.has(parent)) {
      children.set(parent, []);
    }
    children.get(parent).push(session);
  }
  return children;
}

function applyEffectiveRecency(sessions) {
  const byAlias = indexSessionsByAlias(sessions);
  for (const session of sessions) {
    delete session.effectiveUpdatedAtMs;
  }
  const children = childrenByParentSession(sessions, byAlias);
  const resolve = (session, stack) => {
    if (Number.isFinite(session.effectiveUpdatedAtMs)) {
      return session.effectiveUpdatedAtMs;
    }
    if (stack.has(session)) {
      return Number(session.updatedAtMs) || 0;
    }
    stack.add(session);
    let latest = Number(session.updatedAtMs) || 0;
    for (const child of children.get(session) || []) {
      latest = Math.max(latest, resolve(child, stack));
    }
    stack.delete(session);
    session.effectiveUpdatedAtMs = latest;
    return latest;
  };
  for (const session of sessions) {
    resolve(session, new Set());
  }
}

function applySubtreeStates(sessions) {
  for (const session of sessions) {
    delete session.subtreeState;
  }
  const children = childrenByParentSession(sessions);
  const resolve = (session, stack) => {
    if (session.subtreeState) {
      return session.subtreeState;
    }
    if (stack.has(session)) {
      return stateFor(session);
    }
    stack.add(session);
    let state = stateFor(session);
    for (const child of children.get(session) || []) {
      const childState = resolve(child, stack);
      if (childState === "waiting") {
        state = "waiting";
      } else if (childState === "running" && state !== "waiting") {
        state = "running";
      } else if (childState === "unread" && state === "idle") {
        state = "unread";
      }
    }
    // Collapsed sidebar rows expose only aggregate child activity. Keep the
    // parent's subtree state aligned when individual child rows are missing.
    const summary = session.childSummary;
    if (summary) {
      if (summary.waiting > 0) {
        state = "waiting";
      } else if (summary.running > 0 && state !== "waiting") {
        state = "running";
      } else if (summary.completed > 0 && state === "idle") {
        state = "unread";
      }
    }
    stack.delete(session);
    session.subtreeState = state;
    return state;
  };
  for (const session of sessions) {
    resolve(session, new Set());
  }
}

export function groupSessions(sessions, settings = {}, query = "", now = Date.now()) {
  const workspaces = settings.workspaces || [];
  const memberships = settings.workspaceMemberships || indexWorkspaceMemberships(workspaces);
  settings = { ...settings, workspaceMemberships: memberships };
  for (const session of sessions) {
    delete session.effectiveUpdatedAtMs;
    delete session.subtreeState;
    if (session.scratchGroupCwd) {
      delete session.groupCwd;
      delete session.scratchGroupCwd;
    }
  }
  const structureSettings = Object.assign({}, settings, {
    status: "all",
    statuses: [],
    activityOnly: false,
    onlyPinned: false,
    onlyGroups: false,
    onlyRegular: false,
    hideScratch: false,
  });
  const candidate = filterSessions(sessions, structureSettings);
  applyEffectiveRecency(candidate);
  applySubtreeStates(candidate);
  const groups = new Map();
  const filtered = filterSessions(sessions, settings, query);
  if (query.trim() || settings.activityOnly || settings.statuses?.length ||
      (settings.status && settings.status !== "all")) {
    const allowed = new Set(candidate);
    const byAlias = indexSessionsByAlias(candidate);
    const children = childrenByParentSession(candidate, byAlias);
    const included = new Set(filtered);
    const pending = [...filtered];
    while (pending.length) {
      const session = pending.pop();
      const parent = byAlias.get(session.parentThreadId);
      for (const relative of [parent, ...(children.get(session) || [])]) {
        if (relative && allowed.has(relative) && !included.has(relative)) {
          included.add(relative);
          filtered.push(relative);
          pending.push(relative);
        }
      }
    }
  }
  if (settings.hideScratch !== false) {
    // An explicit workspace assignment (sidebar projection or persisted
    // assignment) and a workspace registry membership both outrank the
    // heuristic that lets a project-less parent follow one of its children.
    const hasAssignedWorkspace = (session) =>
      Boolean(workspaceForSession(session, workspaces, memberships)) ||
      Boolean(
        !session.scratchGroupCwd &&
          session.groupCwd &&
          workspaceFor(session.groupCwd, workspaces),
      );
    const projectOf = (session) => effectiveProjectKey(session, workspaces, memberships);
    const childParent = new Map();
    for (const session of filtered) {
      if (!session.parentThreadId || isScratchCwd(projectOf(session), settings.projectlessRoot)) {
        continue;
      }
      const key = session.parentThreadId;
      if (!childParent.has(key)) {
        childParent.set(key, session);
      }
    }
    for (const session of filtered) {
      if (!isScratchCwd(session.cwd, settings.projectlessRoot) || hasAssignedWorkspace(session)) {
        continue;
      }
      const id = session.hostThreadId || session.threadId;
      const child = id ? childParent.get(id) : undefined;
      const childProject = child ? projectOf(child) : "";
      if (childProject && !isScratchCwd(childProject, settings.projectlessRoot)) {
        session.groupCwd = childProject;
        session.scratchGroupCwd = true;
      }
    }
    const parentByHost = new Map();
    for (const session of sessions) {
      const id = session.hostThreadId || session.threadId;
      if (id) {
        parentByHost.set(id, session);
      }
    }
    const visible = new Set(filtered.map((session) => session.id));
    const promoted = new Set();
    for (const child of filtered) {
      const parent = child.parentThreadId ? parentByHost.get(child.parentThreadId) : undefined;
      if (!parent || visible.has(parent.id) || promoted.has(parent.id)) {
        continue;
      }
      if (hasAssignedWorkspace(parent)) {
        continue;
      }
      if (
        !isScratchCwd(
          projectOf(parent),
          settings.projectlessRoot,
        )
      ) {
        continue;
      }
      const withoutScratch = filterSessions([parent], structureSettings, query);
      if (!withoutScratch.length) {
        continue;
      }
      parent.groupCwd = projectOf(child);
      parent.scratchGroupCwd = true;
      visible.add(parent.id);
      promoted.add(parent.id);
      filtered.push(parent);
    }
    let added = true;
    while (added) {
      added = false;
      for (const session of sessions) {
        if (
          visible.has(session.id) ||
          !isScratchCwd(
            projectOf(session),
            settings.projectlessRoot,
          )
        ) {
          continue;
        }
        const parent = session.parentThreadId
          ? parentByHost.get(session.parentThreadId)
          : undefined;
        if (!parent || !visible.has(parent.id)) {
          continue;
        }
        const allowed = filterSessions([session], structureSettings, query);
        if (!allowed.length) {
          continue;
        }
        visible.add(session.id);
        filtered.push(session);
        added = true;
      }
    }
  }
  applyEffectiveRecency(filtered);
  applySubtreeStates(filtered);
  for (const session of filtered) {
    const key = projectKeyFor(session, settings);
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(session);
  }
  for (const session of sessions) {
    delete session.children;
  }
  const threadPins = settings.threadPins || [];
  const projectPins = settings.pinned || [];
  const pinnedRank = new Map(
    (Array.isArray(settings.pinnedOrder) ? settings.pinnedOrder : []).map((id, index) => [
      id,
      index,
    ]),
  );
  const pinnedIndex = (row) => {
    for (const id of [row.sourceId, row.hostThreadId, row.threadId, row.nativeId, row.id]) {
      const index = id ? pinnedRank.get(id) : undefined;
      if (index !== undefined) {
        return index;
      }
    }
    return Number.POSITIVE_INFINITY;
  };
  const columns = [];
  for (const [key, rows] of groups) {
    const sectionOrder = sections.map((id) => ({ id, rows: [] }));
    for (const row of rows) {
      sectionOrder.find((item) => item.id === sectionFor(row, now, threadPins))?.rows.push(row);
    }
    for (const item of sectionOrder) {
      item.rows.sort((left, right) => {
        if (item.id === "pinned" && pinnedRank.size) {
          const leftRank = pinnedIndex(left);
          const rightRank = pinnedIndex(right);
          if (leftRank !== rightRank) {
            return leftRank < rightRank ? -1 : 1;
          }
        }
        if (item.id === "waiting") {
          const rank = waitRank(left) - waitRank(right);
          if (rank !== 0) {
            return rank;
          }
        }
        return (
          (right.effectiveUpdatedAtMs || right.updatedAtMs || 0) -
          (left.effectiveUpdatedAtMs || left.updatedAtMs || 0)
        );
      });
    }
    const visibleSections = sectionOrder.filter((item) => item.rows.length > 0);
    const total = rows.length;
    const created = rows
      .map((row) => Number(row.createdAtMs || row.updatedAtMs))
      .filter(Number.isFinite);
    const column = {
      key,
      name: key === "*" ? "" : baseName(key) || key,
      path: key === "*" ? "" : key,
      pinned: projectPins.includes(key),
      createdAtMs: created.length ? Math.min(...created) : 0,
      total,
      sections: visibleSections,
    };
    columns.push(column);
  }
  nestColumnChildren(columns, settings, now, settings.threadPins || []);
  for (let index = columns.length - 1; index >= 0; index -= 1) {
    if (columns[index].total === 0) {
      columns.splice(index, 1);
    }
  }
  const order = settings.order || [];
  const projectKeys = columns.map((column) => column.key).filter((key) => key && key !== "*");
  const labelCounts = new Map();
  for (const column of columns) {
    if (!column.key || column.key === "*") {
      continue;
    }
    const workspace = workspaceFor(column.key, workspaces);
    const title = workspace && workspace.title ? workspace.title.trim() : "";
    const name = title || shortestUniqueSuffix(column.key, projectKeys) || column.name;
    column.label = name;
    labelCounts.set(name, (labelCounts.get(name) || 0) + 1);
  }
  for (const column of columns) {
    if (!column.key || column.key === "*" || !column.label) {
      continue;
    }
    column.name =
      labelCounts.get(column.label) > 1
        ? shortestUniqueSuffix(column.key, projectKeys)
        : column.label;
  }
  const latestByKey = new Map();
  for (const column of columns) {
    let latest = 0;
    for (const section of column.sections) {
      for (const row of section.rows) {
        latest = Math.max(latest, Number(row.effectiveUpdatedAtMs || row.updatedAtMs) || 0);
      }
    }
    latestByKey.set(column.key, latest);
  }
  const treeRanks =
    settings.view === "tree" ? workspaceTreeRanks(workspaces, settings, latestByKey) : new Map();
  columns.sort((left, right) => {
    const pin = Number(right.pinned) - Number(left.pinned);
    if (pin) {
      return pin;
    }
    if (treeRanks.size) {
      const leftRank = treeRankFor(left.key, treeRanks);
      const rightRank = treeRankFor(right.key, treeRanks);
      if (leftRank !== rightRank) {
        return leftRank - rightRank;
      }
    }
    if (settings.sort === "manual") {
      const leftIndex = order.indexOf(left.key);
      const rightIndex = order.indexOf(right.key);
      if (leftIndex !== rightIndex) {
        return (leftIndex < 0 ? Infinity : leftIndex) - (rightIndex < 0 ? Infinity : rightIndex);
      }
    } else {
      const leftLatest = latestByKey.get(left.key) || 0;
      const rightLatest = latestByKey.get(right.key) || 0;
      if (leftLatest !== rightLatest) {
        return rightLatest - leftLatest;
      }
    }
    return (right.createdAtMs || 0) - (left.createdAtMs || 0);
  });
  return columns;
}

export function visibleRows(column, settings) {
  const rows = [];
  for (const section of column.sections) {
    if (
      settings.showOlder === false &&
      settings.filter !== "onlyArchived" &&
      section.id === "older"
    ) {
      continue;
    }
    rows.push(...section.rows.map((session) => ({ session, section: section.id })));
  }
  const limit = Number(settings.colLimit) || 0;
  return limit > 0 ? rows.slice(0, limit) : rows;
}
