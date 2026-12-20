const SIDEBAR = '[data-cx-region="sidebar"]';
const SIDEBAR_SHOW_LABELS = [
  /^打开侧边栏$/u,
  /^展开侧边栏$/u,
  /^显示侧边栏$/u,
  /^open sidebar$/iu,
  /^show sidebar$/iu,
];
const SIDEBAR_HIDE_LABELS = [
  /^收起侧边栏$/u,
  /^关闭侧边栏$/u,
  /^close sidebar$/iu,
  /^hide sidebar$/iu,
];
const NEW_SESSION =
  'button[aria-label*="新建会话"], button[aria-label="新会话"], button[aria-label*="New session"], button[aria-label*="New chat"], button[aria-label*="new session"]';

const ACTION_LABELS = {
  archive: [/^归档$/u, /^归档会话$/u, /^archive$/iu, /^archive session$/iu],
  unarchive: [
    /^取消归档$/u,
    /^取消归档会话$/u,
    /^恢复会话$/u,
    /^unarchive$/iu,
    /^unarchive session$/iu,
    /^restore$/iu,
  ],
  rename: [/^重命名$/u, /^重命名会话$/u, /^rename$/iu, /^rename session$/iu],
  fork: [/^分叉$/u, /^分叉会话$/u, /^fork$/iu, /^fork session$/iu],
  pin: [/^置顶$/u, /^置顶会话$/u, /^pin$/iu, /^pin session$/iu],
  unpin: [/^取消置顶$/u, /^取消置顶会话$/u, /^unpin$/iu, /^unpin session$/iu],
  groupPin: [/^置顶群聊$/u, /^pin group$/iu],
  groupUnpin: [/^取消置顶$/u, /^取消置顶群聊$/u, /^unpin group$/iu],
  groupDelete: [/^删除群聊$/u, /^delete group$/iu],
};

function cleanMenuText(value) {
  return String(value || "")
    .replace(/…/gu, "")
    .trim()
    .replace(
      /\s*(?:(?:⌘|⌥|⌃|⇧)+(?:[A-Za-z0-9]|F\d+)?|(?:Ctrl|Alt|Shift|Cmd)(?:\+[A-Za-z0-9]+)+)$/iu,
      "",
    )
    .trim();
}

function normalizePath(value) {
  return String(value || "")
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
}

function menuButtonText(button) {
  const label = button.querySelector?.('.itemLabel, [class*="itemLabel"]');
  if (label) {
    const text = cleanMenuText(label.textContent);
    if (text) {
      return text;
    }
  }
  let clone = button;
  try {
    clone = button.cloneNode(true);
    for (const node of clone.querySelectorAll(
      '[aria-hidden="true"], .shortcut, [class*="shortcut"], kbd',
    )) {
      node.remove();
    }
  } catch {
    clone = button;
  }
  return cleanMenuText(clone.textContent || "");
}

function attributeValue(value) {
  return String(value).replace(/\\/gu, "\\\\").replace(/"/gu, '\\"');
}

function baseName(value) {
  const normalized = String(value || "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function viewOf(doc) {
  return doc?.defaultView || globalThis.window;
}

function menuButtons(menu) {
  return [...menu.querySelectorAll('button, [role="menuitem"]')].filter(
    (button) => !button.disabled && menuButtonText(button),
  );
}

function matchesAction(button, action) {
  const text = menuButtonText(button);
  const patterns = ACTION_LABELS[action] || [];
  return patterns.some((pattern) => pattern.test(text));
}

function waitKindFromRow(row) {
  const statusNode =
    row.querySelector('[data-session-status="warning"]') ||
    row.querySelector("[data-session-status]");
  const text = `${statusNode?.textContent || ""} ${row.getAttribute("aria-label") || ""}`;
  if (/审批|批准|approval|approve/iu.test(text)) {
    return "approval";
  }
  if (/计划|plan/iu.test(text)) {
    return "plan";
  }
  if (/回答|回复|answer|reply/iu.test(text)) {
    return "question";
  }
  return "";
}

/** The sidebar row for a session, keyed by the host thread id. */
export function applySidebarStatusHints(sessions, doc = globalThis.document, options = {}) {
  const previousStatuses = options.previousStatuses || new Map();
  const unreadIds = options.unreadIds || new Set();
  const readIds = options.readIds || new Set();
  const sidebar = doc.querySelector('[data-cx-region="sidebar"]');
  if (!sidebar || !Array.isArray(sessions) || !sessions.length) {
    return false;
  }
  const statuses = new Map();
  const waitKinds = new Map();
  const summaries = new Map();
  const activeIds = new Set();
  for (const row of sidebar.querySelectorAll("[data-row-key]")) {
    const key = row.getAttribute("data-row-key") || "";
    const id = key.startsWith("session:")
      ? key.slice("session:".length)
      : key.startsWith("recent:")
        ? key.slice("recent:".length)
        : key.startsWith("linked:")
          ? key.slice(key.lastIndexOf(":") + 1)
          : "";
    if (!id) {
      continue;
    }
    const statusNode = row.querySelector("[data-session-status]");
    const status =
      row.getAttribute("data-session-status") ||
      statusNode?.getAttribute("data-session-status") ||
      "";
    // An empty status is meaningful: Codex omits the attribute for idle
    // (showStatus is false). Collapsed parents expose child activity in their
    // summary, which becomes the aggregate state for that row.
    statuses.set(id, status);
    if (status === "warning") {
      const waitKind = waitKindFromRow(row);
      if (waitKind) {
        waitKinds.set(id, waitKind);
      }
    }
    const summaryNode = row.querySelector("[data-thread-summary]");
    if (summaryNode) {
      const summary = { running: 0, waiting: 0, completed: 0 };
      for (const node of summaryNode.querySelectorAll("[data-thread-tree-activity]")) {
        const kind = node.getAttribute("data-thread-tree-activity");
        const count = Number((node.textContent.match(/\d+/) || [])[0]) || 0;
        if (kind === "running") {
          summary.running = count;
        } else if (kind === "pending") {
          summary.waiting = count;
        } else if (kind === "completed") {
          summary.completed = count;
        }
      }
      if (summary.running || summary.waiting || summary.completed) {
        summaries.set(id, summary);
      }
    }
    if (row.getAttribute("aria-selected") === "true" || row.classList?.contains("selected")) {
      activeIds.add(id);
    }
  }
  if (!statuses.size) {
    return false;
  }
  let changed = false;
  for (const session of sessions) {
    const id = session.hostThreadId || session.threadId || session.nativeId;
    if (!id || !statuses.has(id)) {
      continue;
    }
    const status = statuses.get(id) || "";
    const previousStatus = previousStatuses.get(id);
    const previousWaitKind = session.waitKind;
    const summary = summaries.get(id);
    const previousSummary = session.childSummary;
    if (summary) {
      session.childSummary = summary;
    } else {
      delete session.childSummary;
    }
    const summaryChanged = summary
      ? !previousSummary ||
        previousSummary.running !== summary.running ||
        previousSummary.waiting !== summary.waiting ||
        previousSummary.completed !== summary.completed
      : Boolean(previousSummary);
    let effectiveStatus = status || "idle";
    if (!status && summary) {
      if (summary.waiting > 0) {
        effectiveStatus = "warning";
      } else if (summary.running > 0) {
        effectiveStatus = "ongoing";
      } else if (summary.completed > 0) {
        effectiveStatus = "done";
      }
    }
    // An unhydrated row can briefly render without a status attribute. Only
    // treat an empty status (and no summary) as idle after observing it twice.
    if (!status && !summary && previousStatus !== "") {
      previousStatuses.set(id, "");
      if (summaryChanged) {
        changed = true;
      }
      continue;
    }
    if (readIds.has(id)) {
      const newCompletion =
        (effectiveStatus === "done" &&
          previousStatus !== undefined &&
          previousStatus !== "done") ||
        (summary &&
          previousSummary &&
          Number(previousSummary.completed) > 0 &&
          Number(summary.completed) > Number(previousSummary.completed));
      if (
        effectiveStatus === "ongoing" ||
        effectiveStatus === "warning" ||
        (effectiveStatus === "idle" && !summary) ||
        newCompletion
      ) {
        readIds.delete(id);
      }
    }
    let state = session.state;
    let unread = session.unread;
    if (effectiveStatus === "ongoing") {
      if (state !== "waiting") {
        state = "running";
      }
      session.waitKind = "";
      unread = false;
      unreadIds.delete(id);
    } else if (effectiveStatus === "warning") {
      state = "waiting";
      const waitKind = waitKinds.get(id);
      if (waitKind) {
        session.waitKind = waitKind;
      }
      unread = false;
      unreadIds.delete(id);
    } else if (effectiveStatus === "done" || effectiveStatus === "idle") {
      session.waitKind = "";

      // The sidebar is the live execution surface: a terminal status wins over
      // a stale backend "running" projection from the last snapshot.
      state = "idle";
      if (effectiveStatus === "done" && !activeIds.has(id) && !readIds.has(id)) {
        unread = true;
        unreadIds.add(id);
      } else {
        unread = false;
        unreadIds.delete(id);
      }
    } else {
      continue;
    }
    if (session.unread && !unread && effectiveStatus === "idle") {
      options.onRead?.(id, session);
    }
    previousStatuses.set(id, status);
    if (
      session.state !== state ||
      session.unread !== unread ||
      session.waitKind !== previousWaitKind ||
      summaryChanged
    ) {
      session.state = state;
      session.unread = unread;
      changed = true;
    }
  }
  return changed;
}

export function sidebarRowFor(threadId, doc = globalThis.document) {
  if (!doc || typeof threadId !== "string" || !threadId) {
    return null;
  }
  const value = attributeValue(threadId);
  for (const prefix of ["session", "recent"]) {
    const row = doc.querySelector(`${SIDEBAR} [data-row-key="${prefix}:${value}"]`);
    if (row) {
      return row;
    }
  }
  for (const row of doc.querySelectorAll(`${SIDEBAR} [data-row-key^="linked:"]`)) {
    const key = row.getAttribute("data-row-key") || "";
    if (key.slice(key.lastIndexOf(":") + 1) === threadId) {
      return row;
    }
  }
  return null;
}

/** The sidebar row for a group chat room, keyed by the room id. */
export function groupSidebarRowFor(roomId, doc = globalThis.document) {
  if (!doc || typeof roomId !== "string" || !roomId) {
    return null;
  }
  const value = attributeValue(roomId);
  const exact = doc.querySelector(
    `${SIDEBAR} [data-row-key="group:${value}"][data-group-room-id]`,
  );
  if (exact) {
    return exact;
  }
  // Group-member session rows also carry a group prefix with
  // data-group-room-id; only a tree row is the room's own header.
  for (const row of doc.querySelectorAll(`${SIDEBAR} [data-group-room-id="${value}"]`)) {
    if (row.matches('[role="treeitem"], [data-row-key^="group:"]')) {
      return row;
    }
  }
  return null;
}

/**
 * The host's top-level pinned Thread order from the sidebar's Pinned section.
 * `available` is false when the section is absent or collapsed, so callers do
 * not treat an unrendered list as "nothing is pinned".
 */
export function sidebarPinnedState(doc = globalThis.document) {
  if (!doc) {
    return { available: false, ids: [], members: [], groupRoomIds: [] };
  }
  if (!sidebarShown(doc)) {
    return { available: false, ids: [], members: [], groupRoomIds: [] };
  }
  const section = doc.querySelector(`${SIDEBAR} [data-sidebar-pinned]`);
  if (!section) {
    return { available: false, ids: [], members: [], groupRoomIds: [] };
  }
  const heading = section.querySelector('[data-row-key^="section:"]');
  if (heading?.getAttribute("aria-expanded") === "false") {
    return { available: false, ids: [], members: [], groupRoomIds: [] };
  }
  const ids = [];
  const members = [];
  for (const row of section.querySelectorAll(
    '[data-thread-pinned="true"][data-row-key^="session:"]',
  )) {
    const key = row.getAttribute("data-row-key") || "";
    const id = key.slice("session:".length);
    if (!id) {
      continue;
    }
    if (!members.includes(id)) {
      members.push(id);
    }
    if (row.getAttribute("data-thread-depth") === "0" && !ids.includes(id)) {
      ids.push(id);
    }
  }
  const groupRoomIds = [];
  const groupRowKeys = /^(?:group|pinned-group|recent-group):/u;
  for (const row of section.querySelectorAll('[role="treeitem"][data-row-key]')) {
    const key = row.getAttribute("data-row-key") || "";
    if (!groupRowKeys.test(key)) {
      continue;
    }
    const roomId = row.getAttribute("data-group-room-id") || key.slice(key.indexOf(":") + 1);
    if (roomId && !groupRoomIds.includes(roomId)) {
      groupRoomIds.push(roomId);
    }
  }
  return { available: true, ids, members, groupRoomIds };
}

function waitFor(doc, predicate, timeoutMs = 800, intervalMs = 20) {
  const view = viewOf(doc);
  const schedule = view?.setTimeout ? view.setTimeout.bind(view) : setTimeout;
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      const value = predicate();
      if (value || Date.now() - started >= timeoutMs) {
        resolve(value || null);
        return;
      }
      schedule(check, intervalMs);
    };
    check();
  });
}

function nextFrame(doc) {
  const view = viewOf(doc);
  if (view?.requestAnimationFrame) {
    return new Promise((resolve) => {
      view.requestAnimationFrame(() => resolve());
    });
  }
  return new Promise((resolve) => {
    setTimeout(resolve, 16);
  });
}

async function expandWorkspaceToFind(threadId, doc, workspaceKey, workspaceTitle) {
  const sidebar = doc.querySelector(SIDEBAR);
  if (!sidebar) {
    return null;
  }
  const section = sidebar.querySelector('[data-row-key="section:workspaces"]');
  if (section && section.getAttribute("aria-expanded") === "false") {
    section.click();
    await waitFor(doc, () => sidebarRowFor(threadId, doc), 300);
  }
  const wantedPath = normalizePath(workspaceKey).toLowerCase();
  const wantedTitle = String(workspaceTitle || "").trim().toLowerCase();
  const headers = [...sidebar.querySelectorAll('[data-row-key^="workspace:"]')];
  const header = headers.find((row) => {
    const key = (row.getAttribute("data-row-key") || "").slice("workspace:".length);
    const normalized = normalizePath(key).toLowerCase();
    if (wantedPath && (normalized === wantedPath || key.toLowerCase() === wantedPath)) {
      return true;
    }
    if (wantedTitle && (row.textContent || "").toLowerCase().includes(wantedTitle)) {
      return true;
    }
    return false;
  });
  if (!header) {
    return null;
  }
  if (header.getAttribute("aria-expanded") === "false") {
    header.click();
    await waitFor(doc, () => sidebarRowFor(threadId, doc), 1000);
  }
  for (let round = 0; round < 40 && !sidebarRowFor(threadId, doc); round += 1) {
    const moreButtons = [...sidebar.querySelectorAll("button")].filter((node) =>
      /展开显示|查找更早的会话/iu.test(node.textContent || node.getAttribute("aria-label") || ""),
    );
    if (!moreButtons.length) {
      break;
    }
    const before = sidebar.querySelectorAll("[data-row-key]").length;
    for (const button of moreButtons) {
      button.click();
    }
    await waitFor(doc, () => sidebarRowFor(threadId, doc), 800);
    if (sidebarRowFor(threadId, doc)) {
      break;
    }
    if (sidebar.querySelectorAll("[data-row-key]").length <= before) {
      break;
    }
  }
  return sidebarRowFor(threadId, doc);
}

async function ensureSidebarRow(threadId, doc, parentThreadId, workspaceKey = "", workspaceTitle = "") {
  let row = sidebarRowFor(threadId, doc);
  if (row) {
    return row;
  }
  if (parentThreadId) {
    const parent = sidebarRowFor(parentThreadId, doc);
    const toggle = parent?.querySelector("[data-thread-icon-toggle]");
    if (toggle && toggle.getAttribute("aria-expanded") === "false") {
      toggle.click();
      row = await waitFor(doc, () => sidebarRowFor(threadId, doc), 1000);
    }
  }
  if (row) {
    return row;
  }
  return expandWorkspaceToFind(threadId, doc, workspaceKey, workspaceTitle);
}

function controlLabel(node) {
  return `${node.getAttribute?.("aria-label") || ""} ${node.getAttribute?.("title") || ""}`.trim();
}

function isDrawn(node) {
  const rect = node.getBoundingClientRect?.();
  return Boolean(rect && rect.width > 0 && rect.height > 0);
}

/**
 * A collapsed phone drawer keeps every row mounted but slides the whole region
 * off-screen and hides it, so anything the host renders inside it — menus
 * included — stays invisible. Without a sidebar there is nothing to reveal.
 */
function sidebarShown(doc) {
  const sidebar = doc?.querySelector?.(SIDEBAR);
  if (!sidebar) {
    return false;
  }
  const rect = sidebar.getBoundingClientRect?.();
  if (
    rect &&
    (rect.width <= 0 ||
      rect.height <= 0 ||
      rect.right <= 0 ||
      // A desktop sidebar can collapse to a narrow rail, while the Web shell
      // also allows a compact 132px sidebar; only the rail counts as hidden.
      (rect.width < 100 && rect.right > 0))
  ) {
    return false;
  }
  const style = viewOf(doc)?.getComputedStyle?.(sidebar);
  if (
    style &&
    (style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse")
  ) {
    return false;
  }
  return !sidebar.closest?.('[hidden], [aria-hidden="true"]');
}

function sidebarControl(doc, patterns) {
  return (
    [...doc.querySelectorAll('button, [role="button"], a')].find(
      (node) => patterns.some((pattern) => pattern.test(controlLabel(node))) && isDrawn(node),
    ) || null
  );
}

/** Expands a collapsed sidebar so the host menu it renders becomes visible. */
export async function revealSidebar(doc = globalThis.document) {
  if (sidebarShown(doc)) {
    return false;
  }
  const control = sidebarControl(doc, SIDEBAR_SHOW_LABELS);
  if (!control) {
    return false;
  }
  control.click();
  await waitFor(doc, () => sidebarShown(doc), 1000);
  return sidebarShown(doc);
}

/** Puts a sidebar we expanded ourselves back the way the user left it. */
export async function concealSidebar(doc = globalThis.document) {
  if (!sidebarShown(doc)) {
    return;
  }
  const control = sidebarControl(doc, SIDEBAR_HIDE_LABELS);
  if (!control) {
    return;
  }
  control.click();
  await waitFor(doc, () => !sidebarShown(doc), 800);
}

/**
 * Runs `onClosed` once the host menu we just opened has gone away again, so a
 * drawer opened only to show it does not stay covering the board.
 */
function whenMenuClosed(doc, onClosed, appearTimeoutMs = 1500, timeoutMs = 120000) {
  const view = viewOf(doc);
  const start = view?.setInterval ? view.setInterval.bind(view) : setInterval;
  const stop = view?.clearInterval ? view.clearInterval.bind(view) : clearInterval;
  const started = Date.now();
  let seen = false;
  const timer = start(() => {
    const open = [...doc.querySelectorAll('[role="menu"]')].some((menu) => menuVisible(menu));
    if (open) {
      seen = true;
      return;
    }
    const elapsed = Date.now() - started;
    if ((seen && elapsed >= 300) || (!seen && elapsed >= appearTimeoutMs) || elapsed >= timeoutMs) {
      stop(timer);
      onClosed();
    }
  }, 150);
}

/** Opens the host's own thread menu (pin, rename, fork, archive, ...) at a point. */
export async function openThreadMenu(
  threadId,
  point,
  doc = globalThis.document,
  parentThreadId = "",
  workspaceKey = "",
  workspaceTitle = "",
  anchor = null,
) {
  const revealed = await revealSidebar(doc);
  const row = await ensureSidebarRow(threadId, doc, parentThreadId, workspaceKey, workspaceTitle);
  if (!row) {
    if (revealed) {
      await concealSidebar(doc);
    }
    return false;
  }
  if (revealed) {
    await new Promise((resolve) => {
      const view = viewOf(doc);
      (view?.setTimeout || setTimeout)(resolve, 260);
    });
  }
  const anchorNode = typeof anchor === "function" ? anchor() : anchor;
  let at = point;
  if (anchorNode?.isConnected) {
    let rect = anchorNode.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      rect = anchorNode.closest?.("[data-row-key], .pb-row")?.getBoundingClientRect() || rect;
    }
    if (rect.width || rect.height) {
      at = { x: rect.right - 12, y: rect.bottom + 4 };
    }
  }
  dispatchThreadMenu(row, at, doc);
  if (revealed) {
    whenMenuClosed(doc, () => {
      void concealSidebar(doc);
    });
  }
  return true;
}

/** Opens the host's own group menu (pin, rename, delete) at a point. */
async function ensureGroupRowForMenu(roomId, doc) {
  const row = groupSidebarRowFor(roomId, doc);
  if (row) {
    return row;
  }
  const sidebar = doc.querySelector(SIDEBAR);
  const heading = sidebar?.querySelector('[data-row-key="section:groups"]');
  if (heading && heading.getAttribute("aria-expanded") === "false") {
    heading.click();
    return waitFor(doc, () => groupSidebarRowFor(roomId, doc), 900);
  }
  return groupSidebarRowFor(roomId, doc);
}

export async function openGroupMenu(roomId, point, doc = globalThis.document) {
  const revealed = await revealSidebar(doc);
  const row = await ensureGroupRowForMenu(roomId, doc);
  if (!row) {
    if (revealed) {
      await concealSidebar(doc);
    }
    return false;
  }
  dispatchThreadMenu(row, point, doc);
  if (revealed) {
    whenMenuClosed(doc, () => {
      void concealSidebar(doc);
    });
  }
  return true;
}

function dispatchThreadMenu(row, point, doc) {
  const view = viewOf(doc);
  const x = Number(point?.x) || 0;
  const y = Number(point?.y) || 0;
  row.dispatchEvent(
    new view.MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      composed: true,
      view,
      clientX: x,
      clientY: y,
      screenX: (Number(view.screenX) || 0) + x,
      screenY: (Number(view.screenY) || 0) + y,
      button: 2,
      buttons: 2,
    }),
  );
}

function menuVisible(menu) {
  if (!menu || !menu.isConnected) {
    return false;
  }
  if (menu.hidden || menu.getAttribute("aria-hidden") === "true") {
    return false;
  }
  if (menu.closest?.('[hidden], [aria-hidden="true"]')) {
    return false;
  }
  const view = viewOf(menu.ownerDocument || {});
  let style = null;
  try {
    style = view?.getComputedStyle ? view.getComputedStyle(menu) : null;
  } catch {
    style = null;
  }
  if (
    style &&
    (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")
  ) {
    return false;
  }
  const rect = menu.getBoundingClientRect?.();
  if (rect && rect.width <= 0 && rect.height <= 0) {
    return false;
  }
  return true;
}

function menuSignature(menu) {
  return menuButtons(menu)
    .map((button) => `${menuButtonText(button)}|${button.getAttribute("aria-label") || ""}`)
    .join("\u0001");
}

function activateMenuButton(target, doc) {
  const view = viewOf(doc);
  const rect = target.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
  const x = Number(rect.left) + Number(rect.width) / 2;
  const y = Number(rect.top) + Number(rect.height) / 2;
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view,
    clientX: x,
    clientY: y,
    screenX: (Number(view.screenX) || 0) + x,
    screenY: (Number(view.screenY) || 0) + y,
    button: 0,
    buttons: 1,
  };
  for (const type of ["pointerover", "pointerdown", "pointerup"]) {
    try {
      const EventCtor =
        typeof view.PointerEvent === "function" ? view.PointerEvent : view.MouseEvent;
      target.dispatchEvent(
        new EventCtor(type, {
          ...init,
          ...(EventCtor === view.PointerEvent
            ? { pointerId: 1, pointerType: "mouse", isPrimary: true }
            : {}),
        }),
      );
    } catch {
      target.dispatchEvent(new view.MouseEvent(type, init));
    }
  }
  target.click();
}

async function runMenuAction(row, action, point, doc, timeoutMs) {
  const beforeMenus = new Map(
    [...doc.querySelectorAll('[role="menu"]')].map((menu) => [
      menu,
      { visible: menuVisible(menu), signature: menuSignature(menu) },
    ]),
  );
  const hide = doc.createElement("style");
  hide.textContent = '[role="menu"]{opacity:0!important;pointer-events:none!important;}';
  doc.head?.append(hide);
  try {
    dispatchThreadMenu(row, point, doc);
    const started = Date.now();
    let menus = [];
    while (Date.now() - started <= timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      menus = [...doc.querySelectorAll('[role="menu"]')].filter(menuVisible);
      const changed = menus.filter((menu) => {
        const previous = beforeMenus.get(menu);
        return !previous || !previous.visible || previous.signature !== menuSignature(menu);
      });
      for (const menu of changed) {
        const target = menuButtons(menu).find((button) => matchesAction(button, action));
        if (target) {
          activateMenuButton(target, doc);
          return { opened: true, clicked: true };
        }
      }
    }
    const view = viewOf(doc);
    const targets = new Set([doc.activeElement, ...menus, doc].filter(Boolean));
    for (const target of targets) {
      const event = new view.KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent?.(event);
    }
    return { opened: true, clicked: false };
  } finally {
    hide.remove();
  }
}

/** Opens the native thread menu and clicks one of its items, if it appears. */
export async function runNativeThreadAction(
  threadId,
  action,
  point,
  doc = globalThis.document,
  timeoutMs = 600,
  parentThreadId = "",
  workspaceKey = "",
  workspaceTitle = "",
) {
  const revealed = await revealSidebar(doc);
  try {
    const row = await ensureSidebarRow(threadId, doc, parentThreadId, workspaceKey, workspaceTitle);
    if (!row) {
      return { opened: false, clicked: false };
    }
    return await runMenuAction(row, action, point, doc, timeoutMs);
  } finally {
    if (revealed) {
      await concealSidebar(doc);
    }
  }
}

/** Opens the native group menu and clicks one of its items, if it appears. */
export async function runNativeGroupAction(
  roomId,
  action,
  point,
  doc = globalThis.document,
  timeoutMs = 600,
) {
  const revealed = await revealSidebar(doc);
  try {
    const row = await ensureGroupRowForMenu(roomId, doc);
    if (!row) {
      return { opened: false, clicked: false };
    }
    return await runMenuAction(row, action, point, doc, timeoutMs);
  } finally {
    if (revealed) {
      await concealSidebar(doc);
    }
  }
}

function pinnedRowFor(threadId, section) {
  const value = attributeValue(threadId);
  return (
    section.querySelector(`[data-row-key="session:${value}"][data-thread-depth="0"]`) ||
    section.querySelector(`[data-row-key="recent:${value}"][data-thread-depth="0"]`)
  );
}

/**
 * Moves one pinned Thread relative to another by driving the sidebar's own
 * drag-and-drop, so the host stays the single writer of pinned order.
 */
export async function reorderSidebarPinnedSession(
  sourceId,
  targetId,
  position,
  doc = globalThis.document,
  timeoutMs = 900,
) {
  if (!doc || !sourceId || !targetId || sourceId === targetId) {
    return false;
  }
  const section = doc.querySelector(`${SIDEBAR} [data-sidebar-pinned]`);
  if (!section) {
    return false;
  }
  const source = pinnedRowFor(sourceId, section);
  const target = pinnedRowFor(targetId, section);
  if (!source || !target) {
    return false;
  }
  const view = viewOf(doc);
  const DragEventCtor = view?.DragEvent || globalThis.DragEvent;
  const DataTransferCtor = view?.DataTransfer || globalThis.DataTransfer;
  const dataTransfer =
    typeof DataTransferCtor === "function"
      ? new DataTransferCtor()
      : {
          effectAllowed: "move",
          dropEffect: "move",
          setData() {},
          getData() {
            return "";
          },
        };
  const rect = target.getBoundingClientRect();
  const x = Number(rect.left) + Number(rect.width) / 2;
  const y = position === "after" ? Number(rect.bottom) - 2 : Number(rect.top) + 2;
  const fire = (node, type) => {
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
    };
    let event = null;
    if (typeof DragEventCtor === "function") {
      try {
        event = new DragEventCtor(type, { ...init, dataTransfer });
      } catch {
        event = null;
      }
    }
    if (!event) {
      event = new view.MouseEvent(type, init);
    }
    if (event.dataTransfer !== dataTransfer) {
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    }
    if (type === "drop" || type === "dragover") {
      dataTransfer.dropEffect = "move";
    }
    node.dispatchEvent(event);
  };
  const findCurrentRow = (id, fallback) => {
    const sectionNow = doc.querySelector(`${SIDEBAR} [data-sidebar-pinned]`);
    const inSection = sectionNow ? pinnedRowFor(id, sectionNow) : null;
    if (inSection) {
      return inSection;
    }
    const value = attributeValue(id);
    const elsewhere =
      doc.querySelector(`${SIDEBAR} [data-row-key="session:${value}"]`) ||
      doc.querySelector(`${SIDEBAR} [data-row-key="recent:${value}"]`);
    if (elsewhere) {
      return elsewhere;
    }
    return fallback?.isConnected ? fallback : null;
  };
  let dragStarted = false;
  let dragEnded = false;
  const endDrag = () => {
    if (!dragStarted || dragEnded) {
      return;
    }
    dragEnded = true;
    const sourceNow = findCurrentRow(sourceId, source);
    if (sourceNow) {
      fire(sourceNow, "dragend");
    }
  };
  try {
    dragStarted = true;
    fire(source, "dragstart");
    await new Promise((resolve) => setTimeout(resolve, 120));
    const targetNow = findCurrentRow(targetId, target);
    if (targetNow) {
      fire(targetNow, "dragover");
      await new Promise((resolve) => setTimeout(resolve, 120));
      fire(targetNow, "drop");
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
    endDrag();
    const settled = await waitFor(
      doc,
      () => {
        const state = sidebarPinnedState(doc);
        if (!state.available) {
          return false;
        }
        const sourceIndex = state.ids.indexOf(sourceId);
        const targetIndex = state.ids.indexOf(targetId);
        return (
          sourceIndex >= 0 &&
          targetIndex >= 0 &&
          (position === "after"
            ? sourceIndex === targetIndex + 1
            : sourceIndex === targetIndex - 1)
        );
      },
      timeoutMs,
    );
    return Boolean(settled);
  } finally {
    endDrag();
  }
}

/** Starts a session in the sidebar workspace whose row shows this cwd's name. */
export async function startSessionInWorkspace(
  cwd,
  doc = globalThis.document,
  label = "",
  workspaces = [],
) {
  const normalizedCwd = normalizePath(cwd).toLowerCase();
  const base = baseName(normalizePath(cwd)).toLowerCase();
  const labelText = String(label || "").trim();
  const names = [labelText, base].filter(Boolean);
  if (!doc || !normalizedCwd) {
    return false;
  }
  const workspaceId = Array.isArray(workspaces)
    ? workspaces.find((item) => normalizePath(item?.path).toLowerCase() === normalizedCwd)
        ?.workspaceId || ""
    : "";
  const findRow = () => {
    const rows = [...doc.querySelectorAll(`${SIDEBAR} [data-row-key^="workspace:"]`)];
    const exact = rows.filter((row) => {
      const key = normalizePath(
        (row.getAttribute("data-row-key") || "").slice("workspace:".length),
      );
      if (workspaceId && key === workspaceId) {
        return true;
      }
      return key.toLowerCase() === normalizedCwd;
    });
    if (exact.length) {
      return exact.find((item) => item.querySelector(NEW_SESSION)) || exact[0];
    }
    const matches = rows.filter((row) => {
      const texts = [];
      for (const node of row.querySelectorAll(
        'span, [data-workspace-title], [class*="title" i], [class*="label" i]',
      )) {
        const text = (node.textContent || "").replace(/\s+/gu, " ").trim();
        if (text) {
          texts.push(text);
        }
      }
      for (const node of row.childNodes) {
        if (node.nodeType === 3) {
          const text = (node.textContent || "").replace(/\s+/gu, " ").trim();
          if (text) {
            texts.push(text);
          }
        }
      }
      if (!texts.length) {
        const text = (row.textContent || "").replace(/\s+/gu, " ").trim();
        if (text) {
          texts.push(text);
        }
      }
      return names.some((name) => {
        const target = name.toLowerCase();
        return texts.some((text) => {
          const normalized = text.toLowerCase();
          if (normalized === target) {
            return true;
          }
          return normalized.replace(/\s*[·•]?\s*\d+\s*$/u, "").trim() === target;
        });
      });
    });
    return matches.find((item) => item.querySelector(NEW_SESSION)) || matches[0] || null;
  };
  let row = findRow();
  if (!row) {
    // Workspace rows only render while the sidebar's Workspaces section is
    // expanded; open it first, then wait for React to render the rows.
    const section = doc.querySelector(`${SIDEBAR} [data-row-key="section:workspaces"]`);
    if (section && section.getAttribute("aria-expanded") !== "true") {
      section.click();
      row = await waitFor(doc, findRow, 800);
    }
  }
  if (!row) {
    // The Workspaces section may cap its rows behind "Show all workspaces"
    // (data-row-key="overflow:workspaces"); reveal the rest before scrolling.
    const overflow = doc.querySelector(`${SIDEBAR} [data-row-key="overflow:workspaces"]`);
    if (overflow) {
      overflow.click();
      row = await waitFor(doc, findRow, 800);
    }
  }
  if (!row) {
    const scroller = sidebarScroller(doc);
    if (scroller) {
      const original = scroller.scrollTop;
      const step = Math.max(160, Math.floor(scroller.clientHeight * 0.75));
      const limit = Math.min(scroller.scrollHeight - scroller.clientHeight, 12000);
      for (let top = 0; top <= limit; top += step) {
        scroller.scrollTop = top;
        await nextFrame(doc);
        row = findRow() || (await waitFor(doc, findRow, 40));
        if (row) {
          break;
        }
      }
      if (!row) {
        scroller.scrollTop = original;
      }
    }
  }
  const button = row?.querySelector(NEW_SESSION);
  if (!button) {
    return false;
  }
  button.click();
  return true;
}

/**
 * Starts a project-less session from the sidebar's global new-session entry.
 * The host allocates its own directory (the "no-project session" setting), so
 * callers must not pass a workspace cwd.
 */
export function startProjectlessSession(doc = globalThis.document) {
  if (!doc) {
    return false;
  }
  const buttons = [...doc.querySelectorAll(`${SIDEBAR} ${NEW_SESSION}`)];
  const button = buttons.find(
    (item) =>
      !item.closest('[data-row-key^="workspace:"], [data-row-key="section:workspaces"]'),
  );
  if (!button) {
    return false;
  }
  button.click();
  return true;
}

function sidebarScroller(doc) {
  const sidebar = doc.querySelector(SIDEBAR);
  if (!sidebar) {
    return null;
  }
  const view = viewOf(doc);
  const overflow = (node) => {
    const style = view?.getComputedStyle ? view.getComputedStyle(node) : null;
    const value = style?.overflowY || "";
    return value === "auto" || value === "scroll" || value === "overlay";
  };
  const candidates = [sidebar, ...sidebar.querySelectorAll("*")];
  for (const node of candidates) {
    if (node.scrollHeight > node.clientHeight + 16 && overflow(node)) {
      return node;
    }
  }
  return null;
}
