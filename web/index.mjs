/**
 * CH Web entry (`web`): adds "Project Board" to the host's left sidebar as a
 * main panel, and reuses the same board UI as the standalone page.
 */

import { mountBoard } from "../page.mjs";
import { concealSidebar, revealSidebar } from "../shared/native.mjs";
import { isMobileDevice, watchMobileEnabled } from "../shared/mobile.mjs";
import { extendedMessages } from "../shared/i18n.mjs";

const SIDEBAR_ICON =
  "data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22 fill=%22none%22 stroke=%22%23000%22 stroke-width=%221.35%22 stroke-linecap=%22round%22 stroke-linejoin=%22round%22%3E%3Crect x=%221.4%22 y=%222.4%22 width=%223.6%22 height=%2211.2%22 rx=%221%22/%3E%3Crect x=%226.2%22 y=%222.4%22 width=%223.6%22 height=%228%22 rx=%221%22/%3E%3Crect x=%2211%22 y=%222.4%22 width=%223.6%22 height=%229.6%22 rx=%221%22/%3E%3C/svg%3E";
const TITLES = new Set(["项目看板", "Project Board"]);
const MARK = "data-project-board-icon";

function detectColorScheme(doc) {
  const html = doc.documentElement;
  const body = doc.body;
  if (
    body?.hasAttribute("data-ds-dark-theme") ||
    html?.hasAttribute("data-ds-dark-theme") ||
    html?.getAttribute("data-theme") === "dark" ||
    body?.getAttribute("data-theme") === "dark" ||
    html?.classList.contains("dark") ||
    body?.classList.contains("dark")
  ) {
    return "dark";
  }
  const win = doc.defaultView;
  const scheme = html && win?.getComputedStyle ? win.getComputedStyle(html).colorScheme : "";
  if (scheme === "dark" || scheme === "light") {
    return scheme;
  }
  return win?.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dark" : "light";
}

function detectLocale(doc) {
  const value = doc.documentElement?.lang || doc.defaultView?.navigator?.language || "en";
  return String(value).toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

// The host draws every extension main panel with the same 4-rect grid glyph and
// offers no icon option, so tag our panel's SVG and paint it with a CSS mask.
function decorateSidebar(doc) {
  const style = doc.createElement("style");
  style.textContent = `svg[${MARK}]{background:currentColor;-webkit-mask:url("${SIDEBAR_ICON}") center/contain no-repeat;mask:url("${SIDEBAR_ICON}") center/contain no-repeat}svg[${MARK}]>*{visibility:hidden}`;
  doc.head.append(style);
  const isGrid = (svg) =>
    svg.getAttribute("viewBox") === "0 0 16 16" &&
    svg.children.length === 4 &&
    [...svg.children].every((child) => child.tagName.toLowerCase() === "rect");
  const labelled = (svg) => {
    for (
      let node = svg.parentElement, depth = 0;
      node && depth < 4;
      node = node.parentElement, depth += 1
    ) {
      const label =
        node.getAttribute("aria-label") ?? node.getAttribute("title") ?? node.textContent;
      if (label && TITLES.has(label.trim())) {
        return true;
      }
      if (node.tagName === "NAV") {
        break;
      }
    }
    return false;
  };
  let frame = 0;
  const scan = () => {
    frame = 0;
    for (const svg of doc.querySelectorAll(`nav svg[viewBox="0 0 16 16"]:not([${MARK}])`)) {
      if (isGrid(svg) && labelled(svg)) {
        svg.setAttribute(MARK, "");
      }
    }
  };
  const observer = new MutationObserver(() => {
    frame ||= doc.defaultView.requestAnimationFrame(scan);
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  scan();
  return () => {
    observer.disconnect();
    if (frame) {
      doc.defaultView.cancelAnimationFrame(frame);
    }
    style.remove();
    for (const svg of doc.querySelectorAll(`svg[${MARK}]`)) {
      svg.removeAttribute(MARK);
    }
  };
}

function mountFloatingStatus(api) {
  const doc = globalThis.document;
  if (!doc?.body) {
    return;
  }
  const root = doc.createElement("div");
  root.className = "pb-float";
  root.setAttribute("role", "button");
  root.setAttribute("tabindex", "0");
  root.hidden = true;
  const empty = doc.createElement("div");
  empty.className = "pb-float-empty";
  empty.append(
    (() => {
      const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("width", "18");
      svg.setAttribute("height", "18");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.35");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      for (const [x, y, width, height] of [
        [1.4, 2.4, 3.6, 11.2],
        [6.2, 2.4, 3.6, 8],
        [11, 2.4, 3.6, 9.6],
      ]) {
        const rect = doc.createElementNS("http://www.w3.org/2000/svg", "rect");
        rect.setAttribute("x", String(x));
        rect.setAttribute("y", String(y));
        rect.setAttribute("width", String(width));
        rect.setAttribute("height", String(height));
        rect.setAttribute("rx", "1");
        svg.append(rect);
      }
      return svg;
    })(),
  );
  const card = doc.createElement("div");
  card.className = "pb-float-card";
  const rows = {
    waiting: doc.createElement("div"),
    running: doc.createElement("div"),
    unread: doc.createElement("div"),
  };
  for (const [kind, line] of Object.entries(rows)) {
    line.className = "pb-float-line";
    line.dataset.kind = kind;
    const dot = doc.createElement("span");
    dot.className = "pb-float-dot";
    const count = doc.createElement("span");
    count.className = "pb-float-count";
    line.append(dot, count);
    card.append(line);
  }
  root.append(empty, card);
  doc.body.append(root);

  let drag = null;
  let latestSummary = {};
  let lastSidebarUnread = null;
  let position = null;
  const applyScheme = () => {
    root.dataset.scheme = detectColorScheme(doc);
  };
  applyScheme();
  const observer = new MutationObserver(applyScheme);
  for (const node of [doc.documentElement, doc.body]) {
    if (node) {
      observer.observe(node, {
        attributes: true,
        attributeFilter: ["data-ds-dark-theme", "data-theme", "class"],
      });
    }
  }

  const labelsFor = (locale) => {
    const zh = !locale || locale.toLowerCase().startsWith("zh");
    return {
      waiting: zh ? "需要你" : "Needs you",
      running: zh ? "进行中" : "Running",
      unread: zh ? "已完成" : "Done",
      board: zh ? "打开项目看板" : "Open Project Board",
    };
  };

  const sidebarCompletedCount = () => {
    const sidebar = doc.querySelector('[data-cx-region="sidebar"]');
    if (!sidebar) {
      return lastSidebarUnread;
    }
    const rect = sidebar.getBoundingClientRect();
    const view = doc.defaultView;
    const style = view?.getComputedStyle ? view.getComputedStyle(sidebar) : null;
    if (
      rect.width < 160 ||
      rect.right <= 0 ||
      rect.height <= 0 ||
      (style && (style.display === "none" || style.visibility === "hidden"))
    ) {
      return lastSidebarUnread;
    }
    const ids = new Set();
    for (const row of sidebar.querySelectorAll(
      '[data-row-key^="session:"], [data-row-key^="recent:"]',
    )) {
      if (row.querySelector('[data-session-status="done"]')) {
        const key = row.getAttribute("data-row-key") || "";
        if (key) {
          ids.add(key);
        }
      }
    }
    let hidden = 0;
    for (const summary of sidebar.querySelectorAll(
      '[data-thread-summary] [data-thread-tree-activity="completed"]',
    )) {
      hidden += Number((summary.textContent.match(/\d+/) || [])[0]) || 0;
    }
    lastSidebarUnread = ids.size + hidden;
    return lastSidebarUnread;
  };

  const renderCounts = (summary) => {
    const incoming = summary || {};
    const next = incoming.unavailable
      ? {
          ...(latestSummary || {}),
          ...(Object.prototype.hasOwnProperty.call(incoming, "floatingStatus")
            ? { floatingStatus: incoming.floatingStatus }
            : {}),
          unavailable: true,
        }
      : incoming;
    latestSummary = next;
    const labels = labelsFor(detectLocale(doc));
    if (next.floatingStatus === false) {
      root.hidden = true;
      return;
    }
    const sidebarUnread = sidebarCompletedCount();
    const values = {
      waiting: Math.max(0, Number(next.waiting) || 0),
      running: Math.max(0, Number(next.running) || 0),
      unread:
        sidebarUnread === null
          ? Math.max(0, Number(next.unread) || 0)
          : sidebarUnread,
    };
    let total = 0;
    for (const kind of ["waiting", "running", "unread"]) {
      const count = values[kind];
      const line = rows[kind];
      line.hidden = count === 0;
      line.querySelector(".pb-float-count").textContent = String(count);
      line.title = `${labels[kind]} ${count}`;
      total += count;
    }
    root.hidden = false;
    root.dataset.empty = total === 0 ? "true" : "false";
    root.title = total === 0 ? labels.board : "";
    root.setAttribute(
      "aria-label",
      total === 0
        ? labels.board
        : `${labels.running} ${values.running} · ${labels.waiting} ${values.waiting} · ${labels.unread} ${values.unread}`,
    );
  };

  const refresh = async () => {
    if (doc.hidden) {
      return;
    }
    try {
      const summary = await api.backend.invoke("board.summary");
      renderCounts(summary || {});
    } catch {
      // Keep the last known summary when the Host briefly rejects the read.
    }
  };

  const navButtons = () => {
    const sidebar = doc.querySelector('[data-cx-region="sidebar"]');
    if (!sidebar) {
      return [];
    }
    return [...sidebar.querySelectorAll("button, a, [role=button]")].filter((node) =>
      /项目看板|Project Board/iu.test(node.getAttribute("aria-label") || node.textContent || ""),
    );
  };

  const boardOpen = () => {
    const root = doc.querySelector(".pb-root");
    if (root && !root.closest('[hidden], [aria-hidden="true"]')) {
      return true;
    }
    return navButtons().some((node) => node.getAttribute("aria-current") === "page");
  };

  const settle = (predicate, timeoutMs = 500) =>
    new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        if (predicate() || Date.now() - started >= timeoutMs) {
          resolve(predicate());
          return;
        }
        window.setTimeout(tick, 30);
      };
      tick();
    });

  const pressEscape = () => {
    const view = doc.defaultView || window;
    for (const target of [doc.activeElement, doc.body, doc]) {
      target?.dispatchEvent?.(
        new view.KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  };

  /**
   * One tap opens the board, the next one leaves it. The host row toggles on
   * click, so it is tried first; every step is verified because a phone drawer
   * can keep the row off-screen, where its handler may not answer.
   */
  const toggleBoard = async () => {
    const wasOpen = boardOpen();
    for (const nav of navButtons()) {
      nav.click();
      if (await settle(() => boardOpen() !== wasOpen)) {
        return;
      }
    }
    if (wasOpen) {
      // A phone has no physical Escape key, and a hidden drawer row may not
      // answer; close through the visible drawer row as the last resort.
      pressEscape();
      if (await settle(() => !boardOpen(), 300)) {
        return;
      }
    }
    const revealed = await revealSidebar(doc);
    if (!revealed) {
      return;
    }
    for (const nav of navButtons()) {
      nav.click();
      if (await settle(() => boardOpen() !== wasOpen)) {
        break;
      }
    }
    await concealSidebar(doc);
  };

  const applyPosition = () => {
    if (!position) {
      root.style.removeProperty("left");
      root.style.removeProperty("top");
      root.style.removeProperty("right");
      root.style.removeProperty("bottom");
      return;
    }
    const width = root.offsetWidth || 110;
    const height = root.offsetHeight || 70;
    position.x = Math.min(Math.max(8, position.x), Math.max(8, window.innerWidth - width - 8));
    position.y = Math.min(Math.max(8, position.y), Math.max(8, window.innerHeight - height - 8));
    root.style.left = `${position.x}px`;
    root.style.top = `${position.y}px`;
    root.style.right = "auto";
    root.style.bottom = "auto";
  };

  const savePosition = () => {
    if (!position) {
      return;
    }
    try {
      window.localStorage.setItem("project-board-float-position", JSON.stringify(position));
    } catch {
      // Position persistence is best-effort.
    }
  };

  root.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    const rect = root.getBoundingClientRect();
    drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: rect.left,
      top: rect.top,
      moved: false,
    };
    root.setPointerCapture?.(event.pointerId);
    root.classList.add("pb-float-dragging");
  });
  root.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.id) {
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) {
      return;
    }
    drag.moved = true;
    position = { x: drag.left + dx, y: drag.top + dy };
    applyPosition();
    event.preventDefault();
  });
  const finishDrag = (event, cancelled = false) => {
    if (!drag || event.pointerId !== drag.id) {
      return;
    }
    const moved = drag.moved;
    drag = null;
    root.classList.remove("pb-float-dragging");
    root.releasePointerCapture?.(event.pointerId);
    if (cancelled) {
      return;
    }
    if (moved) {
      savePosition();
      return;
    }
    void toggleBoard();
  };
  root.addEventListener("pointerup", (event) => finishDrag(event));
  root.addEventListener("pointercancel", (event) => finishDrag(event, true));
  root.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void toggleBoard();
    }
  });
  window.addEventListener("resize", applyPosition);

  try {
    const stored = window.localStorage.getItem("project-board-float-position");
    const parsed = stored ? JSON.parse(stored) : null;
    if (parsed && typeof parsed === "object") {
      position = {
        x: Number(parsed.x) || 0,
        y: Number(parsed.y) || 0,
      };
      applyPosition();
    }
  } catch {
    // Ignore an unreadable stored position.
  }

  let sidebarRefreshTimer = 0;
  const sidebar = doc.querySelector('[data-cx-region="sidebar"]');
  const sidebarObserver = new MutationObserver(() => {
    if (sidebarRefreshTimer) {
      return;
    }
    sidebarRefreshTimer = window.setTimeout(() => {
      sidebarRefreshTimer = 0;
      renderCounts(latestSummary);
    }, 80);
  });
  if (sidebar) {
    sidebarObserver.observe(sidebar, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-session-status"],
    });
  }

  void refresh();
  const interval = window.setInterval(refresh, 2000);
  doc.addEventListener("visibilitychange", refresh);
  api.track(() => {
    window.clearInterval(interval);
    doc.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("resize", applyPosition);
    window.clearTimeout(sidebarRefreshTimer);
    sidebarObserver.disconnect();
    observer.disconnect();
    root.remove();
  });
}

export async function activate(api) {
  if (!isMobileDevice()) {
    return activateBoard(api);
  }
  let disposeBoard = null;
  let errorNode = null;
  let stopWatch = null;
  let disposed = false;
  const clearError = () => {
    errorNode?.remove();
    errorNode = null;
  };
  const showError = (kind, retry) => {
    clearError();
    if (typeof document === "undefined" || !document.body) {
      return;
    }
    const messages = extendedMessages(api.locale || detectLocale(document));
    const node = document.createElement("div");
    node.className = "pb-mobile-disabled pb-mobile-error";
    node.setAttribute("role", "status");
    node.setAttribute("aria-live", "polite");
    node.textContent = `${
      kind === "settings" ? messages.mobileSettingsFailed : messages.mobileLoadFailed
    } `;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pb-mobile-retry";
    button.textContent = messages.retry;
    button.addEventListener("click", retry);
    node.append(button);
    document.body.append(node);
    errorNode = node;
  };
  const disposeActive = () => {
    const dispose = disposeBoard;
    disposeBoard = null;
    if (!dispose) {
      return;
    }
    try {
      dispose();
    } catch {
      // Each tracked disposer already guards its own errors.
    }
  };
  const apply = (enabled, unavailable) => {
    if (disposed || api.signal.aborted) {
      return;
    }
    if (unavailable) {
      disposeActive();
      showError("settings", () => {
        if (disposed || api.signal.aborted) {
          return;
        }
        stopWatch?.();
        stopWatch = null;
        void beginWatch();
      });
      return;
    }
    if (enabled === Boolean(disposeBoard)) {
      if (enabled) {
        clearError();
      }
      return;
    }
    if (!enabled) {
      clearError();
      disposeActive();
      return;
    }
    clearError();
    const controller = new window.AbortController();
    const disposers = [];
    let released = false;
    const dispose = () => {
      if (released) {
        return;
      }
      released = true;
      try {
        controller.abort();
      } catch {
        // Ignore abort failures while tearing down.
      }
      for (const release of disposers.splice(0).reverse()) {
        try {
          release();
        } catch {
          // One failing disposer must not block the rest of cleanup.
        }
      }
    };
    disposeBoard = dispose;
    const track = (release) => {
      if (released) {
        try {
          release();
        } catch {
          // Already released; ignore late cleanup failures.
        }
        return;
      }
      disposers.push(release);
    };
    let result;
    try {
      result = activateBoard({ ...api, signal: controller.signal, track });
    } catch (error) {
      result = Promise.reject(error);
    }
    Promise.resolve(result).catch(() => {
      if (disposed || controller.signal.aborted || api.signal.aborted) {
        return;
      }
      dispose();
      if (disposeBoard === dispose) {
        disposeBoard = null;
      }
      showError("error", () => apply(true));
    });
  };
  const beginWatch = async () => {
    const stop = await watchMobileEnabled(api.storage, api.signal, apply);
    if (disposed || api.signal.aborted) {
      stop();
      return;
    }
    stopWatch = stop;
  };
  await beginWatch();
  if (disposed) {
    return;
  }
  if (api.signal.aborted) {
    stopWatch?.();
    stopWatch = null;
    disposeActive();
    clearError();
    return;
  }
  api.track(() => {
    disposed = true;
    stopWatch?.();
    stopWatch = null;
    disposeActive();
    clearError();
  });
}

async function activateBoard(api) {
  const clientId = (() => {
    try {
      return globalThis.crypto.randomUUID();
    } catch {
      return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
  })();
  globalThis.__projectBoardClientId = clientId;
  api.track(() => {
    if (globalThis.__projectBoardClientId === clientId) {
      delete globalThis.__projectBoardClientId;
    }
  });

  let threadTree = null;
  const threadTreeListeners = new Set();
  const activityListeners = new Set();
  const viewedThreads = new Map();
  const activityStates = new Map();
  let activityFingerprint = null;
  const viewedCompletions = new Map();
  let viewedCompletionInFlight = false;
  const markViewedCompletion = async (activity) => {
    const session = api.session?.getActive?.();
    if (!session?.id || session.running || document.hidden || viewedCompletionInFlight) {
      return;
    }
    const notice = (activity?.notifications || [])
      .filter((item) =>
        item.threadId === session.id &&
        (item.kind === "completed" || item.kind === "failed") &&
        typeof item.key === "string" && item.key,
      )
      .sort((left, right) => Number(right.revision) - Number(left.revision))[0];
    if (!notice || viewedCompletions.get(session.id) === notice.key) {
      return;
    }
    viewedCompletionInFlight = true;
    try {
      const result = await api.backend.invoke("board.markSeen", {
        threadIds: [session.id],
        completionKeys: { [session.id]: notice.key },
      });
      if (result?.marked !== true) {
        return;
      }
      viewedCompletions.set(session.id, notice.key);
      for (const listener of [...activityListeners]) {
        try {
          listener();
        } catch {
          // One panel listener must not block activity updates.
        }
      }
    } catch {
      // Retry on the next activity refresh.
    } finally {
      viewedCompletionInFlight = false;
    }
  };
  const notifyThreadTree = (tree) => {
    for (const listener of [...threadTreeListeners]) {
      try {
        listener(tree);
      } catch {
        // One panel listener failing must not break the others.
      }
    }
  };
  if (api.threads && typeof api.threads.watchTree === "function") {
    const stop = api.threads.watchTree((tree) => {
      for (const [id, node] of Object.entries(tree?.nodes || {})) {
        const previous = threadTree?.nodes?.[id]?.status;
        if (node.status === "running" && previous && previous !== "running") {
          viewedThreads.delete(id);
        }
      }
      threadTree = tree;
      notifyThreadTree(tree);
    });
    if (typeof stop === "function") {
      api.track(stop);
    }
  }

  let activityInFlight = false;
  const refreshActivity = async () => {
    if (activityInFlight || document.hidden || api.signal.aborted) {
      return;
    }
    activityInFlight = true;
    try {
      const activity = await api.backend.invoke("activity");
      if (!activity || !Array.isArray(activity.sessions) || api.signal.aborted) {
        return;
      }
      for (const item of activity.sessions) {
        const previous = activityStates.get(item.threadId);
        if (item.state === "running" && previous && previous !== "running") {
          viewedThreads.delete(item.threadId);
        }
        activityStates.set(item.threadId, item.state);
      }
      void markViewedCompletion(activity);
      const fingerprint = JSON.stringify({
        epoch: activity.epoch || "",
        sessions: activity.sessions
          .map((item) => [item.threadId, item.state])
          .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
        notifications: (activity.notifications || [])
          .map((item) => [item.threadId, item.kind, item.key])
          .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
      });
      if (fingerprint !== activityFingerprint) {
        activityFingerprint = fingerprint;
        for (const listener of [...activityListeners]) {
          try {
            listener();
          } catch {
            // One panel listener must not block activity updates.
          }
        }
      }
    } catch {
      // Keep the previous state until the next successful activity read.
    } finally {
      activityInFlight = false;
    }
  };
  if (api.session && typeof api.session.onChange === "function") {
    const rememberViewedSession = (session) => {
      if (session?.id && session.running) {
        viewedThreads.delete(session.id);
      }
      if (session?.id && !session.running && !document.hidden) {
        viewedThreads.set(session.id, Date.now());
        void refreshActivity();
      }
    };
    const stop = api.session.onChange(rememberViewedSession);
    rememberViewedSession(api.session.getActive());
    if (typeof stop === "function") {
      api.track(stop);
    }
  }
  void refreshActivity();
  const activityTimer = window.setInterval(refreshActivity, 2000);
  api.track(() => window.clearInterval(activityTimer));

  const dispose = api.panels.register({
    id: "project-board",
    title: { en: "Project Board", "zh-CN": "项目看板" },
    placement: "main",
    async render(container, panelSignal) {
      const doc = container.ownerDocument;
      const win = doc.defaultView;
      const schemeListeners = new Set();
      const localeListeners = new Set();
      let scheme = detectColorScheme(doc);
      let locale = detectLocale(doc);
      const sync = () => {
        const nextScheme = detectColorScheme(doc);
        if (nextScheme !== scheme) {
          scheme = nextScheme;
          for (const listener of schemeListeners) {
            listener(scheme);
          }
        }
        const nextLocale = detectLocale(doc);
        if (nextLocale !== locale) {
          locale = nextLocale;
          for (const listener of localeListeners) {
            listener(locale);
          }
        }
      };
      const observer = new MutationObserver(sync);
      for (const node of [doc.documentElement, doc.body]) {
        if (node) {
          observer.observe(node, {
            attributes: true,
            attributeFilter: ["data-ds-dark-theme", "data-theme", "class", "lang"],
          });
        }
      }
      win?.matchMedia?.("(prefers-color-scheme: dark)")?.addEventListener?.("change", sync, {
        signal: panelSignal,
      });

      const pageApi = {
        id: "project-board",
        apiVersion: 1,
        hostTarget: "web",
        clientId,
        get locale() {
          return locale;
        },
        onLocaleChange(listener) {
          localeListeners.add(listener);
          return () => localeListeners.delete(listener);
        },
        get colorScheme() {
          return scheme;
        },
        onColorSchemeChange(listener) {
          schemeListeners.add(listener);
          return () => schemeListeners.delete(listener);
        },
        signal: panelSignal,
        viewedThreads,
        openThread: api.navigate ? (threadId) => api.navigate.openThread(threadId) : undefined,
        assets: {
          async url(path) {
            return api.assets.url(path);
          },
        },
        storage: api.storage,
        backend: {
          invoke(method, params) {
            return api.backend.invoke(method, params);
          },
        },
        threadTree: {
          onChange(listener) {
            threadTreeListeners.add(listener);
            if (threadTree) {
              try {
                listener(threadTree);
              } catch {
                // A replay failure must not break panel mounting.
              }
            }
            return () => threadTreeListeners.delete(listener);
          },
        },
        activity: {
          onChange(listener) {
            activityListeners.add(listener);
            return () => activityListeners.delete(listener);
          },
        },
      };

      container.style.height = "100%";
      let unmount;
      try {
        unmount = await mountBoard(container, pageApi);
      } catch (error) {
        observer.disconnect();
        throw error;
      }
      return () => {
        observer.disconnect();
        unmount();
      };
    },
  });
  api.track(dispose);
  mountFloatingStatus(api);

  // The standalone page has no navigate API and leaves open requests in the
  // backend; this web entry owns api.navigate.openThread and performs them.
  if (api.backend) {
    const win = typeof window !== "undefined" ? window : undefined;
    let polling = false;
    const timer = win?.setInterval(async () => {
      if (polling) {
        return;
      }
      polling = true;
      try {
        const result = await api.backend.invoke("board.takeOpen", { clientId });
        const threadId = result?.threadId;
        if (typeof threadId === "string" && threadId) {
          if (api.navigate) {
            await api.navigate.openThread(threadId);
          } else if (win) {
            win.location.assign(`/?session=${encodeURIComponent(threadId)}`);
          }
        }
      } catch {
        // Backend or navigation may be unavailable while the host is restarting.
      } finally {
        polling = false;
      }
    }, 200);
    if (timer !== undefined) {
      api.track(() => win.clearInterval(timer));
    }
  }

  if (typeof document !== "undefined" && document.body) {
    api.track(decorateSidebar(document));
  }
}
