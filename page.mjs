import {
  DEFAULT_WORKSPACE_KEY,
  absoluteTime,
  clockTime,
  effectiveProjectKey,
  filterSessions,
  groupSessions,
  indexWorkspaceMemberships,
  isRegisteredWorkspace,
  workspaceForSession,
  isProjectlessCwd,
  isScratchCwd,
  relativeTime,
  shortestUniqueSuffix,
  stateFor,
} from "./shared/board.mjs";
import { extendedMessages, sectionLabel } from "./shared/i18n.mjs";
import {
  applySidebarStatusHints,
  groupSidebarRowFor,
  openThreadMenu,
  runNativeGroupAction,
  runNativeThreadAction,
  reorderSidebarPinnedSession,
  sidebarPinnedState,
  sidebarRowFor,
  startSessionInWorkspace,
  startProjectlessSession,
} from "./shared/native.mjs";
import {
  checkIcon,
  eyeOffIcon,
  gripIcon,
  moreIcon,
  officialIcon,
  searchIcon,
  slidersIcon,
} from "./shared/icons.mjs";
import { createRowWindow, WINDOW_THRESHOLD } from "./shared/row-window.mjs";
import { readBoardSnapshot, snapshotRequestParams } from "./shared/snapshot.mjs";
import { isMobileDevice, watchMobileEnabled } from "./shared/mobile.mjs";

const DEFAULTS = {
  view: "workspace",
  sort: "recent",
  filter: "hideArchived",
  status: "all",
  statuses: [],
  activityOnly: false,
  onlyPinned: false,
  onlyGroups: false,
  onlyRegular: false,
  collapsedSections: [],
  columnWidth: 300,
  showOlder: true,
  rowHeight: 32,
  colLimit: 0,
  timeFormat: "relative",
  hidden: [],
  order: [],
  pinned: [],
  threadPins: [],
  hideScratch: true,
  defaultWorkspace: true,
  workspaceAssignments: {},
  groupStamps: {},
};

const HARNESS_NAMES = {
  codex: "Codex",
  "deepseek-harness": "DeepSeek Harness",
  "claude-code": "Claude Code",
  qoder: "Qoder",
  codebuddy: "CodeBuddy",
  pi: "Pi",
  omp: "OMP",
  grok: "Grok",
  "kiro-cli": "Kiro",
  zcode: "ZCode",
  workbuddy: "WorkBuddy",
  "workbuddy-cn": "WorkBuddy CN",
  opencode: "OpenCode",
  "qoder-cn": "Qoder CN",
  "kimi-code": "Kimi Code",
};

function harnessName(id) {
  return HARNESS_NAMES[id] || id || "";
}

function asArray(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

function normalizePrefs(value) {
  const source = value && typeof value === "object" ? value : {};
  const prefs = Object.assign({}, DEFAULTS);
  for (const key of Object.keys(DEFAULTS)) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      prefs[key] = source[key];
    }
  }
  prefs.view = ["workspace", "tree", "list"].includes(prefs.view) ? prefs.view : DEFAULTS.view;
  prefs.sort = ["manual", "recent"].includes(prefs.sort) ? prefs.sort : DEFAULTS.sort;
  prefs.filter = ["hideArchived", "showArchived", "onlyArchived"].includes(prefs.filter)
    ? prefs.filter
    : DEFAULTS.filter;
  prefs.status = ["all", "activity", "running", "attention", "unread"].includes(prefs.status)
    ? prefs.status
    : DEFAULTS.status;
  prefs.activityOnly = prefs.activityOnly === true;
  prefs.statuses = asArray(prefs.statuses).filter((value) =>
    ["running", "attention", "unread", "activity"].includes(value),
  );
  if (prefs.statuses.includes("activity") || prefs.status === "activity") {
    prefs.activityOnly = true;
  }
  prefs.statuses = prefs.statuses.filter((value) => value !== "activity");
  if (prefs.status === "activity") {
    prefs.status = "all";
  }
  if (!prefs.statuses.length && prefs.status !== "all") {
    prefs.statuses = [prefs.status];
  }
  prefs.timeFormat = ["clock", "relative"].includes(prefs.timeFormat)
    ? prefs.timeFormat
    : DEFAULTS.timeFormat;
  prefs.columnWidth = clampStep(Number(prefs.columnWidth), 220, 440, 20, 300);
  prefs.rowHeight = clampStep(Number(prefs.rowHeight), 24, 48, 4, 32);
  prefs.colLimit = clampStep(Number(prefs.colLimit), 0, 30, 5, 0);
  prefs.showOlder = prefs.showOlder !== false;
  prefs.onlyPinned = prefs.onlyPinned === true;
  prefs.onlyGroups = prefs.onlyGroups === true;
  prefs.onlyRegular = prefs.onlyRegular === true;
  prefs.collapsedSections = asArray(prefs.collapsedSections);
  prefs.hideScratch = prefs.hideScratch !== false;
  prefs.defaultWorkspace = prefs.defaultWorkspace !== false;
  prefs.workspaceAssignments =
    prefs.workspaceAssignments &&
    typeof prefs.workspaceAssignments === "object" &&
    !Array.isArray(prefs.workspaceAssignments)
      ? Object.fromEntries(
          Object.entries(prefs.workspaceAssignments).filter(
            ([key, value]) => typeof key === "string" && typeof value === "string" && value,
          ),
        )
      : {};
  prefs.hidden = asArray(prefs.hidden);
  prefs.order = asArray(prefs.order);
  prefs.pinned = asArray(prefs.pinned);
  prefs.threadPins = asArray(prefs.threadPins);
  prefs.groupStamps =
    prefs.groupStamps &&
    typeof prefs.groupStamps === "object" &&
    !Array.isArray(prefs.groupStamps)
      ? Object.fromEntries(
          Object.entries(prefs.groupStamps).filter(
            ([key, value]) =>
              typeof key === "string" &&
              key &&
              value &&
              Number.isFinite(Number(value.updatedAtMs)) &&
              Number.isFinite(Number(value.lastSeq)),
          ),
        )
      : {};
  return prefs;
}

function clampStep(value, min, max, step, fallback) {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value / step) * step;
  return Math.min(max, Math.max(min, rounded));
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function chevronIcon(direction) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", direction === "down" ? "M3.5 5.5L8 10l4.5-4.5" : "M5.5 3.5L10 8l-4.5 4.5");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.5");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

function iconButton(className, iconNode, label) {
  const button = el("button", className);
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.title = label;
  if (iconNode) {
    button.append(iconNode);
  }
  return button;
}

function shortPath(cwd) {
  if (!cwd) {
    return "";
  }
  const normalized = String(cwd).replace(/\\/g, "/");
  return normalized
    .replace(/^\/Users\/[^/]+/u, "~")
    .replace(/^\/home\/[^/]+/u, "~")
    .replace(/^[A-Za-z]:\/Users\/[^/]+/u, "~")
    .replace(/^[A-Za-z]:\/home\/[^/]+/u, "~");
}

function safeAssetId(value) {
  const id = String(value || "");
  return /^[a-z0-9][a-z0-9._-]*$/iu.test(id) && !id.includes("..") ? id : "";
}

function createRequestId() {
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // Fall through to a time-based id.
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const HARNESS_ASSET_EXT = { codex: "png" };
/** Last status this board saw per Thread, so a completion survives a reload. */
const OBSERVED_STATE_KEY = "project-board-thread-state";
const OBSERVED_STATE_LIMIT = 2000;

function baseName(value) {
  const normalized = String(value).replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function isDemoFromUrl() {
  const searches = [window.location.search];
  const hash = window.location.hash;
  const hashQuery = hash.includes("?") ? hash.slice(hash.indexOf("?")) : "";
  if (hashQuery) {
    searches.push(hashQuery);
  }
  for (const search of searches) {
    const params = new URLSearchParams(search);
    const value = params.get("demo");
    if (value && ["1", "true", "running", "waiting", "unread"].includes(value.toLowerCase())) {
      return true;
    }
  }
  return false;
}

class ProjectBoard {
  constructor(root, api) {
    this.root = root;
    this.api = api;
    this.locale = api.locale || "zh-CN";
    this.prefs = normalizePrefs({});
    this.demoStates = isDemoFromUrl();
    this.desktopReadOnly = api.hostTarget === "desktop";
    this.sessions = [];
    this.meta = null;
    this.workspaceMemberships = new Map();
    this.query = "";
    this.searchOpen = false;
    this.searchCollapsedChildren = new Set();
    this.searchCollapsedSections = new Set();
    this.searchComposing = false;
    this.treeFilterSignature = "";
    this.searchFocusGuard = false;
    this.rowTipTimer = 0;
    this.collapsedSections = new Set();
    this.detachedIds = new Set();
    this.popover = null;
    this.groupMenu = null;
    this.expandedColumns = new Set();
    this.collapsedChildren = new Set();
    this.expandedChildLists = new Set();
    this.expandedSubagentParents = new Set();
    this.domStatusPrevious = new Map();
    this.domUnread = new Set();
    this.pinSuppressed = new Set();
    this.pinConfirmed = new Map();
    this.pinPending = new Map();
    this.pinExpiryTimers = new Map();
    this.sidebarPinOrder = [];
    this.sidebarPinMembers = new Set();
    this.sidebarGroupPinRooms = new Set();
    this.sidebarPinsKnown = false;
    this.pinnedRowDrag = null;
    this.groupPinPending = new Map();
    this.groupPinTimers = new Map();
    this.groupStamps = new Map();
    this.workspaceAssignments = new Map();
    this.threadTree = null;
    this.threadTreeStatuses = new Map();
    this.threadTreeUnread = new Set();
    this.threadReadAt = new Map();
    this.observedTreeStates = new Map();
    this.collapsedChildUnread = new Set();
    this.localReadIds = new Set();
    this.pendingThreadTree = null;
    this.threadTreeFrame = 0;
    this.threadTreeFrameIsRaf = false;
    this.emptyStatusConfirmTimer = 0;
    this.pendingStructureLoad = false;
    this.viewFreeze = new Map();
    this.rowCrawlStops = new Set();
    this.rowWindows = new Set();
    this.assetUrls = new Map();
    this.loadToken = 0;
    this.loadPromise = null;
    this.disposed = false;
    this.loaded = false;
    this.drag = null;
    this.toastTimer = 0;
    this.saveTimer = 0;
    this.saveQueue = Promise.resolve();
    this.prefsDirty = false;
    this.abortHandler = null;
    this.valuesSeq = 0;
    this.pendingPrefsWrites = 0;
    this.stopLocaleWatch = null;
    this.stopSchemeWatch = null;
    this.savedBoardPrefsValues = [];
    this.demoSessions = buildDemoSessions();
    this.t = extendedMessages(this.locale);
  }

  async start() {
    if (this.api.signal?.aborted) {
      return;
    }
    this.abortHandler = () => this.cleanup();
    this.api.signal?.addEventListener("abort", this.abortHandler, { once: true });
    this.root.style.height = "100%";
    this.root.style.width = "100%";
    this.root.style.display = "flex";
    this.root.style.minWidth = "0";
    this.root.style.minHeight = "0";
    if (this.root.parentElement) {
      this.root.parentElement.style.minHeight = "0";
    }
    this.shell = el("div", "pb-root");
    this.shell.dataset.scheme = this.hostScheme();
    this.shell.inert = true;
    this.shell.setAttribute("aria-busy", "true");
    this.root.append(this.shell);
    this.buildShell();
    // Start both reads together. The frame is already visible while settings arrive.
    const cachedSnapshot = this.api.backend
      .invoke("board.cachedSnapshot", snapshotRequestParams())
      .catch(() => null);
    this.values = await this.api.storage.get().catch(() => ({}));
    if (this.disposed || this.api.signal?.aborted) {
      if (!this.disposed) {
        this.cleanup();
      }
      return;
    }
    this.prefs = normalizePrefs(parsePrefs(this.values?.boardPrefs));
    this.workspaceAssignments = new Map(Object.entries(this.prefs.workspaceAssignments));
    for (const [id, at] of this.api.viewedThreads || []) {
      this.localReadIds.add(id);
      this.threadReadAt.set(id, at);
    }
    this.collapsedSections = new Set(this.prefs.collapsedSections);
    this.groupStamps = new Map(Object.entries(this.prefs.groupStamps));
    this.demoStates = this.values?.demoStates === true || this.demoStates;
    try {
      const stored = window.localStorage.getItem("project-board-thread-read-at");
      const parsed = stored ? JSON.parse(stored) : {};
      for (const [id, at] of Object.entries(parsed || {})) {
        this.threadReadAt.set(id, Math.max(Number(at) || 0, this.threadReadAt.get(id) || 0));
      }
    } catch {
      // Keep any read markers supplied by the active Web session.
    }
    try {
      const stored = window.localStorage.getItem(OBSERVED_STATE_KEY);
      const parsed = stored ? JSON.parse(stored) : {};
      this.observedTreeStates = new Map(
        Object.entries(parsed || {}).map(([id, value]) => [
          id,
          { status: String(value?.s || ""), updatedAtMs: Number(value?.u) || 0 },
        ]),
      );
    } catch {
      this.observedTreeStates = new Map();
    }
    this.buildShell();
    this.shell.inert = false;
    this.shell.removeAttribute("aria-busy");
    this.bind();
    const stopThreadTree = this.api.threadTree?.onChange?.((tree) => this.scheduleThreadTree(tree));
    if (typeof stopThreadTree === "function") {
      this.api.signal.addEventListener("abort", stopThreadTree, { once: true });
    }
    this.stopActivityWatch = this.api.activity?.onChange?.(() => {
      if (document.hidden || this.drag) {
        return;
      }
      if (this.loadPromise) {
        this.pendingStructureLoad = true;
      } else if (this.loaded) {
        void this.load();
      }
    });
    await this.loadCached(cachedSnapshot);
    if (this.disposed || this.api.signal?.aborted) {
      if (!this.disposed) {
        this.cleanup();
      }
      return;
    }
    this.renderAll();
    // Do not hold the host panel open while discovery scans every adapter.
    // The cached snapshot (when available) is already rendered above; a full
    // refresh can fill in the board after the panel has become interactive.
    void this.load();
    if (this.disposed || this.api.signal?.aborted) {
      return;
    }
    this.timer = window.setInterval(() => {
      if (!document.hidden && !this.drag) {
        this.load();
      }
    }, 10000);
    this.startStatusObserver();
  }

  startStatusObserver() {
    if (typeof MutationObserver !== "function") {
      return;
    }
    const inSidebar = (node) => {
      const element = node?.nodeType === 1 ? node : node?.parentElement;
      if (!element) {
        return false;
      }
      return Boolean(
        element.matches?.('[data-cx-region="sidebar"]') ||
        element.closest?.('[data-cx-region="sidebar"]'),
      );
    };
    this.statusObserver = new MutationObserver((mutations) => {
      const relevant = mutations.some(
        (mutation) => inSidebar(mutation.target) || [...mutation.addedNodes].some(inSidebar),
      );
      if (relevant) {
        this.scheduleStatusRefresh();
        this.maybeLoadForSidebarRows(mutations);
      }
    });
    this.statusObserver.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-session-status"],
    });
  }

  sessionIdFromRow(row) {
    const key = row?.getAttribute?.("data-row-key") || "";
    if (key.startsWith("session:")) {
      return key.slice("session:".length);
    }
    if (key.startsWith("recent:")) {
      return key.slice("recent:".length);
    }
    if (key.startsWith("linked:")) {
      return key.slice(key.lastIndexOf(":") + 1);
    }
    return "";
  }

  maybeLoadForSidebarRows(mutations) {
    if (this.findActivityRegion()) {
      return;
    }
    if (this.loadTimer) {
      return;
    }
    const known = new Set(
      this.sessions
        .map((session) => session.hostThreadId || session.threadId || session.nativeId)
        .filter(Boolean),
    );
    const collectRows = (nodes) => {
      const rows = [];
      for (const node of nodes) {
        if (!node || node.nodeType !== 1) {
          continue;
        }
        if (node.matches?.("[data-row-key]")) {
          rows.push(node);
        }
        for (const row of node.querySelectorAll?.("[data-row-key]") || []) {
          rows.push(row);
        }
      }
      return rows;
    };
    const knownGroups = new Set(
      this.sessions
        .filter((session) => session.isGroup && session.groupRoomId)
        .map((session) => session.groupRoomId),
    );
    const groupRoomId = (row) => {
      const key = row.getAttribute("data-row-key") || "";
      if (!/^(?:group|pinned-group|recent-group):/u.test(key)) {
        return "";
      }
      return row.getAttribute("data-group-room-id") || key.slice(key.indexOf(":") + 1);
    };
    const collapsedRemoval = (row, mutation) => {
      const target = mutation.target;
      if (target?.nodeType === 1) {
        if (target.matches?.('[aria-expanded="false"]')) {
          return true;
        }
        if (target.closest?.('[aria-expanded="false"]')) {
          return true;
        }
        const group = target.closest?.("[data-sidebar-group]");
        if (group?.querySelector?.('[aria-expanded="false"]')) {
          return true;
        }
      }
      const parentId = row.getAttribute("data-thread-parent") || "";
      if (parentId) {
        for (const candidate of document.querySelectorAll(
          '[data-cx-region="sidebar"] [data-row-key]',
        )) {
          const key = candidate.getAttribute("data-row-key") || "";
          if (
            (key === `session:${parentId}` ||
              key === `recent:${parentId}` ||
              key.endsWith(`:${parentId}`)) &&
            candidate.getAttribute("aria-expanded") === "false"
          ) {
            return true;
          }
        }
      }
      return false;
    };
    let changed = false;
    for (const mutation of mutations) {
      if (!mutation.target?.closest?.('[data-cx-region="sidebar"]')) {
        continue;
      }
      for (const row of collectRows(mutation.addedNodes)) {
        const roomId = groupRoomId(row);
        if (roomId) {
          if (!knownGroups.has(roomId)) {
            changed = true;
            break;
          }
          continue;
        }
        const id = this.sessionIdFromRow(row);
        if (id && !known.has(id)) {
          changed = true;
          break;
        }
      }
      if (changed) {
        break;
      }
      for (const row of collectRows(mutation.removedNodes)) {
        if (collapsedRemoval(row, mutation)) {
          continue;
        }
        const roomId = groupRoomId(row);
        if (roomId) {
          if (knownGroups.has(roomId)) {
            changed = true;
            break;
          }
          continue;
        }
        const id = this.sessionIdFromRow(row);
        if (id && known.has(id)) {
          changed = true;
          break;
        }
      }
      if (changed) {
        break;
      }
    }
    if (!changed) {
      return;
    }
    this.loadTimer = window.setTimeout(() => {
      this.loadTimer = undefined;
      if (document.hidden || this.drag || this.findActivityRegion()) {
        return;
      }
      if (this.loadPromise) {
        this.pendingStructureLoad = true;
        return;
      }
      void this.load();
    }, 600);
  }

  scheduleStatusRefresh() {
    if (this.statusRefreshTimer) {
      return;
    }
    this.statusRefreshTimer = window.setTimeout(() => {
      this.statusRefreshTimer = undefined;
      const statusChanged = this.applySidebarStatusHints();
      const pinsChanged = this.applySidebarPins();
      const workspacesChanged = this.applySidebarWorkspaceHints();
      const parentsChanged = this.applySidebarParentHints();
      const titlesChanged = this.applySidebarTitles();
      if (statusChanged || pinsChanged || workspacesChanged || parentsChanged || titlesChanged) {
        this.renderStats();
        this.renderBoardPreservingScroll();
      }
    }, 80);
  }

  hostScheme() {
    const body = document.body;
    if (
      body?.hasAttribute("data-ds-dark-theme") ||
      body?.getAttribute("data-theme") === "dark" ||
      document.documentElement?.getAttribute("data-theme") === "dark"
    ) {
      return "dark";
    }
    return this.api.colorScheme === "dark" ? "dark" : "light";
  }

  cleanup() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.abortHandler && this.api.signal) {
      this.api.signal.removeEventListener("abort", this.abortHandler);
      this.abortHandler = null;
    }
    this.loadToken += 1;
    this.loadPromise = null;
    this.stopActivityWatch?.();
    this.stopActivityWatch = null;
    const stopStorageWatch = this.stopStorageWatch;
    this.stopStorageWatch = null;
    this.stopLocaleWatch?.();
    this.stopLocaleWatch = null;
    this.stopSchemeWatch?.();
    this.stopSchemeWatch = null;
    this.clearPinnedRowDrag();
    this.cancelBoardPan?.();
    this.statusObserver?.disconnect();
    this.schemeObserver?.disconnect();
    window.clearTimeout(this.statusRefreshTimer);
    window.clearTimeout(this.loadTimer);
    window.clearTimeout(this.searchTimer);
    this.stopRowCrawls();
    this.disposeRowWindows();
    window.clearInterval(this.timer);
    window.clearTimeout(this.toastTimer);
    window.clearTimeout(this.emptyStatusConfirmTimer);
    this.emptyStatusConfirmTimer = 0;
    if (this.threadTreeFrame) {
      if (this.threadTreeFrameIsRaf) {
        window.cancelAnimationFrame?.(this.threadTreeFrame);
      } else {
        window.clearTimeout(this.threadTreeFrame);
      }
      this.threadTreeFrame = 0;
      this.threadTreeFrameIsRaf = false;
    }
    this.pendingThreadTree = null;
    this.pendingStructureLoad = false;
    for (const timer of this.pinExpiryTimers.values()) {
      window.clearTimeout(timer);
    }
    this.pinExpiryTimers.clear();
    for (const timer of this.groupPinTimers.values()) {
      window.clearTimeout(timer);
    }
    this.groupPinTimers.clear();
    if (this.prefsDirty) {
      this.flushPrefs();
    }
    if (stopStorageWatch) {
      if (this.pendingPrefsWrites > 0) {
        this.saveQueue.then(stopStorageWatch, stopStorageWatch);
      } else {
        stopStorageWatch();
      }
    }
    this.hideTip();
    this.shell?.remove();
  }

  stopRowCrawls() {
    for (const stop of [...this.rowCrawlStops]) {
      stop();
    }
  }

  buildShell() {
    this.disposeRowWindows();
    this.t = extendedMessages(this.locale);
    this.shell.replaceChildren();
    this.shell.style.setProperty("--pb-row-h", `${this.prefs.rowHeight}px`);

    const head = el("header", "pb-head");
    this.titleNode = el("div", "pb-head-title", this.t.title);
    this.metaNode = el("div", "pb-head-meta");
    const identity = el("div", "pb-head-identity");
    identity.append(this.titleNode, this.metaNode);
    this.statsNode = el("div", "pb-stats");
    head.append(identity, this.statsNode);

    const actions = el("div", "pb-head-actions");
    this.searchBox = el("div", "pb-search");
    this.searchInput = el("input", "pb-search-input");
    this.searchInput.type = "search";
    this.searchInput.placeholder = this.t.searchPlaceholder;
    this.searchInput.value = this.query;
    const clearSearch = iconButton("pb-search-clear", null, this.t.searchClear);
    clearSearch.textContent = "×";
    this.searchBox.append(searchIcon(), this.searchInput, clearSearch);
    actions.append(this.searchBox);

    this.buttons = {};
    const searchButton = iconButton("pb-btn", searchIcon(), this.t.search);
    searchButton.title = this.t.searchShortcut || this.t.search;
    searchButton.addEventListener("click", () => this.onHeaderButton("search", searchButton));
    this.buttons.search = searchButton;
    actions.append(searchButton);
    const runningButton = iconButton(
      "pb-btn",
      officialIcon("activity-filter-outline", 16),
      this.t.activityView,
    );
    runningButton.addEventListener("click", () => {
      this.setActivityOnly(!this.prefs.activityOnly);
    });
    this.buttons.running = runningButton;
    actions.append(runningButton);
    const markReadButton = iconButton(
      "pb-btn",
      officialIcon("check-double-outline", 15),
      this.t.allRead,
    );
    markReadButton.addEventListener("click", () => {
      void this.markAllRead();
    });
    this.buttons.markRead = markReadButton;
    actions.append(markReadButton);
    for (const [kind, iconNode, label] of [
      ["view", slidersIcon(), this.t.viewOptions],
      ["settings", officialIcon("gear", 15), this.t.settings],
      ["projects", officialIcon("eye-outline", 15), this.t.projectsTitle],
    ]) {
      const button = iconButton("pb-btn", iconNode, label);
      button.addEventListener("click", () => this.onHeaderButton(kind, button));
      this.buttons[kind] = button;
      actions.append(button);
    }
    head.append(actions);
    this.updateSearchUi();
    this.shell.append(head);

    this.boardNode = el("div", "pb-board");
    this.boardNode.addEventListener(
      "wheel",
      (event) => {
        if (!event.shiftKey || !event.deltaY) {
          return;
        }
        event.preventDefault();
        this.boardNode.scrollLeft += event.deltaY;
      },
      { passive: false },
    );
    this.shell.append(this.boardNode);
    this.bindBoardPan();

    this.tipNode = el("div", "pb-tip");
    this.tipNode.hidden = true;
    this.shell.append(this.tipNode);

    this.toastNode = el("div", "pb-toast");
    this.toastNode.hidden = true;
    this.shell.append(this.toastNode);

    this.searchInput.addEventListener("input", (event) => {
      if (event.isComposing || this.searchComposing) {
        return;
      }
      this.scheduleSearchApply();
    });
    this.searchInput.addEventListener("compositionstart", () => {
      this.searchComposing = true;
      window.clearTimeout(this.searchTimer);
      this.searchTimer = 0;
    });
    this.searchInput.addEventListener("compositionend", () => {
      this.searchComposing = false;
      this.scheduleSearchApply();
    });
    clearSearch.addEventListener("pointerdown", (event) => {
      event.preventDefault();
    });
    clearSearch.addEventListener("click", () => {
      this.clearSearchInput();
    });
    this.searchInput.addEventListener("blur", () => {
      if (this.searchFocusGuard) {
        this.searchFocusGuard = false;
        window.clearTimeout(this.searchFocusGuardTimer);
        return;
      }
      this.searchOpen = false;
      this.updateSearchUi();
    });
    this.searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        this.searchOpen = false;
        this.clearSearchInput({ focus: false });
      }
    });
    this.updateHeaderButtons();
    this.renderStats();
    this.renderBoard();
  }

  updateSearchUi() {
    if (!this.searchBox || !this.buttons?.search) {
      return;
    }
    this.searchBox.hidden = !this.searchOpen;
    this.buttons.search.hidden = this.searchOpen;
    this.buttons.search.classList.toggle("pb-btn-on", this.query.trim() !== "");
    this.buttons.search.setAttribute("aria-pressed", String(this.query.trim() !== ""));
    this.buttons.search.setAttribute("aria-expanded", String(this.searchOpen));
  }

  clearSearchCollapseState() {
    this.searchCollapsedChildren.clear();
    this.searchCollapsedSections.clear();
  }

  applySearch() {
    this.clearSearchCollapseState();
    this.query = this.searchInput.value;
    this.updateSearchUi();
    const columns = this.renderStats();
    this.renderBoard(columns);
  }

  scheduleSearchApply() {
    window.clearTimeout(this.searchTimer);
    if (!this.searchInput.value) {
      this.searchTimer = 0;
      this.applySearch();
      return;
    }
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = 0;
      this.applySearch();
    }, 250);
  }

  clearSearchInput(options = {}) {
    window.clearTimeout(this.searchTimer);
    this.searchTimer = 0;
    this.searchComposing = false;
    this.clearSearchCollapseState();
    this.query = "";
    this.searchInput.value = "";
    this.updateSearchUi();
    this.renderStats();
    this.renderBoard();
    if (options.focus !== false) {
      this.searchInput.focus();
    }
  }

  setActivityOnly(enabled, options = {}) {
    this.prefs.activityOnly = enabled;
    if (options.save !== false) {
      this.savePrefs();
    }
    if (options.render !== false) {
      this.renderStats();
      this.renderBoardPreservingScroll();
    }
  }

  updateHeaderButtons() {
    this.buttons.search.setAttribute("aria-expanded", String(this.searchOpen));
    this.buttons.view.setAttribute("aria-expanded", String(this.popover?.kind === "view"));
    this.buttons.settings.setAttribute("aria-expanded", String(this.popover?.kind === "settings"));
    this.buttons.projects.setAttribute("aria-expanded", String(this.popover?.kind === "projects"));
    const runningOnly = this.prefs.activityOnly === true;
    const runningLabel = runningOnly ? this.t.showAllSessions : this.t.activityView;
    this.buttons.running.title = runningLabel;
    this.buttons.running.setAttribute("aria-label", runningLabel);
    this.buttons.running.setAttribute("aria-pressed", String(runningOnly));
    this.buttons.running.classList.toggle("pb-btn-on", runningOnly);
  }

  bindBoardPan() {
    const board = this.boardNode;
    let pan = null;
    let suppressClick = 0;
    const cancelPan = () => {
      if (!pan) {
        return;
      }
      const captured = pan.captured;
      const id = pan.id;
      pan = null;
      board.classList.remove("pb-panning");
      if (captured) {
        board.releasePointerCapture?.(id);
      }
    };
    this.cancelBoardPan = cancelPan;
    board.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) {
        return;
      }
      // Touch and pen panning belongs to the browser (see the coarse-pointer CSS):
      // driving scrollLeft from pointermove is what makes phone swipes feel laggy.
      if (event.pointerType && event.pointerType !== "mouse") {
        return;
      }
      if (
        event.target?.closest?.(
          ".pb-grip, .pb-row-draggable, .pb-row-dragging, input, textarea, select, [contenteditable=true]",
        )
      ) {
        return;
      }
      pan = {
        id: event.pointerId,
        x: event.clientX,
        left: board.scrollLeft,
        moved: false,
        captured: false,
      };
    });
    board.addEventListener("pointermove", (event) => {
      if (!pan || event.pointerId !== pan.id) {
        return;
      }
      const dx = event.clientX - pan.x;
      if (!pan.moved && Math.abs(dx) < 5) {
        return;
      }
      pan.moved = true;
      if (!pan.captured) {
        pan.captured = true;
        board.setPointerCapture?.(event.pointerId);
      }
      board.classList.add("pb-panning");
      board.scrollLeft = pan.left - dx;
      event.preventDefault();
    });
    const finish = (event) => {
      if (!pan) {
        return;
      }
      if (pan.moved) {
        suppressClick = Date.now() + 250;
      }
      const captured = pan.captured;
      pan = null;
      board.classList.remove("pb-panning");
      if (captured) {
        board.releasePointerCapture?.(event.pointerId);
      }
    };
    board.addEventListener("pointerup", finish);
    board.addEventListener("pointercancel", finish);
    board.addEventListener(
      "click",
      (event) => {
        if (Date.now() <= suppressClick) {
          suppressClick = 0;
          event.preventDefault();
          event.stopPropagation();
        }
      },
      true,
    );
  }

  bind() {
    this.stopLocaleWatch = this.api.onLocaleChange?.((locale) => {
      if (this.disposed || !this.shell) {
        return;
      }
      this.locale = locale;
      this.buildShell();
      this.renderAll();
    }) || null;
    this.stopSchemeWatch = this.api.onColorSchemeChange?.((scheme) => {
      if (this.disposed || !this.shell) {
        return;
      }
      this.shell.dataset.scheme = scheme || this.hostScheme();
    }) || null;
    if (!this.api.onColorSchemeChange && typeof MutationObserver === "function") {
      const body = document.body;
      this.schemeObserver = new MutationObserver(() => {
        this.shell.dataset.scheme = this.hostScheme();
      });
      this.schemeObserver.observe(body, {
        attributes: true,
        attributeFilter: ["data-ds-dark-theme", "data-theme", "class"],
      });
    }
    document.addEventListener(
      "keydown",
      (event) => {
        if (
          event.defaultPrevented ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.key !== "/"
        ) {
          return;
        }
        const target = event.target;
        if (
          target?.closest?.(
            "input, textarea, select, [contenteditable=true], [role=textbox]",
          )
        ) {
          return;
        }
        event.preventDefault();
        this.searchOpen = true;
        this.searchFocusGuard = true;
        window.clearTimeout(this.searchFocusGuardTimer);
        this.searchFocusGuardTimer = window.setTimeout(() => {
          this.searchFocusGuard = false;
        }, 100);
        this.updateSearchUi();
        this.searchInput.focus();
      },
      { signal: this.api.signal },
    );
    this.stopStorageWatch = this.api.storage.onChange((values) => {
      if (!values || typeof values !== "object") {
        return;
      }
      if (
        typeof values.boardPrefs === "string" &&
        this.savedBoardPrefsValues.includes(values.boardPrefs)
      ) {
        return;
      }
      this.valuesSeq += 1;
      this.values = values;
      if (this.disposed) {
        return;
      }
      const next = normalizePrefs(parsePrefs(values.boardPrefs));
      const nextJson = JSON.stringify(next);
      const currentJson = JSON.stringify(this.prefs);
      this.demoStates = values.demoStates === true || isDemoFromUrl();
      if (nextJson === currentJson) {
        return;
      }
      this.prefs = next;
      this.workspaceAssignments = new Map(Object.entries(next.workspaceAssignments));
      this.shell.style.setProperty("--pb-row-h", `${next.rowHeight}px`);
      this.renderAll();
    });
    this.onDocPointerDown = (event) => {
      if (
        this.popover &&
        !this.popover.element.contains(event.target) &&
        !this.popover.anchor.contains(event.target)
      ) {
        this.closePopover();
      }
      if (this.groupMenu && !this.groupMenu.contains(event.target)) {
        this.closeGroupMenu();
      }
    };
    document.addEventListener("pointerdown", this.onDocPointerDown, { signal: this.api.signal });
    this.onKeyDown = (event) => {
      if (event.key === "Escape") {
        this.cancelDrag();
        this.closePopover();
        this.closeGroupMenu();
        this.hideTip();
      }
    };
    window.addEventListener("keydown", this.onKeyDown, { signal: this.api.signal });
    this.onPointerMove = (event) => this.dragMove(event);
    this.onPointerUp = () => this.dragEnd();
    window.addEventListener(
      "blur",
      () => {
        this.cancelDrag();
        this.clearPinnedRowDrag();
      },
      { signal: this.api.signal },
    );
    document.addEventListener("dragend", () => this.clearPinnedRowDrag(), {
      signal: this.api.signal,
    });
    document.addEventListener(
      "drop",
      () => {
        if (this.pinnedRowDrag) {
          window.setTimeout(() => this.clearPinnedRowDrag(), 0);
        }
      },
      { signal: this.api.signal },
    );
    const clearAfterPointer = (event) => {
      // Pointer events emitted inside an HTML5 drag must not end the row drag;
      // drop, dragend or blur owns that lifecycle.
      if (this.pinnedRowDrag) {
        return;
      }
      window.setTimeout(() => {
        if (this.pinnedRowDrag) {
          return;
        }
        this.clearPinnedRowDrag();
      }, 0);
    };
    window.addEventListener("pointerup", clearAfterPointer, { signal: this.api.signal });
    window.addEventListener("pointercancel", clearAfterPointer, { signal: this.api.signal });
    document.addEventListener("pointermove", this.onPointerMove, { signal: this.api.signal });
    document.addEventListener("pointerup", this.onPointerUp, { signal: this.api.signal });
  }

  async loadCached(pending) {
    try {
      const isCurrent = () => !this.disposed && !this.api.signal.aborted;
      let snapshot = await pending;
      if (snapshot?.snapshotId) {
        snapshot = await readBoardSnapshot(this.api.backend, snapshot, isCurrent);
      }
      if (isCurrent() && Array.isArray(snapshot?.sessions)) {
        this.applySnapshot(snapshot);
      }
    } catch {
      // No cache is a normal first-run state.
    }
  }

  augmentGroupSessions() {
    const groups = Array.isArray(this.meta?.groups) ? this.meta.groups : [];
    if (!groups.length) {
      return;
    }
    const byThread = new Map();
    const keyOf = (session) =>
      session?.hostThreadId || session?.threadId || session?.nativeId || session?.id;
    for (const session of this.sessions) {
      for (const key of [session.hostThreadId, session.threadId, session.nativeId, session.id]) {
        if (typeof key === "string" && key) {
          byThread.set(key, session);
        }
      }
    }
    const now = Date.now();
    let stampsChanged = false;
    for (const room of groups) {
      if (!room || typeof room.roomId !== "string" || !Array.isArray(room.members)) {
        continue;
      }
      const parentId = `group:${room.roomId}`;
      let parentUpdatedAt = Number(room.lastMessageAtMs) || Date.parse(room.updatedAt || "") || now;
      const lastSeq = Number(room.lastSeq) || 0;
      const stamp = this.groupStamps.get(room.roomId);
      if (stamp && lastSeq === stamp.lastSeq && parentUpdatedAt > stamp.updatedAtMs) {
        // Pinning/renaming a room also moves its updatedAt; keep the last real
        // message timestamp until a new group message advances lastSeq.
        parentUpdatedAt = stamp.updatedAtMs;
      }
      if (
        !stamp ||
        stamp.updatedAtMs !== parentUpdatedAt ||
        stamp.lastSeq !== lastSeq
      ) {
        this.groupStamps.set(room.roomId, { updatedAtMs: parentUpdatedAt, lastSeq });
        stampsChanged = true;
      }
      const parent = {
        id: parentId,
        hostThreadId: parentId,
        threadId: parentId,
        nativeId: room.roomId,
        title: room.title || room.roomId,
        cwd: room.defaultCwd || "",
        groupRoomId: room.roomId,
        groupAvatar: room.avatar,
        hostPinned: room.pinned === true,
        isGroup: true,
        updatedAtMs: parentUpdatedAt,
        createdAtMs: parentUpdatedAt,
        archived: false,
        unread: false,
        state: "idle",
      };
      const members = [];
      for (const member of room.members) {
        if (!member || typeof member.threadId !== "string" || !member.threadId) {
          continue;
        }
        let session = byThread.get(member.threadId);
        if (!session) {
          session = {
            id: `group-member:${member.threadId}`,
            hostThreadId: member.threadId,
            threadId: member.threadId,
            nativeId: member.threadId,
            title: member.displayName || member.threadId,
            cwd: room.defaultCwd || "",
            updatedAtMs: parentUpdatedAt,
            createdAtMs: parentUpdatedAt,
            archived: false,
            unread: false,
            state: "idle",
            roleSnapshot: member.roleSnapshot,
          };
          this.sessions.push(session);
          byThread.set(member.threadId, session);
        }
        if (member.displayName) {
          session.title = member.displayName;
        }
        session.groupParentId = parentId;
        session.groupMember = true;
        session.groupRoomId = room.roomId;
        members.push(session);
      }
      if (!members.length) {
        continue;
      }
      parent.updatedAtMs = parentUpdatedAt;
      parent.createdAtMs = Math.min(
        ...members.map((member) => Number(member.createdAtMs) || parentUpdatedAt),
      );
      for (const member of members) {
        member.parentThreadId = parentId;
      }
      this.sessions.push(parent);
    }
    if (stampsChanged) {
      this.prefs.groupStamps = Object.fromEntries(this.groupStamps);
      this.savePrefs();
    }
  }

  applySnapshot(snapshot) {
    this.meta = snapshot?.meta || null;
    this.workspaceMemberships = indexWorkspaceMemberships(this.workspaces());
    this.sessions = Array.isArray(snapshot?.sessions) ? snapshot.sessions : [];
    this.augmentGroupSessions();
    const incomplete =
      Boolean(this.meta?.truncated) ||
      this.meta?.workspaceRegistryAvailable === false ||
      (Array.isArray(this.meta?.incompleteSources) && this.meta.incompleteSources.length > 0) ||
      (Array.isArray(snapshot?.incompleteSources) && snapshot.incompleteSources.length > 0);
    if (!incomplete) {
      this.pruneWorkspaceAssignments();
      this.pruneThreadTreeState();
      this.pruneStalePreferences();
    }
    this.collapsedChildUnread = new Set();
    this.applyViewedFreeze();
    this.applyPersistedWorkspaceAssignments();
    this.applyGroupPinPending();
    if (this.threadTree) {
      this.applyThreadTree(this.threadTree, { render: false, replay: true });
    }
    for (const session of this.sessions) {
      if (this.sessionAliases(session).some((id) => this.api.viewedThreads?.has(id))) {
        session.unread = false;
      }
    }
    const pinsChanged = reconcileHostPins({
      sessions: this.sessions,
      prefs: this.prefs,
      pinConfirmed: this.pinConfirmed,
      pinSuppressed: this.pinSuppressed,
      pinPending: this.pinPending,
      desktopReadOnly: this.desktopReadOnly,
    });
    if (pinsChanged) {
      this.savePrefs();
    }
    if (this.demoStates) {
      this.sessions = this.sessions.concat(this.demoSessions);
    }
    this.loaded = true;
    this.error = null;
  }

  pruneThreadTreeState() {
    const live = new Set();
    for (const session of this.sessions) {
      for (const id of [session.hostThreadId, session.threadId, session.nativeId, session.id, session.sourceId]) {
        if (typeof id === "string" && id) {
          live.add(id);
        }
      }
    }
    for (const key of [...this.threadTreeStatuses.keys()]) {
      if (!live.has(key)) {
        this.threadTreeStatuses.delete(key);
      }
    }
    for (const key of [...this.threadTreeUnread]) {
      if (!live.has(key)) {
        this.threadTreeUnread.delete(key);
      }
    }
    for (const key of [...this.collapsedChildUnread]) {
      if (!live.has(key)) {
        this.collapsedChildUnread.delete(key);
      }
    }
    for (const key of [...this.localReadIds]) {
      if (!live.has(key)) {
        this.localReadIds.delete(key);
      }
    }
  }

  pruneStalePreferences() {
    const liveIds = new Set();
    const byId = new Map();
    for (const session of this.sessions) {
      for (const id of [
        session.hostThreadId,
        session.threadId,
        session.nativeId,
        session.id,
        session.sourceId,
      ]) {
        if (typeof id === "string" && id) {
          liveIds.add(id);
          if (!byId.has(id)) {
            byId.set(id, session);
          }
        }
      }
    }
    let changed = false;
    const rooms = new Set(
      (Array.isArray(this.meta?.groups) ? this.meta.groups : [])
        .map((room) => room?.roomId)
        .filter((roomId) => typeof roomId === "string" && roomId),
    );
    for (const roomId of [...this.groupStamps.keys()]) {
      if (!rooms.has(roomId)) {
        this.groupStamps.delete(roomId);
        changed = true;
      }
    }
    const workspacePaths = new Set(
      (this.meta?.workspaces || []).map((workspace) => workspace?.path).filter(Boolean),
    );
    if (workspacePaths.size) {
      const keepWorkspace = (key) =>
        workspacePaths.has(key) || key === DEFAULT_WORKSPACE_KEY || key === "*";
      for (const key of ["hidden", "order", "pinned"]) {
        const next = this.prefs[key].filter(keepWorkspace);
        if (next.length !== this.prefs[key].length) {
          this.prefs[key] = next;
          changed = true;
        }
      }
    }
    const nextPins = this.prefs.threadPins.filter((id) => liveIds.has(id));
    if (nextPins.length !== this.prefs.threadPins.length) {
      this.prefs.threadPins = nextPins;
      changed = true;
    }
    if (changed) {
      this.prefs.groupStamps = Object.fromEntries(this.groupStamps);
      this.savePrefs();
    }
  }

  sessionAliases(session) {
    const aliases = [];
    for (const id of [session?.hostThreadId, session?.threadId, session?.nativeId, session?.id]) {
      if (typeof id === "string" && id && !aliases.includes(id)) {
        aliases.push(id);
      }
    }
    return aliases;
  }

  normalizeWorkspaceKey(value) {
    return String(value || "")
      .replace(/\\/g, "/")
      .replace(/\/{2,}/g, "/")
      .replace(/\/+$/, "")
      .toLowerCase();
  }

  workspacePathSet() {
    const paths = new Set();
    for (const item of this.workspaces()) {
      if (typeof item?.path === "string" && item.path) {
        paths.add(this.normalizeWorkspaceKey(item.path));
      }
    }
    return paths;
  }

  isValidWorkspacePath(path) {
    if (typeof path !== "string" || !path) {
      return false;
    }
    return this.workspacePathSet().has(this.normalizeWorkspaceKey(path));
  }

  assignmentFor(session) {
    for (const alias of this.sessionAliases(session)) {
      if (this.workspaceAssignments.has(alias)) {
        return this.workspaceAssignments.get(alias);
      }
    }
    return "";
  }

  pruneWorkspaceAssignments() {
    if (!this.workspaceAssignments.size) {
      return;
    }
    const canonicalByAlias = new Map();
    for (const session of this.sessions) {
      const aliases = this.sessionAliases(session);
      const canonical = aliases[0] || "";
      if (!canonical) {
        continue;
      }
      for (const alias of aliases) {
        if (!canonicalByAlias.has(alias)) {
          canonicalByAlias.set(alias, canonical);
        }
      }
    }
    const validatePaths =
      this.meta?.workspaceRegistryAvailable !== false && Array.isArray(this.meta?.workspaces);
    const validPaths = validatePaths ? this.workspacePathSet() : null;
    const entries = [...this.workspaceAssignments.entries()].filter(([id, path]) => {
      if (!canonicalByAlias.has(id)) {
        return false;
      }
      if (validPaths && !validPaths.has(this.normalizeWorkspaceKey(path))) {
        return false;
      }
      return true;
    });
    const next = new Map();
    for (const [id, path] of entries) {
      const canonical = canonicalByAlias.get(id) || id;
      if (id === canonical) {
        next.set(canonical, path);
      }
    }
    for (const [id, path] of entries) {
      const canonical = canonicalByAlias.get(id) || id;
      if (id !== canonical && !next.has(canonical)) {
        next.set(canonical, path);
      }
    }
    const changed =
      next.size !== this.workspaceAssignments.size ||
      [...next].some(([id, path]) => this.workspaceAssignments.get(id) !== path);
    if (changed) {
      this.workspaceAssignments = next;
      this.prefs.workspaceAssignments = Object.fromEntries(next);
      this.savePrefs();
    }
  }

  freezeViewedSession(session, threadId) {
    if (!threadId) {
      return;
    }
    const previous = this.viewFreeze.get(threadId);
    this.viewFreeze.set(threadId, {
      previousUpdatedAtMs: previous
        ? previous.previousUpdatedAtMs
        : Number(session.updatedAtMs) || 0,
      openedUpdatedAtMs: 0,
      at: Date.now(),
    });
  }

  applyViewedFreeze() {
    if (!this.viewFreeze.size) {
      return;
    }
    const now = Date.now();
    for (const [threadId, freeze] of this.viewFreeze) {
      const session = this.sessions.find(
        (item) =>
          this.sessionThreadId(item) === threadId ||
          item.id === threadId ||
          item.nativeId === threadId ||
          item.hostThreadId === threadId,
      );
      if (!session) {
        if (now - freeze.at > 24 * 60 * 60 * 1000) {
          this.viewFreeze.delete(threadId);
        }
        continue;
      }
      if (session.state === "running" || session.state === "waiting") {
        this.viewFreeze.delete(threadId);
        continue;
      }
      const current = Number(session.updatedAtMs) || 0;
      if (current <= freeze.previousUpdatedAtMs) {
        continue;
      }
      if (!freeze.openedUpdatedAtMs) {
        if (now - freeze.at > 10 * 1000) {
          this.viewFreeze.delete(threadId);
          continue;
        }
        freeze.openedUpdatedAtMs = current;
      } else if (current > freeze.openedUpdatedAtMs) {
        // A real write landed after the view bump; keep the new timestamp.
        this.viewFreeze.delete(threadId);
        continue;
      }
      session.updatedAtMs = freeze.previousUpdatedAtMs;
    }
  }

  async load() {
    if (this.disposed) {
      return;
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }
    this.loadPromise = this.performLoad().finally(() => {
      this.loadPromise = null;
      if (this.pendingStructureLoad) {
        this.pendingStructureLoad = false;
        void this.load();
      }
    });
    return this.loadPromise;
  }

  async performLoad() {
    if (this.disposed) {
      return;
    }
    const token = ++this.loadToken;
    try {
      const hadBoard = Boolean(this.loaded && this.lastColumns?.length);
      const isCurrent = () => !this.disposed && !this.api.signal.aborted && token === this.loadToken;
      let snapshot = await this.api.backend.invoke("board.snapshot", snapshotRequestParams());
      if (snapshot?.snapshotId) {
        snapshot = await readBoardSnapshot(this.api.backend, snapshot, isCurrent);
      }
      if (!isCurrent()) {
        return;
      }
      this.applySnapshot(snapshot);
      this.renderAll({ preserveScroll: hadBoard });
    } catch (error) {
      if (this.disposed || token !== this.loadToken) {
        return;
      }
      if (this.loaded) {
        this.showToast(this.t.refreshFailed);
        return;
      }
      this.error = error instanceof Error ? error.message : String(error);
      this.renderAll();
    }
  }

  scheduleThreadTree(tree) {
    this.pendingThreadTree = tree;
    if (this.threadTreeFrame) {
      return;
    }
    const run = () => {
      this.threadTreeFrame = 0;
      this.threadTreeFrameIsRaf = false;
      const next = this.pendingThreadTree;
      this.pendingThreadTree = null;
      if (next) {
        this.applyThreadTree(next);
      }
    };
    if (typeof window.requestAnimationFrame === "function") {
      this.threadTreeFrameIsRaf = true;
      this.threadTreeFrame = window.requestAnimationFrame(run);
    } else {
      this.threadTreeFrameIsRaf = false;
      this.threadTreeFrame = window.setTimeout(run, 16);
    }
  }

  applyThreadTree(snapshot, options = {}) {
    this.threadTree = snapshot;
    if (!snapshot?.nodes) {
      return false;
    }
    const nodeKeys = new Set(Object.keys(snapshot.nodes));
    for (const key of [...this.threadTreeStatuses.keys()]) {
      if (!nodeKeys.has(key)) {
        this.threadTreeStatuses.delete(key);
      }
    }
    for (const key of [...this.threadTreeUnread]) {
      if (!nodeKeys.has(key)) {
        this.threadTreeUnread.delete(key);
      }
    }
    if (!this.sessions.length) {
      return false;
    }
    let changed = false;
    // The host Thread tree is the current parent relation. A detached child is
    // a root there even if its native metadata still carries an old parent.
    for (const session of this.sessions) {
      if (session.isGroup || session.groupMember) {
        continue;
      }
      const id = this.sessionThreadId(session);
      if (!id || !snapshot.nodes[id]) {
        continue;
      }
      const parent = this.detachedIds.has(id)
        ? ""
        : Object.hasOwn(snapshot.parents || {}, id)
          ? snapshot.parents[id]
          : "";
      if ((session.parentThreadId || "") !== parent) {
        session.parentThreadId = parent;
        changed = true;
      }
    }
    const visibleSidebarIds = new Set();
    for (const row of document.querySelectorAll('[data-cx-region="sidebar"] [data-row-key]')) {
      const id = this.sessionIdFromRow(row);
      if (id) {
        visibleSidebarIds.add(id);
      }
    }
    for (const session of this.sessions) {
      const id = this.sessionThreadId(session);
      const node = id && snapshot.nodes[id];
      if (!node) {
        continue;
      }
      const status = node.status;
      if (options.replay) {
        // A stale tree snapshot replayed after a fresh snapshot must not
        // override locally read state or newer active state.
        if (this.localReadIds.has(id)) {
          continue;
        }
        if (status === "running" || status === "waiting") {
          continue;
        }
        if (session.state === "running" || session.state === "waiting") {
          continue;
        }
      }
      if (this.localReadIds.has(id)) {
        if (status === "running" || status === "waiting") {
          this.localReadIds.delete(id);
        } else {
          this.threadTreeStatuses.set(id, status);
          this.threadTreeUnread.delete(id);
          if (status === "idle") {
            if (session.state !== "idle" || session.waitKind || session.unread) {
              session.state = "idle";
              session.waitKind = "";
              session.unread = false;
              changed = true;
            }
          }
          continue;
        }
      }
      if (visibleSidebarIds.has(id)) {
        // Visible rows are owned by the sidebar status DOM, including read state.
        this.threadTreeStatuses.set(id, status);
        this.threadTreeUnread.delete(id);
        this.rememberObservedState(id, status, Number(node.updatedAtMs) || session.updatedAtMs);
        if (status === "idle" && !session.unread) {
          this.rememberThreadRead(id, Number(node.updatedAtMs) || session.updatedAtMs);
        }
        continue;
      }
      const previousInMemory = this.threadTreeStatuses.get(id);
      const previousObserved = this.observedTreeStates.get(id)?.status;
      const nodeUpdated = Number(node.updatedAtMs) || Number(session.updatedAtMs) || 0;
      this.rememberObservedState(id, status, nodeUpdated);
      let readAt = this.threadReadAt.get(id) || 0;
      let state = session.state;
      let unread = session.unread;
      if (status === "running") {
        state = "running";
        unread = false;
        session.waitKind = "";
        this.threadTreeUnread.delete(id);
      } else if (status === "waiting") {
        state = "waiting";
      } else if (status === "idle") {
        // A status this board saw before a reload only counts as a completion
        // when the Thread moved on since the last read baseline.
        const observedActive =
          previousInMemory === undefined &&
          (previousObserved === "running" || previousObserved === "waiting") &&
          (!readAt || nodeUpdated > readAt);
        const wasActive =
          state === "running" ||
          state === "waiting" ||
          previousInMemory === "running" ||
          previousInMemory === "waiting" ||
          observedActive;
        state = "idle";
        session.waitKind = "";
        if (!readAt) {
          this.rememberThreadRead(id, nodeUpdated);
          readAt = nodeUpdated;
        }
        if (
          this.threadTreeUnread.has(id) ||
          wasActive ||
          (nodeUpdated > 0 && nodeUpdated > readAt)
        ) {
          unread = true;
          this.threadTreeUnread.add(id);
        }
      } else {
        this.threadTreeStatuses.set(id, status);
        continue;
      }
      this.threadTreeStatuses.set(id, status);
      if (session.state !== state || session.unread !== unread) {
        session.state = state;
        session.unread = unread;
        changed = true;
      }
    }
    this.saveObservedStates();
    if (changed && options.render !== false) {
      this.renderStats();
      this.renderBoardPreservingScroll();
    }
    return changed;
  }

  applySidebarStatusHints() {
    const readIds = [];
    const changed = applySidebarStatusHints(this.sessions, undefined, {
      previousStatuses: this.domStatusPrevious,
      unreadIds: this.domUnread,
      readIds: this.localReadIds,
      onRead: (id, session) => readIds.push({ id, key: session.completionKey }),
    });
    if (readIds.length) {
      for (const { id } of readIds) {
        this.rememberThreadRead(id);
        this.threadTreeUnread.delete(id);
        this.threadTreeStatuses.set(id, "idle");
      }
      const keyed = readIds.filter(({ key }) => typeof key === "string" && key);
      if (keyed.length) {
        this.api.backend.invoke("board.markSeen", {
          threadIds: keyed.map(({ id }) => id),
          completionKeys: Object.fromEntries(keyed.map(({ id, key }) => [id, key])),
        }).catch(() => {});
      }
    }
    const childrenChanged = this.applyCollapsedChildCompletions();
    if (!this.emptyStatusConfirmTimer && this.hasPendingEmptyStatus()) {
      this.emptyStatusConfirmTimer = window.setTimeout(() => {
        this.emptyStatusConfirmTimer = 0;
        this.scheduleStatusRefresh();
      }, 150);
    }
    return childrenChanged || changed;
  }

  hasPendingEmptyStatus() {
    for (const session of this.sessions) {
      if (session.state !== "running" && session.state !== "waiting") {
        continue;
      }
      const id = session.hostThreadId || session.threadId || session.nativeId;
      if (id && this.domStatusPrevious.get(id) === "") {
        return true;
      }
    }
    return false;
  }

  applyCollapsedChildCompletions() {
    const keyFor = (session) => this.sessionThreadId(session) || session.id || "";
    const byAlias = new Map();
    for (const session of this.sessions) {
      for (const id of [session.hostThreadId, session.threadId, session.nativeId, session.id]) {
        if (typeof id === "string" && id && !byAlias.has(id)) {
          byAlias.set(id, session);
        }
      }
    }
    const childrenByParent = new Map();
    for (const session of this.sessions) {
      if (!session.parentThreadId) {
        continue;
      }
      const parent = byAlias.get(session.parentThreadId);
      if (!parent || parent === session) {
        continue;
      }
      if (!childrenByParent.has(parent)) {
        childrenByParent.set(parent, []);
      }
      childrenByParent.get(parent).push(session);
    }
    const previous = this.collapsedChildUnread || new Set();
    const nextInferred = new Set();
    let changed = false;
    for (const parent of this.sessions) {
      const completed = Number(parent.childSummary?.completed) || 0;
      if (!completed) {
        continue;
      }
      const direct = childrenByParent.get(parent) || [];
      if (!direct.length) {
        continue;
      }
      if (direct.some((child) => (childrenByParent.get(child) || []).length > 0)) {
        continue;
      }
      const locallyReadCount = direct.filter((child) =>
        this.localReadIds.has(keyFor(child)),
      ).length;
      const remaining = completed - locallyReadCount;
      if (remaining <= 0) {
        continue;
      }
      const authoritative = new Set();
      for (const child of direct) {
        const key = keyFor(child);
        if (child.unread && !previous.has(key) && !this.localReadIds.has(key)) {
          authoritative.add(child);
        }
      }
      const missing = remaining - authoritative.size;
      if (missing <= 0) {
        continue;
      }
      let candidates = direct.filter(
        (child) =>
          !child.archived &&
          !authoritative.has(child) &&
          !this.localReadIds.has(keyFor(child)),
      );
      if (candidates.length !== missing) {
        candidates = direct.filter(
          (child) => !child.archived && !authoritative.has(child),
        );
      }
      if (candidates.length !== missing) {
        continue;
      }
      for (const child of candidates) {
        const key = keyFor(child);
        nextInferred.add(key);
        if (child.state !== "idle" || !child.unread || child.waitKind) {
          child.state = "idle";
          child.unread = true;
          child.waitKind = "";
          changed = true;
        }
      }
    }
    const byKey = new Map();
    for (const session of this.sessions) {
      const key = keyFor(session);
      if (key && !byKey.has(key)) {
        byKey.set(key, session);
      }
    }
    for (const key of previous) {
      if (nextInferred.has(key)) {
        continue;
      }
      const session = byKey.get(key);
      if (!session || !session.unread) {
        continue;
      }
      if (this.domUnread.has(key) || this.threadTreeUnread.has(key)) {
        continue;
      }
      session.unread = false;
      changed = true;
    }
    this.collapsedChildUnread = nextInferred;
    return changed;
  }

  applyPersistedWorkspaceAssignments() {
    if (!this.workspaceAssignments.size || !this.sessions.length) {
      return false;
    }
    let changed = false;
    for (const session of this.sessions) {
      const remembered = this.assignmentFor(session);
      if (!remembered || !this.isValidWorkspacePath(remembered)) {
        continue;
      }
      if (session.groupCwd === remembered) {
        continue;
      }
      session.groupCwd = remembered;
      delete session.scratchGroupCwd;
      changed = true;
    }
    return changed;
  }

  applySidebarWorkspaceHints() {
    if (this.findActivityRegion()) {
      return false;
    }
    const sidebar = document.querySelector('[data-cx-region="sidebar"]');
    if (!sidebar) {
      return false;
    }
    const workspaces = this.workspaces();
    if (!workspaces.length) {
      return false;
    }
    let changed = false;
    const normalize = (value) => this.normalizeWorkspaceKey(value);
    const byId = new Map(workspaces.map((item) => [item.workspaceId, item]));
    const byPath = new Map(workspaces.map((item) => [normalize(item.path), item]));
    const byTitle = new Map();
    for (const item of workspaces) {
      const title = String(item.title || "").trim();
      if (!title) {
        continue;
      }
      const list = byTitle.get(title) || [];
      list.push(item);
      byTitle.set(title, list);
    }
    const workspaceByTitle = (title) => {
      const list = byTitle.get(title);
      return list && list.length === 1 ? list[0] : undefined;
    };
    const titleText = (node) =>
      (node?.querySelector('[class*="titleText"]')?.textContent || "")
        .replace(/\s+/gu, " ")
        .trim();
    const workspaceFromHeader = (header) => {
      const workspaceKey = (header.getAttribute("data-row-key") || "").slice("workspace:".length);
      const title = titleText(header);
      let workspace =
        byId.get(workspaceKey) || byPath.get(normalize(workspaceKey));
      if (!workspace && title) {
        workspace = workspaceByTitle(title);
      }
      if (!workspace) {
        const text = (header.textContent || "").replace(/\s+/gu, " ").trim();
        workspace = workspaceByTitle(text);
      }
      return workspace;
    };
    for (const row of sidebar.querySelectorAll('[data-row-key^="workspace:"]')) {
      if (row.closest("[data-sidebar-pinned]")) {
        continue;
      }
      const workspace = workspaceFromHeader(row);
      if (!workspace) {
        continue;
      }
      const title = titleText(row);
      if (title && workspace.title !== title) {
        workspace.title = title;
        changed = true;
      }
    }
    if (!this.sessions.length) {
      return changed;
    }
    const groups = new Map();
    const rowCounts = new Map();
    const workspacelessSessionIds = new Set();
    for (const row of sidebar.querySelectorAll("[data-row-key]")) {
      if (row.closest("[data-sidebar-pinned]")) {
        continue;
      }
      const key = row.getAttribute("data-row-key") || "";
      // Only the non-pinned workspace projection (`session:` inside a sidebar
      // group) is a session's primary workspace row. Pinned copies, recent rows
      // and linked tree roots are secondary views: they neither count toward
      // duplicates nor move a session out of its workspace.
      if (!key.startsWith("session:")) {
        continue;
      }
      const group = row.closest("[data-sidebar-group]");
      if (!group) {
        continue;
      }
      const sessionId = key.slice("session:".length);
      if (!sessionId) {
        continue;
      }
      rowCounts.set(sessionId, (rowCounts.get(sessionId) || 0) + 1);
      let workspace;
      const header = group.querySelector('[data-row-key^="workspace:"]');
      if (header) {
        workspace = workspaceFromHeader(header);
      } else {
        const groupKey = group.getAttribute("data-sidebar-group") || "";
        if (groupKey.startsWith("/")) {
          workspace = byPath.get(normalize(groupKey));
        }
        if (!workspace) {
          const heading = group.querySelector(
            '[data-row-key^="section:"], [role="treeitem"], [aria-expanded]',
          );
          const text = (heading?.textContent || group.textContent || "")
            .replace(/\s+/gu, " ")
            .trim();
          workspace = workspaceByTitle(text);
        }
      }
      if (!workspace) {
        workspacelessSessionIds.add(sessionId);
        continue;
      }
      if (workspace.path) {
        if (!groups.has(sessionId)) {
          groups.set(sessionId, new Set());
        }
        groups.get(sessionId).add(workspace.path);
      }
    }
    let assignmentsChanged = false;
    for (const session of this.sessions) {
      const previous = session.groupCwd || "";
      const aliases = this.sessionAliases(session);
      const id = aliases[0] || "";
      const remembered = this.assignmentFor(session);
      const rememberedValid = remembered && this.isValidWorkspacePath(remembered);
      const candidates = new Set();
      let rowCount = 0;
      for (const alias of aliases) {
        rowCount += rowCounts.get(alias) || 0;
        for (const path of groups.get(alias) || []) {
          candidates.add(path);
        }
      }
      const duplicated = rowCount > 1;
      const naturalPath = workspaceForSession(session, workspaces, this.workspaceMemberships)?.path ||
        session.cwd || "";
      const setAssignment = (path) => {
        if (!id) {
          return;
        }
        for (const alias of aliases) {
          if (alias !== id && this.workspaceAssignments.has(alias)) {
            this.workspaceAssignments.delete(alias);
            assignmentsChanged = true;
          }
        }
        if (this.workspaceAssignments.get(id) !== path) {
          this.workspaceAssignments.set(id, path);
          assignmentsChanged = true;
        }
      };
      const clearAssignment = () => {
        for (const alias of aliases) {
          if (this.workspaceAssignments.delete(alias)) {
            assignmentsChanged = true;
          }
        }
      };
      let path;
      if (candidates.size) {
        if (rememberedValid && (candidates.has(remembered) || duplicated)) {
          path = remembered;
        } else if (session.groupCwd && candidates.has(session.groupCwd)) {
          path = session.groupCwd;
        } else {
          path = candidates.values().next().value;
        }
      } else if (duplicated && rememberedValid) {
        path = remembered;
      }
      if (path) {
        const rememberedNew = path !== naturalPath;
        if (rememberedNew) {
          setAssignment(path);
        } else {
          clearAssignment();
        }
        session.groupCwd = path;
        delete session.scratchGroupCwd;
      } else if (
        aliases.some((alias) => workspacelessSessionIds.has(alias))
      ) {
        // A rendered row outside a workspace bucket means it was moved back.
        clearAssignment();
        delete session.groupCwd;
      } else if (rememberedValid) {
        // Collapsed or hidden workspace rows keep their last known assignment.
        session.groupCwd = remembered;
      }
      if ((session.groupCwd || "") !== previous) {
        delete session.scratchGroupCwd;
        changed = true;
      }
    }
    if (assignmentsChanged) {
      this.prefs.workspaceAssignments = Object.fromEntries(this.workspaceAssignments);
      this.savePrefs();
    }
    return changed;
  }

  applySidebarTitles() {
    const sidebar = document.querySelector('[data-cx-region="sidebar"]');
    if (!sidebar || !this.sessions.length) {
      return false;
    }
    const byId = new Map();
    for (const session of this.sessions) {
      for (const id of [
        session.hostThreadId,
        session.threadId,
        session.nativeId,
        session.id,
      ]) {
        if (typeof id === "string" && id) {
          byId.set(id, session);
        }
      }
    }
    let changed = false;
    for (const row of sidebar.querySelectorAll("[data-row-key]")) {
      const id = this.sessionIdFromRow(row);
      if (!id) {
        continue;
      }
      const titleNode = row.querySelector('[class*="titleText"]');
      const title = (titleNode?.textContent || "").replace(/\s+/gu, " ").trim();
      if (!title) {
        continue;
      }
      const session = byId.get(id);
      if (session && session.title !== title) {
        session.title = title;
        changed = true;
      }
    }
    for (const row of sidebar.querySelectorAll("[data-group-room-id]")) {
      const roomId = row.getAttribute("data-group-room-id") || "";
      if (!roomId) {
        continue;
      }
      const titleNode = row.querySelector('[class*="titleText"], span[class*="title"]');
      const title = (titleNode?.textContent || "").replace(/\s+/gu, " ").trim();
      if (!title) {
        continue;
      }
      const group = this.sessions.find(
        (session) => session.isGroup && session.groupRoomId === roomId,
      );
      if (group && group.title !== title) {
        group.title = title;
        changed = true;
      }
    }
    return changed;
  }

  applySidebarParentHints() {
    const sidebar = document.querySelector('[data-cx-region="sidebar"]');
    if (!sidebar) {
      return false;
    }
    const workspaceRows = [];
    const recentRows = [];
    for (const row of sidebar.querySelectorAll("[data-row-key]")) {
      if (row.closest("[data-sidebar-pinned]")) {
        continue;
      }
      const key = row.getAttribute("data-row-key") || "";
      if (key.startsWith("recent:")) {
        recentRows.push(row);
        continue;
      }
      if (!key.startsWith("session:") && !key.startsWith("linked:")) {
        continue;
      }
      const group = row.closest("[data-sidebar-group]");
      if (!group || !group.getAttribute("data-sidebar-group")) {
        continue;
      }
      workspaceRows.push(row);
    }
    // Workspace rows are the primary tree projection; the flat list only has
    // recent rows, so fall back to them when no workspace row is rendered.
    const primaryRows = workspaceRows.length ? workspaceRows : recentRows;
    let hasRows = false;
    const roots = new Set();
    for (const row of primaryRows) {
      const id = this.sessionIdFromRow(row);
      if (!id) {
        continue;
      }
      hasRows = true;
      if (row.getAttribute("data-thread-depth") === "0") {
        roots.add(id);
      } else {
        roots.delete(id);
      }
    }
    if (hasRows) {
      this.detachedIds = roots;
    }
    let changed = false;
    for (const session of this.sessions) {
      if (session.isGroup || session.groupMember) {
        continue;
      }
      const aliases = [session.hostThreadId, session.threadId, session.nativeId, session.id];
      if (
        aliases.some((id) => typeof id === "string" && this.detachedIds.has(id)) &&
        session.parentThreadId
      ) {
        session.parentThreadId = "";
        changed = true;
      }
    }
    return changed;
  }

  applySidebarPins() {
    if (this.findActivityRegion()) {
      return false;
    }
    const state = sidebarPinnedState();
    if (!state.available) {
      if (!this.sidebarPinsKnown) {
        return false;
      }
      let changed = false;
      for (const session of this.sessions) {
        if (session.isGroup) {
          const roomId = session.groupRoomId || "";
          if (roomId && this.groupPinPending.has(roomId)) {
            continue;
          }
          const pinned = Boolean(roomId && this.sidebarGroupPinRooms.has(roomId));
          if (session.hostPinned !== pinned) {
            session.hostPinned = pinned;
            changed = true;
          }
          continue;
        }
        const key = this.pinKey(session);
        if (this.pinPending.has(key)) {
          continue;
        }
        const pinned = this.pinSuppressed.has(key)
          ? false
          : this.sidebarPinnedSession(session, this.sidebarPinMembers);
        if (session.hostPinned !== pinned) {
          session.hostPinned = pinned;
          changed = true;
        }
      }
      return changed;
    }
    this.sidebarPinsKnown = true;
    this.sidebarPinMembers = new Set(state.members);
    this.sidebarGroupPinRooms = new Set(state.groupRoomIds);
    const order = state.ids;
    const previous = this.sidebarPinOrder;
    const reordered =
      order.length !== previous.length ||
      order.some((id, index) => previous[index] !== id);
    this.sidebarPinOrder = order;
    const ids = this.sidebarPinMembers;
    let changed = false;
    for (const session of this.sessions) {
      if (session.isGroup) {
        const roomId = session.groupRoomId || "";
        const inPinned = Boolean(roomId && state.groupRoomIds.includes(roomId));
        const pending = roomId ? this.groupPinPending.get(roomId) : undefined;
        if (pending) {
          const confirmed =
            (pending.action === "pin" && inPinned) ||
            (pending.action === "unpin" && !inPinned);
          if (!confirmed) {
            continue;
          }
          this.groupPinPending.delete(roomId);
          const timer = this.groupPinTimers.get(roomId);
          if (timer) {
            window.clearTimeout(timer);
            this.groupPinTimers.delete(roomId);
          }
        }
        const pinned = inPinned;
        if (session.hostPinned !== pinned) {
          session.hostPinned = pinned;
          changed = true;
        }
        continue;
      }
      const pinned = this.sidebarPinnedSession(session, ids);
      if (session.hostPinned !== pinned) {
        session.hostPinned = pinned;
        changed = true;
      }
    }
    let settled = false;
    if (this.pinPending.size) {
      const byKey = new Map(this.sessions.map((session) => [this.pinKey(session), session]));
      for (const [key, pending] of this.pinPending) {
        const session = byKey.get(key);
        if (!session) {
          continue;
        }
        const confirmed =
          (pending.action === "pin" && session.hostPinned === true) ||
          (pending.action === "unpin" && session.hostPinned === false);
        if (!confirmed) {
          continue;
        }
        this.pinPending.delete(key);
        this.pinSuppressed.delete(key);
        this.prefs.threadPins = this.prefs.threadPins.filter((item) => item !== key);
        const timer = this.pinExpiryTimers.get(key);
        if (timer) {
          window.clearTimeout(timer);
          this.pinExpiryTimers.delete(key);
        }
        settled = true;
      }
    }
    return reordered || changed || settled;
  }

  sidebarPinnedSession(session, ids = new Set(this.sidebarPinOrder)) {
    return [session.sourceId, session.hostThreadId, session.threadId, session.nativeId, session.id]
      .filter(Boolean)
      .some((id) => ids.has(id));
  }

  applyGroupPinPending() {
    for (const session of this.sessions) {
      if (!session.isGroup || !session.groupRoomId) {
        continue;
      }
      const pending = this.groupPinPending.get(session.groupRoomId);
      if (pending) {
        session.hostPinned = pending.action === "pin";
      }
    }
  }

  pinnedSidebarId(session) {
    return (
      [session.sourceId, session.hostThreadId, session.threadId, session.nativeId, session.id]
        .filter(Boolean)
        .find((id) => this.sidebarPinOrder.includes(id)) || ""
    );
  }

  attachPinnedRowDrag(row, session) {
    if (!session.hostPinned || session.pinCopy || this.sidebarPinOrder.length < 2) {
      return;
    }
    const sourceId = this.pinnedSidebarId(session);
    if (!sourceId) {
      return;
    }
    row.draggable = true;
    row.classList.add("pb-row-draggable");
    const clearMarkers = (targetRow) => {
      targetRow?.classList.remove("pb-row-drop-before", "pb-row-drop-after");
    };
    row.addEventListener("dragstart", (event) => {
      const transfer = event.dataTransfer;
      if (transfer) {
        transfer.effectAllowed = "move";
        transfer.setData("text/plain", sourceId);
      }
      this.clearPinnedRowDrag();
      this.cancelBoardPan?.();
      this.pinnedRowDrag = {
        sourceId,
        sourceRow: row,
        overRow: null,
        position: "before",
      };
      row.classList.add("pb-row-dragging");
    });
    row.addEventListener("dragover", (event) => {
      const drag = this.pinnedRowDrag;
      if (!drag || drag.sourceId === sourceId) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "move";
      }
      const rect = row.getBoundingClientRect();
      const position = event.clientY > rect.top + rect.height / 2 ? "after" : "before";
      if (drag.overRow && drag.overRow !== row) {
        clearMarkers(drag.overRow);
      }
      clearMarkers(row);
      row.classList.add(position === "after" ? "pb-row-drop-after" : "pb-row-drop-before");
      drag.overRow = row;
      drag.position = position;
    });
    row.addEventListener("dragleave", () => {
      const drag = this.pinnedRowDrag;
      if (drag?.overRow === row) {
        clearMarkers(row);
        drag.overRow = null;
      }
    });
    row.addEventListener("drop", (event) => {
      const drag = this.pinnedRowDrag;
      if (!drag) {
        return;
      }
      if (drag.sourceId === sourceId) {
        this.clearPinnedRowDrag();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const targetId = this.pinnedSidebarId(session);
      const position = drag.position || "before";
      this.clearPinnedRowDrag();
      if (targetId) {
        void this.reorderPinnedRows(drag.sourceId, targetId, position);
      }
    });
    row.addEventListener("dragend", () => this.clearPinnedRowDrag());
  }

  clearPinnedRowDrag() {
    const drag = this.pinnedRowDrag;
    this.pinnedRowDrag = null;
    this.cancelBoardPan?.();
    const rows = new Set();
    if (drag?.sourceRow) {
      rows.add(drag.sourceRow);
    }
    if (drag?.overRow) {
      rows.add(drag.overRow);
    }
    for (const row of this.shell?.querySelectorAll(".pb-row") || []) {
      rows.add(row);
    }
    for (const row of rows) {
      row.classList.remove("pb-row-dragging", "pb-row-drop-before", "pb-row-drop-after");
    }
  }

  async reorderPinnedRows(sourceId, targetId, position) {
    this.clearPinnedRowDrag();
    try {
      const changed = await reorderSidebarPinnedSession(sourceId, targetId, position);
      if (!changed) {
        this.showToast(this.t.pinReorderFailed);
        return;
      }
      this.applySidebarPins();
      this.renderBoardPreservingScroll();
    } catch {
      this.showToast(this.t.pinReorderFailed);
    } finally {
      this.clearPinnedRowDrag();
    }
  }

  openGroupRowMenu(session, anchor) {
    this.closeGroupMenu();
    const menu = el("div", "pb-pop pb-pop-row-menu pb-group-menu");
    menu.style.position = "fixed";
    menu.style.width = "200px";
    menu.style.zIndex = "70";
    const item = (iconName, label, action, danger = false) => {
      const button = el("button", "pb-pop-option pb-group-menu-item");
      button.type = "button";
      if (danger) {
        button.classList.add("pb-group-menu-danger");
      }
      const icon = officialIcon(iconName, 14);
      if (icon) {
        button.append(icon);
      }
      button.append(el("span", "pb-pop-option-label", label));
      button.addEventListener("click", action);
      menu.append(button);
    };
    const roomId = session.groupRoomId;
    const pinned = session.hostPinned === true;
    const run = async (action, successToast) => {
      this.closeGroupMenu();
      if (!roomId || !anchor?.isConnected) {
        this.showToast(this.t.groupMenuUnavailable);
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const result = await runNativeGroupAction(roomId, action, {
        x: rect.right,
        y: rect.bottom + 4,
      });
      if (!result.opened) {
        this.showToast(this.t.groupMenuUnavailable);
        return;
      }
      if (result.clicked) {
        if (action === "groupPin" || action === "groupUnpin") {
          const pinning = action === "groupPin";
          const previousPinned = session.hostPinned === true;
          const oldTimer = this.groupPinTimers.get(roomId);
          if (oldTimer) {
            window.clearTimeout(oldTimer);
            this.groupPinTimers.delete(roomId);
          }
          const pending = {
            action: pinning ? "pin" : "unpin",
            at: Date.now(),
            previousPinned,
          };
          this.groupPinPending.set(roomId, pending);
          session.hostPinned = pinning;
          this.renderBoardPreservingScroll();
          const timer = window.setTimeout(() => {
            this.groupPinTimers.delete(roomId);
            if (this.groupPinPending.get(roomId) !== pending) {
              return;
            }
            this.groupPinPending.delete(roomId);
            const group = this.sessions.find(
              (item) => item.isGroup && item.groupRoomId === roomId,
            );
            if (group) {
              group.hostPinned = pending.previousPinned;
            }
            this.showToast(this.t.groupPinFailed);
            this.renderBoardPreservingScroll();
            void this.load();
          }, 5000);
          this.groupPinTimers.set(roomId, timer);
        }
        if (successToast) {
          this.showToast(successToast);
        }
        window.setTimeout(() => this.load(), 400);
      }
    };
    item(pinned ? "pin-fill" : "pin-outline", pinned ? this.t.groupUnpin : this.t.groupPin, () => {
      void run(pinned ? "groupUnpin" : "groupPin");
    });
    item("edit-outline", this.t.groupRename, () => {
      void run("rename");
    });
    menu.append(el("div", "pb-group-menu-sep"));
    item("trash-outline", this.t.groupDelete, () => {
      void run("groupDelete");
    }, true);
    this.shell.append(menu);
    this.groupMenu = menu;
    this.groupMenuAnchor = anchor;
    const rect = anchor.getBoundingClientRect();
    const width = 200;
    menu.style.top = `${Math.min(window.innerHeight - 140, rect.bottom + 6)}px`;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width))}px`;
  }

  closeGroupMenu() {
    this.groupMenu?.remove();
    this.groupMenu = null;
    this.groupMenuAnchor = null;
  }

  renderAll(options = {}) {
    if (this.disposed || !this.shell) {
      return;
    }
    this.applyPersistedWorkspaceAssignments();
    this.applySidebarStatusHints();
    this.applySidebarWorkspaceHints();
    this.applySidebarPins();
    this.applySidebarParentHints();
    this.applySidebarTitles();
    const columns = this.renderStats();
    if (options.preserveScroll && this.lastColumns?.length) {
      this.renderBoardPreservingScroll(columns);
    } else {
      this.renderBoard(columns);
    }
    if (this.popover) {
      this.renderPopoverContent();
    }
    this.updateHeaderButtons();
  }

  visibleSessions() {
    return filterSessions(this.sessions, this.boardSettings(), this.query);
  }

  workspaces() {
    return Array.isArray(this.meta?.workspaces) ? this.meta.workspaces : [];
  }

  projectlessRoot() {
    return typeof this.meta?.projectlessRoot === "string" ? this.meta.projectlessRoot : "";
  }

  columnTitle(column) {
    if (column.key === "*") {
      return this.t.allSessions;
    }
    if (column.key === "") {
      return this.t.noProject;
    }
    if (column.key === DEFAULT_WORKSPACE_KEY) {
      return this.t.defaultWorkspace;
    }
    return column.name;
  }

  defaultWorkspacePath() {
    const root = this.projectlessRoot();
    if (root) {
      return shortPath(root);
    }
    for (const session of this.sessions) {
      const cwd = String(session.cwd || "").replace(/\\/g, "/");
      const match = cwd.match(/^(.*)\/\d{4}-\d{2}-\d{2}(?:\/|$)/i);
      if (match && /(?:^|\/)documents\/codex$/i.test(match[1])) {
        return shortPath(match[1]);
      }
    }
    return this.t.projectlessDir;
  }

  projectLabel(cwd) {
    const workspace = this.workspaces().find((item) => item.path === cwd);
    return (workspace?.title || "").trim() || baseName(cwd);
  }

  boardSettings(overrides) {
    const settings = Object.assign(
      {},
      this.prefs,
      {
        workspaces: this.workspaces(),
        workspaceMemberships: this.workspaceMemberships,
        pinnedOrder: this.sidebarPinOrder,
        projectlessRoot: this.projectlessRoot(),
      },
      overrides || {},
    );
    if (settings.activityOnly) {
      settings.onlyPinned = false;
      settings.onlyGroups = false;
      settings.onlyRegular = false;
    }
    return settings;
  }

  renderStats() {
    if (this.disposed || !this.statsNode) {
      return;
    }
    if (!this.loaded && !this.error) {
      this.statsNode.replaceChildren();
      this.metaNode.replaceChildren();
      this.metaNode.title = "";
      return;
    }
    const searching = this.query.trim() !== "";
    const matchCount = searching ? this.visibleSessions().length : 0;
    const now = Date.now();
    const columns = groupSessions(this.sessions, this.boardSettings(), this.query, now);
    const stats = { total: 0, running: 0, waiting: 0, unread: 0 };
    // Keep the header summary global: a running task must not disappear just
    // because its project is filtered out.
    const statRows = this.sessions.filter((session) => !session.archived);
    for (const row of statRows) {
      const state = stateFor(row);
      if (state === "running") {
        stats.running += 1;
      } else if (state === "waiting") {
        stats.waiting += 1;
      } else if (state === "unread") {
        stats.unread += 1;
      } else {
        continue;
      }
      stats.total += 1;
    }
    this.statsNode.replaceChildren();
    const add = (value, label, className) => {
      const node = el("span", className ? `pb-stat ${className}` : "pb-stat");
      node.append(el("b", "", String(value)), document.createTextNode(` ${label}`));
      this.statsNode.append(node);
    };
    if (stats.total) {
      add(stats.total, this.t.statsSessions);
    } else {
      this.statsNode.append(el("span", "pb-stat", this.t.statsNone));
    }
    if (stats.running) {
      add(stats.running, this.t.statsRunning, "pb-stat-running");
    }
    if (stats.waiting) {
      add(stats.waiting, this.t.statsAttention, "pb-stat-alert");
    }
    if (stats.unread) {
      add(stats.unread, this.t.statsDone, "pb-stat-unread");
    }
    if (this.buttons?.markRead) {
      this.buttons.markRead.disabled = stats.unread === 0;
    }
    this.updateHeaderButtons();

    this.metaNode.replaceChildren();
    const meta = [`${columns.length} ${this.t.metaProjects}`];
    if (searching) {
      meta.push(`${matchCount} ${this.t.metaMatches}`);
    }
    if (this.desktopReadOnly) {
      meta.push(this.t.desktopReadOnly);
    }
    if (this.meta?.truncated) {
      meta.push(this.t.truncated);
    }
    this.metaNode.append(document.createTextNode(meta.join(" · ")));
    const sources = this.meta?.adapters ? this.meta.adapters.filter((item) => item.count > 0) : [];
    const detail = [this.t.readOnly];
    if (this.desktopReadOnly) {
      detail.push(this.t.desktopReadOnlyHint);
    }
    if (this.meta?.truncated) {
      detail.push(this.t.truncatedHint);
    }
    if (Array.isArray(this.meta?.incompleteSources) && this.meta.incompleteSources.length) {
      this.metaNode.append(document.createTextNode(` · ${this.t.incompleteSources}`));
      const sources = this.meta.incompleteSources.map((id) => {
        const limit = this.meta.adapters?.find((item) => item.adapter === id && item.limited)?.limit;
        return limit ? `${harnessName(id)} (${this.t.sourceRowLimit(limit)})` : harnessName(id);
      });
      detail.push(`${this.t.incompleteSources}: ${sources.join(", ")}`);
    }
    if (this.demoStates) {
      detail.push(this.t.demo);
    }
    if (sources.length) {
      detail.push("");
      for (const item of sources) {
        const cwd =
          item.total === undefined ? "" : ` · cwd ${item.withCwd ?? 0} / no cwd ${item.noCwd ?? 0}`;
        detail.push(`${harnessName(item.adapter)}: ${item.count ?? item.total ?? 0}${cwd}`);
      }
    }
    this.metaNode.title = detail.join("\n");
    return columns;
  }

  renderBoardPreservingScroll(columns) {
    const board = this.boardNode;
    const left = board?.scrollLeft || 0;
    const scrolls = new Map();
    for (const column of board?.querySelectorAll(".pb-col") || []) {
      const body = column.querySelector(".pb-col-body");
      scrolls.set(column.dataset.key, body?.scrollTop || 0);
    }
    const list = board?.querySelector(".pb-list-card");
    const listScroll = list?.scrollTop || 0;
    this.renderBoard(columns, { left, scrolls, listScroll });
  }

  restoreBoardScroll({ left, scrolls, listScroll }) {
    const next = this.boardNode;
    if (!next) {
      return;
    }
    next.scrollLeft = left;
    for (const column of next.querySelectorAll(".pb-col")) {
      const body = column.querySelector(".pb-col-body");
      if (body) {
        body.scrollTop = scrolls.get(column.dataset.key) || 0;
      }
    }
    const nextList = next.querySelector(".pb-list-card");
    if (nextList) {
      nextList.scrollTop = listScroll;
    }
  }

  renderBoard(columns, scroll) {
    if (this.disposed || !this.boardNode) {
      return;
    }
    this.closeGroupMenu();
    const treeFilterSignature = this.hasTreeFilter()
      ? JSON.stringify([
          this.query,
          this.prefs.status,
          this.prefs.statuses,
          this.prefs.activityOnly === true,
        ])
      : "";
    if (treeFilterSignature !== this.treeFilterSignature) {
      this.treeFilterSignature = treeFilterSignature;
      this.clearSearchCollapseState();
    }
    this.hideTip();
    this.stopRowCrawls();
    this.disposeRowWindows();
    this.boardNode.replaceChildren();
    if (this.error) {
      this.renderZero(this.error, this.t.refresh, () => this.load());
      return;
    }
    if (!this.loaded && !this.error) {
      return;
    }
    if (!columns) {
      this.applyPersistedWorkspaceAssignments();
      this.applySidebarWorkspaceHints();
      this.applySidebarPins();
      this.applySidebarParentHints();
      columns = groupSessions(this.sessions, this.boardSettings(), this.query, Date.now());
    }
    if (!columns.length) {
      const searching = this.query.trim() !== "";
      const empty = !this.sessions.length;
      if (searching) {
        const clear = () => {
          this.clearSearchCollapseState();
          this.query = "";
          this.searchInput.value = "";
          this.updateSearchUi();
          this.renderAll();
        };
        this.renderZero(this.t.noSessions, this.t.searchClear, clear);
        return;
      }
      if (empty) {
        this.renderZero(this.t.emptyBoard, this.t.refresh, () => this.load());
        return;
      }
      const hiddenOnly =
        this.prefs.hidden.length > 0 &&
        this.prefs.statuses.length === 0 &&
        !this.prefs.activityOnly &&
        !this.prefs.onlyPinned &&
        !this.prefs.onlyGroups &&
        !this.prefs.onlyRegular &&
        this.prefs.filter === "hideArchived" &&
        this.prefs.hideScratch !== false &&
        filterSessions(this.sessions, this.boardSettings({ hidden: [] }), this.query).length > 0;
      const reset = () => {
        this.prefs.hidden = [];
        this.prefs.status = "all";
        this.prefs.statuses = [];
        this.prefs.activityOnly = false;
        this.prefs.onlyPinned = false;
        this.prefs.onlyGroups = false;
        this.prefs.onlyRegular = false;
        if (
          this.prefs.filter === "onlyArchived" ||
          (this.prefs.filter === "hideArchived" &&
            this.sessions.every((session) => session.archived))
        ) {
          this.prefs.filter = "showArchived";
        }
        if (
          this.prefs.hideScratch !== false &&
          !filterSessions(this.sessions, this.boardSettings(), this.query).length
        ) {
          this.prefs.hideScratch = false;
        }
        this.applyAndSave();
      };
      this.renderZero(
        hiddenOnly ? this.t.emptyHidden : this.t.filterEmpty,
        hiddenOnly ? this.t.showAllProjects : this.t.filterReset,
        reset,
      );
      return;
    }
    this.lastColumns = columns;
    this.columnLabels = new Map(columns.map((column) => [column.key, this.columnTitle(column)]));
    if (this.prefs.view === "list") {
      this.renderList(columns[0]);
    } else {
      this.boardNode.style.setProperty("--pb-col-w", `${this.prefs.columnWidth}px`);
      this.boardNode.style.setProperty("--pb-row-h", `${this.prefs.rowHeight}px`);
      for (const [index, column] of columns.entries()) {
        this.boardNode.append(this.renderColumn(column, index, column.total));
      }
    }
    if (scroll) {
      this.restoreBoardScroll(scroll);
    }
    for (const rows of this.rowWindows) {
      rows.update();
    }
  }

  renderList(column) {
    const shell = el("div", "pb-list-shell");
    const card = el("div", "pb-list-card");
    const list = el("div", "pb-list");
    const windowed = this.rowWindow(card);
    for (const section of column.sections || []) {
      if (this.showSection(section)) {
        const wrapper = el("div", "pb-list-sec");
        this.renderSection(wrapper, column.key, section, section.rows, windowed, true);
        list.append(wrapper);
      }
    }
    card.append(list);
    shell.append(card);
    this.boardNode.append(shell);
  }

  rowWindow(scroller) {
    const windowed = createRowWindow(
      scroller,
      (entry) => entry.more
        ? this.renderMoreChildren(entry.session)
        : this.renderSessionBlock(entry.session, entry.depth, entry.sectionId, false),
      (node) => {
        if (this.groupMenuAnchor && node.contains(this.groupMenuAnchor)) {
          this.closeGroupMenu();
        }
        this.hideTip();
        this.stopRowCrawls();
      },
      () => this.pinnedRowDrag?.sourceRow,
    );
    this.rowWindows.add(windowed);
    return windowed;
  }

  disposeRowWindows() {
    for (const windowed of this.rowWindows) {
      windowed.dispose();
    }
    this.rowWindows.clear();
  }

  showSection(section) {
    return Boolean(this.query.trim()) || section.id !== "older" || this.prefs.showOlder !== false ||
      this.prefs.filter === "onlyArchived";
  }

  renderSection(container, columnKey, section, rows, windowed, list, onChange) {
    const collapsed = this.isSectionCollapsed(columnKey, section.id);
    const head = el("div", list ? "pb-sec pb-list-sec-head" : "pb-sec");
    head.classList.toggle("pb-sec-collapsed", collapsed);
    head.setAttribute("role", "button");
    head.setAttribute("tabindex", "0");
    head.setAttribute("aria-expanded", String(!collapsed));
    head.append(el("span", "pb-sec-dot"));
    head.append(el("span", "pb-sec-label", this.sectionText(section.id, rows[0])));
    head.append(this.sectionChevron(collapsed));
    head.append(el("span", "pb-sec-rule"));
    head.append(el("span", "pb-sec-count", String(section.rows.length)));

    const holder = el("div", "pb-sec-rows");
    holder.hidden = collapsed;
    const counts = { shown: 0 };
    const populate = () => {
      windowed.clear(holder);
      holder.replaceChildren();
      counts.shown = 0;
      if (holder.hidden) {
        return;
      }
      const entries = this.sectionEntries(rows, section.id);
      counts.shown = entries.reduce(
        (count, entry) => count + Number(!entry.more && !entry.session.pinCopy), 0,
      );
      // The recursive markup for small sections is bounded even when children are folded.
      const pending = rows.slice();
      let size = 0;
      while (pending.length && size <= WINDOW_THRESHOLD) {
        const row = pending.pop();
        size += 1;
        for (const child of row.children || []) {
          pending.push(child);
        }
      }
      if (size > WINDOW_THRESHOLD) {
        windowed.set(holder, entries);
      } else {
        for (const row of rows) {
          holder.append(this.renderSessionBlock(row, 0, section.id));
        }
      }
    };
    populate();
    const onToggle = () => {
      const scroller = holder.closest(".pb-col-body, .pb-list-card");
      let anchor = null;
      if (scroller && scroller.clientHeight > 0) {
        const scrollerTop = scroller.getBoundingClientRect().top;
        const headRect = head.getBoundingClientRect();
        if (headRect.bottom <= scrollerTop + 1) {
          anchor = {
            scroller,
            scrollTop: scroller.scrollTop,
            height: holder.hidden ? 0 : holder.getBoundingClientRect().height,
          };
        }
      }
      this.toggleSection(columnKey, section.id, head, holder);
      populate();
      onChange?.();
      windowed.update();
      if (anchor) {
        const nextHeight = holder.hidden ? 0 : holder.getBoundingClientRect().height;
        anchor.scroller.scrollTop = Math.max(
          0,
          anchor.scrollTop + nextHeight - anchor.height,
        );
        windowed.update();
      }
    };
    head.addEventListener("click", onToggle);
    head.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onToggle();
      }
    });
    container.append(head, holder);
    return counts;
  }

  sectionEntries(rows, sectionId) {
    const coarse = window.matchMedia?.("(pointer: coarse)").matches;
    const height = coarse ? Math.max(this.prefs.rowHeight, 40) : this.prefs.rowHeight;
    const entries = [];
    let top = 0;
    const add = (session, depth, more = false) => {
      const end = top + (more ? 27 : height);
      entries.push({ session, depth, sectionId: depth ? "" : sectionId, more, top, end });
      top = end;
    };
    const visit = (session, depth) => {
      add(session, depth);
      if (!this.childrenExpanded(session)) {
        return;
      }
      const children = session.children;
      const limit = this.hasTreeFilter() || this.expandedChildLists.has(session.id)
        ? children.length
        : Math.min(5, children.length);
      for (let index = 0; index < limit; index += 1) {
        visit(children[index], depth + 1);
      }
      if (children.length > limit) {
        add(session, depth + 1, true);
      }
    };
    for (const row of rows) {
      visit(row, 0);
    }
    return entries;
  }

  renderZero(text, actionLabel, action) {
    const zero = el("div", "pb-zero");
    zero.append(el("div", "pb-zero-text", text));
    if (actionLabel && action) {
      const button = el("button", "pb-zero-btn", actionLabel);
      button.addEventListener("click", action);
      zero.append(button);
    }
    this.boardNode.append(zero);
  }

  sectionCollapseKey(columnKey, sectionId) {
    return `${columnKey || "*"}\u001f${sectionId}`;
  }

  isSectionCollapsed(columnKey, sectionId) {
    if (this.query.trim()) {
      return this.searchCollapsedSections.has(this.sectionCollapseKey(columnKey, sectionId));
    }
    return this.collapsedSections.has(this.sectionCollapseKey(columnKey, sectionId));
  }

  toggleSection(columnKey, sectionId, header, rowsContainer) {
    const key = this.sectionCollapseKey(columnKey, sectionId);
    if (this.query.trim()) {
      if (this.searchCollapsedSections.has(key)) {
        this.searchCollapsedSections.delete(key);
      } else {
        this.searchCollapsedSections.add(key);
      }
      const collapsed = this.searchCollapsedSections.has(key);
      header.classList.toggle("pb-sec-collapsed", collapsed);
      header.setAttribute("aria-expanded", String(!collapsed));
      header.querySelector(".pb-sec-toggle")?.replaceChildren(
        chevronIcon(collapsed ? "right" : "down"),
      );
      rowsContainer.hidden = collapsed;
      return;
    }
    const collapsed = !this.collapsedSections.has(key);
    if (collapsed) {
      this.collapsedSections.add(key);
    } else {
      this.collapsedSections.delete(key);
    }
    this.prefs.collapsedSections = [...this.collapsedSections];
    this.savePrefs();
    header.classList.toggle("pb-sec-collapsed", collapsed);
    header.setAttribute("aria-expanded", String(!collapsed));
    const chevron = header.querySelector(".pb-sec-toggle");
    if (chevron) {
      chevron.replaceChildren(chevronIcon(collapsed ? "right" : "down"));
    }
    rowsContainer.hidden = collapsed;
  }

  sectionChevron(collapsed) {
    const chevron = el("span", "pb-sec-toggle");
    chevron.setAttribute("aria-hidden", "true");
    chevron.append(chevronIcon(collapsed ? "right" : "down"));
    return chevron;
  }

  renderColumn(column, index, total) {
    const tone = columnTone(column);
    const section = el("section", "pb-col");
    section.dataset.key = column.key;
    section.dataset.tone = tone;
    if (tone !== "idle") {
      section.classList.add("pb-active");
    }
    section.style.setProperty("--pb-accent", `var(--pb-${tone === "idle" ? "idle" : tone})`);

    if (tone !== "idle") {
      const ribbon = el("div", "pb-ribbon");
      ribbon.style.background = "linear-gradient(90deg, var(--pb-accent), transparent 70%)";
      section.append(ribbon);
    }
    const head = el("div", "pb-col-head");
    const grip = iconButton("pb-grip", gripIcon(), this.t.colReorder);
    grip.dataset.key = column.key;
    grip.addEventListener("pointerdown", (event) => this.dragStart(event, column, section));
    head.append(grip);

    const titles = el("div", "pb-col-titles");
    const nameRow = el("div", "pb-col-name");
    const name = this.columnTitle(column);
    nameRow.append(el("span", "pb-col-name-text", name));
    if (column.pinned) {
      const pin = el("span", "pb-pin");
      pin.append(officialIcon("pin-fill", 13));
      nameRow.append(pin);
    }
    titles.append(nameRow);
    if (column.key === DEFAULT_WORKSPACE_KEY) {
      titles.append(el("div", "pb-col-path", this.defaultWorkspacePath()));
    } else if (column.key !== "*" && column.key !== "") {
      titles.append(el("div", "pb-col-path", shortPath(column.path || column.key)));
    }
    head.append(titles);

    const side = el("div", "pb-col-side");
    const count = el("span", "pb-count");
    count.append(document.createTextNode(`0/${total}`));
    if (tone === "waiting") {
      count.append(el("span", "pb-count-alert"));
    }
    side.append(count);

    const tools = el("div", "pb-col-tools");
    const miniButton = (iconNode, label) => {
      const button = iconButton("pb-mini", iconNode, label);
      button.removeAttribute("title");
      button.dataset.tip = label;
      return button;
    };
    const workspaces = this.workspaces();
    const registryAvailable = workspaces.length > 0;
    const registered =
      Boolean(column.key) && column.key !== "*" && isRegisteredWorkspace(column.key, workspaces);
    const projectless = column.key === "";
    if (!registryAvailable || registered || projectless) {
      const label = projectless ? this.t.newSession : this.t.colNew;
      const newButton = miniButton(officialIcon("new-chat-outline", 14), label);
      newButton.addEventListener("click", async () => {
        if (projectless) {
          if (!startProjectlessSession()) {
            this.showToast(this.t.newSessionUnavailable);
          }
          return;
        }
        if (
          !column.key ||
          column.key === "*" ||
          !(await startSessionInWorkspace(column.key, undefined, column.name, this.workspaces()))
        ) {
          this.showToast(this.t.newSessionUnavailable);
        }
      });
      tools.append(newButton);
    }
    const pinButton = miniButton(
      officialIcon(column.pinned ? "pin-fill" : "pin-outline", 14),
      column.pinned ? this.t.colUnpin : this.t.colPin,
    );
    if (column.pinned) {
      pinButton.classList.add("pb-pin-active");
    }
    pinButton.addEventListener("click", () => this.toggleProjectPin(column.key));
    const hideButton = miniButton(eyeOffIcon(), this.t.colHide);
    hideButton.addEventListener("click", () => this.hideProject(column.key));
    tools.append(pinButton, hideButton);
    side.append(tools);
    head.append(side);
    let tipTimer = 0;
    tools.addEventListener("pointerenter", () => {
      window.clearTimeout(tipTimer);
      this.hideTip();
    });
    head.addEventListener("pointerenter", (event) => {
      if (event.target?.closest?.(".pb-col-tools")) {
        return;
      }
      window.clearTimeout(tipTimer);
      tipTimer = window.setTimeout(() => this.showColumnTip(section), 450);
    });
    head.addEventListener("pointerleave", () => {
      window.clearTimeout(tipTimer);
      this.hideTip();
    });
    head.addEventListener("pointerdown", () => {
      window.clearTimeout(tipTimer);
      this.hideTip();
    });
    section.append(head);

    const body = el("div", "pb-col-body");
    const windowed = this.rowWindow(body);
    const groups = [];
    let limited = false;
    let eligible = 0;
    const updateCount = () => {
      const shown = groups.reduce((sum, group) => sum + group.shown, 0);
      const older = Math.max(0, total - eligible);
      section.dataset.pbOlder = String(older);
      count.firstChild.textContent = `${shown}/${total}`;
      if (more) {
        more.textContent = `${this.t.tipOlder} ${older} ${this.t.tipOlderSuffix}`;
      }
    };
    let more;
    for (const group of column.sections) {
      if (!this.showSection(group)) {
        continue;
      }
      const limit = this.expandedColumns.has(column.key) ? 0 : this.prefs.colLimit;
      const rows = limit
        ? group.rows.slice(0, Math.max(0, limit - countRowsBefore(column, group.id, limit)))
        : group.rows;
      limited ||= rows.length < group.rows.length;
      if (rows.length) {
        eligible += rows.length;
        groups.push(this.renderSection(body, column.key, group, rows, windowed, false, updateCount));
      }
    }
    if (!column.sections.length) {
      body.append(el("div", "pb-empty-col", this.t.emptyColumn));
    }
    section.append(body);
    if (limited) {
      more = el("button", "pb-more");
      more.addEventListener("click", () => {
        this.expandedColumns.add(column.key);
        this.renderBoardPreservingScroll();
      });
      body.append(more);
    }
    updateCount();
    return section;
  }

  sectionText(sectionId, session) {
    if (sectionId === "week") {
      return this.t.week;
    }
    if (sectionId === "older") {
      return this.t.older;
    }
    return sectionLabel(this.locale, sectionId, session, Date.now());
  }

  assetUrl(assetPath) {
    if (!assetPath || !this.api?.assets?.url) {
      return Promise.resolve("");
    }
    if (!this.assetUrls.has(assetPath)) {
      const pending = Promise.resolve()
        .then(() => this.api.assets.url(assetPath))
        .then((url) => (typeof url === "string" ? url : ""))
        .catch(() => "");
      this.assetUrls.set(assetPath, pending);
    }
    return this.assetUrls.get(assetPath);
  }

  roleAvatarInfo(role) {
    const avatar = role?.avatar;
    if (typeof avatar !== "string" || !avatar.startsWith("builtin:")) {
      return { src: "", path: "" };
    }
    const id = safeAssetId(avatar.slice("builtin:".length));
    if (!id) {
      return { src: "", path: "" };
    }
    const bundled = this.meta?.roleAvatars?.[id];
    return {
      src: typeof bundled === "string" && bundled.startsWith("data:image/") ? bundled : "",
      path: `docs/role-avatars/${encodeURIComponent(id)}.webp`,
    };
  }

  harnessIconInfo(harnessId) {
    const id = safeAssetId(harnessId);
    if (!id) {
      return { src: "", path: "" };
    }
    const icon = this.meta?.harnessIcons?.[id]?.icon;
    const extension = HARNESS_ASSET_EXT[id] || "svg";
    return {
      src: typeof icon === "string" && icon.startsWith("data:image/") ? icon : "",
      path: `docs/harness/${encodeURIComponent(id)}.${extension}`,
    };
  }

  createIconImage(src, assetPath, className, alt, title, fallback) {
    if (!src && !assetPath) {
      return null;
    }
    const img = el("img", className);
    img.alt = alt;
    img.title = title;
    let failed = false;
    const fail = () => {
      if (failed) {
        return;
      }
      failed = true;
      const next = fallback?.();
      if (next) {
        if (img.parentNode) {
          img.replaceWith(next);
        }
      } else if (img.parentNode) {
        img.remove();
      }
    };
    img.addEventListener("error", fail);
    if (src) {
      img.src = src;
    } else {
      this.assetUrl(assetPath).then((url) => {
        if (failed) {
          return;
        }
        if (url) {
          img.src = url;
        } else if (img.parentNode) {
          fail();
        } else {
          failed = true;
        }
      });
    }
    return img;
  }

  childrenDefaultCollapsed(session) {
    return Boolean(
      session.children?.length &&
      session.children.every(
        (child) => child.subagent === true && !["running", "waiting"].includes(stateFor(child)),
      ),
    );
  }

  hasTreeFilter() {
    return Boolean(
      this.query.trim() || this.prefs.activityOnly || this.prefs.statuses?.length ||
      (this.prefs.status && this.prefs.status !== "all"),
    );
  }

  childrenExpanded(session) {
    if (this.hasTreeFilter() && session.children?.length) {
      return !this.searchCollapsedChildren.has(session.id);
    }
    return Boolean(
      session.children?.length &&
      !this.collapsedChildren.has(session.id) &&
      (!this.childrenDefaultCollapsed(session) || this.expandedSubagentParents.has(session.id)),
    );
  }

  renderMoreChildren(session) {
    const more = el("button", "pb-sub-more", this.t.showMoreSubSessions(session.children.length - 5));
    more.type = "button";
    more.hidden = this.hasTreeFilter() || this.expandedChildLists.has(session.id) ||
      session.children.length <= 5;
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      this.expandedChildLists.add(session.id);
      this.renderBoardPreservingScroll(this.lastColumns);
    });
    return more;
  }

  renderSessionBlock(session, depth = 0, sectionId = "", includeChildren = true) {
    const block = el("div", "pb-thread");
    const row = this.renderRow(session, depth, sectionId);
    if (depth > 0) {
      row.classList.add("pb-row-child");
      block.dataset.child = "";
    }
    if (session.pinCopy) {
      row.dataset.pinCopy = "true";
      row.dataset.sourceId = session.sourceId || "";
    }
    block.append(row);
    if (!session.children?.length) {
      return block;
    }
    const expanded = this.childrenExpanded(session);
    row.querySelector(".pb-sub-toggle").addEventListener("click", (event) => {
      event.stopPropagation();
      if (this.hasTreeFilter()) {
        if (expanded) {
          this.searchCollapsedChildren.add(session.id);
        } else {
          this.searchCollapsedChildren.delete(session.id);
        }
        this.renderBoardPreservingScroll(this.lastColumns);
        return;
      }
      if (expanded) {
        this.expandedSubagentParents.delete(session.id);
        this.collapsedChildren.add(session.id);
      } else {
        this.expandedSubagentParents.add(session.id);
        this.collapsedChildren.delete(session.id);
      }
      this.renderBoardPreservingScroll(this.lastColumns);
    });
    if (includeChildren) {
      const children = el("div", "pb-thread-children");
      children.hidden = !expanded;
      const showAll = this.hasTreeFilter() || this.expandedChildLists.has(session.id);
      for (const [index, child] of session.children.entries()) {
        const childBlock = this.renderSessionBlock(child, depth + 1);
        childBlock.hidden = index >= 5 && !showAll;
        children.append(childBlock);
      }
      children.append(this.renderMoreChildren(session));
      block.append(children);
    }
    return block;
  }

  renderRow(session, depth = 0, sectionId = "") {
    const row = el("div", "pb-row");
    row.dataset.sessionKey = this.pinKey(session);
    const state = stateFor(session);
    if (session.archived) {
      row.classList.add("pb-archived");
    }
    if (state === "waiting") {
      row.classList.add("pb-attn");
    }
    row.style.setProperty("--pb-kind", `var(--pb-${state === "idle" ? "idle" : state})`);
    const dot = el("span", `pb-dot pb-dot-${state}`);
    row.append(dot);
    if (session.isGroup) {
      const stack = el("span", "pb-group-stack");
      const preset = /^builtin:((?:otter|studio)-(?:core-dev|design-studio|architecture|release-ops|research|brainstorm|oncall-patrol|qa-debug|team-lounge))$/u.exec(
        session.groupAvatar || "",
      );
      const mode = preset ? "preset" : session.groupAvatar === "stack" ? "stack" : "mosaic";
      stack.dataset.groupAvatarMode = mode;
      const stackMembers = (session.children || []).filter((member) => member.groupMember);
      if (preset) {
        const groupFallback = () => {
          const groupIcon = officialIcon("group-outline", 15);
          if (groupIcon) {
            groupIcon.classList.add("pb-group-icon");
            return groupIcon;
          }
          return el("span", "pb-group-avatar pb-group-avatar-fallback", "群");
        };
        const image = this.createIconImage(
          "",
          `assets/group-avatars/${preset[1]}.webp`,
          "pb-group-preset",
          "",
          "",
          groupFallback,
        );
        stack.append(image || groupFallback());
      }
      const shown = stackMembers.slice(0, mode === "stack" ? 3 : 4);
      for (const [index, member] of (preset ? [] : shown).entries()) {
        const info = member.roleSnapshot
          ? this.roleAvatarInfo(member.roleSnapshot)
          : this.harnessIconInfo(member.harnessId);
        const label = member.roleSnapshot?.name || member.title || "";
        const fallback = () => {
          const badge = el(
            "span",
            "pb-group-avatar pb-group-avatar-fallback",
            (label || "?").slice(0, 1),
          );
          badge.title = label;
          return badge;
        };
        const image = this.createIconImage(
          info.src,
          info.path,
          "pb-group-avatar",
          label,
          label,
          fallback,
        );
        const avatar = image || fallback();
        if (mode === "mosaic") {
          if (
            index === 0 ||
            (shown.length === 3 && index === 1) ||
            (shown.length === 4 && index === 2)
          ) {
            stack.append(el("span", "pb-group-mosaic-row"));
          }
          stack.lastElementChild.append(avatar);
        } else {
          stack.append(avatar);
        }
      }
      if (stack.childElementCount) {
        row.append(stack);
      } else {
        const groupIcon = officialIcon("group-outline", 15);
        if (groupIcon) {
          groupIcon.classList.add("pb-group-icon");
          row.append(groupIcon);
        }
      }
    }
    const harnessLabel = harnessName(session.harnessId);
    const role = session.roleSnapshot;
    const roleLabel = role?.name || (session.agentRole ? session.agentNickname : "") || "";
    const fallback = () => {
      const badge = el(
        "span",
        "pb-row-harness pb-row-harness-text",
        (roleLabel || harnessLabel).slice(0, 1),
      );
      badge.title = harnessLabel;
      return badge;
    };
    const harnessImage = () => {
      const info = this.harnessIconInfo(session.harnessId);
      return this.createIconImage(
        info.src,
        info.path,
        "pb-row-harness",
        harnessLabel,
        harnessLabel,
        fallback,
      );
    };
    const roleInfo = this.roleAvatarInfo(role);
    if (roleInfo.src || roleInfo.path) {
      const img = this.createIconImage(
        roleInfo.src,
        roleInfo.path,
        "pb-row-harness pb-row-role",
        roleLabel || harnessLabel,
        roleLabel ? `${roleLabel} · ${harnessLabel}` : harnessLabel,
        () => harnessImage() || fallback(),
      );
      row.append(img);
    } else if (roleLabel) {
      const badge = el("span", "pb-row-harness pb-row-role-text", roleLabel.slice(0, 1));
      badge.title = [roleLabel, session.agentRole, harnessLabel].filter(Boolean).join(" · ");
      row.append(badge);
    } else {
      const harnessNode = harnessImage();
      if (harnessNode) {
        row.append(harnessNode);
      } else if (session.harnessId && !session.demo) {
        row.append(fallback());
      }
    }

    const title = el("button", "pb-row-title");
    title.type = "button";
    if (this.desktopReadOnly && !session.isGroup) {
      title.setAttribute("aria-disabled", "true");
      title.classList.add("pb-disabled");
    }
    const pinned = this.isSessionPinned(session);
    if (pinned) {
      const pinMark = el("span", "pb-row-pin");
      pinMark.append(officialIcon("pin-fill", 12));
      title.append(pinMark);
    }
    const titleText = el("span", "pb-row-title-text");
    const label = session.title || session.nativeId || session.id;
    const query = this.query.trim();
    if (query) {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matches = label.matchAll(new RegExp(escaped, "giu"));
      let offset = 0;
      for (const match of matches) {
        titleText.append(document.createTextNode(label.slice(offset, match.index)));
        titleText.append(el("mark", "pb-search-highlight", match[0]));
        offset = match.index + match[0].length;
      }
      titleText.append(document.createTextNode(label.slice(offset)));
    } else {
      titleText.textContent = label;
    }
    if (roleLabel && session.title !== roleLabel) {
      const roleChip = el("span", "pb-row-role-name", roleLabel);
      roleChip.title = roleLabel;
      title.append(roleChip);
    }
    title.append(titleText);
    if (this.prefs.view === "list" && session.cwd) {
      const rowProject = effectiveProjectKey(session, this.workspaces(), this.workspaceMemberships);
      title.append(
        el(
          "span",
          "pb-row-proj",
          this.columnLabels?.get(rowProject) || this.projectLabel(rowProject),
        ),
      );
    }
    const relative = this.rowTime(session);
    title.removeAttribute("title");
    row.removeAttribute("title");
    const threadId = this.sessionThreadId(session);
    title.addEventListener("click", () => {
      if (session.isGroup) {
        void this.openGroupSession(session);
        return;
      }
      void this.openBoardSession(session);
    });
    const crawl = { raf: 0, left: 0 };
    const resetCrawl = () => {
      if (crawl.raf) {
        window.cancelAnimationFrame(crawl.raf);
        crawl.raf = 0;
      }
      crawl.left = 0;
      titleText.scrollLeft = 0;
      delete titleText.dataset.scrolled;
      delete titleText.dataset.clipped;
    };
    const stopCrawl = () => {
      resetCrawl();
      this.rowCrawlStops.delete(stopCrawl);
    };
    const startCrawl = (event) => {
      if (event?.pointerType === "touch") {
        return;
      }
      stopCrawl();
      const range = titleText.scrollWidth - titleText.clientWidth;
      if (range <= 8) {
        return;
      }
      this.rowCrawlStops.add(stopCrawl);
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        titleText.scrollLeft = range;
        titleText.dataset.scrolled = "";
        delete titleText.dataset.clipped;
        return;
      }
      let previous;
      const step = (frame) => {
        previous = previous === undefined ? frame : previous;
        const delta = (frame - previous) * 0.03;
        previous = frame;
        crawl.left = Math.min(range, crawl.left + delta);
        titleText.scrollLeft = crawl.left;
        if (crawl.left > 0) {
          titleText.dataset.scrolled = "";
        }
        if (crawl.left < range) {
          titleText.dataset.clipped = "";
          crawl.raf = window.requestAnimationFrame(step);
        } else {
          delete titleText.dataset.clipped;
          crawl.raf = 0;
        }
      };
      crawl.raf = window.requestAnimationFrame(step);
    };
    row.addEventListener("pointerenter", startCrawl);
    row.addEventListener("pointerleave", stopCrawl);
    row.addEventListener("pointerenter", () => {
      window.clearTimeout(this.rowTipTimer);
      this.rowTipTimer = window.setTimeout(() => {
        if (row.isConnected) {
          this.showRowTip(session, row);
        }
      }, 320);
    });
    row.addEventListener("pointerleave", () => {
      window.clearTimeout(this.rowTipTimer);
      this.hideTip();
    });
    const lead = el("div", "pb-row-lead");
    lead.append(title);
    row.append(lead);

    const panelChildrenExpanded = this.childrenExpanded(session);
    const childUnreadCount = (session.children || []).filter((child) => child.unread).length;
    const summaryCompleted = Number(session.childSummary?.completed) || 0;
    const aggregateCompleted = panelChildrenExpanded
      ? 0
      : Math.max(summaryCompleted, childUnreadCount);
    if (session.archived) {
      row.append(el("span", "pb-chip pb-chip-archived", this.t.archived));
    } else if (state === "unread") {
      if (summaryCompleted === 0 && childUnreadCount === 0) {
        row.append(el("span", "pb-chip pb-chip-unread", this.t.unread));
      }
    } else if (state === "waiting") {
      const label =
        session.waitKind === "approval"
          ? this.t.chipApproval
          : session.waitKind === "question"
            ? this.t.chipQuestion
            : session.waitKind === "plan"
              ? this.t.chipPlan
              : this.t.attention;
      row.append(el("span", "pb-chip pb-chip-waiting", label));
    } else if (state === "running") {
      row.append(el("span", "pb-chip pb-chip-running", this.t.running));
    }

    if (session.children?.length) {
      const expanded = panelChildrenExpanded;
      const count = session.children.length;
      const sub = el("button", "pb-sub-toggle");
      sub.type = "button";
      sub.append(chevronIcon(expanded ? "down" : "right"));
      sub.append(
        el(
          "span",
          "pb-sub-label",
          session.isGroup ? this.t.groupMembers(count) : this.t.subSessions(count),
        ),
      );
      sub.title = session.isGroup
        ? expanded
          ? this.t.collapseGroupMembers(count)
          : this.t.expandGroupMembers(count)
        : expanded
          ? this.t.collapseSubSessions(count)
          : this.t.expandSubSessions(count);
      lead.append(sub);
      if (aggregateCompleted > 0) {
        lead.append(
          el("span", "pb-sub-completed", this.t.subCompleted(aggregateCompleted)),
        );
      }
    }

    const tail = el("div", "pb-row-tail");
    const time = el("span", "pb-row-time", relative);
    time.title = session.cwd || "";
    tail.append(time);

    const actions = el("div", "pb-row-actions");
    const archiveLabel = session.archived ? this.t.rowUnarchive : this.t.rowArchive;
    const archive = iconButton(
      "pb-row-act",
      officialIcon(session.archived ? "unarchive-outline" : "archive-outline", 15),
      archiveLabel,
    );
    archive.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (!threadId) {
        this.showToast(this.menuUnavailableText(session));
        return;
      }
      const rect = archive.getBoundingClientRect();
      const workspace = this.sidebarWorkspaceContext(session);
      let archivedFallback = null;
      let result;
      try {
        if (session.archived) {
          archivedFallback = await this.ensureArchivedSidebarRow(threadId);
        }
        result = await runNativeThreadAction(
          threadId,
          session.archived ? "unarchive" : "archive",
          { x: rect.right, y: rect.bottom + 4 },
          undefined,
          undefined,
          session.parentThreadId,
          workspace.key,
          workspace.title,
        );
      } catch {
        this.showToast(this.menuUnavailableText(session));
        return;
      } finally {
        if (archivedFallback?.revert) {
          await this.chooseSidebarArchiveFilter(archivedFallback.revert);
        }
      }
      if (!result.opened) {
        this.showToast(this.menuUnavailableText(session));
        return;
      }
      if (result.clicked) {
        window.setTimeout(() => this.load(), 900);
      }
    });
    const pin = iconButton(
      "pb-row-act",
      officialIcon(pinned ? "pin-fill" : "pin-outline", 14),
      pinned ? this.t.rowUnpin : this.t.rowPin,
    );
    if (pinned) {
      pin.classList.add("pb-pin-active");
    }
    pin.addEventListener("click", (event) => {
      event.stopPropagation();
      const rect = pin.getBoundingClientRect();
      void this.toggleSessionPin(session, { x: rect.right, y: rect.bottom + 4 });
    });
    const menuButton = iconButton("pb-row-act pb-row-menu", moreIcon(), this.t.rowMenu);
    menuButton.addEventListener("click", async (event) => {
      event.stopPropagation();
      const rect = menuButton.getBoundingClientRect();
      const point = { x: rect.right - 12, y: rect.bottom + 4 };
      if (session.isGroup) {
        this.openGroupRowMenu(session, menuButton);
        return;
      }
      const workspace = this.sidebarWorkspaceContext(session);
      if (
        threadId &&
        (await openThreadMenu(
          threadId,
          point,
          undefined,
          session.parentThreadId,
          workspace.key,
          workspace.title,
          () => this.rowMenuAnchorFor(session),
        ))
      ) {
        return;
      }
      this.showToast(this.menuUnavailableText(session));
    });
    if (session.isGroup) {
      actions.replaceChildren(menuButton);
    } else {
      actions.append(archive, pin, menuButton);
    }
    tail.append(actions);
    row.append(tail);
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const point = { x: event.clientX, y: event.clientY };
      if (session.isGroup) {
        this.openGroupRowMenu(session, row);
        return;
      }
      if (!threadId) {
        return;
      }
      const workspace = this.sidebarWorkspaceContext(session);
      void openThreadMenu(
        threadId,
        point,
        undefined,
        session.parentThreadId,
        workspace.key,
        workspace.title,
      ).then((opened) => {
        if (!opened) {
          this.showToast(this.menuUnavailableText(session));
        }
      });
    });
    if (sectionId === "pinned" && depth === 0) {
      this.attachPinnedRowDrag(row, session);
    }
    row.addEventListener("click", (event) => {
      if (this.desktopReadOnly && !session.isGroup) {
        return;
      }
      if (
        event.target?.closest?.(
          "button, a, input, textarea, select, [contenteditable=true]",
        )
      ) {
        return;
      }
      if (session.isGroup) {
        void this.openGroupSession(session);
      } else {
        void this.openBoardSession(session);
      }
    });
    return row;
  }

  sessionThreadId(session) {
    return session.hostThreadId || session.threadId || session.nativeId || "";
  }

  inGroupTree(session) {
    if (session.groupMember || session.groupRoomId) {
      return true;
    }
    let parentId = session.parentThreadId;
    for (let depth = 0; parentId && depth < 20; depth += 1) {
      const parent = this.sessions.find(
        (item) => this.sessionThreadId(item) === parentId || item.id === parentId,
      );
      if (!parent) {
        return parentId.startsWith("group:");
      }
      if (parent.isGroup || parent.groupMember || parent.groupRoomId) {
        return true;
      }
      parentId = parent.parentThreadId;
    }
    return false;
  }

  rowMenuAnchorFor(session) {
    const key = this.pinKey(session);
    if (!key || !this.boardNode) {
      return null;
    }
    const row = this.boardNode.querySelector(
      `.pb-row[data-session-key="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(key) : key}"]`,
    );
    return row?.querySelector(".pb-row-menu") || row || null;
  }

  sidebarWorkspaceContext(session) {
    const key = effectiveProjectKey(session, this.workspaces(), this.workspaceMemberships);
    return {
      key,
      title: this.columnLabels?.get(key) || this.projectLabel(key) || "",
    };
  }

  menuUnavailableText(session) {
    return this.inGroupTree(session)
      ? this.t.groupMemberMenuUnavailable
      : this.t.nativeMenuUnavailable;
  }

  async chooseSidebarArchiveFilter(pattern) {
    const sidebar = document.querySelector('[data-cx-region="sidebar"]');
    const trigger = sidebar
      ? [...sidebar.querySelectorAll("button")].find((node) =>
          /视图选项|View options/u.test(node.getAttribute("aria-label") || ""),
        )
      : null;
    if (!trigger) {
      return false;
    }
    this.sidebarArchiveFilterPrevious = null;
    trigger.click();
    const deadline = Date.now() + 600;
    let item = null;
    while (!item && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      item = [
        ...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menuitem"]'),
      ].find((node) => pattern.test(node.textContent || ""));
    }
    if (!item) {
      trigger.click();
      return false;
    }
    const menuItems = [
      ...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menuitem"]'),
    ];
    const selected = menuItems.find((node) => {
      const className =
        typeof node.className === "string" ? node.className : node.getAttribute("class") || "";
      return (
        /selected/iu.test(className) ||
        node.getAttribute("aria-checked") === "true" ||
        node.getAttribute("aria-selected") === "true" ||
        node.getAttribute("data-selected") === "true" ||
        node.getAttribute("data-state") === "checked"
      );
    });
    if (selected) {
      const text = selected.textContent || "";
      const patterns = [
        /隐藏已归档|Hide archived/u,
        /全部对话|All conversations/u,
        /仅显示已归档|Only archived/u,
      ];
      const previous = patterns.find((candidate) => candidate.test(text));
      if (previous) {
        this.sidebarArchiveFilterPrevious = previous;
      }
    }
    item.click();
    await new Promise((resolve) => window.setTimeout(resolve, 120));
    return true;
  }

  async ensureArchivedSidebarRow(threadId) {
    const existing = sidebarRowFor(threadId);
    if (existing) {
      return { row: existing, revert: null };
    }
    if (!(await this.chooseSidebarArchiveFilter(/全部对话|All conversations/u))) {
      return null;
    }
    const revert = this.sidebarArchiveFilterPrevious || /隐藏已归档|Hide archived/u;
    const deadline = Date.now() + 900;
    while (Date.now() < deadline) {
      const row = sidebarRowFor(threadId);
      if (row) {
        return { row, revert };
      }
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    }
    return { row: null, revert };
  }

  async ensureGroupSidebarRow(roomId) {
    let row = groupSidebarRowFor(roomId);
    if (row) {
      return row;
    }
    const sidebar = document.querySelector('[data-cx-region="sidebar"]');
    const heading = sidebar?.querySelector('[data-row-key="section:groups"]');
    if (!heading || heading.getAttribute("aria-expanded") !== "false") {
      return null;
    }
    heading.click();
    const deadline = Date.now() + 900;
    while (Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      row = groupSidebarRowFor(roomId);
      if (row) {
        return row;
      }
    }
    return null;
  }

  async openGroupSession(session) {
    const roomId = session.groupRoomId;
    if (!roomId) {
      return false;
    }
    const row = await this.ensureGroupSidebarRow(roomId);
    if (!row) {
      this.showToast(this.t.groupMenuUnavailable);
      return false;
    }
    row.click();
    return true;
  }

  async openBoardSession(session) {
    if (this.desktopReadOnly) {
      this.showToast(this.t.desktopReadOnlyHint);
      return false;
    }
    const threadId = this.sessionThreadId(session);
    if (!threadId) {
      this.showToast(this.t.openUnavailable);
      return false;
    }
    this.freezeViewedSession(session, threadId);
    if (session.archived) {
      const workspace = this.sidebarWorkspaceContext(session);
      const result = await runNativeThreadAction(
        threadId,
        "unarchive",
        { x: 0, y: 0 },
        undefined,
        800,
        session.parentThreadId,
        workspace.key,
        workspace.title,
      );
      if (!result.clicked) {
        this.showToast(this.t.archivedOpenHint);
        return false;
      }
      this.showToast(this.t.unarchiveOpen);
      await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
    this.markSeenOnOpen(threadId);
    // The web entry has api.navigate.openThread and passes it through; the
    // standalone page has no navigate API, so it hands the id to the backend
    // and the web entry polls and performs the jump.
    const openThread = this.api.openThread;
    if (typeof openThread === "function") {
      Promise.resolve(openThread(threadId)).catch(() => this.showToast(this.t.openUnavailable));
      return true;
    }
    const clientId =
      typeof this.api.clientId === "string" && this.api.clientId
        ? this.api.clientId
        : typeof globalThis.__projectBoardClientId === "string"
          ? globalThis.__projectBoardClientId
          : "";
    if (!clientId) {
      this.showToast(this.t.openUnavailable);
      return false;
    }
    this.api.backend
      .invoke("board.requestOpen", {
        threadId,
        clientId,
        requestId: createRequestId(),
      })
      .catch(() => this.showToast(this.t.openUnavailable));
    return true;
  }

  rowTime(session) {
    if (this.prefs.timeFormat === "relative") {
      return relativeTime(session.updatedAtMs, this.locale);
    }
    return clockTime(session.updatedAtMs, this.locale);
  }

  onHeaderButton(kind, button) {
    if (kind === "search") {
      this.searchOpen = true;
      this.updateSearchUi();
      this.searchInput.focus();
      this.searchInput.select();
      return;
    }
    if (this.popover?.kind === kind) {
      this.closePopover();
      return;
    }
    this.popover = { kind, anchor: button, element: null };
    this.renderPopover();
    this.updateHeaderButtons();
  }

  renderPopover() {
    if (!this.popover) {
      return;
    }
    if (this.popover.element) {
      this.popover.element.remove();
    }
    const pop = el("div", "pb-pop");
    pop.style.position = "absolute";
    pop.style.top = "34px";
    pop.style.right = "0";
    if (this.popover.kind === "settings") {
      pop.classList.add("pb-pop-settings");
    }
    this.popover.element = pop;
    this.popover.anchor.parentElement.append(pop);
    this.renderPopoverContent();
  }

  renderPopoverContent() {
    const pop = this.popover?.element;
    if (!pop) {
      return;
    }
    pop.replaceChildren();
    if (this.popover.kind === "view") {
      this.renderViewPopover(pop);
    } else if (this.popover.kind === "settings") {
      this.renderSettingsPopover(pop);
    } else {
      this.renderProjectsPopover(pop);
    }
  }

  popHead(pop, title) {
    const head = el("div", "pb-pop-head");
    head.append(el("div", "pb-pop-title", title));
    pop.append(head);
  }

  optionGroup(pop, label, options) {
    const group = el("div", "pb-pop-group");
    group.append(el("span", "pb-pop-group-label", label));
    for (const option of options) {
      const button = el("button", "pb-pop-option");
      button.type = "button";
      button.classList.toggle("pb-on", option.active);
      if (option.disabled) {
        button.disabled = true;
      }
      const iconNode = officialIcon(option.icon, 16);
      if (iconNode) {
        button.append(iconNode);
      }
      button.append(el("span", "pb-pop-option-label", option.label));
      if (option.active) {
        button.append(checkIcon());
      }
      button.addEventListener("click", option.run);
      group.append(button);
    }
    pop.append(group);
  }

  renderViewPopover(pop) {
    this.popHead(pop, this.t.viewOptions);
    const set = (change) => {
      Object.assign(this.prefs, change);
      this.savePrefs();
      this.closePopover();
      this.renderAll();
    };
    const toggleStatus = (value) => {
      const next = this.prefs.statuses.includes(value)
        ? this.prefs.statuses.filter((status) => status !== value)
        : [...this.prefs.statuses, value];
      set({
        statuses: next,
        status: next.length === 1 ? next[0] : "all",
      });
    };
    this.optionGroup(pop, this.t.popStatus, [
      {
        icon: "queue-outline",
        label: this.t.statusAll,
        active: this.prefs.statuses.length === 0 && !this.prefs.activityOnly,
        run: () => {
          this.prefs.status = "all";
          this.prefs.statuses = [];
          this.setActivityOnly(false, { save: false, render: false });
          this.savePrefs();
          this.closePopover();
          this.renderAll();
        },
      },
      {
        icon: "clock-outline",
        label: this.t.statusRunning,
        active: this.prefs.statuses.includes("running"),
        run: () => toggleStatus("running"),
      },
      {
        icon: "question-outline",
        label: this.t.statusAttention,
        active: this.prefs.statuses.includes("attention"),
        run: () => toggleStatus("attention"),
      },
      {
        icon: "check-outline",
        label: this.t.statusUnread,
        active: this.prefs.statuses.includes("unread"),
        run: () => toggleStatus("unread"),
      },
    ]);
    this.optionGroup(pop, this.t.popType, [
      {
        icon: "pin-outline",
        label: this.t.onlyPinned,
        active: this.prefs.onlyPinned,
        disabled: this.prefs.activityOnly,
        run: () => set({ onlyPinned: !this.prefs.onlyPinned }),
      },
      {
        icon: "group-outline",
        label: this.t.onlyGroups,
        active: this.prefs.onlyGroups,
        disabled: this.prefs.activityOnly,
        run: () => set({ onlyGroups: !this.prefs.onlyGroups }),
      },
      {
        icon: "flat-list-outline",
        label: this.t.onlyRegular,
        active: this.prefs.onlyRegular,
        disabled: this.prefs.activityOnly,
        run: () => set({ onlyRegular: !this.prefs.onlyRegular }),
      },
    ]);
    this.optionGroup(pop, this.t.group, [
      {
        icon: "folder-close",
        label: this.t.byWorkspace,
        active: this.prefs.view === "workspace",
        run: () => set({ view: "workspace" }),
      },
      {
        icon: "workspace-tree-outline",
        label: this.t.byTree,
        active: this.prefs.view === "tree",
        run: () => set({ view: "tree" }),
      },
      {
        icon: "flat-list-outline",
        label: this.t.list,
        active: this.prefs.view === "list",
        run: () => set({ view: "list" }),
      },
    ]);
    this.optionGroup(pop, this.t.sort, [
      {
        icon: "queue-outline",
        label: this.t.manual,
        active: this.prefs.sort === "manual",
        run: () => set({ sort: "manual" }),
      },
      {
        icon: "clock-outline",
        label: this.t.recent,
        active: this.prefs.sort === "recent",
        run: () => set({ sort: "recent" }),
      },
    ]);
    this.optionGroup(pop, this.t.filter, [
      {
        icon: "archive-off-outline",
        label: this.t.hideArchived,
        active: this.prefs.filter === "hideArchived",
        run: () => set({ filter: "hideArchived" }),
      },
      {
        icon: "queue-outline",
        label: this.t.showArchived,
        active: this.prefs.filter === "showArchived",
        run: () => set({ filter: "showArchived" }),
      },
      {
        icon: "archive-check-outline",
        label: this.t.onlyArchived,
        active: this.prefs.filter === "onlyArchived",
        run: () => set({ filter: "onlyArchived" }),
      },
    ]);
    if (this.prefs.view === "tree") {
      pop.append(el("span", "pb-pop-note", this.t.noteTree));
    }

    if (this.prefs.sort === "recent") {
      pop.append(el("span", "pb-pop-note", this.t.noteRecent));
    }
  }

  renderSettingsPopover(pop) {
    this.popHead(pop, this.t.popSettingsTitle);
    const display = el("div", "pb-pop-group");
    display.append(el("span", "pb-pop-group-label", this.t.popDisplay));
    const field = (label, control) => {
      const row = el("div", "pb-field");
      row.append(el("span", "pb-field-label", label));
      row.append(control);
      return row;
    };
    display.append(
      field(
        this.t.rowHeight,
        this.stepper(
          this.prefs.rowHeight,
          32,
          24,
          48,
          4,
          (value) => {
            this.prefs.rowHeight = value;
            this.shell.style.setProperty("--pb-row-h", `${value}px`);
            this.applyAndSave();
          },
          "px",
        ),
      ),
    );
    display.append(
      field(
        this.t.columnWidth,
        this.stepper(
          this.prefs.columnWidth,
          300,
          220,
          440,
          20,
          (value) => {
            this.prefs.columnWidth = value;
            this.applyAndSave();
          },
          "px",
        ),
      ),
    );
    const seg = el("div", "pb-seg");
    for (const [value, label] of [
      ["clock", this.t.clock],
      ["relative", this.t.relative],
    ]) {
      const button = el("button", "pb-seg-btn", label);
      button.type = "button";
      button.classList.toggle("pb-on", this.prefs.timeFormat === value);
      button.addEventListener("click", () => {
        this.prefs.timeFormat = value;
        this.applyAndSave();
        this.renderPopoverContent();
      });
      seg.append(button);
    }
    display.append(field(this.t.timeFormat, seg));
    display.append(
      field(
        this.t.colLimit,
        this.stepper(
          this.prefs.colLimit,
          0,
          0,
          30,
          5,
          (value) => {
            this.prefs.colLimit = value;
            this.applyAndSave();
            this.renderPopoverContent();
          },
          "",
          this.t.unlimited,
        ),
      ),
    );
    pop.append(display);

    const sessionsGroup = el("div", "pb-pop-group");
    sessionsGroup.append(
      el("span", "pb-pop-group-label", this.t.popSessionsGroup),
    );
    const switchRow = (key, label) => {
      const button = el("button", "pb-switch");
      button.type = "button";
      button.setAttribute("role", "switch");
      button.setAttribute("aria-checked", String(this.prefs[key]));
      button.classList.toggle("pb-on", this.prefs[key]);
      button.addEventListener("click", () => {
        this.prefs[key] = !this.prefs[key];
        this.applyAndSave();
        this.renderPopoverContent();
      });
      return field(label, button);
    };
    sessionsGroup.append(switchRow("showOlder", this.t.showOlder));
    sessionsGroup.append(switchRow("defaultWorkspace", this.t.defaultWorkspace));
    pop.append(sessionsGroup);
  }

  stepper(value, fallback, min, max, step, set, unit, zeroLabel) {
    const row = el("div", "pb-width-row");
    const down = el("button", "pb-width-btn", "−");
    down.type = "button";
    down.title = this.t.popStepDown;
    down.disabled = value <= min;
    const up = el("button", "pb-width-btn", "+");
    up.type = "button";
    up.title = this.t.popStepUp;
    up.disabled = value >= max;
    const display = el("span", "pb-width-value");
    display.textContent = value === 0 && zeroLabel ? zeroLabel : `${value}${unit || ""}`;
    down.addEventListener("click", () => set(clampStep(value - step, min, max, step, fallback)));
    up.addEventListener("click", () => set(clampStep(value + step, min, max, step, fallback)));
    row.append(down, display, up);
    return row;
  }

  projectEntries() {
    const projects = new Map();
    const hiddenAliases = new Map();
    const scratchProjects = new Set();
    const workspaces = this.workspaces();
    for (const session of this.sessions) {
      const projectPath = effectiveProjectKey(session, workspaces, this.workspaceMemberships);
      if (!projectPath) {
        continue;
      }
      if (
        this.prefs.defaultWorkspace !== false &&
        isProjectlessCwd(projectPath, this.projectlessRoot())
      ) {
        projects.set(
          DEFAULT_WORKSPACE_KEY,
          (projects.get(DEFAULT_WORKSPACE_KEY) || 0) + 1,
        );
        continue;
      }
      if (isScratchCwd(projectPath, this.projectlessRoot())) {
        scratchProjects.add(projectPath);
        if (this.prefs.hideScratch !== false) {
          continue;
        }
      }
      projects.set(projectPath, (projects.get(projectPath) || 0) + 1);
      if (!hiddenAliases.has(projectPath)) {
        hiddenAliases.set(projectPath, new Set());
      }
      if (session.cwd) {
        hiddenAliases.get(projectPath).add(session.cwd);
      }
    }
    return { projects, hiddenAliases, scratchProjects };
  }

  renderProjectsPopover(pop) {
    this.popHead(pop, this.t.projectsTitle);
    const { projects, hiddenAliases, scratchProjects } = this.projectEntries();
    if (scratchProjects.size) {
      const scratch = el("button", "pb-pop-option");
      scratch.type = "button";
      scratch.classList.toggle("pb-on", this.prefs.hideScratch === false);
      scratch.append(eyeOffIcon());
      scratch.append(el("span", "pb-pop-option-label", this.t.projectsScratch));
      scratch.append(el("span", "pb-pop-option-count", ` ${scratchProjects.size}`));
      if (this.prefs.hideScratch === false) {
        scratch.append(checkIcon());
      }
      scratch.title = this.t.metaScratchHint;
      scratch.addEventListener("click", () => {
        this.prefs.hideScratch = this.prefs.hideScratch === false;
        this.applyAndSave();
        this.renderPopoverContent();
      });
      const scratchGroup = el("div", "pb-pop-group");
      scratchGroup.append(scratch);
      pop.append(scratchGroup);
    }
    if (!projects.size) {
      pop.append(el("span", "pb-pop-note", this.t.projectsEmpty));
      return;
    }
    const group = el("div", "pb-pop-group");
    if (this.prefs.hidden.length) {
      const all = el("button", "pb-pop-option");
      all.type = "button";
      all.append(eyeOffIcon(), el("span", "pb-pop-option-label", this.t.projectsShowAll));
      all.addEventListener("click", () => {
        this.prefs.hidden = [];
        this.applyAndSave();
        this.renderPopoverContent();
      });
      group.append(all);
    }
    const projectKeys = this.orderedProjects(projects);
    for (const cwd of projectKeys) {
      const count = projects.get(cwd) || 0;
      const isDefaultWorkspace = cwd === DEFAULT_WORKSPACE_KEY;
      const legacy = [...(hiddenAliases.get(cwd) || [])];
      const hidden =
        this.prefs.hidden.includes(cwd) || legacy.some((item) => this.prefs.hidden.includes(item));
      const button = el("button", "pb-pop-option");
      button.type = "button";
      button.dataset.cwd = cwd;
      const grip = el("span", "pb-pop-grip");
      grip.append(gripIcon());
      grip.addEventListener("pointerdown", (event) => this.startProjectDrag(event, cwd, button));
      button.append(
        grip,
        officialIcon(isDefaultWorkspace ? "workspace-tree-outline" : "folder-close", 16),
      );
      const label = el("span", "pb-pop-option-label");
      label.append(
        document.createTextNode(
          isDefaultWorkspace
            ? this.t.defaultWorkspace
            : this.columnLabels?.get(cwd) || shortestUniqueSuffix(cwd, projectKeys) || cwd,
        ),
      );
      label.append(el("span", "pb-pop-option-count", ` ${count}`));
      button.append(label);
      button.append(hidden ? eyeOffIcon() : officialIcon("eye-outline", 14));
      button.title = isDefaultWorkspace ? this.t.defaultWorkspace : shortPath(cwd);
      button.addEventListener("click", () => {
        if (Date.now() < (this.suppressProjectClick || 0)) {
          return;
        }
        if (hidden) {
          const remove = new Set([cwd, ...legacy]);
          this.prefs.hidden = this.prefs.hidden.filter((item) => !remove.has(item));
        } else {
          this.prefs.hidden = this.prefs.hidden
            .filter((item) => !legacy.includes(item))
            .concat(cwd);
        }
        this.applyAndSave();
        this.renderPopoverContent();
      });
      group.append(button);
    }
    pop.append(group);
  }

  orderedProjects(projects) {
    const order = this.prefs.order || [];
    return [...projects.keys()].sort((left, right) => {
      const leftIndex = order.indexOf(left);
      const rightIndex = order.indexOf(right);
      if (leftIndex !== rightIndex) {
        return (leftIndex < 0 ? Infinity : leftIndex) - (rightIndex < 0 ? Infinity : rightIndex);
      }
      return left.localeCompare(right);
    });
  }

  projectCounts() {
    return this.projectEntries().projects;
  }

  startProjectDrag(event, cwd, row) {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let target = null;
    let moved = false;
    row.classList.add("pb-pop-dragging");
    const move = (pointerEvent) => {
      if (!moved && Math.hypot(pointerEvent.clientX - startX, pointerEvent.clientY - startY) < 4) {
        return;
      }
      moved = true;
      const under = document.elementFromPoint(pointerEvent.clientX, pointerEvent.clientY);
      const next = under?.closest?.(".pb-pop-option[data-cwd]") || null;
      if (next === row) {
        return;
      }
      if (target && target !== next) {
        target.classList.remove("pb-drop-before", "pb-drop-after");
      }
      target = next;
      if (!target) {
        return;
      }
      const rect = target.getBoundingClientRect();
      const after = pointerEvent.clientY > rect.top + rect.height / 2;
      target.classList.toggle("pb-drop-before", !after);
      target.classList.toggle("pb-drop-after", after);
    };
    const end = (pointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      row.classList.remove("pb-pop-dragging");
      if (target) {
        target.classList.remove("pb-drop-before", "pb-drop-after");
      }
      if (!moved || !target) {
        return;
      }
      this.suppressProjectClick = Date.now() + 250;
      const list = this.orderedProjects(this.projectCounts());
      const from = list.indexOf(cwd);
      const to = list.indexOf(target.dataset.cwd);
      if (from < 0 || to < 0) {
        return;
      }
      const targetRect = target.getBoundingClientRect();
      const after = pointerEvent.clientY > targetRect.top + targetRect.height / 2;
      list.splice(from, 1);
      const insert = list.indexOf(target.dataset.cwd);
      list.splice(insert + (after ? 1 : 0), 0, cwd);
      this.prefs.order = list;
      this.applyAndSave();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  }

  closePopover() {
    this.popover?.element?.remove();
    this.popover = null;
    this.updateHeaderButtons();
  }


  showRowTip(session, row) {
    const tip = this.tipNode;
    if (!tip || !row.isConnected) {
      return;
    }
    tip.classList.add("pb-row-tip");
    tip.replaceChildren();
    tip.append(el("div", "pb-tip-name", session.title || ""));
    if (session.cwd) {
      tip.append(el("div", "pb-tip-line", session.cwd));
    }
    if (session.gitBranch) {
      tip.append(el("div", "pb-tip-line", session.gitBranch));
    }
    tip.hidden = false;
    const rect = row.getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.left));
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 8) {
      top = Math.max(8, rect.top - height - 6);
    }
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  showColumnTip(node) {
    if (!node || !node.isConnected) {
      return;
    }
    const key = node.dataset.key;
    const column = this.lastColumns?.find((item) => item.key === key);
    if (!column) {
      return;
    }
    const total = column.total;
    const shown = Number.parseInt(node.querySelector(".pb-count")?.textContent, 10) || 0;
    const olderAttr = node.dataset.pbOlder;
    const olderCount =
      olderAttr !== undefined && olderAttr !== ""
        ? Number.parseInt(olderAttr, 10)
        : Math.max(0, total - shown);
    const created =
      column.createdAtMs && Number.isFinite(column.createdAtMs)
        ? absoluteTime(column.createdAtMs, this.locale)
        : "";
    const harnesses = [
      ...new Set(
        column.sections.flatMap((section) =>
          section.rows.map((row) => row.harnessId).filter(Boolean),
        ),
      ),
    ];
    const tip = this.tipNode;
    tip.classList.remove("pb-row-tip");
    tip.replaceChildren();
    const name = this.columnTitle(column);
    tip.append(el("div", "pb-tip-name", name));
    if (column.key && column.key !== "*" && column.key !== DEFAULT_WORKSPACE_KEY) {
      tip.append(el("div", "pb-tip-line", shortPath(column.key)));
    }
    if (created) {
      tip.append(el("div", "pb-tip-line", `${this.t.tipCreated} ${created}`));
    }
    tip.append(
      el("div", "pb-tip-line", `${total} ${this.t.tipSessions} · ${this.t.tipShown} ${shown}`),
    );
    if (harnesses.length) {
      tip.append(el("div", "pb-tip-line pb-tip-dim", harnesses.map(harnessName).join(" · ")));
    }
    if (Number.isFinite(olderCount) && olderCount > 0) {
      tip.append(
        el(
          "div",
          "pb-tip-line pb-tip-dim",
          `${this.t.tipOlder} ${olderCount} ${this.t.tipOlderSuffix}`,
        ),
      );
    }
    tip.hidden = false;
    const head = node.querySelector(".pb-col-head") || node;
    const rect = head.getBoundingClientRect();
    const width = tip.offsetWidth;
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width - 12));
    tip.style.left = `${left}px`;
    tip.style.top = `${rect.bottom + 8}px`;
  }

  hideTip() {
    window.clearTimeout(this.rowTipTimer);
    if (this.tipNode) {
      this.tipNode.hidden = true;
    }
  }

  showToast(text) {
    if (!this.toastNode) {
      return;
    }
    window.clearTimeout(this.toastTimer);
    this.toastNode.textContent = text;
    this.toastNode.hidden = false;
    this.toastTimer = window.setTimeout(() => {
      this.toastNode.hidden = true;
    }, 2600);
  }

  toggleProjectPin(key) {
    if (!key || key === "*") {
      return;
    }
    const pinned = this.prefs.pinned.includes(key);
    this.prefs.pinned = pinned
      ? this.prefs.pinned.filter((item) => item !== key)
      : this.prefs.pinned.concat(key);
    this.applyAndSave();
  }

  hideProject(key) {
    if (!key || key === "*") {
      return;
    }
    if (!this.prefs.hidden.includes(key)) {
      this.prefs.hidden = this.prefs.hidden.concat(key);
    }
    this.applyAndSave();
    this.showToast(this.t.hideProject);
  }

  pinKey(session) {
    return session.sourceId || session.id;
  }

  isSessionPinned(session) {
    const id = this.pinKey(session);
    if (this.pinSuppressed.has(id)) {
      return false;
    }
    return session.hostPinned === true || (this.prefs.threadPins || []).includes(id);
  }

  async toggleSessionPin(session, point) {
    const id = this.pinKey(session);
    const threadId = this.sessionThreadId(session);
    const hostKnown = typeof session.hostPinned === "boolean" && !this.desktopReadOnly;
    const pinNow = !this.isSessionPinned(session);
    const previousLocal = this.prefs.threadPins.includes(id);
    const setLocal = (value) => {
      if (value) {
        if (!this.prefs.threadPins.includes(id)) {
          this.prefs.threadPins = this.prefs.threadPins.concat(id);
        }
      } else {
        this.prefs.threadPins = this.prefs.threadPins.filter((item) => item !== id);
      }
    };
    const existingTimer = this.pinExpiryTimers.get(id);
    if (existingTimer) {
      window.clearTimeout(existingTimer);
      this.pinExpiryTimers.delete(id);
    }
    setLocal(pinNow);
    if (!hostKnown || !threadId) {
      if (this.desktopReadOnly) {
        if (pinNow) {
          this.pinSuppressed.delete(id);
        } else {
          this.pinSuppressed.add(id);
        }
      } else {
        this.pinSuppressed.delete(id);
      }
      this.applyAndSave();
      return;
    }
    if (pinNow) {
      this.pinSuppressed.delete(id);
    } else {
      this.pinSuppressed.add(id);
    }
    this.applyAndSave();
    const workspace = this.sidebarWorkspaceContext(session);
    const result = await runNativeThreadAction(
      threadId,
      pinNow ? "pin" : "unpin",
      point,
      undefined,
      800,
      session.parentThreadId,
      workspace.key,
      workspace.title,
    );
    if (!result.opened || !result.clicked) {
      // No sidebar row or menu item (for example a member hidden inside a
      // group chat): keep the board-local pin instead of showing a failure.
      this.pinPending.delete(id);
      if (pinNow) {
        this.pinSuppressed.delete(id);
      } else {
        this.pinSuppressed.add(id);
      }
      this.applyAndSave();
      return;
    }
    this.pinPending.set(id, {
      action: pinNow ? "pin" : "unpin",
      previousLocal,
      at: Date.now(),
    });
    const timer = window.setTimeout(() => {
      this.pinExpiryTimers.delete(id);
      const pending = this.pinPending.get(id);
      if (!pending) {
        return;
      }
      this.pinPending.delete(id);
      setLocal(pending.previousLocal);
      this.pinSuppressed.delete(id);
      this.applyAndSave();
      this.showToast(this.t.pinFailed);
    }, 4000);
    this.pinExpiryTimers.set(id, timer);
    window.setTimeout(() => this.load(), 900);
  }

  applyAndSave() {
    this.shell.style.setProperty("--pb-row-h", `${this.prefs.rowHeight}px`);
    this.savePrefs();
    this.renderAll();
  }

  savePrefs() {
    if (this.disposed) {
      return;
    }
    this.prefsDirty = true;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = 0;
      this.flushPrefs();
    }, 120);
  }

  flushPrefs() {
    if (this.saveTimer) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = 0;
    }
    this.prefsDirty = false;
    if (!this.api?.storage?.set) {
      return this.saveQueue;
    }
    const value = JSON.stringify(this.prefs);
    this.savedBoardPrefsValues.push(value);
    if (this.savedBoardPrefsValues.length > 8) {
      this.savedBoardPrefsValues.shift();
    }
    this.pendingPrefsWrites += 1;
    this.saveQueue = this.saveQueue
      .then(async () => {
        let preferObserved = false;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          // settings.set replaces the whole values object. Re-read before every
          // write so a stale board snapshot never restores mobileEnabled or
          // other settings changed by the host or another client.
          let latest = null;
          if (!preferObserved) {
            try {
              latest = await this.api.storage.get();
            } catch {
              latest = null;
            }
          }
          const base = preferObserved
            ? this.values
            : latest && typeof latest === "object"
              ? latest
              : this.values;
          preferObserved = false;
          const nextValues = Object.assign({}, base, { boardPrefs: value });
          const seq = this.valuesSeq;
          try {
            const saved = await this.api.storage.set(nextValues);
            if (saved && typeof saved === "object" && this.valuesSeq === seq) {
              this.values = saved;
            }
            if (this.valuesSeq === seq) {
              return;
            }
            // A settings change arrived while this write was in flight; merge
            // the board preferences onto that newer snapshot and write again.
            preferObserved = true;
          } catch (error) {
            if (attempt === 2 || !/revision|conflict|stale/iu.test(String(error))) {
              return;
            }
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        this.pendingPrefsWrites -= 1;
      });
    return this.saveQueue;
  }

  /**
   * Records the status this board just saw for a Thread. Persisting it is what
   * lets a completion that happened while the board was closed — or while the
   * sidebar row was collapsed — still read as a completion after a reload.
   */
  rememberObservedState(id, status, updatedAtMs) {
    if (!id || !status) {
      return;
    }
    const next = { status, updatedAtMs: Number(updatedAtMs) || 0 };
    const previous = this.observedTreeStates.get(id);
    if (
      previous &&
      previous.status === next.status &&
      previous.updatedAtMs === next.updatedAtMs
    ) {
      return;
    }
    this.observedTreeStates.set(id, next);
    this.observedStatesDirty = true;
  }

  saveObservedStates() {
    if (!this.observedStatesDirty) {
      return;
    }
    this.observedStatesDirty = false;
    let entries = [...this.observedTreeStates.entries()];
    if (entries.length > OBSERVED_STATE_LIMIT) {
      entries.sort((left, right) => right[1].updatedAtMs - left[1].updatedAtMs);
      entries = entries.slice(0, OBSERVED_STATE_LIMIT);
      this.observedTreeStates = new Map(entries);
    }
    try {
      window.localStorage.setItem(
        OBSERVED_STATE_KEY,
        JSON.stringify(
          Object.fromEntries(
            entries.map(([id, value]) => [id, { s: value.status, u: value.updatedAtMs }]),
          ),
        ),
      );
    } catch {
      // Observed statuses are a best-effort fallback.
    }
  }

  rememberThreadRead(id, at = Date.now()) {
    if (!id) {
      return;
    }
    const next = Number(at) || Date.now();
    if ((this.threadReadAt.get(id) || 0) >= next) {
      return;
    }
    this.threadReadAt.set(id, next);
    try {
      window.localStorage.setItem(
        "project-board-thread-read-at",
        JSON.stringify(Object.fromEntries(this.threadReadAt)),
      );
    } catch {
      // Read timestamps are a best-effort fallback.
    }
  }

  markSeenOnOpen(threadId) {
    if (!threadId) {
      return;
    }
    const opened = this.sessions.find((session) =>
      this.sessionAliases(session).includes(threadId),
    );
    const readId = opened ? this.sessionThreadId(opened) : threadId;
    const wasUnread = Boolean(opened) && stateFor(opened) === "unread";
    const alreadyRead = Boolean(readId) && this.localReadIds.has(readId);
    if (opened) {
      this.clearLocalUnread(opened);
    }
    for (const id of new Set([threadId, readId])) {
      if (!id) {
        continue;
      }
      this.rememberThreadRead(id);
      this.domUnread.delete(id);
      this.threadTreeUnread.delete(id);
      this.collapsedChildUnread.delete(id);
      this.threadTreeStatuses.delete(id);
      this.localReadIds.add(id);
    }
    if (opened?.parentThreadId && wasUnread && !alreadyRead) {
      const parent = this.sessions.find((session) =>
        this.sessionAliases(session).includes(opened.parentThreadId),
      );
      const completed = Number(parent?.childSummary?.completed) || 0;
      if (parent?.childSummary && completed > 0) {
        parent.childSummary = Object.assign({}, parent.childSummary, {
          completed: completed - 1,
        });
      }
    }
    this.api.backend.invoke("board.markSeen", { threadIds: [threadId] }).catch(() => {});
  }

  unreadSessions() {
    return this.sessions.filter(
      (session) => !session.archived && stateFor(session) === "unread",
    );
  }

  findActivityRegion() {
    const region = [...document.querySelectorAll('[role="region"]')].find((node) =>
      /活动视图|Activity view/u.test(node.getAttribute("aria-label") || ""),
    );
    if (region) {
      return region;
    }
    const sidebar = document.querySelector('[data-cx-region="sidebar"]');
    const markAll = sidebar
      ? [...sidebar.querySelectorAll("button")].find((node) =>
          /全部已读|Mark all read/u.test(node.textContent || ""),
        )
      : null;
    return markAll?.closest?.('[role="region"]') || markAll?.parentElement || null;
  }

  async clearHostAllRead() {
    const sidebar = document.querySelector('[data-cx-region="sidebar"]');
    const filterButton = sidebar
      ? [...sidebar.querySelectorAll("button")].find((node) =>
          /活动视图|Activity view/u.test(node.getAttribute("aria-label") || ""),
        )
      : null;
    let region = this.findActivityRegion();
    let opened = false;
    if (!region && filterButton) {
      filterButton.click();
      opened = true;
      const deadline = Date.now() + 700;
      while (!region && Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 20));
        region = this.findActivityRegion();
      }
    }
    if (!region) {
      return false;
    }
    const button = [...region.querySelectorAll("button")].find((node) =>
      /全部已读|Mark all read/u.test(node.textContent || ""),
    );
    if (!button || button.disabled) {
      return false;
    }
    button.click();
    if (opened && filterButton) {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
      filterButton.click();
    }
    return true;
  }

  clearLocalUnread(session) {
    session.unread = false;
    const canonical = this.sessionThreadId(session);
    if (canonical) {
      this.localReadIds.add(canonical);
      this.threadTreeStatuses.delete(canonical);
    }
    for (const key of [session.hostThreadId, session.threadId, session.nativeId, session.id]) {
      if (typeof key !== "string" || !key) {
        continue;
      }
      this.domUnread.delete(key);
      this.threadTreeUnread.delete(key);
      this.collapsedChildUnread.delete(key);
    }
  }

  async markAllRead() {
    const targets = this.unreadSessions();
    const threadIds = [];
    const seenIds = new Set();
    for (const session of targets) {
      const threadId = this.sessionThreadId(session);
      if (threadId && !seenIds.has(threadId)) {
        seenIds.add(threadId);
        threadIds.push(threadId);
      }
    }
    if (!threadIds.length) {
      return;
    }
    const clearedSummaries = [];
    for (const session of this.sessions) {
      if (!session.childSummary || !Number(session.childSummary.completed)) {
        continue;
      }
      clearedSummaries.push({ session, summary: session.childSummary });
      session.childSummary = Object.assign({}, session.childSummary, { completed: 0 });
    }
    const clearedReadStates = targets.map((session) => ({
      session,
      unread: session.unread,
      state: session.state,
    }));
    for (const session of targets) {
      this.clearLocalUnread(session);
    }
    this.renderStats();
    this.renderBoardPreservingScroll();
    try {
      await this.api.backend.invoke("board.markSeen", { threadIds });
      await this.clearHostAllRead();
    } catch {
      for (const item of clearedSummaries) {
        item.session.childSummary = item.summary;
      }
      for (const item of clearedReadStates) {
        item.session.unread = item.unread;
        item.session.state = item.state;
      }
      this.renderStats();
      this.renderBoardPreservingScroll();
      await this.load();
    }
  }

  /* ---------- column drag ---------- */
  dragStart(event, column, element) {
    if (event.button !== 0 || this.prefs.sort !== "manual") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.drag = {
      key: column.key,
      column,
      element,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      ghost: null,
    };
  }

  dragMove(event) {
    const drag = this.drag;
    if (!drag) {
      return;
    }
    const delta = Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY);
    if (!drag.active && delta < 4) {
      return;
    }
    if (!drag.active) {
      drag.active = true;
      drag.element.classList.add("pb-drag-source");
      this.boardNode.classList.add("pb-reordering");
      const ghost = el("div", "pb-ghost pb-on");
      ghost.append(
        gripIcon(),
        el(
          "span",
          "pb-ghost-name",
          this.columnTitle(drag.column),
        ),
      );
      ghost.append(el("span", "pb-ghost-hint", this.t.colReorder));
      this.boardNode.append(ghost);
      drag.ghost = ghost;
      this.ghostOffsetX = event.clientX - drag.startX;
      this.ghostOffsetY = event.clientY - drag.startY;
      drag.element.querySelector(".pb-grip")?.classList.add("pb-grip-live");
    }
    if (drag.ghost) {
      drag.ghost.style.transform = `translate(${event.clientX + 12}px, ${event.clientY + 12}px)`;
    }
    this.updateDropIndicator(event.clientX, event.clientY);
  }

  updateDropIndicator(clientX, clientY) {
    const drag = this.drag;
    if (!drag?.active) {
      return;
    }
    const columns = [...this.boardNode.querySelectorAll(".pb-col")].filter(
      (node) => node !== drag.element,
    );
    const rects = columns.map((node) => node.getBoundingClientRect());
    let index = rects.length;
    for (const [position, rect] of rects.entries()) {
      if (clientX < rect.left + rect.width / 2) {
        index = position;
        break;
      }
    }
    let line = this.boardNode.querySelector(".pb-drop-line");
    if (!line) {
      line = el("div", "pb-drop-line");
      this.boardNode.append(line);
    }
    const boardRect = this.boardNode.getBoundingClientRect();
    let left;
    if (index < columns.length) {
      left = columns[index].offsetLeft - 7;
    } else if (columns.length) {
      left = columns[columns.length - 1].offsetLeft + columns[columns.length - 1].offsetWidth + 6;
    } else {
      left = 8;
    }
    line.style.left = `${left}px`;
    line.style.top = "8px";
    line.style.bottom = "24px";
    line.classList.add("pb-on");
    this.dropIndex = index;

    const hoverTarget = [...this.boardNode.querySelectorAll(".pb-col")].find((node) => {
      const rect = node.getBoundingClientRect();
      return (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      );
    });
    if (this.dropPill) {
      this.dropPill.remove();
      this.dropPill = null;
      this.dropTargetColumn?.classList.remove("pb-empty-drop");
    }
    if (hoverTarget && !hoverTarget.querySelector(".pb-row") && hoverTarget !== drag.element) {
      const pill = el("span", "pb-drop-pill", this.t.colDropHere);
      hoverTarget.append(pill);
      hoverTarget.classList.add("pb-empty-drop");
      this.dropPill = pill;
      this.dropTargetColumn = hoverTarget;
    }

    const board = this.boardNode;
    if (clientX > window.innerWidth - 64) {
      board.scrollLeft += 14;
    } else if (clientX < 64) {
      board.scrollLeft -= 14;
    }
  }

  dragEnd() {
    const drag = this.drag;
    if (!drag) {
      return;
    }
    const wasActive = drag.active;
    const dropIndex = this.dropIndex;
    this.cleanupDrag();
    if (!wasActive) {
      return;
    }
    const columns = groupSessions(this.sessions, this.boardSettings(), this.query, Date.now());
    const keys = columns.map((column) => column.key);
    const without = keys.filter((key) => key !== drag.key);
    const insertAt = Math.min(dropIndex ?? without.length, without.length);
    without.splice(insertAt, 0, drag.key);
    const pinnedCount = columns.filter((column) => column.pinned && column.key !== drag.key).length;
    const pin = insertAt < pinnedCount;
    this.prefs.order = without;
    this.prefs.pinned = pin
      ? Array.from(new Set(this.prefs.pinned.concat(drag.key)))
      : this.prefs.pinned.filter((key) => key !== drag.key);
    this.applyAndSave();
  }

  cancelDrag() {
    if (!this.drag) {
      return;
    }
    this.cleanupDrag();
  }

  cleanupDrag() {
    const drag = this.drag;
    this.drag = null;
    this.dropIndex = undefined;
    drag?.ghost?.remove();
    drag?.element?.classList.remove("pb-drag-source");
    drag?.element?.querySelector(".pb-grip")?.classList.remove("pb-grip-live");
    this.boardNode?.classList.remove("pb-reordering");
    this.boardNode?.querySelector(".pb-drop-line")?.remove();
    this.dropPill?.remove();
    this.dropPill = null;
    this.dropTargetColumn?.classList.remove("pb-empty-drop");
  }
}

export function reconcileHostPins({
  sessions,
  prefs,
  pinConfirmed,
  pinSuppressed,
  pinPending,
  desktopReadOnly = false,
}) {
  let changed = false;
  const removeThreadPin = (id) => {
    if (!prefs.threadPins.includes(id)) {
      return;
    }
    prefs.threadPins = prefs.threadPins.filter((item) => item !== id);
    changed = true;
  };
  for (const session of sessions || []) {
    if (typeof session.hostPinned !== "boolean") {
      continue;
    }
    const id = session.sourceId || session.id;
    if (!id) {
      continue;
    }
    const pending = pinPending.get(id);
    if (pending) {
      const settled =
        (pending.action === "pin" && session.hostPinned === true) ||
        (pending.action === "unpin" && session.hostPinned === false);
      if (settled) {
        pinPending.delete(id);
        pinSuppressed.delete(id);
        if (pending.action === "pin") {
          pinConfirmed.set(id, true);
        } else {
          pinConfirmed.delete(id);
        }
        removeThreadPin(id);
      }
      continue;
    }
    if (session.hostPinned === true) {
      pinConfirmed.set(id, true);
      if (!desktopReadOnly) {
        pinSuppressed.delete(id);
      }
      continue;
    }
    if (pinConfirmed.get(id) === true) {
      removeThreadPin(id);
      pinConfirmed.delete(id);
    }
    if (!desktopReadOnly) {
      pinSuppressed.delete(id);
    }
  }
  return changed;
}

function parsePrefs(value) {
  if (typeof value !== "string" || !value.trim()) {
    return {};
  }
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function countRowsBefore(column, sectionId, limit) {
  if (!limit) {
    return 0;
  }
  let total = 0;
  for (const section of column.sections) {
    if (section.id === sectionId) {
      return total;
    }
    total += section.rows.length;
  }
  return total;
}

function columnTone(column) {
  let tone = "idle";
  const collect = (row, states) => {
    states.push(stateFor(row));
    for (const child of row.children || []) {
      collect(child, states);
    }
  };
  const states = [];
  for (const section of column.sections) {
    for (const row of section.rows) {
      collect(row, states);
    }
  }
  for (const state of states) {
    if (state === "waiting") {
      return "waiting";
    }
    if (state === "running") {
      tone = "running";
    } else if (state === "unread" && tone === "idle") {
      tone = "unread";
    }
  }
  return tone;
}

function buildDemoSessions() {
  const now = Date.now();
  return [
    {
      id: "demo:running",
      harnessId: "demo",
      title: "演示 · 生成计费迁移脚本",
      cwd: "/Users/demo/billing-service",
      updatedAtMs: now - 2 * 60000,
      createdAtMs: now - 3 * 86400000,
      archived: false,
      state: "running",
      unread: false,
      demo: true,
    },
    {
      id: "demo:waiting",
      harnessId: "demo",
      title: "演示 · 等待批准发布计划",
      cwd: "/Users/demo/billing-service",
      updatedAtMs: now - 6 * 60000,
      createdAtMs: now - 2 * 86400000,
      archived: false,
      state: "waiting",
      unread: false,
      demo: true,
    },
    {
      id: "demo:unread",
      harnessId: "demo",
      title: "演示 · 已完成接口文档更新",
      cwd: "/Users/demo/web-console",
      updatedAtMs: now - 40 * 60000,
      createdAtMs: now - 86400000,
      archived: false,
      state: "completed",
      unread: true,
      demo: true,
    },
  ];
}

export async function mountBoard(root, api) {
  const board = new ProjectBoard(root, api);
  try {
    await board.start();
  } catch (error) {
    board.cleanup();
    throw error;
  }
  let cleaned = false;
  return () => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    board.cleanup();
  };
}

export async function mount(root, api) {
  if (api.hostTarget !== "web" || !isMobileDevice(root.ownerDocument.defaultView)) {
    return mountBoard(root, api);
  }
  let controller = null;
  let active = null;
  let disposed = false;
  let failed = false;
  let failedKind = "error";
  let stopWatch = null;
  let stopLocale = null;
  let locale = api.locale;
  const resetRoot = () => {
    root.style.removeProperty("height");
    root.style.removeProperty("width");
    root.style.removeProperty("display");
    root.style.removeProperty("min-width");
    root.style.removeProperty("min-height");
    if (root.parentElement) {
      root.parentElement.style.removeProperty("min-height");
    }
  };
  const clearView = () => {
    controller?.abort();
    controller = null;
    root.replaceChildren();
    resetRoot();
  };
  const renderStatus = (kind) => {
    root.replaceChildren();
    resetRoot();
    if (kind === "settings" || kind === "error") {
      failedKind = kind;
    }
    const messages = extendedMessages(locale);
    const node = el("div", "pb-mobile-disabled");
    node.setAttribute("role", "status");
    node.setAttribute("aria-live", "polite");
    if (kind === "disabled") {
      node.textContent = messages.mobileDisabled;
    } else {
      node.textContent = `${
        kind === "settings" ? messages.mobileSettingsFailed : messages.mobileLoadFailed
      } `;
      const retry = el("button", "pb-mobile-retry", messages.retry);
      retry.type = "button";
      retry.addEventListener("click", () => {
        if (disposed) {
          return;
        }
        if (kind === "settings") {
          stopWatch?.();
          stopWatch = null;
          void beginWatch();
          return;
        }
        apply(true);
      });
      node.append(retry);
    }
    root.append(node);
  };
  const mountEnabled = () => {
    controller = new root.ownerDocument.defaultView.AbortController();
    const current = controller;
    root.replaceChildren();
    resetRoot();
    mountBoard(root, { ...api, signal: current.signal }).catch(() => {
      if (disposed || controller !== current) {
        return;
      }
      current.abort();
      controller = null;
      active = false;
      failed = true;
      renderStatus("error");
    });
  };
  const apply = (enabled, unavailable) => {
    if (disposed) {
      return;
    }
    if (unavailable) {
      clearView();
      active = false;
      failed = true;
      renderStatus("settings");
      return;
    }
    if (enabled === active && !failed) {
      return;
    }
    active = enabled;
    failed = false;
    clearView();
    if (!enabled) {
      renderStatus("disabled");
      return;
    }
    mountEnabled();
  };
  const beginWatch = async () => {
    const stop = await watchMobileEnabled(api.storage, api.signal, apply);
    if (disposed || api.signal.aborted) {
      stop();
      return;
    }
    stopWatch = stop;
  };
  stopLocale = api.onLocaleChange?.((nextLocale) => {
    if (disposed || active === true) {
      return;
    }
    locale = nextLocale;
    renderStatus(failed ? failedKind : "disabled");
  }) || null;
  await beginWatch();
  if (disposed) {
    stopWatch?.();
    stopWatch = null;
    stopLocale?.();
    return () => {};
  }
  const cleanup = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    stopWatch?.();
    stopWatch = null;
    stopLocale?.();
    stopLocale = null;
    clearView();
    api.signal.removeEventListener("abort", cleanup);
  };
  if (api.signal.aborted) {
    cleanup();
  } else {
    api.signal.addEventListener("abort", cleanup, { once: true });
  }
  return cleanup;
}
