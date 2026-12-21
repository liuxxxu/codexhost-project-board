import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { activate } from "./web/index.mjs";
import { mount, mountBoard, reconcileHostPins } from "./page.mjs";
import { createRowWindow } from "./shared/row-window.mjs";
import { isMobileDevice, watchMobileEnabled } from "./shared/mobile.mjs";
import { activate as activateBackend } from "./backend.mjs";

function createWorld() {
  const dom = new JSDOM(
    `<!doctype html><html lang="zh-CN"><body>
      <nav>
        <a aria-label="项目看板">
          <svg viewBox="0 0 16 16"><rect></rect><rect></rect><rect></rect><rect></rect></svg>
        </a>
      </nav>
      <div id="panel"></div>
    </body></html>`,
    { url: "http://127.0.0.1:9999/", pretendToBeVisual: true },
  );
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.MouseEvent = window.MouseEvent;
  globalThis.MutationObserver = window.MutationObserver;
  return dom;
}

function snapshot() {
  const now = Date.now();
  return {
    generatedAt: now,
    sessions: [
      {
        id: "codex:w1",
        harnessId: "codex",
        nativeId: "w1",
        title: "Sidebar board thread",
        cwd: "/Users/me/Demo/sidebar",
        updatedAtMs: now,
        createdAtMs: now - 1000,
        archived: false,
        gitBranch: "main",
        state: "idle",
      },
    ],
    meta: {
      truncated: false,
      index: "adapters",
      adapters: [
        { adapter: "codex", root: "/Users/me/.codex", count: 1, total: 1, withCwd: 1, noCwd: 0 },
      ],
      unsupported: [],
      registry: [],
      workspaceRegistryAvailable: true,
      harnessIcons: {
        codex: { name: "Codex", icon: "data:image/svg+xml;base64,PHN2Zy8+" },
      },
      workspaces: [
        {
          path: "/Users/me/Demo/sidebar",
          title: "Sidebar Project",
          workspaceId: "w1",
          sessionIds: ["w1"],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    },
  };
}

test("mobile setting controls web entry", async () => {
  const dom = createWorld();
  Object.defineProperty(dom.window.navigator, "userAgent", {
    value: "Mozilla/5.0 (Linux; Android 14) Mobile",
    configurable: true,
  });
  const controller = new dom.window.AbortController();
  const disposers = [];
  const listeners = new Set();
  let panelCount = 0;
  const api = {
    signal: controller.signal,
    track: (dispose) => disposers.push(dispose),
    panels: {
      register: () => {
        panelCount += 1;
        return () => { panelCount -= 1; };
      },
    },
    storage: {
      get: async () => ({}),
      onChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    backend: { invoke: async () => ({ sessions: [] }) },
  };
  await activate(api);
  assert.equal(panelCount, 0);
  assert.equal(document.querySelector(".pb-float"), null);
  for (const listener of listeners) {
    listener({ mobileEnabled: true });
  }
  assert.equal(panelCount, 1);
  assert.ok(document.querySelector(".pb-float"));
  for (const listener of listeners) {
    listener({ mobileEnabled: false });
  }
  assert.equal(panelCount, 0);
  assert.equal(document.querySelector(".pb-float"), null);
  controller.abort();
  for (const dispose of disposers) {
    dispose();
  }
  assert.equal(listeners.size, 0);
  dom.window.close();
});

test("desktop web entry stays enabled when mobile setting is off", async () => {
  const dom = createWorld();
  const controller = new dom.window.AbortController();
  const disposers = [];
  let registered = false;
  await activate({
    signal: controller.signal,
    track: (dispose) => disposers.push(dispose),
    panels: { register: () => { registered = true; return () => {}; } },
    storage: { get: async () => ({ mobileEnabled: false }), onChange: () => () => {} },
    backend: { invoke: async () => ({ sessions: [] }) },
  });
  assert.equal(registered, true);
  assert.ok(document.querySelector(".pb-float"));
  controller.abort();
  for (const dispose of disposers) {
    dispose();
  }
  dom.window.close();
});

test("a newer mobile setting wins over a delayed settings read", async () => {
  const dom = createWorld();
  Object.defineProperty(dom.window.navigator, "userAgent", {
    value: "Mozilla/5.0 (Linux; Android 14) Mobile",
    configurable: true,
  });
  const controller = new dom.window.AbortController();
  const disposers = [];
  let change;
  let resolveSettings;
  let registered = 0;
  const activation = activate({
    signal: controller.signal,
    track: (dispose) => disposers.push(dispose),
    panels: { register: () => { registered += 1; return () => { registered -= 1; }; } },
    storage: {
      get: () => new Promise((resolve) => { resolveSettings = resolve; }),
      onChange: (listener) => { change = listener; return () => {}; },
    },
    backend: { invoke: async () => ({ sessions: [] }) },
  });
  change({ mobileEnabled: true });
  resolveSettings({ mobileEnabled: false });
  await activation;
  assert.equal(registered, 1);
  controller.abort();
  for (const dispose of disposers) {
    dispose();
  }
  assert.equal(registered, 0);
  dom.window.close();
});

test("mobile standalone page follows the mobile setting", async () => {
  const dom = createWorld();
  Object.defineProperty(dom.window.navigator, "userAgent", {
    value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
    configurable: true,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const { api, state } = makeBoardApi(dom, snapshot());
  const cleanup = await mount(container, api);
  assert.match(container.textContent, /未在移动端启用/u);
  assert.equal(state.calls.snapshot, 0);
  api.emitStorage({ mobileEnabled: true });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(container.querySelector(".pb-root"));
  api.emitStorage({ mobileEnabled: false });
  assert.match(container.textContent, /未在移动端启用/u);
  assert.equal(container.querySelector(".pb-root"), null);
  cleanup();
  assert.equal(state.storageListeners.size, 0);
  dom.window.close();
});

test("completion viewed in the active session is read when opening the board", async () => {
  const dom = createWorld();
  const disposers = [];
  const controller = new dom.window.AbortController();
  let active = { id: "w1", running: true };
  let onSessionChange;
  let viewedUnread = true;
  let panel;
  const snap = snapshot();
  snap.sessions[0].unread = true;
  snap.sessions[0].completionKey = "viewed-completion";
  snap.sessions.push({
    ...snap.sessions[0],
    id: "codex:other",
    nativeId: "other",
    title: "Other unread thread",
    completionKey: "other-completion",
  });
  const api = {
    signal: controller.signal,
    panels: { register: (value) => { panel = value; return () => {}; } },
    track: (dispose) => disposers.push(dispose),
    session: {
      getActive: () => active,
      onChange: (listener) => { onSessionChange = listener; return () => {}; },
    },
    storage: { get: async () => ({}), set: async (value) => value, onChange: () => () => {} },
    assets: { url: () => "" },
    backend: {
      invoke: async (method, params) => {
        if (method === "activity") {
          return {
            sessions: [{ threadId: "w1", state: active?.running ? "running" : "idle" }],
            notifications: [
              { threadId: "w1", kind: "completed", key: "viewed-completion", revision: 1 },
              { threadId: "other", kind: "completed", key: "other-completion", revision: 2 },
            ],
          };
        }
        if (method === "board.markSeen") {
          if (params.threadIds.includes("w1")) {
            viewedUnread = false;
          }
          return { ok: true, marked: true };
        }
        if (method === "board.cachedSnapshot" || method === "board.snapshot") {
          return {
            ...snap,
            sessions: snap.sessions.map((item) => ({
              ...item,
              unread: item.nativeId === "w1" ? viewedUnread : true,
            })),
          };
        }
        return {};
      },
    },
  };
  await activate(api);
  active = { id: "w1", running: false };
  onSessionChange(active);
  await new Promise((resolve) => setTimeout(resolve, 40));
  active = null;
  onSessionChange(active);
  const container = document.createElement("div");
  document.body.append(container);
  const unmount = await panel.render(container, new dom.window.AbortController().signal);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(rowByTitle(container, "Sidebar board thread")?.querySelector(".pb-chip-unread"), null);
  assert.ok(rowByTitle(container, "Other unread thread")?.querySelector(".pb-chip-unread"));
  unmount();
  controller.abort();
  for (const dispose of disposers) {
    dispose();
  }
  dom.window.close();
});

test("foreground completion stays read when the sidebar row is absent and no notice exists", async () => {
  const dom = createWorld();
  const controller = new dom.window.AbortController();
  const disposers = [];
  let active = { id: "w1", running: true };
  let sessionChanged;
  let panel;
  let emitTree;
  const snap = snapshot();
  snap.sessions[0].state = "idle";
  snap.sessions[0].unread = true;
  snap.sessions.push({
    ...snap.sessions[0],
    id: "codex:other",
    nativeId: "other",
    title: "Other unread thread",
  });
  const api = {
    signal: controller.signal,
    panels: { register: (value) => { panel = value; return () => {}; } },
    track: (dispose) => disposers.push(dispose),
    session: {
      getActive: () => active,
      onChange: (listener) => { sessionChanged = listener; return () => {}; },
    },
    threads: { watchTree: (listener) => { emitTree = listener; return () => {}; } },
    storage: { get: async () => ({}), set: async (value) => value, onChange: () => () => {} },
    assets: { url: () => "" },
    backend: {
      invoke: async (method) => {
        if (method === "activity") {
          return { sessions: [], notifications: [] };
        }
        if (method === "board.cachedSnapshot" || method === "board.snapshot") {
          return structuredClone(snap);
        }
        return {};
      },
    },
  };
  await activate(api);
  active = { id: "w1", running: false };
  sessionChanged(active);
  emitTree({ nodes: { w1: { status: "idle", updatedAtMs: Date.now() } } });
  active = null;
  sessionChanged(active);
  const container = document.createElement("div");
  document.body.append(container);
  const unmount = await panel.render(container, new dom.window.AbortController().signal);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(rowByTitle(container, "Sidebar board thread")?.querySelector(".pb-chip-unread"), null);
  assert.ok(rowByTitle(container, "Other unread thread")?.querySelector(".pb-chip-unread"));
  emitTree({ nodes: { w1: { status: "running", updatedAtMs: Date.now() } } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  emitTree({ nodes: { w1: { status: "idle", updatedAtMs: Date.now() } } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(rowByTitle(container, "Sidebar board thread")?.querySelector(".pb-chip-unread"));
  unmount();
  controller.abort();
  for (const dispose of disposers) {
    dispose();
  }
  dom.window.close();
});

test("activity changes refresh the board without polling full snapshots", async () => {
  const dom = createWorld();
  const intervals = [];
  const originalSetInterval = window.setInterval.bind(window);
  window.setInterval = (callback, delay, ...args) => {
    if (delay === 2000) {
      intervals.push(callback);
    }
    return originalSetInterval(callback, delay, ...args);
  };
  const disposers = [];
  let panel;
  let activity = { epoch: "one", sessions: [{ threadId: "w1", state: "idle" }], notifications: [] };
  let unread = false;
  let snapshotCalls = 0;
  const controller = new dom.window.AbortController();
  const api = {
    signal: controller.signal,
    panels: { register: (value) => { panel = value; return () => {}; } },
    track: (dispose) => disposers.push(dispose),
    storage: { get: async () => ({}), set: async (value) => value, onChange: () => () => {} },
    assets: { url: () => "" },
    backend: {
      invoke: async (method) => {
        if (method === "activity") return activity;
        if (method === "board.snapshot") {
          snapshotCalls += 1;
          const value = snapshot();
          value.sessions[0].unread = unread;
          return value;
        }
        if (method === "board.summary") return {};
        return null;
      },
    },
  };
  await activate(api);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const container = document.createElement("div");
  document.body.append(container);
  const unmount = await panel.render(container, new dom.window.AbortController().signal);
  assert.equal(snapshotCalls, 1);
  intervals[0]();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(snapshotCalls, 1);
  unread = true;
  activity = {
    epoch: "one",
    sessions: [{ threadId: "w1", state: "completed" }],
    notifications: [{ threadId: "w1", kind: "completed", key: "turn-a", revision: 2 }],
  };
  intervals[0]();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(snapshotCalls, 2);
  assert.equal(container.querySelector(".pb-chip-unread")?.textContent, "已完成");
  unmount();
  controller.abort();
  for (const dispose of disposers) {
    dispose();
  }
  dom.window.close();
});

test("running transitions leave collapsed workspaces closed", async () => {
  const dom = createWorld();
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const header = document.createElement("button");
  header.setAttribute("data-row-key", "workspace:web-w1");
  header.setAttribute("aria-expanded", "false");
  let clicks = 0;
  header.addEventListener("click", () => {
    clicks += 1;
    header.setAttribute("aria-expanded", "true");
  });
  sidebar.append(header);
  document.body.append(sidebar);
  const disposers = [];
  let emit;
  const controller = new dom.window.AbortController();
  const api = {
    signal: controller.signal,
    panels: { register: () => () => {} },
    track: (dispose) => disposers.push(dispose),
    threads: { watchTree: (callback) => { emit = callback; return () => {}; } },
    storage: { get: async () => ({}), onChange: () => () => {} },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") {
          const value = snapshot();
          value.meta.workspaces[0].workspaceId = "codex-project:native-w1";
          return value;
        }
        if (method === "board.webWorkspaces") {
          return [{ path: "/Users/me/Demo/sidebar", workspaceId: "web-w1" }];
        }
        if (method === "board.summary") return {};
        return null;
      },
    },
  };
  await activate(api);
  emit({ nodes: { w1: { status: "idle" } } });
  emit({ nodes: { w1: { status: "running" } } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(clicks, 0);
  header.setAttribute("aria-expanded", "false");
  emit({ nodes: { w1: { status: "running" } } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(clicks, 0);
  emit({ nodes: { w1: { status: "idle" } } });
  emit({ nodes: { w1: { status: "running" } } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(clicks, 0);
  controller.abort();
  for (const dispose of disposers) {
    dispose();
  }
  dom.window.close();
});

test("empty floating status collapses to a board icon entry", async () => {
  const dom = createWorld();
  let navClicks = 0;
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const nav = document.createElement("button");
  nav.setAttribute("aria-label", "项目看板");
  nav.addEventListener("click", () => {
    navClicks += 1;
  });
  sidebar.append(nav);
  document.body.append(sidebar);
  const api = {
    id: "project-board",
    apiVersion: 1,
    signal: new dom.window.AbortController().signal,
    panels: { register: () => () => {} },
    track: () => {},
    assets: { url: () => "" },
    storage: {
      get: async () => ({}),
      set: async (next) => next,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.summary") {
          return { waiting: 0, running: 0, unread: 0, floatingStatus: true };
        }
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  await activate(api);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const panel = document.querySelector(".pb-float");
  assert.equal(panel.hidden, false);
  assert.equal(panel.dataset.empty, "true");
  assert.ok(panel.querySelector(".pb-float-empty"));
  panel.dispatchEvent(
    new dom.window.MouseEvent("pointerdown", { bubbles: true, button: 0 }),
  );
  panel.dispatchEvent(
    new dom.window.MouseEvent("pointerup", { bubbles: true, button: 0 }),
  );
  assert.equal(navClicks, 1);
});

test("web entry mounts a draggable status panel that opens the board", async () => {
  const dom = createWorld();
  let registered = null;
  let navClicks = 0;
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const nav = document.createElement("button");
  nav.setAttribute("aria-label", "项目看板");
  nav.addEventListener("click", () => {
    navClicks += 1;
  });
  sidebar.append(nav);
  const done = document.createElement("div");
  done.setAttribute("data-row-key", "session:done");
  const doneStatus = document.createElement("span");
  doneStatus.setAttribute("data-session-status", "done");
  done.append(doneStatus);
  sidebar.append(done);
  document.body.append(sidebar);
  markSidebarVisible(sidebar);
  const api = {
    id: "project-board",
    apiVersion: 1,
    signal: new dom.window.AbortController().signal,
    panels: {
      register(config) {
        registered = config;
        return () => {};
      },
    },
    track: () => {},
    assets: { url: () => "" },
    storage: {
      get: async () => ({}),
      set: async (next) => next,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.summary") {
          return { waiting: 1, running: 3, unread: 2 };
        }
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  await activate(api);
  assert.ok(registered);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const panel = document.querySelector(".pb-float");
  assert.ok(panel);
  assert.equal(panel.hidden, false);
  assert.equal(panel.textContent, "131");
  assert.equal(
    panel.querySelector('[data-kind="waiting"]').title,
    "需要你 1",
  );
  assert.equal(
    panel.querySelector('[data-kind="running"]').title,
    "进行中 3",
  );
  assert.equal(
    panel.querySelector('[data-kind="unread"]').title,
    "已完成 1",
  );
  panel.dispatchEvent(
    new dom.window.MouseEvent("pointerdown", { bubbles: true, button: 0 }),
  );
  panel.dispatchEvent(
    new dom.window.MouseEvent("pointerup", { bubbles: true, button: 0 }),
  );
  assert.equal(navClicks, 1);
});

test("web entry registers a main sidebar panel and mounts the board", async () => {
  const dom = createWorld();
  const disposers = [];
  const opened = [];
  let registered = null;
  const values = { boardPrefs: JSON.stringify({ filter: "showArchived" }) };
  const api = {
    id: "project-board",
    apiVersion: 1,
    signal: new dom.window.AbortController().signal,
    panels: {
      register(config) {
        registered = config;
        return () => {};
      },
    },
    track(dispose) {
      disposers.push(dispose);
    },
    navigate: {
      async openThread(threadId) {
        opened.push(threadId);
      },
    },
    assets: { url: () => "" },
    storage: {
      get: async () => ({ ...values }),
      set: async (next) => {
        Object.assign(values, next);
        return { ...values };
      },
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.snapshot") {
          return snapshot();
        }
        if (method === "board.markSeen") {
          return { ok: true };
        }
        if (method === "board.takeOpen") {
          return { threadId: "" };
        }
        if (method === "board.requestOpen") {
          opened.push(`request:${method}`);
          return { ok: true };
        }
        throw new Error(`unknown method ${method}`);
      },
    },
  };

  await activate(api);
  assert.equal(registered?.placement, "main");
  assert.deepEqual(registered?.title, { en: "Project Board", "zh-CN": "项目看板" });
  assert.ok(document.querySelector("svg[data-project-board-icon]"));

  const container = document.getElementById("panel");
  const signal = new dom.window.AbortController().signal;
  const cleanup = await registered.render(container, signal);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(container.querySelectorAll(".pb-col").length, 1);
  assert.equal(container.querySelector(".pb-col").dataset.key, "/Users/me/Demo/sidebar");
  assert.equal(container.querySelector(".pb-col-name-text").textContent, "Sidebar Project");
  assert.equal(container.querySelector(".pb-head-meta").textContent, "1 个项目");
  // Every non-role session keeps its Harness icon, matching the sidebar rows.
  assert.equal(container.querySelectorAll(".pb-row-harness").length, 1);
  container.querySelector(".pb-row").dispatchEvent(new dom.window.Event("pointerenter"));
  await new Promise((resolve) => setTimeout(resolve, 380));
  const rowTip = container.querySelector(".pb-tip");
  assert.equal(rowTip.hidden, false);
  assert.match(rowTip.textContent, /Sidebar board thread/u);
  assert.match(rowTip.textContent, /\/Users\/me\/Demo\/sidebar/u);
  assert.match(rowTip.textContent, /main/u);
  container.querySelector(".pb-row").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(opened, ["w1"]);

  cleanup();
  for (const dispose of disposers) {
    dispose();
  }
  dom.window.close();
});

test("standalone page writes an open request to the backend mailbox", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const requests = [];
  let values = { boardPrefs: JSON.stringify({ filter: "showArchived" }) };
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    clientId: "page-client",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ ...values }),
      set: async (next) => {
        values = { ...next };
        return values;
      },
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method, params) => {
        if (method === "board.snapshot") {
          return snapshot();
        }
        if (method === "board.markSeen") {
          return { ok: true };
        }
        if (method === "board.requestOpen") {
          requests.push(params);
          return { ok: true };
        }
        throw new Error(`unknown method ${method}`);
      },
    },
  };

  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  container.querySelector(".pb-row-title").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].threadId, "w1");
  assert.equal(requests[0].clientId, "page-client");
  assert.equal(typeof requests[0].requestId, "string");
  assert.ok(requests[0].requestId.length > 0);
  cleanup();
  dom.window.close();
});

test("standalone page without a client id does not enqueue an open request", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const requests = [];
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: JSON.stringify({ filter: "showArchived" }) }),
      set: async (next) => next,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method, params) => {
        if (method === "board.snapshot") {
          return snapshot();
        }
        if (method === "board.markSeen") {
          return { ok: true };
        }
        if (method === "board.requestOpen") {
          requests.push(params);
          return { ok: true };
        }
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  container.querySelector(".pb-row-title").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(requests.length, 0);
  assert.equal(container.querySelector(".pb-toast").hidden, false);
  cleanup();
  dom.window.close();
});

test("backend mailbox reaches the web entry and calls navigate", async () => {
  const dom = createWorld();
  const handlers = new Map();
  const tmp = await mkdtemp(path.join(tmpdir(), "project-board-bridge-"));
  const opened = [];
  const disposers = [];
  try {
    await activateBackend({
      dataDir: tmp,
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const api = {
      id: "project-board",
      apiVersion: 1,
      signal: new dom.window.AbortController().signal,
      panels: { register: () => () => {} },
      track: (dispose) => disposers.push(dispose),
      navigate: { openThread: async (id) => opened.push(id) },
      assets: { url: () => "" },
      storage: { get: async () => ({}), set: async (v) => v, onChange: () => () => {} },
      backend: {
        invoke: (method, params) => {
          const handler = handlers.get(method);
          if (!handler) {
            throw new Error(`unknown method ${method}`);
          }
          return handler(params);
        },
      },
    };
    await activate(api);
    await handlers.get("board.requestOpen")({
      threadId: "thread-9",
      clientId: globalThis.__projectBoardClientId,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(opened, ["thread-9"]);
  } finally {
    for (const dispose of disposers) {
      dispose();
    }
    dom.window.close();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("first load returns before a slow snapshot arrives", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  let resolveSnapshot;
  const pending = new Promise((resolve) => {
    resolveSnapshot = resolve;
  });
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({}),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") {
          return null;
        }
        if (method === "board.snapshot") {
          return pending;
        }
        if (method === "board.markSeen") {
          return { ok: true };
        }
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const mounting = mountBoard(container, api);
  const cleanup = await Promise.race([
    mounting,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error("mountBoard blocked on the full snapshot")), 100);
    }),
  ]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(container.querySelector(".pb-loading"), null);
  assert.equal(container.querySelectorAll(".pb-col").length, 0);
  assert.equal(container.querySelector(".pb-head-meta").textContent, "");

  resolveSnapshot(snapshot());
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(container.querySelectorAll(".pb-col").length, 1);
  cleanup();
  dom.window.close();
});

test("every non-role session keeps its harness icon", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions = [
    { ...snap.sessions[0], id: "codex:native", nativeId: "native", source: "sqlite" },
    { ...snap.sessions[0], id: "codex:host", nativeId: "host", source: "host" },
  ];
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelectorAll(".pb-row-harness").length, 2);
  cleanup();
  dom.window.close();
});

test("project-less sessions render in the default workspace column", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions = [
    {
      ...snap.sessions[0],
      id: "codex:new-chat",
      nativeId: "new-chat",
      source: "sqlite",
      cwd: "/Users/me/Documents/Codex/2026-12-15/new-chat",
    },
  ];
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelector(".pb-col-name-text").textContent, "默认工作区");
  assert.equal(container.querySelector(".pb-col-path").textContent, "~/Documents/Codex");
  assert.equal(container.querySelectorAll(".pb-row").length, 1);
  const projects = [...container.querySelectorAll(".pb-btn")].find(
    (button) => button.getAttribute("aria-label") === "项目显隐",
  );
  projects.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const defaultOption = [...container.querySelectorAll(".pb-pop-option")].find((option) =>
    option.textContent.includes("默认工作区"),
  );
  assert.ok(defaultOption);
  defaultOption.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelector(".pb-col-name-text"), null);
  cleanup();
  dom.window.close();
});

test("single-list view renders the centered list card", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  let values = { boardPrefs: JSON.stringify({ view: "list", filter: "showArchived" }) };
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ ...values }),
      set: async (next) => {
        values = { ...next };
        return values;
      },
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") {
          return null;
        }
        if (method === "board.snapshot") {
          return snapshot();
        }
        if (method === "board.markSeen") {
          return { ok: true };
        }
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(container.querySelector(".pb-list-shell"));
  assert.ok(container.querySelector(".pb-list-card"));
  assert.ok(container.querySelector(".pb-list-sec"));
  assert.equal(container.querySelector(".pb-row-proj").textContent, "Sidebar Project");
  cleanup();
  dom.window.close();
});

test("child sessions render under their parent by default", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const parent = snap.sessions[0];
  parent.hostThreadId = "host-parent";
  snap.sessions.push({
    ...parent,
    id: "codex:child",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    title: "Child thread",
    updatedAtMs: parent.updatedAtMs - 1000,
  });
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const parentRow = document.createElement("div");
  parentRow.setAttribute("data-row-key", "session:host-parent");
  const summaryWrap = document.createElement("span");
  summaryWrap.setAttribute("data-thread-summary", "");
  const summary = document.createElement("span");
  summary.setAttribute("data-thread-tree-activity", "completed");
  summary.textContent = " · 1 未读";
  summaryWrap.append(summary);
  parentRow.append(summaryWrap);
  sidebar.append(parentRow);
  document.body.append(sidebar);
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({}),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  for (let index = 0; index < 7; index += 1) {
    snap.sessions.push({
      ...parent,
      id: `codex:child-${index}`,
      nativeId: `child-${index}`,
      hostThreadId: `host-child-${index}`,
      parentThreadId: "host-parent",
      title: `Child ${index}`,
      updatedAtMs: parent.updatedAtMs,
    });
  }
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelectorAll(".pb-row-child").length, 8);
  assert.equal(container.querySelectorAll(".pb-thread[hidden]").length, 3);
  assert.equal(container.querySelector(".pb-count").textContent, "6/9");
  assert.equal(container.querySelector(".pb-sub-label").textContent, "8 个子会话");
  assert.equal(container.querySelector(".pb-sub-more").textContent, "显示更多（剩余 3 个）");
  const body = container.querySelector(".pb-col-body");
  body.scrollTop = 42;
  container.querySelector(".pb-sub-more").click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelectorAll(".pb-thread[hidden]").length, 0);
  assert.equal(container.querySelector(".pb-sub-more").hidden, true);
  assert.equal(container.querySelector(".pb-col-body").scrollTop, 42);
  container.querySelector(".pb-sub-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelectorAll(".pb-thread-children[hidden]").length, 1);
  assert.equal(container.querySelector(".pb-col-body").scrollTop, 42);
  container.querySelector(".pb-sub-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelectorAll(".pb-thread-children[hidden]").length, 0);
  assert.equal(container.querySelector(".pb-col-body").scrollTop, 42);
  cleanup();
  dom.window.close();
});

test("sidebar workspace grouping overrides a stale cwd", async () => {
  const dom = createWorld();
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div data-cx-region="sidebar">
      <div data-sidebar-group="w-ibmp">
        <div data-row-key="workspace:w-ibmp"><span>IBMP</span></div>
        <div data-row-key="session:host-1"></div>
      </div>
    </div>`,
  );
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions[0].hostThreadId = "host-1";
  snap.meta.workspaces = [
    { path: "/Users/me/IBMP", title: "IBMP", workspaceId: "w-ibmp", sessionIds: [] },
  ];
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({}),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelector(".pb-col").dataset.key, "/Users/me/IBMP");
  assert.equal(container.querySelector(".pb-col-name-text").textContent, "IBMP");
  cleanup();
  dom.window.close();
});

test("role sessions render their role avatar", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions[0].roleSnapshot = {
    slug: "frontend-designer",
    name: "前端设计师",
    avatar: "builtin:frontend-otter",
    accentColor: "rose",
  };
  snap.meta.roleAvatars = {
    "frontend-otter": "data:image/webp;base64,UklGRg==",
  };
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({}),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const avatar = container.querySelector(".pb-row-role");
  assert.ok(avatar);
  assert.match(avatar.getAttribute("src"), /^data:image\/webp/);
  assert.match(avatar.getAttribute("title"), /前端设计师/);
  assert.equal(container.querySelector(".pb-row-role-name").textContent, "前端设计师");
  cleanup();
  dom.window.close();
});

test("native subagent groups start collapsed", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const parent = snap.sessions[0];
  parent.hostThreadId = "host-parent";
  snap.sessions.push({
    ...parent,
    id: "codex:subagent",
    nativeId: "subagent",
    hostThreadId: "host-subagent",
    parentThreadId: "host-parent",
    title: "Beauvoir",
    subagent: true,
    updatedAtMs: parent.updatedAtMs,
  });
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({}),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelectorAll(".pb-thread-children[hidden]").length, 1);
  assert.equal(container.querySelectorAll(".pb-row-child").length, 1);
  container.querySelector(".pb-sub-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelectorAll(".pb-thread-children[hidden]").length, 0);
  assert.equal(container.querySelectorAll(".pb-row-child .pb-row-harness").length, 1);
  assert.equal(container.querySelectorAll(".pb-row:not(.pb-row-child) .pb-row-harness").length, 1);
  container.querySelector(".pb-sub-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelectorAll(".pb-thread-children[hidden]").length, 1);
  cleanup();
  dom.window.close();
});

test("running counts stay global even when the project is filtered out", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions.push({
    ...snap.sessions[0],
    id: "deepseek-harness:scratch",
    harnessId: "deepseek-harness",
    nativeId: "scratch",
    hostThreadId: "host-scratch",
    title: "Hidden running task",
    cwd: "/tmp/project-board-test",
    state: "running",
    updatedAtMs: Date.now(),
  });
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({}),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const stats = [...container.querySelectorAll(".pb-stat")].map((node) => node.textContent);
  assert.ok(stats.some((text) => text.includes("个进行中")));
  assert.equal(container.querySelector(".pb-head-alert"), null);
  assert.ok(container.querySelector(".pb-stat-running b"));
  assert.ok(container.querySelector(".pb-dot-running"));
  assert.equal(container.querySelector(".pb-chip-running")?.textContent, "进行中");
  assert.equal(
    container.querySelector('.pb-col[data-tone="running"]').dataset.key,
    "/tmp/project-board-test",
  );
  cleanup();
  dom.window.close();
});

test("a stable sidebar row without a status ends a stale running state", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  sidebar.append(row);
  document.body.append(sidebar);
  const snap = snapshot();
  snap.sessions[0].state = "running";
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(container.querySelector(".pb-dot-running"));
  row.append(document.createElement("span"));
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.equal(container.querySelector(".pb-dot-running"), null);
  assert.equal(container.querySelector(".pb-chip-running"), null);
  cleanup();
  dom.window.close();
});

test("thread tree status completes a hidden child without expanding the sidebar", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions[0].state = "running";
  let emitTree = () => {};
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    threadTree: {
      onChange(listener) {
        emitTree = listener;
        return () => {};
      },
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelector(".pb-chip-running")?.textContent, "进行中");
  emitTree({ nodes: { w1: { status: "idle", archived: false } } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelector(".pb-chip-unread")?.textContent, "已完成");
  assert.equal(container.querySelector(".pb-chip-running"), null);
  cleanup();
  dom.window.close();
});

test("completed child is labeled when expanded and aggregated when collapsed", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const parent = snap.sessions[0];
  parent.hostThreadId = "host-parent";
  snap.sessions.push({
    ...parent,
    id: "codex:child",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    title: "Running child",
    state: "running",
  });
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const parentRow = document.createElement("div");
  parentRow.setAttribute("data-row-key", "session:host-parent");
  const summaryWrap = document.createElement("span");
  summaryWrap.setAttribute("data-thread-summary", "");
  const summary = document.createElement("span");
  summary.setAttribute("data-thread-tree-activity", "completed");
  summary.textContent = " · 1 未读";
  summaryWrap.append(summary);
  parentRow.append(summaryWrap);
  sidebar.append(parentRow);
  document.body.append(sidebar);
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelector(".pb-sub-completed"), null);
  assert.equal(container.querySelector(".pb-row-child .pb-chip-unread")?.textContent, "已完成");
  container.querySelector(".pb-sub-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelector(".pb-sub-completed")?.textContent, "1 已完成");
  cleanup();
  dom.window.close();
});

test("group metadata and member activity do not move the group row time", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  document.body.append(sidebar);
  const snap = snapshot();
  snap.meta.groups = [
    {
      roomId: "room-time",
      title: "时间群聊",
      defaultCwd: "/Users/me/Demo/sidebar",
      updatedAt: new Date().toISOString(),
      lastMessageAtMs: Date.parse("2026-12-10T04:31:10.000Z"),
      lastSeq: 1,
      pinned: false,
      members: [{ threadId: "w1", displayName: "成员", status: "active" }],
    },
  ];
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const groupRow = () =>
    [...container.querySelectorAll(".pb-row")].find((row) => row.querySelector(".pb-sub-toggle"));
  assert.notEqual(groupRow().querySelector(".pb-row-time").textContent, "刚刚");
  snap.meta.groups[0].updatedAt = new Date().toISOString();
  const unknown = document.createElement("div");
  unknown.setAttribute("data-row-key", "session:unknown");
  sidebar.append(unknown);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.notEqual(groupRow().querySelector(".pb-row-time").textContent, "刚刚");
  cleanup();
  dom.window.close();
});

test("unread-only status filter shows only unread sessions", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions.push({
    ...snap.sessions[0],
    id: "codex:unread",
    nativeId: "unread",
    title: "Unread thread",
    unread: true,
    updatedAtMs: Date.now(),
  });
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({
          status: "unread",
        }),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelectorAll(".pb-row").length, 1);
  assert.equal(container.querySelector(".pb-row-title-text").textContent, "Unread thread");
  cleanup();
  dom.window.close();
});

test("an idle sidebar row clears a stale completed badge", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  const status = document.createElement("span");
  status.setAttribute("data-session-status", "idle");
  row.append(status);
  sidebar.append(row);
  document.body.append(sidebar);
  const snap = snapshot();
  snap.sessions[0].unread = true;
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelector(".pb-chip-unread"), null);
  assert.equal(container.querySelector(".pb-dot-unread"), null);
  cleanup();
  dom.window.close();
});

test("sidebar read state survives hiding the sidebar and loading a fresh snapshot", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  row.setAttribute("data-session-status", "idle");
  sidebar.append(row);
  document.body.append(sidebar);
  let unread = true;
  const api = {
    hostTarget: "web",
    locale: "zh-CN",
    signal: new dom.window.AbortController().signal,
    onLocaleChange: () => () => {},
    onColorSchemeChange: () => () => {},
    assets: { url: async () => "" },
    storage: { get: async () => ({}), set: async (v) => v, onChange: () => () => {} },
    backend: {
      invoke: async (method) => {
        if (method === "board.snapshot") {
          const value = snapshot();
          value.sessions[0].unread = unread;
          value.sessions[0].completionKey = '["w1","turn-a"]';
          return value;
        }
        if (method === "board.markSeen") {
          unread = false;
          return { ok: true };
        }
        return null;
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(container.querySelector(".pb-chip-unread"), null);
  assert.equal(unread, false);
  sidebar.remove();
  cleanup();
  const cleanupAgain = await mountBoard(container, api);
  assert.equal(container.querySelector(".pb-chip-unread"), null);
  cleanupAgain();
  dom.window.close();
});

test("filtered empty state offers a reset to all sessions", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({
          status: "unread",
        }),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelector(".pb-zero-text").textContent, "当前筛选没有会话");
  const reset = container.querySelector(".pb-zero-btn");
  assert.equal(reset.textContent, "恢复全部会话");
  reset.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelectorAll(".pb-row").length, 1);
  cleanup();
  dom.window.close();
});

test("reconcileHostPins keeps local pins, clears stale suppression, and syncs sidebar unpin", () => {
  const prefs = { threadPins: ["local-only", "host-a"] };
  const pinConfirmed = new Map();
  const pinSuppressed = new Set(["host-a", "host-b", "host-c"]);
  const pinPending = new Map([
    ["host-c", { action: "unpin", at: Date.now(), previousLocal: false }],
  ]);
  reconcileHostPins({
    sessions: [
      { id: "local-only", hostPinned: false },
      { id: "host-a", hostPinned: true },
      { id: "host-b", hostPinned: true },
      { id: "host-c", hostPinned: false },
    ],
    prefs,
    pinConfirmed,
    pinSuppressed,
    pinPending,
  });
  assert.ok(prefs.threadPins.includes("local-only"), "local pin survives first snapshot");
  assert.equal(pinConfirmed.get("host-a"), true);
  assert.equal(pinSuppressed.has("host-a"), false);
  assert.equal(pinSuppressed.has("host-b"), false, "stale suppression clears without threadPins");
  assert.equal(pinPending.has("host-c"), false);
  assert.equal(pinSuppressed.has("host-c"), false);
  assert.equal(prefs.threadPins.includes("host-c"), false);

  reconcileHostPins({
    sessions: [
      { id: "local-only", hostPinned: false },
      { id: "host-a", hostPinned: false },
    ],
    prefs,
    pinConfirmed,
    pinSuppressed,
    pinPending,
  });
  assert.ok(prefs.threadPins.includes("local-only"));
  assert.equal(prefs.threadPins.includes("host-a"), false, "sidebar unpin removes the local pin");
  assert.equal(pinConfirmed.has("host-a"), false);
});

test("desktop standalone page delegates menus to the sidebar and keeps open unavailable", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const calls = [];
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "desktop",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({}),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method, params) => {
        calls.push({ method, params });
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snapshot();
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.match(container.querySelector(".pb-head-meta").textContent, /Desktop 受限/);
  const newButton = [...container.querySelectorAll(".pb-mini")].find(
    (button) => button.getAttribute("aria-label") === "新建会话",
  );
  assert.ok(newButton);
  assert.equal(newButton.getAttribute("aria-disabled"), null);
  newButton.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(container.querySelector(".pb-toast").hidden, false);
  assert.match(container.querySelector(".pb-toast").textContent, /没有找到|No sidebar/);
  container.querySelector(".pb-row-title").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    calls.some((call) => call.method === "board.requestOpen"),
    false,
  );
  assert.match(container.querySelector(".pb-toast").textContent, /Desktop/);
  const archive = container.querySelector('.pb-row-act[aria-label="归档"]');
  archive.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    calls.some((call) => call.method === "board.requestOpen"),
    false,
  );
  assert.match(container.querySelector(".pb-toast").textContent, /侧栏|sidebar/);
  cleanup();
  dom.window.close();
});

test("unavailable native unpin falls back to a board-local unpin", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions[0].hostPinned = true;
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({}),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(container.querySelector(".pb-row-pin"));
  const unpin = container.querySelector('.pb-row-act[aria-label="取消置顶"]');
  assert.ok(unpin);
  unpin.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelector(".pb-row-pin"), null);
  assert.ok(container.querySelector('.pb-row-act[aria-label="置顶"]'));
  assert.equal(container.querySelector(".pb-toast").hidden, true);
  cleanup();
  dom.window.close();
});

test("hidden projects and project panel counts use the effective workspace key", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const moved = snap.sessions[0];
  moved.id = "zcode:sess_1";
  moved.harnessId = "zcode";
  moved.nativeId = "sess_1";
  moved.hostThreadId = "host-1";
  moved.cwd = "/Users/me/Old";
  moved.title = "Moved thread";
  snap.meta.workspaces = [
    { path: "/Users/me/New", title: "New", workspaceId: "w-new", sessionIds: ["host-1"] },
  ];
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: JSON.stringify({ hidden: ["/Users/me/New"] }) }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelectorAll(".pb-col").length, 0);
  assert.equal(container.querySelector(".pb-zero-text").textContent, "项目都被隐藏了");
  container.querySelector(".pb-zero-btn").click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelector(".pb-col").dataset.key, "/Users/me/New");
  cleanup();
  dom.window.close();
});

test("reconciled pin changes are persisted and do not resurrect after reload", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  let values = {
    boardPrefs: JSON.stringify({ filter: "showArchived", threadPins: ["codex:w1"] }),
  };
  const first = snapshot();
  first.sessions[0].hostPinned = true;
  const second = snapshot();
  second.sessions[0].hostPinned = false;
  let calls = 0;
  const makeApi = () => ({
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ ...values }),
      set: async (next) => {
        values = { ...next };
        return { ...values };
      },
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") {
          calls += 1;
          return calls === 1 ? first : second;
        }
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  });
  const cleanup = await mountBoard(container, makeApi());
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(container.querySelector(".pb-row-pin"));
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  document.body.append(sidebar);
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:trigger");
  sidebar.append(row);
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal(calls, 2);
  assert.equal(
    JSON.parse(values.boardPrefs).threadPins.includes("codex:w1"),
    false,
    "sidebar unpin persists through storage",
  );
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 10));

  const dom2 = createWorld();
  const container2 = document.createElement("div");
  document.body.append(container2);
  calls = 0;
  const reloaded = {
    ...makeApi(),
    signal: new dom2.window.AbortController().signal,
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return second;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup2 = await mountBoard(container2, reloaded);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container2.querySelector(".pb-row-pin"), null);
  assert.equal(
    JSON.parse(values.boardPrefs).threadPins.includes("codex:w1"),
    false,
    "reload does not resurrect the unpinned thread",
  );
  cleanup2();
  dom2.window.close();
});

test("slash opens the board search unless an editor has focus", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  container.dispatchEvent(
    new dom.window.KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }),
  );
  assert.equal(container.querySelector(".pb-search").hidden, false);
  const editor = document.createElement("textarea");
  document.body.append(editor);
  editor.focus();
  editor.dispatchEvent(
    new dom.window.KeyboardEvent("keydown", { key: "/", bubbles: true }),
  );
  assert.equal(container.querySelector(".pb-search").hidden, false);
  cleanup();
  dom.window.close();
});

test("search match count respects hidden workspace membership", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const moved = snap.sessions[0];
  moved.id = "zcode:sess_1";
  moved.harnessId = "zcode";
  moved.nativeId = "sess_1";
  moved.hostThreadId = "host-1";
  moved.cwd = "/Users/me/Old";
  moved.title = "Moved thread";
  snap.sessions.push({
    ...moved,
    id: "codex:other",
    harnessId: "codex",
    nativeId: "other",
    hostThreadId: "host-other",
    cwd: "/Users/me/Other",
    title: "Other thread",
    updatedAtMs: Date.now() - 1000,
  });
  snap.meta.workspaces = [
    { path: "/Users/me/New", title: "New", workspaceId: "w-new", sessionIds: ["host-1"] },
  ];
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({
          hidden: ["/Users/me/New"],
          filter: "showArchived",
        }),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelectorAll(".pb-col").length, 1);
  assert.equal(container.querySelector(".pb-col").dataset.key, "/Users/me/Other");
  container.querySelector('.pb-btn[aria-label="搜索会话或项目"]').click();
  const input = container.querySelector(".pb-search-input");
  input.value = "Moved";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.match(container.querySelector(".pb-head-meta").textContent, /0 条匹配/u);
  assert.equal(container.querySelectorAll(".pb-col").length, 0);
  cleanup();
  dom.window.close();
});

test("search waits for typing and shows a matching child under its parent", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions[0].hostThreadId = "parent";
  snap.sessions[0].title = "Parent";
  snap.sessions.push({
    ...snap.sessions[0],
    id: "codex:child",
    nativeId: "child",
    hostThreadId: "child",
    parentThreadId: "parent",
    title: "Needle child",
    subagent: true,
  });
  const { api } = makeBoardApi(dom, snap);
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  container.querySelector('.pb-btn[aria-label="搜索会话或项目"]').click();
  const input = container.querySelector(".pb-search-input");
  input.value = "Needle";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.ok(rowByTitle(container, "Needle child")?.closest("[hidden]"));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const parent = rowByTitle(container, "Parent");
  const child = rowByTitle(container, "Needle child");
  assert.ok(parent);
  assert.ok(child);
  assert.ok(parent.parentElement.contains(child));
  assert.equal(child.closest("[hidden]"), null);
  assert.equal(child.querySelector("mark.pb-search-highlight")?.textContent, "Needle");
  assert.equal(parent.querySelector("mark.pb-search-highlight"), null);
  input.value = "";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.ok(rowByTitle(container, "Parent"));
  assert.equal(container.querySelector("mark.pb-search-highlight"), null);
  cleanup();
  dom.window.close();
});

test("header shows a hint when snapshot metadata is truncated", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.meta.truncated = true;
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({
        boardPrefs: JSON.stringify({}),
      }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.match(container.querySelector(".pb-head-meta").textContent, /数据已截断/u);
  assert.match(container.querySelector(".pb-head-meta").title, /大小\/时间预算/u);
  cleanup();
  dom.window.close();
});

test("group chat rooms render as a parent with member count", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.meta.groups = [
    {
      roomId: "room-1",
      title: "角色群聊",
      defaultCwd: "/Users/me/Demo/sidebar",
      pinned: true,
      updatedAt: new Date().toISOString(),
      members: [
        { threadId: "w1", displayName: "代码审查员", status: "active" },
        {
          threadId: "w2",
          displayName: "前端设计师",
          status: "active",
          roleSnapshot: {
            slug: "frontend-designer",
            name: "前端设计师",
            avatar: "builtin:frontend-otter",
          },
        },
      ],
    },
  ];
  snap.meta.roleAvatars = {
    "frontend-otter": "data:image/webp;base64,UklGRg==",
  };
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const groupSidebarRow = document.createElement("div");
  groupSidebarRow.setAttribute("data-row-key", "group:room-1");
  groupSidebarRow.setAttribute("data-group-room-id", "room-1");
  const groupTitle = document.createElement("span");
  groupTitle.className = "test-title";
  groupTitle.textContent = "角色群聊";
  groupSidebarRow.append(groupTitle);
  let groupOpened = 0;
  groupSidebarRow.addEventListener("click", () => {
    groupOpened += 1;
  });
  const groupSection = document.createElement("div");
  groupSection.setAttribute("data-row-key", "section:groups");
  groupSection.setAttribute("aria-expanded", "false");
  groupSection.addEventListener("click", () => {
    groupSection.setAttribute("aria-expanded", "true");
    sidebar.append(groupSidebarRow);
  });
  sidebar.append(groupSection);
  document.body.append(sidebar);
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));

  assert.equal(container.querySelector(".pb-row-title-text")?.textContent, "角色群聊");
  assert.equal(container.querySelector(".pb-sub-label")?.textContent, "2 个成员");
  // Role members keep their role avatar; harness members keep their harness icon.
  assert.equal(container.querySelectorAll(".pb-group-avatar").length, 2);
  assert.equal(container.querySelector(".pb-group-stack")?.dataset.groupAvatarMode, "mosaic");
  assert.ok(container.querySelector(".pb-row-pin"));
  const groupRow = container.querySelector(".pb-row");
  assert.ok(groupRow.querySelector(".pb-row-lead .pb-sub-toggle"));
  groupRow.querySelector(".pb-row-title").click();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(groupOpened, 1);
  const groupMenu = groupRow.querySelector(".pb-row-act");
  assert.ok(groupMenu);
  groupMenu.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(container.querySelector(".pb-pop-row-menu").textContent, /取消置顶/);
  assert.match(container.querySelector(".pb-pop-row-menu").textContent, /重命名/);
  assert.match(container.querySelector(".pb-pop-row-menu").textContent, /删除群聊/);
  groupTitle.textContent = "群聊改名";
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(container.querySelector(".pb-row-title-text").textContent, "群聊改名");
  cleanup();
  dom.window.close();
});

test("group avatars render mosaic, stack, and builtin presets", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.meta.groups = [
    {
      roomId: "mosaic",
      title: "Mosaic group",
      defaultCwd: snap.sessions[0].cwd,
      members: Array.from({ length: 4 }, (_, index) => ({
        threadId: `member-${index}`,
        displayName: `Member ${index}`,
        status: "active",
      })),
    },
    {
      roomId: "stack",
      title: "Stack group",
      avatar: "stack",
      defaultCwd: snap.sessions[0].cwd,
      members: [{ threadId: "w1", displayName: "Member", status: "active" }],
    },
    {
      roomId: "preset",
      title: "Preset group",
      avatar: "builtin:studio-core-dev",
      defaultCwd: snap.sessions[0].cwd,
      members: [{ threadId: "preset-member", displayName: "Member", status: "active" }],
    },
  ];
  const { api } = makeBoardApi(dom, snap);
  api.assets.url = async (path) => `/assets/${path}`;
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const mosaic = rowByTitle(container, "Mosaic group");
  assert.equal(
    mosaic.querySelector('[data-group-avatar-mode="mosaic"]')?.querySelectorAll(".pb-group-avatar").length,
    4,
  );
  assert.equal(mosaic.querySelectorAll(".pb-group-mosaic-row").length, 2);
  assert.ok(rowByTitle(container, "Stack group").querySelector('[data-group-avatar-mode="stack"]'));
  assert.match(
    rowByTitle(container, "Preset group").querySelector(".pb-group-preset")?.src || "",
    /assets\/group-avatars\/studio-core-dev\.webp$/u,
  );
  cleanup();
  dom.window.close();
});

test("group row menu renders in the board", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.meta.groups = [
    {
      roomId: "room-1",
      title: "角色群聊",
      defaultCwd: "/Users/me/Demo/sidebar",
      updatedAt: new Date().toISOString(),
      members: [{ threadId: "w1", displayName: "代码审查员", status: "active" }],
    },
  ];
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const prefixRow = document.createElement("div");
  prefixRow.setAttribute("data-row-key", "session:w1");
  const prefix = document.createElement("span");
  prefix.setAttribute("data-group-room-id", "room-1");
  prefixRow.append(prefix);
  sidebar.append(prefixRow);
  const groupSidebarRow = document.createElement("div");
  groupSidebarRow.setAttribute("data-row-key", "group:room-1");
  groupSidebarRow.setAttribute("data-group-room-id", "room-1");
  const title = document.createElement("span");
  title.className = "test-title";
  title.textContent = "角色群聊";
  groupSidebarRow.append(title);
  let pinnedClicked = false;
  groupSidebarRow.addEventListener("contextmenu", () => {
    const nativeMenu = document.createElement("div");
    nativeMenu.setAttribute("role", "menu");
    nativeMenu.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
    });
    const pinButton = document.createElement("button");
    pinButton.textContent = "置顶群聊";
    pinButton.addEventListener("click", () => {
      pinnedClicked = true;
      nativeMenu.remove();
    });
    nativeMenu.append(pinButton);
    document.body.append(nativeMenu);
  });
  sidebar.append(groupSidebarRow);
  document.body.append(sidebar);
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  container.querySelector(".pb-row .pb-row-act").click();
  const menu = container.querySelector(".pb-pop-row-menu");
  assert.ok(menu);
  assert.match(menu.textContent, /置顶群聊/);
  assert.match(menu.textContent, /重命名/);
  assert.match(menu.textContent, /删除群聊/);
  assert.equal(menu.querySelectorAll(".pb-group-menu-item svg").length, 3);
  assert.ok(menu.querySelector(".pb-group-menu-danger"));
  const pin = [...menu.querySelectorAll(".pb-group-menu-item")].find((button) =>
    button.textContent.includes("置顶群聊"),
  );
  assert.ok(pin);
  pin.click();
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal(pinnedClicked, true);
  assert.ok(container.querySelector(".pb-row-pin"));
  cleanup();
  dom.window.close();
});

test("activity view mutations do not clear workspace or pin hints", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const codexPath = "/Users/me/Develop/codex-host";
  const snap = snapshot();
  snap.meta.workspaces.push({
    path: codexPath,
    title: "codex-host",
    workspaceId: "codex-host",
    sessionIds: [],
  });
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const group = document.createElement("div");
  group.setAttribute("data-sidebar-group", "");
  const header = document.createElement("div");
  header.setAttribute("data-row-key", `workspace:${codexPath}`);
  const title = document.createElement("span");
  title.className = "test-titleText";
  title.textContent = "codex-host";
  header.append(title);
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  group.append(header, row);
  sidebar.append(group);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, {
    values: {
      boardPrefs: JSON.stringify({
        workspaceAssignments: { w1: codexPath },
      }),
    },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(container.querySelector(`[data-key="${codexPath}"] .pb-row-title-text`));
  group.remove();
  const activityRoot = document.createElement("div");
  const region = document.createElement("div");
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", "活动视图");
  activityRoot.append(region);
  const activityRow = document.createElement("div");
  activityRow.setAttribute("data-row-key", "session:w1");
  activityRoot.append(activityRow);
  document.body.append(activityRoot);
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.ok(container.querySelector(`[data-key="${codexPath}"] .pb-row-title-text`));
  cleanup();
  dom.window.close();
});

test("recent rows do not erase a moved workspace assignment", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const codexPath = "/Users/me/Develop/codex-host";
  const snap = snapshot();
  snap.meta.workspaces.push({
    path: codexPath,
    title: "codex-host",
    workspaceId: "codex-host",
    sessionIds: [],
  });
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const recent = document.createElement("div");
  recent.setAttribute("data-sidebar-group", "");
  const recentRow = document.createElement("div");
  recentRow.setAttribute("data-row-key", "recent:w1");
  recent.append(recentRow);
  sidebar.append(recent);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, {
    values: {
      boardPrefs: JSON.stringify({
        workspaceAssignments: { w1: codexPath },
      }),
    },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(container.querySelector(`[data-key="${codexPath}"] .pb-row-title-text`));
  cleanup();
  dom.window.close();
});

test("duplicate sidebar rows prefer the persisted workspace assignment", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const testPath = "/Users/me/Demo/sidebar";
  const codexPath = "/Users/me/Develop/codex-host";
  snap.meta.workspaces.push({
    path: codexPath,
    title: "codex-host",
    workspaceId: "codex-host",
    sessionIds: [],
  });
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  for (const path of [testPath, codexPath]) {
    const group = document.createElement("div");
    const row = document.createElement("div");
    row.setAttribute("data-row-key", "session:w1");
    if (path === codexPath) {
      group.setAttribute("data-sidebar-group", "codex-project:test");
      const heading = document.createElement("div");
      heading.setAttribute("data-row-key", "workspace:codex-project:test");
      const title = document.createElement("span");
      title.className = "test-titleText";
      title.textContent = "codex-host";
      heading.append(title);
      group.append(heading, row);
    } else {
      group.setAttribute("data-sidebar-group", "test");
      const header = document.createElement("div");
      header.setAttribute("data-row-key", `workspace:${path}`);
      const title = document.createElement("span");
      title.className = "test-titleText";
      title.textContent = "Sidebar Project";
      header.append(title);
      group.append(header, row);
    }
    sidebar.append(group);
  }
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, {
    values: {
      boardPrefs: JSON.stringify({
        workspaceAssignments: { w1: codexPath },
      }),
    },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const columns = [...container.querySelectorAll(".pb-col")];
  const codexColumn = columns.find((node) => node.dataset.key === codexPath);
  const testColumn = columns.find((node) => node.dataset.key === testPath);
  assert.ok(codexColumn);
  assert.equal(codexColumn.querySelector(".pb-row-title-text")?.textContent, "Sidebar board thread");
  assert.ok(!testColumn || !testColumn.querySelector(".pb-row-title-text"));
  cleanup();
  dom.window.close();
});

test("real sidebar projections keep a project-less parent in its assigned workspace", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const codexPath = "/Users/me/Develop/project/codex-host";
  const testPath = "/Users/me/Desktop/test";
  const snap = snapshot();
  snap.meta.workspaces = [
    { path: testPath, title: "test", workspaceId: "w-test", sessionIds: [] },
    { path: codexPath, title: "codex-host", workspaceId: "w-codex", sessionIds: [] },
  ];
  const parent = {
    id: "deepseek-harness:session-parent",
    harnessId: "deepseek-harness",
    nativeId: "session-parent",
    hostThreadId: "host-parent",
    threadId: "host-parent",
    title: "修复 DSH 会话无法继续发送消息",
    cwd: "/Users/me/Documents/Codex/2026-12-10/dsh-pi-thread",
    updatedAtMs: now,
    createdAtMs: now - 5000,
    archived: false,
    state: "idle",
    unread: false,
  };
  const testChild = {
    id: "deepseek-harness:session-test-child",
    harnessId: "deepseek-harness",
    nativeId: "session-test-child",
    hostThreadId: "host-test-child",
    parentThreadId: "host-parent",
    title: "项目看板",
    cwd: testPath,
    updatedAtMs: now - 1000,
    createdAtMs: now - 4000,
    archived: false,
    state: "idle",
    unread: false,
  };
  const codexChild = {
    id: "deepseek-harness:session-codex-child",
    harnessId: "deepseek-harness",
    nativeId: "session-codex-child",
    hostThreadId: "host-codex-child",
    parentThreadId: "host-parent",
    title: "项目看板-最新4问题+2bug",
    cwd: codexPath,
    updatedAtMs: now - 2000,
    createdAtMs: now - 3000,
    archived: false,
    state: "idle",
    unread: false,
  };
  snap.sessions = [parent, testChild, codexChild];
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  sidebar.innerHTML = `
    <div data-sidebar-group="codex-project:proj-test">
      <div data-row-key="workspace:codex-project:proj-test" role="treeitem">
        <span class="x_titleText_y">test</span>
      </div>
      <div data-row-key="linked:codex-project:proj-test:host-parent" role="treeitem"></div>
    </div>
    <div data-sidebar-group="codex-project:proj-codex">
      <div data-row-key="workspace:codex-project:proj-codex" role="treeitem">
        <span class="x_titleText_y">codex-host</span>
      </div>
      <div data-row-key="session:host-parent" role="treeitem"></div>
    </div>
    <div data-sidebar-group="">
      <div data-row-key="workspace:" role="treeitem"><span>最近</span></div>
      <div data-row-key="recent:host-parent" role="treeitem"></div>
    </div>
  `;
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, {
    values: {
      boardPrefs: JSON.stringify({
        workspaceAssignments: { "host-parent": codexPath },
      }),
    },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const columns = [...container.querySelectorAll(".pb-col")];
  const codexColumn = columns.find((node) => node.dataset.key === codexPath);
  const testColumn = columns.find((node) => node.dataset.key === testPath);
  assert.ok(codexColumn);
  assert.equal(
    codexColumn.querySelector(".pb-row-title-text")?.textContent,
    "修复 DSH 会话无法继续发送消息",
  );
  assert.ok(!testColumn || !testColumn.querySelector(".pb-row-title-text"));

  const activity = document.createElement("div");
  activity.setAttribute("role", "region");
  activity.setAttribute("aria-label", "活动视图");
  document.body.append(activity);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.ok(container.querySelector(`[data-key="${codexPath}"] .pb-row-title-text`));
  activity.remove();
  const expanded = document.createElement("div");
  expanded.setAttribute("data-row-key", "session:host-other");
  sidebar.append(expanded);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.ok(container.querySelector(`[data-key="${codexPath}"] .pb-row-title-text`));
  assert.ok(!container.querySelector(`[data-key="${testPath}"] .pb-row-title-text`));
  cleanup();
  dom.window.close();
});

test("persisted workspace assignment applies while the activity view is open", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const codexPath = "/Users/me/Develop/project/codex-host";
  const testPath = "/Users/me/Desktop/test";
  const snap = snapshot();
  snap.meta.workspaces = [
    { path: testPath, title: "test", workspaceId: "w-test", sessionIds: [] },
    { path: codexPath, title: "codex-host", workspaceId: "w-codex", sessionIds: [] },
  ];
  snap.sessions = [
    {
      id: "deepseek-harness:session-parent",
      harnessId: "deepseek-harness",
      nativeId: "session-parent",
      hostThreadId: "host-parent",
      threadId: "host-parent",
      title: "修复 DSH 会话无法继续发送消息",
      cwd: "/Users/me/Documents/Codex/2026-12-10/dsh-pi-thread",
      updatedAtMs: now,
      createdAtMs: now - 5000,
      archived: false,
      state: "idle",
      unread: false,
    },
    {
      id: "deepseek-harness:session-test-child",
      harnessId: "deepseek-harness",
      nativeId: "session-test-child",
      hostThreadId: "host-test-child",
      parentThreadId: "host-parent",
      title: "项目看板",
      cwd: testPath,
      updatedAtMs: now - 1000,
      createdAtMs: now - 4000,
      archived: false,
      state: "idle",
      unread: false,
    },
  ];
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const activity = document.createElement("div");
  activity.setAttribute("role", "region");
  activity.setAttribute("aria-label", "活动视图");
  sidebar.append(activity);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, {
    values: {
      boardPrefs: JSON.stringify({
        workspaceAssignments: { "host-parent": codexPath },
      }),
    },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(container.querySelector(`[data-key="${codexPath}"] .pb-row-title-text`));
  assert.ok(!container.querySelector(`[data-key="${testPath}"] .pb-row-title-text`));
  cleanup();
  dom.window.close();
});

test("a collapsed workspace keeps its last known session assignment", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const workspacePath = "/Users/me/Develop/project/ibmp-frontend";
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const group = document.createElement("div");
  group.setAttribute("data-sidebar-group", "");
  const header = document.createElement("div");
  header.setAttribute("data-row-key", `workspace:${workspacePath}`);
  const headerTitle = document.createElement("span");
  headerTitle.className = "test-titleText";
  headerTitle.textContent = "IBMP";
  header.append(headerTitle);
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  group.append(header, row);
  sidebar.append(group);
  document.body.append(sidebar);
  const snap = snapshot();
  snap.meta.workspaces.push({
    path: workspacePath,
    title: "IBMP",
    workspaceId: "ibmp",
    sessionIds: [],
  });
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(container.querySelector(`[data-key="${workspacePath}"] .pb-row-title-text`));
  group.remove();
  const unknown = document.createElement("div");
  unknown.setAttribute("data-row-key", "session:unknown");
  sidebar.append(unknown);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.ok(container.querySelector(`[data-key="${workspacePath}"] .pb-row-title-text`));
  cleanup();
  dom.window.close();
});

test("sidebar pinned order drives board pin membership and order", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  markSidebarVisible(sidebar);
  const section = document.createElement("div");
  section.setAttribute("data-sidebar-pinned", "true");
  for (const id of ["b", "a"]) {
    const row = document.createElement("div");
    row.setAttribute("data-row-key", `session:${id}`);
    row.setAttribute("data-thread-pinned", "true");
    row.setAttribute("data-thread-depth", "0");
    section.append(row);
  }
  sidebar.append(section);
  document.body.append(sidebar);
  const snap = snapshot();
  snap.sessions = ["a", "b", "c"].map((id, index) => ({
    id: `codex:${id}`,
    harnessId: "codex",
    nativeId: id,
    title: `Thread ${id}`,
    cwd: "/Users/me/Demo/sidebar",
    updatedAtMs: snap.generatedAt - index,
    createdAtMs: snap.generatedAt - 1000,
    archived: false,
    hostPinned: true,
    state: "idle",
  }));
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const rows = [...container.querySelectorAll(".pb-row")];
  const titleOf = (row) => row.querySelector(".pb-row-title-text")?.textContent;
  assert.deepEqual(rows.slice(0, 2).map(titleOf), ["Thread b", "Thread a"]);
  const cRow = rows.find((row) => titleOf(row) === "Thread c");
  assert.ok(cRow);
  assert.equal(cRow.querySelector(".pb-row-pin"), null);
  assert.ok(rows[0].querySelector(".pb-row-pin"));
  assert.equal(rows[0].draggable, true);
  assert.equal(rows[1].draggable, true);
  assert.equal(cRow.draggable, false);
  cleanup();
  dom.window.close();
});

test("a sidebar rename reaches the board without waiting for a snapshot", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  const title = document.createElement("span");
  title.className = "test-titleText";
  title.textContent = "Sidebar board thread";
  row.append(title);
  sidebar.append(row);
  document.body.append(sidebar);
  const snap = snapshot();
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelector(".pb-row-title-text").textContent, "Sidebar board thread");
  title.textContent = "Renamed in the sidebar";
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(container.querySelector(".pb-row-title-text").textContent, "Renamed in the sidebar");
  cleanup();
  dom.window.close();
});

test("a sidebar workspace rename updates the column title immediately", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "workspace:w1");
  const title = document.createElement("span");
  title.className = "test-titleText";
  title.textContent = "Sidebar Project";
  row.append(title);
  sidebar.append(row);
  document.body.append(sidebar);
  const snap = snapshot();
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelector(".pb-col-name-text").textContent, "Sidebar Project");
  title.textContent = "Renamed Workspace";
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(container.querySelector(".pb-col-name-text").textContent, "Renamed Workspace");
  cleanup();
  dom.window.close();
});

test("pinned row drag survives drag-start pointercancel and clears all state after drop", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  markSidebarVisible(sidebar);
  const section = document.createElement("div");
  section.setAttribute("data-sidebar-pinned", "true");
  const sidebarRows = {};
  for (const id of ["a", "b"]) {
    const row = document.createElement("div");
    row.setAttribute("data-row-key", `session:${id}`);
    row.setAttribute("data-thread-pinned", "true");
    row.setAttribute("data-thread-depth", "0");
    sidebarRows[id] = row;
    section.append(row);
  }
  sidebar.append(section);
  document.body.append(sidebar);
  let sidebarDragSource = "";
  let sidebarDragEnds = 0;
  for (const id of ["a", "b"]) {
    const row = sidebarRows[id];
    row.addEventListener("dragstart", (event) => {
      sidebarDragSource = id;
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", id);
      }
    });
    row.addEventListener("dragover", (event) => {
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "move";
      }
    });
    row.addEventListener("drop", (event) => {
      event.preventDefault();
      const source = sidebarRows[sidebarDragSource];
      if (source && sidebarDragSource !== id) {
        if (event.clientY < 0) {
          row.after(source);
        } else {
          row.before(source);
        }
      }
    });
    row.addEventListener("dragend", () => {
      sidebarDragEnds += 1;
    });
  }
  const snap = snapshot();
  snap.sessions = ["a", "b"].map((id, index) => ({
    id: `codex:${id}`,
    harnessId: "codex",
    nativeId: id,
    title: `Thread ${id}`,
    cwd: "/Users/me/Demo/sidebar",
    updatedAtMs: snap.generatedAt - index,
    createdAtMs: snap.generatedAt - 1000,
    archived: false,
    hostPinned: true,
    state: "idle",
  }));
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (v) => v,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const rows = [...container.querySelectorAll(".pb-row")];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].draggable, true);
  const board = container.querySelector(".pb-board");
  rows[0].dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  board.dispatchEvent(
    new dom.window.MouseEvent("pointermove", { bubbles: true, clientX: 30, clientY: 0 }),
  );
  assert.equal(board.classList.contains("pb-panning"), false);
  rows[0].dispatchEvent(new dom.window.Event("dragstart", { bubbles: true, cancelable: true }));
  assert.ok(rows[0].classList.contains("pb-row-dragging"));
  rows[0].dispatchEvent(new dom.window.Event("pointercancel", { bubbles: true }));
  rows[0].dispatchEvent(new dom.window.MouseEvent("pointerup", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(rows[0].classList.contains("pb-row-dragging"));
  rows[1].dispatchEvent(
    new dom.window.MouseEvent("dragover", {
      bubbles: true,
      cancelable: true,
      clientY: 10,
    }),
  );
  assert.ok(rows[1].classList.contains("pb-row-drop-after"));
  rows[1].dispatchEvent(
    new dom.window.MouseEvent("drop", {
      bubbles: true,
      cancelable: true,
      clientY: 10,
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.equal(container.querySelectorAll(".pb-row-dragging").length, 0);
  assert.equal(container.querySelectorAll(".pb-row-drop-before, .pb-row-drop-after").length, 0);
  assert.equal(sidebarDragEnds, 1);
  assert.deepEqual(
    [...section.querySelectorAll("[data-row-key]")].map((row) => row.getAttribute("data-row-key")),
    ["session:b", "session:a"],
  );
  assert.deepEqual(
    [...container.querySelectorAll(".pb-row .pb-row-title-text")].map((node) => node.textContent),
    ["Thread b", "Thread a"],
  );
  cleanup();
  dom.window.close();
});

function markSidebarVisible(sidebar) {
  sidebar.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 280,
    bottom: 800,
    width: 280,
    height: 800,
    toJSON() {},
  });
}

function makeBoardApi(dom, snapshotSource, options = {}) {
  const state = {
    calls: { snapshot: 0, markSeen: [], requestOpen: [] },
    values: { ...(options.values || {}) },
    storageListeners: new Set(),
  };
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: options.locale || "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: options.signal || new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    ...(options.threadTree ? { threadTree: options.threadTree } : {}),
    storage: {
      get: async () => ({ ...state.values }),
      set: async (next) => {
        state.values = { ...next };
        return { ...state.values };
      },
      onChange(listener) {
        state.storageListeners.add(listener);
        return () => state.storageListeners.delete(listener);
      },
    },
    backend: {
      invoke: async (method, params) => {
        if (method === "board.cachedSnapshot") {
          return options.cachedSnapshot ?? null;
        }
        if (method === "board.snapshot") {
          state.calls.snapshot += 1;
          return typeof snapshotSource === "function"
            ? snapshotSource(state.calls.snapshot, params)
            : snapshotSource;
        }
        if (method === "board.markSeen") {
          state.calls.markSeen.push(params);
          return { ok: true };
        }
        if (method === "board.requestOpen") {
          state.calls.requestOpen.push(params);
          return { ok: true };
        }
        throw new Error(`unknown method ${method}`);
      },
    },
    emitStorage(values) {
      state.values = { ...values };
      for (const listener of state.storageListeners) {
        listener({ ...values });
      }
    },
  };
  return { api, state };
}

function appendParentSummary(sidebar, parentId, count) {
  const sidebarRow = document.createElement("div");
  sidebarRow.setAttribute("data-row-key", `session:${parentId}`);
  const summaryWrap = document.createElement("span");
  summaryWrap.setAttribute("data-thread-summary", "");
  const summary = document.createElement("span");
  summary.setAttribute("data-thread-tree-activity", "completed");
  summary.textContent = ` · ${count} 未读`;
  summaryWrap.append(summary);
  sidebarRow.append(summaryWrap);
  sidebar.append(sidebarRow);
  return { sidebarRow, summaryWrap, summary };
}

function rowByTitle(container, title) {
  return [...container.querySelectorAll(".pb-row")].find(
    (row) => row.querySelector(".pb-row-title-text")?.textContent === title,
  );
}

test("collapsed summary does not guess completion when a direct child has children", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const base = {
    harnessId: "codex",
    cwd: "/Users/me/Demo/sidebar",
    archived: false,
    unread: false,
    state: "idle",
    updatedAtMs: now,
    createdAtMs: now - 1000,
  };
  const snap = snapshot();
  snap.sessions = [
    {
      ...base,
      id: "codex:parent",
      nativeId: "parent",
      hostThreadId: "host-parent",
      title: "Parent",
    },
    {
      ...base,
      id: "codex:child",
      nativeId: "child",
      hostThreadId: "host-child",
      parentThreadId: "host-parent",
      title: "Child",
      updatedAtMs: now - 1000,
    },
    {
      ...base,
      id: "codex:grand",
      nativeId: "grand",
      hostThreadId: "host-grand",
      parentThreadId: "host-child",
      title: "Grandchild",
      updatedAtMs: now - 500,
    },
  ];
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  appendParentSummary(sidebar, "host-parent", 1);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const childRow = rowByTitle(container, "Child");
  assert.ok(childRow);
  assert.equal(childRow.querySelector(".pb-chip-unread"), null);
  assert.equal(childRow.querySelector(".pb-dot-unread"), null);
  const parentRow = rowByTitle(container, "Parent");
  parentRow.querySelector(".pb-sub-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(rowByTitle(container, "Parent")?.querySelector(".pb-sub-completed")?.textContent, "1 已完成");
  cleanup();
  dom.window.close();
});

test("collapsed summary infers leaf child completion across parentThreadId aliases", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const base = {
    harnessId: "codex",
    cwd: "/Users/me/Demo/sidebar",
    archived: false,
    unread: false,
    state: "idle",
    updatedAtMs: now,
    createdAtMs: now - 1000,
  };
  const snap = snapshot();
  snap.sessions = [
    {
      ...base,
      id: "codex:parent-native",
      nativeId: "parent-native",
      hostThreadId: "host-parent",
      title: "Parent",
    },
    {
      ...base,
      id: "codex:child",
      nativeId: "child",
      hostThreadId: "host-child",
      parentThreadId: "parent-native",
      title: "Child",
      updatedAtMs: now - 1000,
    },
  ];
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  appendParentSummary(sidebar, "host-parent", 1);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(rowByTitle(container, "Child")?.querySelector(".pb-chip-unread")?.textContent, "已完成");
  cleanup();
  dom.window.close();
});

test("inferred child completion clears when summary drops to zero or disappears", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const base = {
    harnessId: "codex",
    cwd: "/Users/me/Demo/sidebar",
    archived: false,
    unread: false,
    state: "idle",
    updatedAtMs: now,
    createdAtMs: now - 1000,
  };
  const snap = snapshot();
  snap.sessions = [
    {
      ...base,
      id: "codex:parent",
      nativeId: "parent",
      hostThreadId: "host-parent",
      title: "Parent",
    },
    {
      ...base,
      id: "codex:child",
      nativeId: "child",
      hostThreadId: "host-child",
      parentThreadId: "host-parent",
      title: "Child",
      updatedAtMs: now - 1000,
    },
  ];
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const { summaryWrap, summary } = appendParentSummary(sidebar, "host-parent", 1);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(rowByTitle(container, "Child")?.querySelector(".pb-chip-unread"));
  summary.textContent = " · 0 未读";
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.equal(rowByTitle(container, "Child")?.querySelector(".pb-chip-unread"), null);
  summary.textContent = " · 1 未读";
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.ok(rowByTitle(container, "Child")?.querySelector(".pb-chip-unread"));
  summaryWrap.remove();
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.equal(rowByTitle(container, "Child")?.querySelector(".pb-chip-unread"), null);
  cleanup();
  dom.window.close();
});

test("thread tree completion unread survives a later snapshot", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  let emitTree = () => {};
  const snapshots = [];
  const { api, state } = makeBoardApi(
    dom,
    (call) => {
      const snap = snapshot();
      snap.sessions[0].state = "running";
      if (call > 1) {
        snap.sessions[0].state = "idle";
        snap.sessions[0].unread = false;
      }
      snapshots.push(snap);
      return snap;
    },
    {
      values: { boardPrefs: "{}" },
      threadTree: {
        onChange(listener) {
          emitTree = listener;
          return () => {};
        },
      },
    },
  );
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  emitTree({ nodes: { w1: { status: "idle", archived: false } } });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelector(".pb-chip-unread")?.textContent, "已完成");
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  document.body.append(sidebar);
  const unknown = document.createElement("div");
  unknown.setAttribute("data-row-key", "session:unknown");
  sidebar.append(unknown);
  await new Promise((resolve) => setTimeout(resolve, 750));
  assert.ok(state.calls.snapshot >= 2);
  assert.equal(container.querySelector(".pb-chip-unread")?.textContent, "已完成");
  assert.equal(container.querySelector(".pb-chip-running"), null);
  cleanup();
  dom.window.close();
});

test("workspace assignment pruning only runs for complete snapshots", async () => {
  const cases = [
    { label: "complete", truncated: false, incomplete: [], keep: false },
    { label: "truncated", truncated: true, incomplete: [], keep: true },
    { label: "incompleteSources", truncated: false, incomplete: ["codex"], keep: true },
    { label: "registryUnavailable", truncated: false, incomplete: [], registryAvailable: false, keep: true },
  ];
  for (const item of cases) {
    const dom = createWorld();
    const container = document.createElement("div");
    document.body.append(container);
    const snap = snapshot();
    snap.meta.truncated = item.truncated;
    if (item.incomplete.length) {
      snap.meta.incompleteSources = item.incomplete;
    }
    if (item.registryAvailable === false) {
      snap.meta.workspaceRegistryAvailable = false;
    }
    const { api, state } = makeBoardApi(dom, snap, {
      values: {
        boardPrefs: JSON.stringify({
          workspaceAssignments: { "missing-session": "/Users/me/Old" },
        }),
      },
    });
    const cleanup = await mountBoard(container, api);
    await new Promise((resolve) => setTimeout(resolve, 180));
    const saved = JSON.parse(state.values.boardPrefs);
    const assignments = saved.workspaceAssignments || {};
    assert.equal(
      "missing-session" in assignments,
      item.keep,
      `${item.label} should ${item.keep ? "keep" : "prune"} assignments`,
    );
    cleanup();
    dom.window.close();
  }
});

test("complete snapshots prune stale persisted board preferences", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const stale = {
    groupStamps: { ghost: { updatedAtMs: 1, lastSeq: 1 } },
    workspaceAssignments: { ghost: "/Users/me/Old" },
    order: ["/Users/me/Old", "/Users/me/Demo/sidebar"],
    hidden: ["/Users/me/Old"],
    pinned: ["/Users/me/Old"],
    threadPins: ["ghost"],
  };
  const { api, state } = makeBoardApi(dom, snap, {
    values: { boardPrefs: JSON.stringify(stale) },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 160));
  const prefs = JSON.parse(state.values.boardPrefs);
  assert.deepEqual(prefs.groupStamps, {});
  assert.deepEqual(prefs.workspaceAssignments, {});
  assert.deepEqual(prefs.order, ["/Users/me/Demo/sidebar"]);
  assert.deepEqual(prefs.hidden, []);
  assert.deepEqual(prefs.pinned, []);
  assert.deepEqual(prefs.threadPins, []);
  cleanup();
  dom.window.close();
});

test("external storage workspaceAssignments updates reach the board immediately", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  document.body.append(sidebar);
  const snap = snapshot();
  snap.meta.workspaces.push({
    path: "/Users/me/New",
    title: "New",
    workspaceId: "w-new",
    sessionIds: [],
  });
  const harness = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, harness.api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelector(".pb-col").dataset.key, "/Users/me/Demo/sidebar");
  harness.api.emitStorage({
    ...harness.state.values,
    boardPrefs: JSON.stringify({
      workspaceAssignments: { w1: "/Users/me/New" },
    }),
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(container.querySelector(".pb-col").dataset.key, "/Users/me/New");
  cleanup();
  dom.window.close();
});

test("structural sidebar changes coalesce reloads and ignore workspace rows", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  let resolveSecond;
  const second = new Promise((resolve) => {
    resolveSecond = resolve;
  });
  const { api, state } = makeBoardApi(
    dom,
    (call) => {
      if (call === 1) {
        return snapshot();
      }
      if (call === 2) {
        return second;
      }
      return snapshot();
    },
    { values: { boardPrefs: "{}" } },
  );
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(state.calls.snapshot, 1);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  document.body.append(sidebar);
  const wrapper = document.createElement("div");
  const wrapperRow = document.createElement("div");
  wrapperRow.setAttribute("data-row-key", "session:wrapper-new");
  wrapper.append(wrapperRow);
  sidebar.append(wrapper);
  await new Promise((resolve) => setTimeout(resolve, 660));
  assert.equal(state.calls.snapshot, 2);
  const secondWrapper = document.createElement("div");
  const secondRow = document.createElement("div");
  secondRow.setAttribute("data-row-key", "session:second-new");
  secondWrapper.append(secondRow);
  sidebar.append(secondWrapper);
  await new Promise((resolve) => setTimeout(resolve, 660));
  assert.equal(state.calls.snapshot, 2);
  resolveSecond(snapshot());
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(state.calls.snapshot, 3);
  const workspaceRow = document.createElement("div");
  workspaceRow.setAttribute("data-row-key", "workspace:/Users/me/Expanded");
  sidebar.append(workspaceRow);
  await new Promise((resolve) => setTimeout(resolve, 660));
  assert.equal(state.calls.snapshot, 3);
  cleanup();
  dom.window.close();
});

test("activity updates during a snapshot load are coalesced", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  let finishSnapshot;
  let listener;
  const pending = new Promise((resolve) => {
    finishSnapshot = resolve;
  });
  const { api, state } = makeBoardApi(dom, (call) => {
    if (call === 2) {
      return pending;
    }
    const value = snapshot();
    value.sessions[0].unread = call >= 3;
    return value;
  });
  api.activity = {
    onChange(callback) {
      listener = callback;
      return () => { listener = null; };
    },
  };
  const cleanup = await mountBoard(container, api);
  listener();
  listener();
  listener();
  assert.equal(state.calls.snapshot, 2);
  finishSnapshot(snapshot());
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(state.calls.snapshot, 3);
  assert.equal(container.querySelector(".pb-chip-unread")?.textContent, "已完成");
  cleanup();
  assert.equal(listener, null);
  dom.window.close();
});

test("a failed snapshot chunk leaves the displayed cache intact", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const cached = snapshot();
  const replacement = snapshot();
  replacement.sessions[0].title = "Replacement session";
  let fail = true;
  const { api } = makeBoardApi(dom, null, { cachedSnapshot: cached });
  const invoke = api.backend.invoke;
  const json = JSON.stringify(replacement);
  const split = Math.floor(json.length / 2);
  api.backend.invoke = async (method, params) => {
    if (method === "board.snapshot") {
      return { snapshotId: "new", chunkCount: 2, chunk: json.slice(0, split) };
    }
    if (method === "board.snapshotChunk") {
      if (fail) {
        throw new Error("Connection closed");
      }
      assert.deepEqual(params, { snapshotId: "new", index: 1 });
      return json.slice(split);
    }
    return invoke(method, params);
  };
  let refresh;
  api.activity = {
    onChange(listener) {
      refresh = listener;
      return () => {};
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(rowByTitle(container, cached.sessions[0].title));
  assert.equal(container.querySelector(".pb-toast")?.hidden, false);
  fail = false;
  refresh();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(rowByTitle(container, replacement.sessions[0].title));
  assert.equal(rowByTitle(container, cached.sessions[0].title), undefined);
  cleanup();
  dom.window.close();
});

test("group pin pending timeout restores host state and cleanup clears the timer", async () => {
  const runCase = async (cleanupBeforeTimeout) => {
    const dom = createWorld();
    const container = document.createElement("div");
    document.body.append(container);
    const originalSetTimeout = dom.window.setTimeout.bind(dom.window);
    dom.window.setTimeout = (fn, ms, ...args) =>
      originalSetTimeout(fn, ms === 5000 ? 20 : ms, ...args);
    const snap = snapshot();
    snap.meta.groups = [
      {
        roomId: "room-1",
        title: "角色群聊",
        defaultCwd: "/Users/me/Demo/sidebar",
        updatedAt: new Date().toISOString(),
        pinned: false,
        members: [{ threadId: "w1", displayName: "代码审查员", status: "active" }],
      },
    ];
    const sidebar = document.createElement("div");
    sidebar.setAttribute("data-cx-region", "sidebar");
    const groupSidebarRow = document.createElement("div");
    groupSidebarRow.setAttribute("role", "treeitem");
    groupSidebarRow.setAttribute("data-row-key", "pinned-group:room-1");
    groupSidebarRow.setAttribute("data-group-room-id", "room-1");
    groupSidebarRow.addEventListener("contextmenu", () => {
      const nativeMenu = document.createElement("div");
      nativeMenu.setAttribute("role", "menu");
      nativeMenu.getBoundingClientRect = () => ({
        left: 0,
        top: 0,
        right: 100,
        bottom: 100,
        width: 100,
        height: 100,
      });
      const pinButton = document.createElement("button");
      pinButton.textContent = "置顶群聊";
      pinButton.addEventListener("click", () => {
        nativeMenu.remove();
      });
      nativeMenu.append(pinButton);
      document.body.append(nativeMenu);
    });
    sidebar.append(groupSidebarRow);
    document.body.append(sidebar);
    const { api, state } = makeBoardApi(dom, snap, {
      values: { boardPrefs: "{}" },
    });
    const cleanup = await mountBoard(container, api);
    await new Promise((resolve) => setTimeout(resolve, 40));
    container.querySelector(".pb-row .pb-row-act").click();
    const menu = container.querySelector(".pb-pop-row-menu");
    const pin = [...menu.querySelectorAll(".pb-group-menu-item")].find((button) =>
      button.textContent.includes("置顶群聊"),
    );
    pin.click();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const snapshotCalls = state.calls.snapshot;
    if (cleanupBeforeTimeout) {
      cleanup();
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.ok(state.calls.snapshot <= snapshotCalls);
    } else {
      assert.equal(container.querySelector(".pb-row-pin"), null);
      assert.match(container.querySelector(".pb-toast").textContent, /未确认/u);
      cleanup();
    }
    dom.window.close();
  };
  await runCase(false);
  await runCase(true);
});

test("web thread tree listener failures are isolated from other listeners", async () => {
  const dom = createWorld();
  const disposers = [];
  let registered = null;
  let watched = null;
  const api = {
    id: "project-board",
    apiVersion: 1,
    signal: new dom.window.AbortController().signal,
    panels: {
      register(config) {
        registered = config;
        return () => {};
      },
    },
    track(dispose) {
      disposers.push(dispose);
    },
    threads: {
      watchTree(callback) {
        watched = callback;
        return () => {};
      },
    },
    navigate: { async openThread() {} },
    assets: { url: () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (next) => next,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snapshot();
        if (method === "board.markSeen") return { ok: true };
        if (method === "board.takeOpen") return { threadId: "" };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const { activate } = await import("./web/index.mjs");
  await activate(api);
  const container = document.createElement("div");
  document.body.append(container);
  const cleanupPanel = await registered.render(
    container,
    new dom.window.AbortController().signal,
  );
  const originalRaf = dom.window.requestAnimationFrame;
  dom.window.requestAnimationFrame = () => {
    throw new Error("listener failed");
  };
  let threw = false;
  try {
    watched({ nodes: { w1: { status: "idle", archived: false } } });
  } catch {
    threw = true;
  }
  assert.equal(threw, false);
  dom.window.requestAnimationFrame = originalRaf;
  cleanupPanel();
  for (const dispose of disposers) {
    dispose();
  }
  dom.window.close();
});

test("real pinned-group sidebar rows keep a group chat pinned on the board", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.meta.groups = [
    {
      roomId: "room-1",
      title: "角色群聊",
      defaultCwd: "/Users/me/Demo/sidebar",
      updatedAt: new Date().toISOString(),
      pinned: false,
      members: [{ threadId: "w1", displayName: "代码审查员", status: "active" }],
    },
  ];
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  markSidebarVisible(sidebar);
  const pinned = document.createElement("div");
  pinned.setAttribute("data-sidebar-pinned", "true");
  const groupRow = document.createElement("div");
  groupRow.setAttribute("role", "treeitem");
  groupRow.setAttribute("data-row-key", "pinned-group:room-1");
  groupRow.setAttribute("data-group-room-id", "room-1");
  pinned.append(groupRow);
  sidebar.append(pinned);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const groupBoardRow = rowByTitle(container, "角色群聊");
  assert.ok(groupBoardRow);
  assert.ok(groupBoardRow.querySelector(".pb-row-pin"));
  cleanup();
  dom.window.close();
});

test("unarchive reveals an archived sidebar row and runs the native action", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions[0].archived = true;
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  let filterMode = "hide";
  let unarchived = 0;
  const trigger = document.createElement("button");
  trigger.setAttribute("aria-label", "视图选项");
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  row.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 });
    const item = document.createElement("button");
    item.setAttribute("role", "menuitem");
    item.textContent = "取消归档";
    item.addEventListener("click", () => {
      unarchived += 1;
      row.remove();
      menu.remove();
    });
    menu.append(item);
    document.body.append(menu);
  });
  trigger.addEventListener("click", () => {
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    for (const [label, mode] of [
      ["隐藏已归档", "hide"],
      ["全部对话（显示已归档）", "show"],
      ["仅显示已归档", "only"],
    ]) {
      const item = document.createElement("button");
      item.setAttribute("role", "menuitem");
      item.textContent = label;
      item.addEventListener("click", () => {
        filterMode = mode;
        if (mode === "show" && !row.isConnected) {
          sidebar.append(row);
        }
        menu.remove();
      });
      menu.append(item);
    }
    document.body.append(menu);
  });
  sidebar.append(trigger);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, {
    values: { boardPrefs: JSON.stringify({ filter: "onlyArchived" }) },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const boardRow = rowByTitle(container, "Sidebar board thread");
  assert.ok(boardRow);
  boardRow.querySelector(".pb-row-act").click();
  await new Promise((resolve) => setTimeout(resolve, 1300));
  assert.equal(unarchived, 1);
  assert.equal(filterMode, "hide");
  cleanup();
  dom.window.close();
});



test("section headers collapse and survive a board refresh", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const { api, state } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelectorAll(".pb-row-title-text").length, 1);
  const firstTool = container.querySelector(".pb-col-tools .pb-mini");
  container.querySelector(".pb-sec-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(container.querySelector(".pb-sec-rows").hidden, true);
  assert.equal(container.querySelector(".pb-col-tools .pb-mini"), firstTool);
  const prefs = JSON.parse(state.values.boardPrefs);
  assert.equal(prefs.collapsedSections.length, 1);
  prefs.rowHeight = 34;
  api.emitStorage({ ...state.values, boardPrefs: JSON.stringify(prefs) });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(container.querySelector(".pb-sec-rows").hidden, true);
  container.querySelector(".pb-sec-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(container.querySelector(".pb-sec-rows").hidden, false);
  assert.equal(container.querySelectorAll(".pb-row-title-text").length, 1);
  assert.equal(JSON.parse(state.values.boardPrefs).collapsedSections.length, 0);
  cleanup();
  dom.window.close();
});

test("view options can filter to pinned sessions only", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions.push({
    ...snap.sessions[0],
    id: "codex:pinned",
    nativeId: "pinned",
    threadId: "pinned",
    hostThreadId: "host-pinned",
    title: "Pinned thread",
    cwd: "/Users/me/Demo/pinned",
    hostPinned: true,
  });
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(container.querySelectorAll(".pb-row-title-text").length, 2);
  container.querySelector('.pb-btn[aria-label="视图选项"]').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const option = [...container.querySelectorAll(".pb-pop-option")].find((node) =>
    node.textContent.includes("只看置顶"),
  );
  assert.ok(option);
  option.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const titles = [...container.querySelectorAll(".pb-row-title-text")].map(
    (node) => node.textContent,
  );
  assert.deepEqual(titles, ["Pinned thread"]);
  cleanup();
  dom.window.close();
});

test("activity view clears session-type filters and restores them", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const { api, state } = makeBoardApi(dom, snapshot(), {
    values: {
      boardPrefs: JSON.stringify({ onlyPinned: true, onlyGroups: true, onlyRegular: true }),
    },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const button = container.querySelector(
    '.pb-head-actions button[aria-label="活动视图"]',
  );
  button.click();
  await new Promise((resolve) => setTimeout(resolve, 170));
  let prefs = JSON.parse(state.values.boardPrefs);
  assert.equal(prefs.activityOnly, true);
  assert.equal(prefs.onlyPinned, true);
  assert.equal(prefs.onlyGroups, true);
  assert.equal(prefs.onlyRegular, true);
  assert.equal(container.querySelectorAll(".pb-row").length, 0);
  button.click();
  await new Promise((resolve) => setTimeout(resolve, 170));
  prefs = JSON.parse(state.values.boardPrefs);
  assert.equal(prefs.activityOnly, false);
  assert.equal(prefs.onlyPinned, true);
  assert.equal(prefs.onlyGroups, true);
  assert.equal(prefs.onlyRegular, true);
  assert.equal(container.querySelectorAll(".pb-row").length, 1);
  cleanup();
  dom.window.close();
});

test("header activity view shows running, waiting and unread sessions", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const base = {
    harnessId: "codex",
    archived: false,
    unread: false,
    state: "idle",
    updatedAtMs: now,
    createdAtMs: now - 10000,
  };
  const snap = snapshot();
  snap.sessions = [
    {
      ...base,
      id: "codex:run",
      nativeId: "run",
      threadId: "run",
      hostThreadId: "host-run",
      title: "Running thread",
      cwd: "/Users/me/Demo/run",
      state: "running",
      parentThreadId: "host-parent",
    },
    {
      ...base,
      id: "codex:parent",
      hostThreadId: "host-parent",
      title: "Parent thread",
      cwd: "/Users/me/Demo/run",
    },
    {
      ...base,
      id: "codex:sibling",
      hostThreadId: "host-sibling",
      parentThreadId: "host-parent",
      title: "Sibling thread",
      cwd: "/Users/me/Demo/run",
    },
    {
      ...base,
      id: "codex:idle",
      nativeId: "idle",
      threadId: "idle",
      hostThreadId: "host-idle",
      title: "Idle thread",
      cwd: "/Users/me/Demo/idle",
    },
    {
      ...base,
      id: "codex:unread",
      nativeId: "unread",
      threadId: "unread",
      hostThreadId: "host-unread",
      title: "Unread thread",
      cwd: "/Users/me/Demo/unread",
      unread: true,
    },
    {
      ...base,
      id: "codex:wait",
      nativeId: "wait",
      threadId: "wait",
      hostThreadId: "host-wait",
      title: "Waiting thread",
      cwd: "/Users/me/Demo/wait",
      state: "waiting",
    },
  ];
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const runningButton = container.querySelector(
    '.pb-head-actions button[aria-label="活动视图"]',
  );
  assert.ok(runningButton);
  assert.equal(container.querySelector(".pb-head-meta").textContent, "4 个项目");
  runningButton.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelectorAll(".pb-row-title-text").length, 5);
  const parent = rowByTitle(container, "Parent thread");
  assert.ok(parent.parentElement.contains(rowByTitle(container, "Running thread")));
  assert.equal(rowByTitle(container, "Sibling thread").closest("[hidden]"), null);
  assert.equal(container.querySelector(".pb-head-meta").textContent, "3 个项目");
  assert.equal(
    container.querySelector('.pb-head-actions button[aria-label="显示全部"]'),
    runningButton,
  );
  runningButton.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(container.querySelectorAll(".pb-row-title-text").length, 6);
  assert.equal(container.querySelector(".pb-head-meta").textContent, "4 个项目");
  cleanup();
  dom.window.close();
});

test("global mark read clears unread sessions", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const base = {
    harnessId: "codex",
    archived: false,
    unread: false,
    state: "idle",
    updatedAtMs: now,
    createdAtMs: now - 10000,
  };
  const snap = snapshot();
  snap.meta.workspaces = [
    {
      path: "/Users/me/Demo/sidebar",
      title: "Sidebar Project",
      workspaceId: "w1",
      sessionIds: ["parent", "child"],
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  snap.sessions = [
    {
      ...base,
      id: "codex:parent",
      nativeId: "parent",
      threadId: "parent",
      hostThreadId: "host-parent",
      title: "Parent",
      cwd: "/Users/me/Demo/sidebar",
      unread: true,
    },
    {
      ...base,
      id: "codex:child",
      nativeId: "child",
      threadId: "child",
      hostThreadId: "host-child",
      parentThreadId: "host-parent",
      title: "Child",
      cwd: "/Users/me/Demo/sidebar",
      unread: true,
      updatedAtMs: now - 1000,
    },
    {
      ...base,
      id: "codex:other",
      nativeId: "other",
      threadId: "other",
      hostThreadId: "host-other",
      title: "Other",
      cwd: "/Users/me/Demo/other",
    },
  ];
  const { api, state } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));

  const column = (key) =>
    [...container.querySelectorAll(".pb-col")].find((node) => node.dataset.key === key);
  const sidebarColumn = column("/Users/me/Demo/sidebar");
  const otherColumn = column("/Users/me/Demo/other");
  assert.ok(sidebarColumn);
  assert.ok(otherColumn);
  const tools = [...sidebarColumn.querySelectorAll(".pb-col-tools .pb-mini")];
  assert.deepEqual(
    tools.map((button) => button.getAttribute("aria-label")),
    ["新建会话", "置顶项目", "隐藏项目"],
  );
  const otherTools = [...otherColumn.querySelectorAll(".pb-col-tools .pb-mini")];
  assert.deepEqual(
    otherTools.map((button) => button.getAttribute("aria-label")),
    ["置顶项目", "隐藏项目"],
  );
  const parentBefore = rowByTitle(container, "Parent");
  assert.ok(parentBefore.querySelector(".pb-dot-unread"));
  parentBefore.querySelector(".pb-sub-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const collapsedParent = rowByTitle(container, "Parent");
  assert.equal(collapsedParent.querySelector(".pb-sub-completed")?.textContent, "1 已完成");
  assert.equal(collapsedParent.parentElement.querySelector(".pb-thread-children").hidden, true);
  let hostMarkClicks = 0;
  const activityRoot = document.createElement("div");
  const activityRegion = document.createElement("div");
  activityRegion.setAttribute("role", "region");
  activityRegion.setAttribute("aria-label", "活动视图");
  const hostMarkAll = document.createElement("button");
  hostMarkAll.textContent = "全部已读";
  hostMarkAll.addEventListener("click", () => {
    hostMarkClicks += 1;
  });
  activityRegion.append(hostMarkAll);
  activityRoot.append(activityRegion);
  for (const id of ["host-parent", "host-child"]) {
    const row = document.createElement("div");
    row.setAttribute("data-row-key", `session:${id}`);
    const status = document.createElement("span");
    status.setAttribute("data-session-status", "done");
    row.append(status);
    activityRoot.append(row);
  }
  document.body.append(activityRoot);
  const allReadButton = container.querySelector(
    '.pb-head-actions button[aria-label="全部已读"]',
  );
  assert.ok(allReadButton);
  assert.equal(allReadButton.disabled, false);
  allReadButton.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(state.calls.markSeen.length, 1);
  assert.deepEqual(
    [...state.calls.markSeen[0].threadIds].sort(),
    ["host-child", "host-parent"],
  );
  assert.equal(hostMarkClicks, 1);
  assert.equal(container.querySelector(".pb-toast").hidden, true);
  const parentAfter = rowByTitle(container, "Parent");
  assert.ok(parentAfter);
  assert.equal(parentAfter.querySelector(".pb-chip-unread"), null);
  assert.equal(parentAfter.querySelector(".pb-dot-unread"), null);
  assert.equal(parentAfter.querySelector(".pb-sub-completed"), null);
  const childAfter = rowByTitle(container, "Child");
  assert.ok(childAfter);
  assert.equal(childAfter.querySelector(".pb-chip-unread"), null);
  assert.equal(childAfter.querySelector(".pb-dot-unread"), null);
  assert.equal(allReadButton.disabled, true);
  const otherAfter = rowByTitle(container, "Other");
  assert.ok(otherAfter);
  assert.ok(otherAfter.querySelector(".pb-dot-idle"));
  cleanup();
  dom.window.close();
});

test("global mark read clears all columns and uses English copy", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const base = {
    harnessId: "codex",
    archived: false,
    unread: false,
    state: "idle",
    updatedAtMs: now,
    createdAtMs: now - 10000,
  };
  const snap = snapshot();
  snap.sessions = [
    {
      ...base,
      id: "codex:a",
      nativeId: "a",
      threadId: "a",
      hostThreadId: "host-a",
      title: "Alpha",
      cwd: "/Users/me/Demo/alpha",
      unread: true,
    },
    {
      ...base,
      id: "codex:b",
      nativeId: "b",
      threadId: "b",
      hostThreadId: "host-b",
      title: "Beta",
      cwd: "/Users/me/Demo/beta",
      unread: true,
    },
  ];
  const { api, state } = makeBoardApi(dom, snap, {
    values: { boardPrefs: "{}" },
    locale: "en",
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));

  const column = (key) =>
    [...container.querySelectorAll(".pb-col")].find((node) => node.dataset.key === key);
  const alphaColumn = column("/Users/me/Demo/alpha");
  const allReadButton = container.querySelector(
    '.pb-head-actions button[aria-label="Mark all read"]',
  );
  assert.ok(allReadButton);
  allReadButton.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(state.calls.markSeen.length, 1);
  assert.deepEqual(state.calls.markSeen[0].threadIds.sort(), ["host-a", "host-b"]);
  assert.equal(container.querySelector(".pb-toast").hidden, true);
  const alphaRow = rowByTitle(container, "Alpha");
  assert.equal(alphaRow.querySelector(".pb-chip-unread"), null);
  const betaRow = rowByTitle(container, "Beta");
  assert.equal(betaRow.querySelector(".pb-chip-unread"), null);
  cleanup();
  dom.window.close();
});

test("collapsing the sidebar pinned section keeps board pins", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  markSidebarVisible(sidebar);
  const pinned = document.createElement("div");
  pinned.setAttribute("data-sidebar-pinned", "true");
  const heading = document.createElement("div");
  heading.setAttribute("data-row-key", "section:pinned");
  heading.setAttribute("aria-expanded", "true");
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  row.setAttribute("data-thread-pinned", "true");
  row.setAttribute("data-thread-depth", "0");
  pinned.append(heading, row);
  sidebar.append(pinned);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const boardRow = rowByTitle(container, "Sidebar board thread");
  assert.ok(boardRow.querySelector(".pb-row-pin"));
  heading.setAttribute("aria-expanded", "false");
  row.remove();
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.ok(rowByTitle(container, "Sidebar board thread").querySelector(".pb-row-pin"));
  cleanup();
  dom.window.close();
});

test("pinned and recent sidebar rows never move or clear a workspace assignment", async () => {
  const sidebarPath = "/Users/me/Demo/sidebar";
  const codexPath = "/Users/me/Develop/project/codex-host";
  const testPath = "/Users/me/Desktop/test";
  const scenarios = [
    {
      label: "pinned copy and main row",
      assignment: testPath,
      sidebarHtml: `
        <div data-sidebar-pinned>
          <div data-sidebar-group="">
            <div data-row-key="workspace:${testPath}"><span class="x_titleText_y">test</span></div>
            <div data-row-key="session:host-1"></div>
          </div>
        </div>
        <div data-sidebar-group="">
          <div data-row-key="workspace:${codexPath}"><span class="x_titleText_y">codex-host</span></div>
          <div data-row-key="session:host-1"></div>
        </div>`,
      expected: codexPath,
    },
    {
      label: "collapsed pinned copy without a main row",
      assignment: codexPath,
      sidebarHtml: `
        <div data-sidebar-pinned>
          <div data-sidebar-group="">
            <div data-row-key="workspace:${testPath}"><span class="x_titleText_y">test</span></div>
            <div data-row-key="session:host-1"></div>
          </div>
        </div>`,
      expected: codexPath,
    },
    {
      label: "recent row and main row",
      assignment: testPath,
      sidebarHtml: `
        <div data-sidebar-group="">
          <div data-row-key="workspace:" role="treeitem"><span>最近</span></div>
          <div data-row-key="recent:host-1"></div>
        </div>
        <div data-sidebar-group="">
          <div data-row-key="workspace:${codexPath}"><span class="x_titleText_y">codex-host</span></div>
          <div data-row-key="session:host-1"></div>
        </div>`,
      expected: codexPath,
    },
  ];
  for (const scenario of scenarios) {
    const dom = createWorld();
    const container = document.createElement("div");
    document.body.append(container);
    const snap = snapshot();
    snap.meta.workspaces = [
      { path: sidebarPath, title: "Sidebar Project", workspaceId: "w-sidebar", sessionIds: [] },
      { path: codexPath, title: "codex-host", workspaceId: "w-codex", sessionIds: [] },
      { path: testPath, title: "test", workspaceId: "w-test", sessionIds: [] },
    ];
    snap.sessions = [
      {
        ...snap.sessions[0],
        id: "codex:host-1",
        harnessId: "codex",
        nativeId: "w1",
        hostThreadId: "host-1",
        threadId: "host-1",
        title: "Assigned thread",
        cwd: sidebarPath,
      },
    ];
    const sidebar = document.createElement("div");
    sidebar.setAttribute("data-cx-region", "sidebar");
    sidebar.innerHTML = scenario.sidebarHtml;
    document.body.append(sidebar);
    const { api, state } = makeBoardApi(dom, snap, {
      values: {
        boardPrefs: JSON.stringify({ workspaceAssignments: { "host-1": scenario.assignment } }),
      },
    });
    const cleanup = await mountBoard(container, api);
    await new Promise((resolve) => setTimeout(resolve, 180));
    const columns = [...container.querySelectorAll(".pb-col")];
    const expectedColumn = columns.find((node) => node.dataset.key === scenario.expected);
    assert.ok(expectedColumn, `${scenario.label}: expected column ${scenario.expected}`);
    assert.equal(
      expectedColumn.querySelector(".pb-row-title-text")?.textContent,
      "Assigned thread",
      scenario.label,
    );
    const otherColumns = columns.filter(
      (node) =>
        node.dataset.key !== scenario.expected &&
        node.querySelector(".pb-row-title-text")?.textContent === "Assigned thread",
    );
    assert.equal(otherColumns.length, 0, `${scenario.label}: thread duplicated in another column`);
    const saved = JSON.parse(state.values.boardPrefs);
    assert.equal(
      saved.workspaceAssignments?.["host-1"],
      scenario.expected,
      `${scenario.label}: assignment should settle on ${scenario.expected}`,
    );
    cleanup();
    dom.window.close();
  }
});

test("opening a session suppresses a stale sidebar completion until new work arrives", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions = [
    {
      ...snap.sessions[0],
      id: "codex:w1",
      harnessId: "codex",
      nativeId: "w1",
      hostThreadId: "w1",
      threadId: "w1",
      title: "Opened thread",
      unread: false,
      state: "idle",
    },
  ];
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  row.setAttribute("data-session-status", "done");
  sidebar.append(row);
  document.body.append(sidebar);
  const { api, state } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(container.querySelector(".pb-chip-unread"));

  rowByTitle(container, "Opened thread").dispatchEvent(
    new dom.window.MouseEvent("click", { bubbles: true }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(state.calls.markSeen.at(-1)?.threadIds, ["w1"]);

  const unknown = document.createElement("div");
  unknown.setAttribute("data-row-key", "session:unknown");
  sidebar.append(unknown);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(container.querySelector(".pb-chip-unread"), null);

  row.setAttribute("data-session-status", "done");
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(container.querySelector(".pb-chip-unread"), null);

  row.setAttribute("data-session-status", "ongoing");
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(container.querySelector(".pb-chip-running"));
  row.setAttribute("data-session-status", "done");
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.ok(container.querySelector(".pb-chip-unread"));
  cleanup();
  dom.window.close();
});

test("mark all read suppresses a later sidebar completion refresh", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions[0].hostThreadId = "w1";
  snap.sessions[0].threadId = "w1";
  snap.sessions[0].unread = true;
  const { api, state } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(container.querySelector(".pb-chip-unread"));
  container.querySelector('.pb-head-actions button[aria-label="全部已读"]').click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(state.calls.markSeen.length, 1);
  assert.equal(container.querySelector(".pb-chip-unread"), null);

  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  row.setAttribute("data-session-status", "done");
  sidebar.append(row);
  document.body.append(sidebar);
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(container.querySelector(".pb-chip-unread"), null);
  cleanup();
  dom.window.close();
});

test("opening a collapsed child clears its inferred unread while a new completion returns", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const base = {
    harnessId: "codex",
    cwd: "/Users/me/Demo/sidebar",
    archived: false,
    unread: false,
    state: "idle",
    updatedAtMs: now,
    createdAtMs: now - 1000,
  };
  const snap = snapshot();
  snap.sessions = [
    {
      ...base,
      id: "codex:parent",
      nativeId: "parent",
      hostThreadId: "host-parent",
      title: "Parent",
    },
    {
      ...base,
      id: "codex:child",
      nativeId: "child",
      hostThreadId: "host-child",
      parentThreadId: "host-parent",
      title: "Child",
      updatedAtMs: now - 1000,
    },
  ];
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const { sidebarRow, summary } = appendParentSummary(sidebar, "host-parent", 1);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(rowByTitle(container, "Child")?.querySelector(".pb-chip-unread"));

  rowByTitle(container, "Child").dispatchEvent(
    new dom.window.MouseEvent("click", { bubbles: true }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  sidebarRow.setAttribute("data-session-status", "idle");
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(rowByTitle(container, "Child")?.querySelector(".pb-chip-unread"), null);

  summary.textContent = " · 2 未读";
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(
    rowByTitle(container, "Child")?.querySelector(".pb-chip-unread")?.textContent,
    "已完成",
  );
  cleanup();
  dom.window.close();
});

test("opened hidden thread stays read across tree updates and stale replays", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  let emitTree = () => {};
  let snapshotCalls = 0;
  const { api } = makeBoardApi(
    dom,
    () => {
      snapshotCalls += 1;
      const snap = snapshot();
      snap.sessions = [
        {
          ...snap.sessions[0],
          id: "codex:w1",
          harnessId: "codex",
          nativeId: "w1",
          hostThreadId: "w1",
          threadId: "w1",
          title: "Hidden running thread",
          unread: false,
          state: snapshotCalls === 1 ? "running" : "idle",
        },
      ];
      return snap;
    },
    {
      values: { boardPrefs: "{}" },
      threadTree: {
        onChange(listener) {
          emitTree = listener;
          return () => {};
        },
      },
    },
  );
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  document.body.append(sidebar);
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  emitTree({ nodes: { w1: { status: "running", archived: false } } });
  await new Promise((resolve) => setTimeout(resolve, 40));
  rowByTitle(container, "Hidden running thread").dispatchEvent(
    new dom.window.MouseEvent("click", { bubbles: true }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  emitTree({ nodes: { w1: { status: "idle", archived: false } } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(container.querySelector(".pb-chip-unread"), null);
  assert.equal(container.querySelector(".pb-chip-running"), null);

  const unknown = document.createElement("div");
  unknown.setAttribute("data-row-key", "session:unknown");
  sidebar.append(unknown);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(snapshotCalls, 2);
  assert.equal(container.querySelector(".pb-chip-unread"), null);
  assert.equal(container.querySelector(".pb-chip-running"), null);

  emitTree({ nodes: { w1: { status: "running", archived: false } } });
  await new Promise((resolve) => setTimeout(resolve, 40));
  emitTree({ nodes: { w1: { status: "idle", archived: false } } });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(container.querySelector(".pb-chip-unread")?.textContent, "已完成");
  cleanup();
  dom.window.close();
});

test("stale thread tree replay does not downgrade a fresh idle snapshot", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  let emitTree = () => {};
  let snapshotCalls = 0;
  const { api } = makeBoardApi(
    dom,
    () => {
      snapshotCalls += 1;
      const snap = snapshot();
      snap.sessions = [
        {
          ...snap.sessions[0],
          id: "codex:w1",
          harnessId: "codex",
          nativeId: "w1",
          hostThreadId: "w1",
          threadId: "w1",
          title: "Fresh idle thread",
          unread: false,
          state: snapshotCalls === 1 ? "running" : "idle",
        },
      ];
      return snap;
    },
    {
      values: { boardPrefs: "{}" },
      threadTree: {
        onChange(listener) {
          emitTree = listener;
          return () => {};
        },
      },
    },
  );
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  document.body.append(sidebar);
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  emitTree({ nodes: { w1: { status: "running", archived: false } } });
  await new Promise((resolve) => setTimeout(resolve, 40));
  const unknown = document.createElement("div");
  unknown.setAttribute("data-row-key", "session:unknown");
  sidebar.append(unknown);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(snapshotCalls, 2);
  assert.equal(container.querySelector(".pb-chip-running"), null);
  assert.equal(container.querySelector(".pb-chip-unread"), null);
  cleanup();
  dom.window.close();
});

test("complete snapshots migrate aliased workspace assignments and drop removed workspaces", async () => {
  const sidebarPath = "/Users/me/Demo/sidebar";
  const codexPath = "/Users/me/Develop/project/codex-host";
  const buildSnap = () => {
    const snap = snapshot();
    snap.meta.workspaces = [
      { path: sidebarPath, title: "Sidebar Project", workspaceId: "w-sidebar", sessionIds: [] },
      { path: codexPath, title: "codex-host", workspaceId: "w-codex", sessionIds: [] },
    ];
    snap.sessions = [
      {
        ...snap.sessions[0],
        id: "codex:host-1",
        harnessId: "codex",
        nativeId: "native-1",
        hostThreadId: "host-1",
        threadId: "host-1",
        title: "Aliased thread",
        cwd: sidebarPath,
      },
    ];
    return snap;
  };
  const run = async (assignment, expectedColumn, expectedAssignments, sidebarHtml = "") => {
    const dom = createWorld();
    const container = document.createElement("div");
    document.body.append(container);
    if (sidebarHtml) {
      const sidebar = document.createElement("div");
      sidebar.setAttribute("data-cx-region", "sidebar");
      sidebar.innerHTML = sidebarHtml;
      document.body.append(sidebar);
    }
    const { api, state } = makeBoardApi(dom, buildSnap(), {
      values: { boardPrefs: JSON.stringify({ workspaceAssignments: assignment }) },
    });
    const cleanup = await mountBoard(container, api);
    await new Promise((resolve) => setTimeout(resolve, 180));
    const column = [...container.querySelectorAll(".pb-col")].find(
      (node) => node.dataset.key === expectedColumn,
    );
    assert.ok(column, `expected column ${expectedColumn}`);
    assert.equal(column.querySelector(".pb-row-title-text")?.textContent, "Aliased thread");
    const saved = JSON.parse(state.values.boardPrefs);
    assert.deepEqual(saved.workspaceAssignments || {}, expectedAssignments);
    cleanup();
    dom.window.close();
  };
  await run({ "native-1": codexPath }, codexPath, { "host-1": codexPath });
  await run({ "host-1": "/Users/me/Removed" }, sidebarPath, {});
  await run(
    { "host-1": codexPath },
    sidebarPath,
    {},
    `<div data-sidebar-group="">
      <div data-row-key="workspace:${sidebarPath}"><span class="x_titleText_y">Sidebar Project</span></div>
      <div data-row-key="session:host-1"></div>
    </div>`,
  );
});

test("duplicate workspace titles are not used as a sidebar mapping fallback", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebarPath = "/Users/me/Demo/sidebar";
  const snap = snapshot();
  snap.meta.workspaces = [
    { path: sidebarPath, title: "Sidebar Project", workspaceId: "w-sidebar", sessionIds: [] },
    { path: "/Users/me/dup-a", title: "Dup", workspaceId: "w-dup-a", sessionIds: [] },
    { path: "/Users/me/dup-b", title: "Dup", workspaceId: "w-dup-b", sessionIds: [] },
  ];
  snap.sessions = [
    {
      ...snap.sessions[0],
      id: "codex:host-1",
      nativeId: "w1",
      hostThreadId: "host-1",
      threadId: "host-1",
      title: "Unmapped thread",
      cwd: sidebarPath,
    },
  ];
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  sidebar.innerHTML = `
    <div data-sidebar-group="">
      <div data-row-key="workspace:codex-project:missing"><span class="x_titleText_y">Dup</span></div>
      <div data-row-key="session:host-1"></div>
    </div>`;
  document.body.append(sidebar);
  const { api, state } = makeBoardApi(dom, snap, {
    values: {
      boardPrefs: JSON.stringify({
        workspaceAssignments: { "host-1": "/Users/me/dup-a" },
      }),
    },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 180));
  const columns = [...container.querySelectorAll(".pb-col")];
  assert.equal(columns.length, 1);
  assert.equal(columns[0].dataset.key, sidebarPath);
  assert.ok(!columns.some((node) => node.dataset.key === "/Users/me/dup-a"));
  assert.equal(
    snap.meta.workspaces.filter((item) => item.title === "Dup").length,
    2,
  );
  const saved = JSON.parse(state.values.boardPrefs);
  assert.deepEqual(saved.workspaceAssignments || {}, {});
  cleanup();
  dom.window.close();
});

test("unarchive filter selection restores the previous filter even when no row appears", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions[0].archived = true;
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  let filterMode = "only";
  const trigger = document.createElement("button");
  trigger.setAttribute("aria-label", "视图选项");
  trigger.addEventListener("click", () => {
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    for (const [label, mode] of [
      ["隐藏已归档", "hide"],
      ["全部对话（显示已归档）", "show"],
      ["仅显示已归档", "only"],
    ]) {
      const item = document.createElement("button");
      item.setAttribute("role", "menuitem");
      if (mode === filterMode) {
        item.className = "selected";
      }
      item.textContent = label;
      item.addEventListener("click", () => {
        filterMode = mode;
        menu.remove();
      });
      menu.append(item);
    }
    document.body.append(menu);
  });
  sidebar.append(trigger);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snap, {
    values: { boardPrefs: JSON.stringify({ filter: "onlyArchived" }) },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const boardRow = rowByTitle(container, "Sidebar board thread");
  assert.ok(boardRow);
  boardRow.querySelector(".pb-row-act").click();
  await new Promise((resolve) => setTimeout(resolve, 1350));
  assert.equal(filterMode, "only");
  cleanup();
  dom.window.close();
});

test("collapsing or expanding known sidebar rows does not reload the snapshot", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const buildSnap = () => {
    const snap = snapshot();
    snap.sessions = [
      {
        ...snap.sessions[0],
        id: "codex:w1",
        nativeId: "w1",
        hostThreadId: "w1",
        threadId: "w1",
        title: "First thread",
      },
      {
        ...snap.sessions[0],
        id: "codex:w2",
        nativeId: "w2",
        hostThreadId: "w2",
        threadId: "w2",
        title: "Second thread",
      },
    ];
    return snap;
  };
  const { api, state } = makeBoardApi(dom, buildSnap, { values: { boardPrefs: "{}" } });
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const group = document.createElement("div");
  group.setAttribute("data-sidebar-group", "");
  const header = document.createElement("div");
  header.setAttribute("data-row-key", "workspace:/Users/me/Demo/sidebar");
  header.setAttribute("aria-expanded", "true");
  header.innerHTML = '<span class="x_titleText_y">Sidebar Project</span>';
  const row1 = document.createElement("div");
  row1.setAttribute("data-row-key", "session:w1");
  const row2 = document.createElement("div");
  row2.setAttribute("data-row-key", "session:w2");
  group.append(header, row1, row2);
  sidebar.append(group);
  document.body.append(sidebar);
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(state.calls.snapshot, 1);

  header.setAttribute("aria-expanded", "false");
  row1.remove();
  row2.remove();
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(state.calls.snapshot, 1);

  header.setAttribute("aria-expanded", "true");
  group.append(row1, row2);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(state.calls.snapshot, 1);

  row2.remove();
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(state.calls.snapshot, 2);
  cleanup();
  dom.window.close();
});

test("touch pointers leave board panning to the browser", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const { api } = makeBoardApi(dom, snapshot(), { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const board = container.querySelector(".pb-board");
  const pointer = (type, clientX, pointerType) => {
    const event = new dom.window.MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX,
      clientY: 0,
    });
    Object.defineProperty(event, "pointerId", { value: 7 });
    Object.defineProperty(event, "pointerType", { value: pointerType });
    return event;
  };

  board.dispatchEvent(pointer("pointerdown", 200, "touch"));
  board.dispatchEvent(pointer("pointermove", 120, "touch"));
  assert.equal(board.classList.contains("pb-panning"), false);

  board.dispatchEvent(pointer("pointerdown", 200, "mouse"));
  board.dispatchEvent(pointer("pointermove", 120, "mouse"));
  assert.equal(board.classList.contains("pb-panning"), true);

  cleanup();
  dom.window.close();
});

function floatApi() {
  return {
    id: "project-board",
    apiVersion: 1,
    signal: new AbortController().signal,
    panels: { register: () => () => {} },
    track: () => {},
    assets: { url: () => "" },
    storage: {
      get: async () => ({}),
      set: async (next) => next,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.summary") {
          return { waiting: 0, running: 0, unread: 0, floatingStatus: true };
        }
        throw new Error(`unknown method ${method}`);
      },
    },
  };
}

function tapFloat(dom) {
  const panel = document.querySelector(".pb-float");
  panel.dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  panel.dispatchEvent(new dom.window.MouseEvent("pointerup", { bubbles: true, button: 0 }));
}

test("floating status toggles the board off through the host panel row", async () => {
  const dom = createWorld();
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const nav = document.createElement("button");
  nav.setAttribute("aria-label", "项目看板");
  const board = document.createElement("div");
  board.className = "pb-root";
  let navClicks = 0;
  nav.addEventListener("click", () => {
    navClicks += 1;
    if (nav.getAttribute("aria-current")) {
      nav.removeAttribute("aria-current");
      board.remove();
    } else {
      nav.setAttribute("aria-current", "page");
      document.body.append(board);
    }
  });
  sidebar.append(nav);
  document.body.append(sidebar);
  await activate(floatApi());
  await new Promise((resolve) => setTimeout(resolve, 30));

  tapFloat(dom);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(navClicks, 1);
  assert.ok(document.querySelector(".pb-root"));

  tapFloat(dom);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(navClicks, 2);
  assert.equal(document.querySelector(".pb-root"), null);
  dom.window.close();
});

test("floating status falls back to Escape when the panel row does not toggle", async () => {
  const dom = createWorld();
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const nav = document.createElement("button");
  nav.setAttribute("aria-label", "项目看板");
  nav.setAttribute("aria-current", "page");
  let navClicks = 0;
  nav.addEventListener("click", () => {
    navClicks += 1;
  });
  sidebar.append(nav);
  document.body.append(sidebar);
  const board = document.createElement("div");
  board.className = "pb-root";
  document.body.append(board);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      nav.removeAttribute("aria-current");
      board.remove();
    }
  });
  await activate(floatApi());
  await new Promise((resolve) => setTimeout(resolve, 30));

  tapFloat(dom);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(navClicks, 1);
  assert.equal(document.querySelector(".pb-root"), null);
  dom.window.close();
});

test("collapsed sidebar workspaces expand before opening the row menu", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  sidebar.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 280,
    bottom: 800,
    width: 280,
    height: 800,
    toJSON() {},
  });
  const workspace = document.createElement("div");
  workspace.setAttribute("data-row-key", "workspace:/Users/me/Demo/sidebar");
  workspace.setAttribute("aria-expanded", "false");
  let expanded = 0;
  let menus = 0;
  workspace.addEventListener("click", () => {
    expanded += 1;
    workspace.setAttribute("aria-expanded", "true");
    const row = document.createElement("div");
    row.setAttribute("data-row-key", "session:w1");
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      menus += 1;
    });
    sidebar.append(row);
  });
  sidebar.append(workspace);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snapshot(), { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  rowByTitle(container, "Sidebar board thread").querySelector(".pb-row-menu").click();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(expanded, 1);
  assert.equal(menus, 1);
  assert.equal(container.querySelector(".pb-toast")?.hidden, true);
  cleanup();
  dom.window.close();
});

test("older sessions keep expanding the sidebar until the row appears", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  markSidebarVisible(sidebar);
  const workspace = document.createElement("div");
  workspace.setAttribute("data-row-key", "workspace:/Users/me/Demo/sidebar");
  workspace.setAttribute("aria-expanded", "true");
  sidebar.append(workspace);
  const more = document.createElement("button");
  more.textContent = "展开显示";
  let clicks = 0;
  let menus = 0;
  more.addEventListener("click", () => {
    clicks += 1;
    if (clicks === 1) {
      const filler = document.createElement("div");
      filler.setAttribute("data-row-key", "session:filler");
      sidebar.append(filler);
      return;
    }
    const row = document.createElement("div");
    row.setAttribute("data-row-key", "session:w1");
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      menus += 1;
    });
    sidebar.append(row);
  });
  sidebar.append(more);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snapshot(), { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  rowByTitle(container, "Sidebar board thread").querySelector(".pb-row-menu").click();
  await new Promise((resolve) => setTimeout(resolve, 1800));
  assert.equal(clicks, 2);
  assert.equal(menus, 1);
  cleanup();
  dom.window.close();
});

test("a touch tap on the row menu opens the host thread menu", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const row = document.createElement("div");
  row.setAttribute("data-row-key", "session:w1");
  let menus = 0;
  row.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    menus += 1;
  });
  sidebar.append(row);
  document.body.append(sidebar);
  const { api } = makeBoardApi(dom, snapshot(), { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 40));

  const boardRow = rowByTitle(container, "Sidebar board thread");
  const menu = boardRow.querySelector(".pb-row-menu");
  assert.ok(menu);
  const touch = (type) => {
    const event = new dom.window.MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
    });
    Object.defineProperty(event, "pointerId", { value: 4 });
    Object.defineProperty(event, "pointerType", { value: "touch" });
    return event;
  };
  menu.dispatchEvent(touch("pointerdown"));
  menu.dispatchEvent(touch("pointerup"));
  menu.click();
  await new Promise((resolve) => setTimeout(resolve, 80));

  assert.equal(menus, 1);
  cleanup();
  dom.window.close();
});

test("floating status expands a collapsed drawer when the hidden row does not answer", async () => {
  const dom = createWorld();
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const state = { shown: false, showClicks: 0, hideClicks: 0, navClicks: 0 };
  const applySidebar = () => {
    sidebar.getBoundingClientRect = () =>
      state.shown
        ? { x: 0, y: 0, left: 0, top: 0, right: 308, bottom: 800, width: 308, height: 800, toJSON() {} }
        : { x: -320, y: 0, left: -320, top: 0, right: -12, bottom: 800, width: 308, height: 800, toJSON() {} };
  };
  applySidebar();
  const nav = document.createElement("button");
  nav.setAttribute("aria-label", "项目看板");
  nav.addEventListener("click", () => {
    if (!state.shown) {
      return;
    }
    state.navClicks += 1;
    nav.setAttribute("aria-current", "page");
  });
  sidebar.append(nav);
  document.body.append(sidebar);
  const control = (label, rect, onClick) => {
    const button = document.createElement("button");
    button.setAttribute("aria-label", label);
    button.getBoundingClientRect = () => ({ ...rect, toJSON() {} });
    button.addEventListener("click", onClick);
    document.body.append(button);
  };
  control(
    "打开侧边栏",
    { x: 12, y: 4, left: 12, top: 4, right: 48, bottom: 40, width: 36, height: 36 },
    () => {
      state.showClicks += 1;
      state.shown = true;
      applySidebar();
    },
  );
  control(
    "收起侧边栏",
    { x: 268, y: 14, left: 268, top: 14, right: 296, bottom: 42, width: 28, height: 28 },
    () => {
      state.hideClicks += 1;
      state.shown = false;
      applySidebar();
    },
  );
  await activate(floatApi());
  await new Promise((resolve) => setTimeout(resolve, 30));

  tapFloat(dom);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.equal(state.showClicks, 1);
  assert.equal(state.navClicks, 1);
  assert.equal(nav.getAttribute("aria-current"), "page");
  assert.equal(state.hideClicks, 1);
  assert.equal(state.shown, false);
  dom.window.close();
});

function treeApi(dom, snap, emitRef) {
  return {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (values) => values,
      onChange: () => () => {},
    },
    threadTree: {
      onChange(listener) {
        emitRef.listener = listener;
        return () => {};
      },
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") return snap;
        if (method === "board.markSeen") return { ok: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
}

test("flat sidebar session rows detach a child even when the tree edge is stale", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  markSidebarVisible(sidebar);
  const group = document.createElement("div");
  group.setAttribute("data-sidebar-group", "/Users/me/Demo/sidebar");
  for (const id of ["host-parent", "host-child"]) {
    const row = document.createElement("div");
    row.setAttribute("data-row-key", `session:${id}`);
    row.setAttribute("data-thread-depth", "0");
    group.append(row);
  }
  sidebar.append(group);
  document.body.append(sidebar);
  const snap = snapshot();
  const parent = {
    ...snap.sessions[0],
    id: "codex:parent",
    nativeId: "parent",
    threadId: "parent",
    hostThreadId: "host-parent",
    title: "Parent thread",
  };
  const child = {
    ...snap.sessions[0],
    id: "codex:child",
    nativeId: "child",
    threadId: "child",
    hostThreadId: "host-child",
    title: "Child thread",
    parentThreadId: "host-parent",
  };
  snap.sessions = [parent, child];
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(rowByTitle(container, "Child thread").closest(".pb-thread-children"), null);
  cleanup();
  dom.window.close();
});

test("a detached child follows the host thread tree parent edge", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const parent = {
    ...snap.sessions[0],
    id: "codex:parent",
    nativeId: "parent",
    threadId: "parent",
    hostThreadId: "host-parent",
    title: "Parent thread",
  };
  const child = {
    ...snap.sessions[0],
    id: "codex:child",
    nativeId: "child",
    threadId: "child",
    hostThreadId: "host-child",
    title: "Child thread",
    parentThreadId: "host-parent",
  };
  snap.sessions = [parent, child];
  const emit = {};
  const cleanup = await mountBoard(container, treeApi(dom, snap, emit));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(rowByTitle(container, "Child thread").closest(".pb-thread-children"));
  const tree = {
    nodes: {
      "host-parent": { status: "idle", archived: false, updatedAtMs: 1 },
      "host-child": { status: "idle", archived: false, updatedAtMs: 1 },
    },
    parents: { "host-child": "host-parent" },
  };
  emit.listener(tree);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(rowByTitle(container, "Child thread").closest(".pb-thread-children"));
  emit.listener({ ...tree, parents: {} });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(rowByTitle(container, "Child thread").closest(".pb-thread-children"), null);
  cleanup();
  dom.window.close();
});

test("a completion seen before a reload still marks a collapsed session unread", async () => {
  const dom = createWorld();
  const first = document.createElement("div");
  document.body.append(first);
  const running = snapshot();
  running.sessions[0].state = "running";
  running.sessions[0].updatedAtMs = 1000;
  const emitFirst = {};
  const cleanupFirst = await mountBoard(first, treeApi(dom, running, emitFirst));
  await new Promise((resolve) => setTimeout(resolve, 40));
  emitFirst.listener({ nodes: { w1: { status: "running", archived: false, updatedAtMs: 1000 } } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  cleanupFirst();

  // A reload: fresh board, no sidebar row, and the thread is already idle.
  const second = document.createElement("div");
  document.body.append(second);
  const idle = snapshot();
  idle.sessions[0].state = "idle";
  idle.sessions[0].updatedAtMs = 2000;
  const emitSecond = {};
  const cleanupSecond = await mountBoard(second, treeApi(dom, idle, emitSecond));
  await new Promise((resolve) => setTimeout(resolve, 40));
  emitSecond.listener({ nodes: { w1: { status: "idle", archived: false, updatedAtMs: 2000 } } });
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(second.querySelector(".pb-chip-unread")?.textContent, "已完成");
  cleanupSecond();
  dom.window.close();
});




test("empty filter reset clears type, hidden, and scratch filters in one click", async () => {
  const cases = [
    { label: "only pinned", prefs: { onlyPinned: true } },
    { label: "only groups", prefs: { onlyGroups: true } },
    {
      label: "hidden plus only pinned",
      prefs: { hidden: ["/Users/me/Demo/sidebar"], onlyPinned: true },
    },
  ];
  for (const item of cases) {
    const dom = createWorld();
    const container = document.createElement("div");
    document.body.append(container);
    const { api, state } = makeBoardApi(dom, snapshot(), {
      values: { boardPrefs: JSON.stringify(item.prefs) },
    });
    const cleanup = await mountBoard(container, api);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(
      container.querySelector(".pb-zero-text")?.textContent,
      "当前筛选没有会话",
      item.label,
    );
    assert.equal(container.querySelector(".pb-zero-btn")?.textContent, "恢复全部会话");
    container.querySelector(".pb-zero-btn").click();
    await new Promise((resolve) => setTimeout(resolve, 160));
    assert.equal(container.querySelectorAll(".pb-row").length, 1, item.label);
    const saved = JSON.parse(state.values.boardPrefs);
    assert.equal(saved.onlyPinned, false, item.label);
    assert.equal(saved.onlyGroups, false, item.label);
    assert.equal(saved.onlyRegular, false, item.label);
    assert.deepEqual(saved.hidden, [], item.label);
    cleanup();
    dom.window.close();
  }

  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const scratchSnap = snapshot();
  scratchSnap.meta.workspaces = [];
  scratchSnap.sessions[0].cwd = "/private/tmp/scratch-only";
  const { api, state } = makeBoardApi(dom, scratchSnap, {
    values: { boardPrefs: JSON.stringify({ hideScratch: true }) },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(container.querySelector(".pb-zero-text")?.textContent, "当前筛选没有会话");
  container.querySelector(".pb-zero-btn").click();
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(container.querySelectorAll(".pb-row").length, 1);
  assert.equal(JSON.parse(state.values.boardPrefs).hideScratch, false);
  cleanup();
  dom.window.close();
});

test("activity view is independent from user status filters and migrates legacy prefs", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const base = {
    harnessId: "codex",
    archived: false,
    unread: false,
    state: "idle",
    updatedAtMs: now,
    createdAtMs: now - 10000,
  };
  const snap = snapshot();
  snap.sessions = [
    {
      ...base,
      id: "codex:run",
      nativeId: "run",
      threadId: "run",
      hostThreadId: "host-run",
      title: "Running thread",
      cwd: "/Users/me/Demo/run",
      state: "running",
    },
    {
      ...base,
      id: "codex:idle",
      nativeId: "idle",
      threadId: "idle",
      hostThreadId: "host-idle",
      title: "Idle thread",
      cwd: "/Users/me/Demo/idle",
    },
    {
      ...base,
      id: "codex:unread",
      nativeId: "unread",
      threadId: "unread",
      hostThreadId: "host-unread",
      title: "Unread thread",
      cwd: "/Users/me/Demo/unread",
      unread: true,
    },
    {
      ...base,
      id: "codex:wait",
      nativeId: "wait",
      threadId: "wait",
      hostThreadId: "host-wait",
      title: "Waiting thread",
      cwd: "/Users/me/Demo/wait",
      state: "waiting",
    },
  ];
  const { api, state } = makeBoardApi(dom, snap, {
    values: { boardPrefs: JSON.stringify({ statuses: ["unread"] }) },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(
    [...container.querySelectorAll(".pb-row-title-text")].map((node) => node.textContent),
    ["Unread thread"],
  );
  const activityButton = container.querySelector(
    '.pb-head-actions button[aria-label="活动视图"]',
  );
  activityButton.click();
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(container.querySelectorAll(".pb-row-title-text").length, 3);
  assert.equal(container.querySelector(".pb-head-meta").textContent, "3 个项目");
  let saved = JSON.parse(state.values.boardPrefs);
  assert.deepEqual(saved.statuses, ["unread"]);
  assert.equal(saved.activityOnly, true);
  activityButton.click();
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.deepEqual(
    [...container.querySelectorAll(".pb-row-title-text")].map((node) => node.textContent),
    ["Unread thread"],
  );
  saved = JSON.parse(state.values.boardPrefs);
  assert.deepEqual(saved.statuses, ["unread"]);
  assert.equal(saved.activityOnly, false);
  cleanup();
  dom.window.close();

  const legacyDom = createWorld();
  const legacyContainer = document.createElement("div");
  document.body.append(legacyContainer);
  const legacy = makeBoardApi(legacyDom, snap, {
    values: { boardPrefs: JSON.stringify({ statuses: ["activity"] }) },
  });
  const legacyCleanup = await mountBoard(legacyContainer, legacy.api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(legacyContainer.querySelectorAll(".pb-row-title-text").length, 3);
  assert.equal(
    legacyContainer.querySelector('.pb-head-actions button[aria-label="显示全部"]')?.getAttribute(
      "aria-pressed",
    ),
    "true",
  );
  legacyCleanup();
  legacyDom.window.close();
});

test("opening read siblings or reopening a child does not decrement childSummary twice", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const now = Date.now();
  const base = {
    harnessId: "codex",
    cwd: "/Users/me/Demo/sidebar",
    archived: false,
    unread: false,
    state: "idle",
    updatedAtMs: now,
    createdAtMs: now - 1000,
  };
  const snap = snapshot();
  snap.sessions = [
    {
      ...base,
      id: "codex:parent",
      nativeId: "parent",
      hostThreadId: "host-parent",
      title: "Parent",
      childSummary: { running: 0, waiting: 0, completed: 2 },
    },
    {
      ...base,
      id: "codex:unread",
      nativeId: "unread",
      hostThreadId: "host-unread",
      parentThreadId: "host-parent",
      title: "Unread Child",
      unread: true,
    },
    {
      ...base,
      id: "codex:unread-leaf",
      nativeId: "unread-leaf",
      hostThreadId: "host-unread-leaf",
      parentThreadId: "host-unread",
      title: "Unread Leaf",
      updatedAtMs: now - 2000,
    },
    {
      ...base,
      id: "codex:read",
      nativeId: "read",
      hostThreadId: "host-read",
      parentThreadId: "host-parent",
      title: "Read Child",
      updatedAtMs: now - 3000,
    },
  ];
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const toggle = () => {
    rowByTitle(container, "Parent").querySelector(".pb-sub-toggle").click();
  };
  const label = () =>
    rowByTitle(container, "Parent").querySelector(".pb-sub-completed")?.textContent || "";
  const clickRow = async (title) => {
    rowByTitle(container, title).dispatchEvent(
      new dom.window.MouseEvent("click", { bubbles: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const rerender = async () => {
    toggle();
    toggle();
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  toggle();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(label(), "2 已完成");
  await clickRow("Read Child");
  await rerender();
  assert.equal(label(), "2 已完成");
  await clickRow("Unread Child");
  await rerender();
  assert.equal(label(), "1 已完成");
  await clickRow("Unread Child");
  await rerender();
  assert.equal(label(), "1 已完成");
  cleanup();
  dom.window.close();
});

test("cleanup invalidates an in-flight snapshot load", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  let resolveSnapshot;
  let setCalls = 0;
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: new dom.window.AbortController().signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (next) => {
        setCalls += 1;
        return next;
      },
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") return null;
        if (method === "board.snapshot") {
          return new Promise((resolve) => {
            resolveSnapshot = resolve;
          });
        }
        if (method === "board.markSeen") return { ok: true, marked: true };
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 10));
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const afterCleanup = setCalls;
  const late = snapshot();
  late.meta.groups = [
    {
      roomId: "room-late",
      title: "Late Group",
      defaultCwd: "/Users/me/Demo/sidebar",
      updatedAt: new Date().toISOString(),
      lastSeq: 1,
      members: [{ threadId: "w1", displayName: "Member", status: "active" }],
    },
  ];
  resolveSnapshot(late);
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(setCalls, afterCleanup);
  assert.equal(container.querySelector(".pb-root"), null);
  dom.window.close();
});

test("synthetic group members keep local pins and assignments during complete snapshots", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebarPath = "/Users/me/Demo/sidebar";
  const otherPath = "/Users/me/Demo/other";
  const snap = snapshot();
  snap.meta.workspaces = [
    {
      path: sidebarPath,
      title: "Sidebar Project",
      workspaceId: "w1",
      sessionIds: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      path: otherPath,
      title: "Other Project",
      workspaceId: "w2",
      sessionIds: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  snap.meta.groups = [
    {
      roomId: "room-synthetic",
      title: "Synthetic Group",
      defaultCwd: sidebarPath,
      updatedAt: new Date().toISOString(),
      lastSeq: 1,
      members: [{ threadId: "member-1", displayName: "Member", status: "active" }],
    },
  ];
  snap.sessions = [];
  const { api, state } = makeBoardApi(dom, snap, {
    values: {
      boardPrefs: JSON.stringify({
        threadPins: ["group-member:member-1"],
        workspaceAssignments: { "member-1": otherPath },
      }),
    },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 260));
  const saved = JSON.parse(state.values.boardPrefs);
  assert.ok(saved.threadPins.includes("group-member:member-1"));
  assert.equal(saved.workspaceAssignments["member-1"], otherPath);
  assert.ok(
    [...container.querySelectorAll(".pb-row-title-text")].some(
      (node) => node.textContent === "Synthetic Group",
    ),
  );
  cleanup();
  dom.window.close();
});

test("pointercancel on the floating entry does not toggle the board", async () => {
  const dom = createWorld();
  let navClicks = 0;
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  const nav = document.createElement("button");
  nav.setAttribute("aria-label", "项目看板");
  nav.addEventListener("click", () => {
    navClicks += 1;
  });
  sidebar.append(nav);
  document.body.append(sidebar);
  await activate(floatApi());
  await new Promise((resolve) => setTimeout(resolve, 30));
  const panel = document.querySelector(".pb-float");
  panel.dispatchEvent(
    new dom.window.MouseEvent("pointerdown", { bubbles: true, button: 0 }),
  );
  panel.dispatchEvent(
    new dom.window.MouseEvent("pointercancel", { bubbles: true, button: 0 }),
  );
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(navClicks, 0);
  assert.equal(panel.classList.contains("pb-float-dragging"), false);
  tapFloat(dom);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(navClicks, 1);
  dom.window.close();
});

test("floating status keeps the last summary when activity is unavailable", async () => {
  const dom = createWorld();
  let mode = "ok";
  const api = {
    id: "project-board",
    apiVersion: 1,
    signal: new dom.window.AbortController().signal,
    panels: { register: () => () => {} },
    track: () => {},
    assets: { url: () => "" },
    storage: {
      get: async () => ({}),
      set: async (next) => next,
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "activity") {
          return { sessions: [], notifications: [] };
        }
        if (method === "board.summary") {
          if (mode === "ok") {
            return { waiting: 1, running: 2, unread: 1, floatingStatus: true };
          }
          if (mode === "unavailable") {
            return {
              waiting: 0,
              running: 0,
              unread: 0,
              floatingStatus: true,
              unavailable: true,
            };
          }
          return { waiting: 0, running: 0, unread: 0, floatingStatus: true };
        }
        if (method === "board.takeOpen") {
          return { threadId: "" };
        }
        return {};
      },
    },
  };
  await activate(api);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const panel = document.querySelector(".pb-float");
  assert.equal(panel.hidden, false);
  assert.equal(panel.dataset.empty, "false");
  assert.equal(panel.querySelector('[data-kind="running"] .pb-float-count').textContent, "2");
  mode = "unavailable";
  document.dispatchEvent(new dom.window.Event("visibilitychange"));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(panel.hidden, false);
  assert.equal(panel.dataset.empty, "false");
  assert.equal(panel.querySelector('[data-kind="running"] .pb-float-count').textContent, "2");
  assert.equal(panel.querySelector('[data-kind="waiting"] .pb-float-count').textContent, "1");
  mode = "zero";
  document.dispatchEvent(new dom.window.Event("visibilitychange"));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(panel.dataset.empty, "true");
  dom.window.close();
});

test("viewed completion is cached only after markSeen confirms the key", async () => {
  const dom = createWorld();
  const controller = new dom.window.AbortController();
  const disposers = [];
  let active = { id: "w1", running: false };
  let onSessionChange;
  let panel;
  let markCalls = 0;
  const api = {
    signal: controller.signal,
    panels: { register: (value) => { panel = value; return () => {}; } },
    track: (dispose) => disposers.push(dispose),
    session: {
      getActive: () => active,
      onChange: (listener) => { onSessionChange = listener; return () => {}; },
    },
    storage: { get: async () => ({}), set: async (value) => value, onChange: () => () => {} },
    assets: { url: () => "" },
    backend: {
      invoke: async (method) => {
        if (method === "activity") {
          return {
            sessions: [{ threadId: "w1", state: "idle" }],
            notifications: [
              { threadId: "w1", kind: "completed", key: "viewed-key", revision: 1 },
            ],
          };
        }
        if (method === "board.markSeen") {
          markCalls += 1;
          return markCalls === 1
            ? { ok: true, marked: false }
            : { ok: true, marked: true };
        }
        if (method === "board.summary") {
          return { waiting: 0, running: 0, unread: 0, floatingStatus: false };
        }
        return {};
      },
    },
  };
  await activate(api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(markCalls, 1);
  active = { id: "w1", running: false };
  onSessionChange(active);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(markCalls, 2);
  active = { id: "w1", running: false };
  onSessionChange(active);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(markCalls, 2);
  controller.abort();
  for (const dispose of disposers) {
    dispose();
  }
  dom.window.close();
});

function activityGroupSnapshot() {
  const snap = snapshot();
  snap.meta.groups = [
    {
      roomId: "room-activity",
      title: "Group room",
      defaultCwd: snap.sessions[0].cwd,
      updatedAt: new Date().toISOString(),
      lastSeq: 1,
      members: [{ threadId: "w1", displayName: "Member", status: "active" }],
    },
  ];
  return snap;
}

test("activity view preserves type filters across remounts", async () => {
  const dom = createWorld();
  const first = document.createElement("div");
  document.body.append(first);
  const snap = activityGroupSnapshot();
  const { api, state } = makeBoardApi(dom, snap, {
    values: { boardPrefs: JSON.stringify({ onlyGroups: true }) },
  });
  const cleanup = await mountBoard(first, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(rowByTitle(first, "Group room"));
  assert.equal(rowByTitle(first, "Sidebar board thread"), undefined);
  const button = first.querySelector('.pb-head-actions button[aria-label="活动视图"]');
  button.click();
  await new Promise((resolve) => setTimeout(resolve, 170));
  let prefs = JSON.parse(state.values.boardPrefs);
  assert.equal(prefs.activityOnly, true);
  assert.equal(prefs.onlyGroups, true);
  assert.equal(rowByTitle(first, "Group room"), undefined);
  cleanup();

  const second = document.createElement("div");
  document.body.append(second);
  const remounted = makeBoardApi(dom, snap, { values: state.values });
  const cleanupSecond = await mountBoard(second, remounted.api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const showAll = second.querySelector('.pb-head-actions button[aria-label="显示全部"]');
  assert.ok(showAll);
  showAll.click();
  await new Promise((resolve) => setTimeout(resolve, 170));
  prefs = JSON.parse(remounted.state.values.boardPrefs);
  assert.equal(prefs.activityOnly, false);
  assert.equal(prefs.onlyGroups, true);
  assert.ok(rowByTitle(second, "Group room"));
  assert.equal(rowByTitle(second, "Sidebar board thread"), undefined);
  cleanupSecond();
  dom.window.close();
});

test("activity view does not overwrite type filters changed by another window", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const { api, state } = makeBoardApi(dom, activityGroupSnapshot(), {
    values: { boardPrefs: JSON.stringify({ onlyGroups: true }) },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const button = container.querySelector('.pb-head-actions button[aria-label="活动视图"]');
  button.click();
  await new Promise((resolve) => setTimeout(resolve, 170));
  const external = JSON.parse(state.values.boardPrefs);
  external.onlyPinned = true;
  api.emitStorage({ ...state.values, boardPrefs: JSON.stringify(external) });
  await new Promise((resolve) => setTimeout(resolve, 100));
  button.click();
  await new Promise((resolve) => setTimeout(resolve, 170));
  const saved = JSON.parse(state.values.boardPrefs);
  assert.equal(saved.activityOnly, false);
  assert.equal(saved.onlyPinned, true);
  assert.equal(saved.onlyGroups, true);
  cleanup();
  dom.window.close();
});

test("empty-state reset does not revive activity view type filters", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const { api, state } = makeBoardApi(dom, snapshot(), {
    values: { boardPrefs: JSON.stringify({ onlyGroups: true }) },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  container.querySelector('.pb-head-actions button[aria-label="活动视图"]').click();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(container.querySelector(".pb-zero-btn")?.textContent, "恢复全部会话");
  container.querySelector(".pb-zero-btn").click();
  await new Promise((resolve) => setTimeout(resolve, 170));
  let saved = JSON.parse(state.values.boardPrefs);
  assert.equal(saved.activityOnly, false);
  assert.equal(saved.onlyGroups, false);
  container.querySelector('.pb-btn[aria-label="视图选项"]').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const allStatuses = [...container.querySelectorAll(".pb-pop-option")].find((node) =>
    node.textContent.includes("全部状态"),
  );
  assert.ok(allStatuses);
  allStatuses.click();
  await new Promise((resolve) => setTimeout(resolve, 170));
  saved = JSON.parse(state.values.boardPrefs);
  assert.equal(saved.onlyGroups, false);
  assert.ok(rowByTitle(container, "Sidebar board thread"));
  cleanup();
  dom.window.close();
});

test("flat recent sidebar rows detach a child across tree replays", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  markSidebarVisible(sidebar);
  for (const id of ["host-parent", "host-child"]) {
    const row = document.createElement("div");
    row.setAttribute("data-row-key", `recent:${id}`);
    row.setAttribute("data-thread-depth", "0");
    sidebar.append(row);
  }
  document.body.append(sidebar);
  const snap = snapshot();
  const parent = {
    ...snap.sessions[0],
    id: "codex:parent",
    nativeId: "parent",
    threadId: "parent",
    hostThreadId: "host-parent",
    title: "Parent thread",
  };
  const child = {
    ...snap.sessions[0],
    id: "codex:child",
    nativeId: "child",
    threadId: "child",
    hostThreadId: "host-child",
    title: "Child thread",
    parentThreadId: "host-parent",
  };
  snap.sessions = [parent, child];
  const emit = {};
  const cleanup = await mountBoard(container, treeApi(dom, snap, emit));
  await new Promise((resolve) => setTimeout(resolve, 50));
  emit.listener({
    nodes: {
      "host-parent": { status: "idle", archived: false, updatedAtMs: 1 },
      "host-child": { status: "idle", archived: false, updatedAtMs: 1 },
    },
    parents: { "host-child": "host-parent" },
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(rowByTitle(container, "Child thread").closest(".pb-thread-children"), null);
  cleanup();
  dom.window.close();
});

test("linked sidebar rows detach a child and secondary recent rows do not override them", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("data-cx-region", "sidebar");
  markSidebarVisible(sidebar);
  const workspaceGroup = document.createElement("div");
  workspaceGroup.setAttribute("data-sidebar-group", "workspace-1");
  const linked = document.createElement("div");
  linked.setAttribute("data-row-key", "linked:workspace-1:host-child");
  linked.setAttribute("data-thread-depth", "0");
  workspaceGroup.append(linked);
  sidebar.append(workspaceGroup);
  document.body.append(sidebar);
  const snap = snapshot();
  const parent = {
    ...snap.sessions[0],
    id: "codex:parent",
    nativeId: "parent",
    threadId: "parent",
    hostThreadId: "host-parent",
    title: "Parent thread",
  };
  const child = {
    ...snap.sessions[0],
    id: "codex:child",
    nativeId: "child",
    threadId: "child",
    hostThreadId: "host-child",
    title: "Child thread",
    parentThreadId: "host-parent",
  };
  snap.sessions = [parent, child];
  const emit = {};
  const cleanup = await mountBoard(container, treeApi(dom, snap, emit));
  await new Promise((resolve) => setTimeout(resolve, 50));
  emit.listener({
    nodes: {
      "host-parent": { status: "idle", archived: false, updatedAtMs: 1 },
      "host-child": { status: "idle", archived: false, updatedAtMs: 1 },
    },
    parents: { "host-child": "host-parent" },
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(rowByTitle(container, "Child thread").closest(".pb-thread-children"), null);
  cleanup();
  dom.window.close();

  const second = createWorld();
  const secondContainer = document.createElement("div");
  document.body.append(secondContainer);
  const secondSidebar = document.createElement("div");
  secondSidebar.setAttribute("data-cx-region", "sidebar");
  markSidebarVisible(secondSidebar);
  const group = document.createElement("div");
  group.setAttribute("data-sidebar-group", "workspace-1");
  for (const [id, depth] of [["host-parent", "0"], ["host-child", "1"]]) {
    const row = document.createElement("div");
    row.setAttribute("data-row-key", `session:${id}`);
    row.setAttribute("data-thread-depth", depth);
    group.append(row);
  }
  const recentGroup = document.createElement("div");
  recentGroup.setAttribute("data-sidebar-group", "recent");
  const recentChild = document.createElement("div");
  recentChild.setAttribute("data-row-key", "recent:host-child");
  recentChild.setAttribute("data-thread-depth", "0");
  recentGroup.append(recentChild);
  secondSidebar.append(group, recentGroup);
  document.body.append(secondSidebar);
  const secondSnap = snapshot();
  secondSnap.sessions = [
    {
      ...secondSnap.sessions[0],
      id: "codex:parent",
      nativeId: "parent",
      threadId: "parent",
      hostThreadId: "host-parent",
      title: "Parent thread",
    },
    {
      ...secondSnap.sessions[0],
      id: "codex:child",
      nativeId: "child",
      threadId: "child",
      hostThreadId: "host-child",
      title: "Child thread",
      parentThreadId: "host-parent",
    },
  ];
  const secondBoard = makeBoardApi(second, secondSnap, { values: { boardPrefs: "{}" } });
  const cleanupSecond = await mountBoard(secondContainer, secondBoard.api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(rowByTitle(secondContainer, "Child thread").closest(".pb-thread-children"));
  cleanupSecond();
  second.window.close();
});

test("clearing search resets collapsed search children and sections", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions[0].hostThreadId = "parent";
  snap.sessions[0].title = "Parent";
  snap.sessions[0].unread = true;
  snap.sessions.push({
    ...snap.sessions[0],
    id: "codex:child",
    nativeId: "child",
    hostThreadId: "child",
    parentThreadId: "parent",
    title: "Needle child",
    subagent: true,
  });
  const { api } = makeBoardApi(dom, snap, {
    values: { boardPrefs: JSON.stringify({ statuses: ["unread"] }) },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const input = container.querySelector(".pb-search-input");
  const search = (value) => {
    input.value = value;
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  search("Needle");
  await new Promise((resolve) => setTimeout(resolve, 300));
  rowByTitle(container, "Parent").querySelector(".pb-sub-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(rowByTitle(container, "Needle child").closest("[hidden]"));
  container.querySelector(".pb-search-clear").click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(rowByTitle(container, "Needle child").closest("[hidden]"), null);

  search("Needle");
  await new Promise((resolve) => setTimeout(resolve, 300));
  rowByTitle(container, "Parent").querySelector(".pb-sub-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  input.dispatchEvent(
    new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(rowByTitle(container, "Needle child").closest("[hidden]"), null);

  search("Needle");
  await new Promise((resolve) => setTimeout(resolve, 300));
  rowByTitle(container, "Parent").querySelector(".pb-sub-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  container.querySelector('.pb-btn[aria-label="视图选项"]').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const unread = [...container.querySelectorAll(".pb-pop-option")].find((node) =>
    node.textContent.includes("只看已完成"),
  );
  assert.ok(unread);
  unread.click();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(rowByTitle(container, "Needle child").closest("[hidden]"), null);

  search("No match anywhere");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(container.querySelector(".pb-zero-text")?.textContent, "没有匹配的会话");
  container.querySelector(".pb-zero-btn").click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(rowByTitle(container, "Parent"));
  cleanup();
  dom.window.close();
});

test("search ignores IME composition input until compositionend", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.sessions[0].hostThreadId = "parent";
  snap.sessions[0].title = "Parent";
  snap.sessions.push({
    ...snap.sessions[0],
    id: "codex:child",
    nativeId: "child",
    hostThreadId: "child",
    parentThreadId: "parent",
    title: "Needle child",
    subagent: true,
  });
  const { api } = makeBoardApi(dom, snap);
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const input = container.querySelector(".pb-search-input");
  input.dispatchEvent(new dom.window.Event("compositionstart", { bubbles: true }));
  input.value = "zzz";
  const composing = new dom.window.Event("input", { bubbles: true });
  Object.defineProperty(composing, "isComposing", { value: true });
  input.dispatchEvent(composing);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(container.querySelector(".pb-zero"), null);
  assert.equal(container.querySelectorAll(".pb-row").length, 2);
  input.value = "Needle";
  input.dispatchEvent(new dom.window.Event("compositionend", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(rowByTitle(container, "Needle child"));
  assert.equal(container.querySelector(".pb-zero"), null);
  cleanup();
  dom.window.close();
});

test("collapsed sections are not counted as column-limited older rows", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const base = snap.sessions[0];
  snap.sessions = Array.from({ length: 7 }, (_, index) => ({
    ...base,
    id: `codex:row-${index}`,
    nativeId: `row-${index}`,
    hostThreadId: `host-row-${index}`,
    title: `Row ${index}`,
  }));
  const { api } = makeBoardApi(dom, snap, {
    values: { boardPrefs: JSON.stringify({ colLimit: 5 }) },
  });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.match(container.querySelector(".pb-more").textContent, /更早的 2 个未显示/u);
  container.querySelector(".pb-sec-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(container.querySelector(".pb-sec-rows").hidden, true);
  assert.equal(container.querySelector(".pb-count").textContent, "0/7");
  assert.match(container.querySelector(".pb-more").textContent, /更早的 2 个未显示/u);
  const head = container.querySelector(".pb-col-head");
  head.dispatchEvent(new dom.window.Event("pointerenter"));
  await new Promise((resolve) => setTimeout(resolve, 500));
  const tip = container.querySelector(".pb-tip");
  assert.equal(tip.hidden, false);
  assert.match(tip.textContent, /更早的 2 个未显示/u);
  assert.doesNotMatch(tip.textContent, /更早的 7/u);
  cleanup();
  dom.window.close();

  const second = createWorld();
  const secondContainer = document.createElement("div");
  document.body.append(secondContainer);
  const secondSnap = snapshot();
  const secondBase = secondSnap.sessions[0];
  secondSnap.sessions = [
    secondBase,
    { ...secondBase, id: "codex:row-1", nativeId: "row-1", hostThreadId: "host-row-1", title: "Row 1" },
  ];
  const secondBoard = makeBoardApi(second, secondSnap, { values: { boardPrefs: "{}" } });
  const cleanupSecond = await mountBoard(secondContainer, secondBoard.api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(secondContainer.querySelector(".pb-more"), null);
  secondContainer.querySelector(".pb-sec-toggle").click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const secondHead = secondContainer.querySelector(".pb-col-head");
  secondHead.dispatchEvent(new second.window.Event("pointerenter"));
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.doesNotMatch(secondContainer.querySelector(".pb-tip").textContent, /个未显示/u);
  cleanupSecond();
  second.window.close();
});

test("collapsing and expanding a section above the viewport preserves scroll anchor", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  const base = snap.sessions[0];
  snap.sessions = [
    base,
    {
      ...base,
      id: "codex:older",
      nativeId: "older",
      hostThreadId: "host-older",
      title: "Older row",
      updatedAtMs: Date.now() - 10 * 86400000,
    },
  ];
  const { api } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const body = container.querySelector(".pb-col-body");
  const head = container.querySelector(".pb-sec");
  const rows = container.querySelector(".pb-sec-rows");
  Object.defineProperty(body, "clientHeight", { configurable: true, value: 600 });
  body.getBoundingClientRect = () => ({
    top: 0, bottom: 600, left: 0, right: 300, width: 300, height: 600, toJSON() {},
  });
  head.getBoundingClientRect = () => ({
    top: -140, bottom: -100, left: 0, right: 300, width: 300, height: 40, toJSON() {},
  });
  rows.getBoundingClientRect = () =>
    rows.hidden
      ? { top: -100, bottom: -100, left: 0, right: 300, width: 300, height: 0, toJSON() {} }
      : { top: -100, bottom: 300, left: 0, right: 300, width: 300, height: 400, toJSON() {} };
  body.scrollTop = 600;
  head.click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(rows.hidden, true);
  assert.equal(body.scrollTop, 200);
  head.click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(rows.hidden, false);
  assert.equal(body.scrollTop, 600);
  cleanup();
  dom.window.close();
});

test("group menu closes on board refresh and ignores a disconnected anchor", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const snap = snapshot();
  snap.meta.groups = [
    {
      roomId: "room-menu",
      title: "群聊菜单",
      defaultCwd: snap.sessions[0].cwd,
      updatedAt: new Date().toISOString(),
      lastSeq: 1,
      members: [{ threadId: "w1", displayName: "成员", status: "active" }],
    },
  ];
  const { api, state } = makeBoardApi(dom, snap, { values: { boardPrefs: "{}" } });
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  let groupRow = rowByTitle(container, "群聊菜单");
  assert.ok(groupRow);
  groupRow.querySelector(".pb-row-act").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(container.querySelector(".pb-group-menu"));
  const nextPrefs = JSON.parse(state.values.boardPrefs);
  nextPrefs.rowHeight = 40;
  api.emitStorage({ ...state.values, boardPrefs: JSON.stringify(nextPrefs) });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(container.querySelector(".pb-group-menu"), null);

  groupRow = rowByTitle(container, "群聊菜单");
  groupRow.querySelector(".pb-row-act").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const menu = container.querySelector(".pb-group-menu");
  assert.ok(menu);
  groupRow.remove();
  const pin = [...menu.querySelectorAll(".pb-group-menu-item")].find((button) =>
    button.textContent.includes("置顶群聊"),
  );
  assert.ok(pin);
  pin.click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(container.querySelector(".pb-group-menu"), null);
  assert.match(container.querySelector(".pb-toast").textContent, /无法打开群聊菜单/u);
  cleanup();
  dom.window.close();
});

test("preset group avatars fall back when the asset cannot load", async () => {
  for (const mode of ["empty", "reject", "error"]) {
    const dom = createWorld();
    const container = document.createElement("div");
    document.body.append(container);
    const snap = snapshot();
    snap.meta.groups = [
      {
        roomId: "preset-room",
        title: "Preset group",
        avatar: "builtin:studio-core-dev",
        defaultCwd: snap.sessions[0].cwd,
        updatedAt: new Date().toISOString(),
        lastSeq: 1,
        members: [{ threadId: "preset-member", displayName: "Member", status: "active" }],
      },
    ];
    const { api } = makeBoardApi(dom, snap);
    if (mode === "empty") {
      api.assets.url = async () => "";
    } else if (mode === "reject") {
      api.assets.url = async () => {
        throw new Error("unavailable");
      };
    } else {
      api.assets.url = async (path) => `/assets/${path}`;
    }
    const cleanup = await mountBoard(container, api);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const row = rowByTitle(container, "Preset group");
    assert.ok(row);
    if (mode === "error") {
      const image = row.querySelector(".pb-group-preset");
      assert.ok(image);
      image.dispatchEvent(new dom.window.Event("error"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(row.querySelector(".pb-group-preset"), null, mode);
    assert.ok(row.querySelector(".pb-group-icon"), mode);
    cleanup();
    dom.window.close();
  }
});

test("startup displays the frame while settings and cached snapshot are pending", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  let resolveSettings;
  let resolveCached;
  let cacheStarted = false;
  const cached = snapshot();
  const { api } = makeBoardApi(dom, cached);
  api.storage.get = () => new Promise((resolve) => {
    resolveSettings = resolve;
  });
  const invoke = api.backend.invoke;
  api.backend.invoke = (method, params) => {
    if (method === "board.cachedSnapshot") {
      cacheStarted = true;
      return new Promise((resolve) => {
        resolveCached = resolve;
      });
    }
    return invoke(method, params);
  };
  const mounting = mountBoard(container, api);
  assert.ok(container.querySelector(".pb-head"));
  assert.equal(container.querySelector(".pb-root").inert, true);
  assert.equal(cacheStarted, true);
  resolveCached(cached);
  resolveSettings({ boardPrefs: JSON.stringify({ view: "list" }) });
  const cleanup = await mounting;
  assert.equal(container.querySelector(".pb-root").inert, false);
  assert.equal(container.querySelector(".pb-root").hasAttribute("aria-busy"), false);
  assert.ok(container.querySelector(".pb-list-card"));
  assert.ok(rowByTitle(container, cached.sessions[0].title));
  cleanup();
  dom.window.close();
});

test("aborting during the initial cached snapshot load stops startup", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const controller = new dom.window.AbortController();
  let resolveChunk;
  let snapshotCalls = 0;
  let setCalls = 0;
  const api = {
    id: "project-board",
    apiVersion: 1,
    hostTarget: "web",
    locale: "zh-CN",
    onLocaleChange: () => () => {},
    colorScheme: "light",
    onColorSchemeChange: () => () => {},
    signal: controller.signal,
    assets: { url: async () => "" },
    storage: {
      get: async () => ({ boardPrefs: "{}" }),
      set: async (next) => {
        setCalls += 1;
        return next;
      },
      onChange: () => () => {},
    },
    backend: {
      invoke: async (method) => {
        if (method === "board.cachedSnapshot") {
          return { snapshotId: "gen-1", chunkCount: 2, chunk: '{"sessions":[' };
        }
        if (method === "board.snapshotChunk") {
          return new Promise((resolve) => {
            resolveChunk = resolve;
          });
        }
        if (method === "board.snapshot") {
          snapshotCalls += 1;
          return snapshot();
        }
        if (method === "board.markSeen") {
          return { ok: true };
        }
        throw new Error(`unknown method ${method}`);
      },
    },
  };
  const mountPromise = mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 20));
  controller.abort();
  resolveChunk("]}");
  await mountPromise;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(container.querySelector(".pb-root"), null);
  assert.equal(setCalls, 0);
  assert.equal(snapshotCalls, 0);
  dom.window.close();
});

test("row window mounts visible rows and cleans up on clear and dispose", () => {
  const dom = createWorld();
  const doc = dom.window.document;
  const scroller = doc.createElement("div");
  doc.body.append(scroller);
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 200 });
  Object.defineProperty(scroller, "clientTop", { configurable: true, value: 0 });
  scroller.getBoundingClientRect = () => ({
    top: 0, bottom: 200, left: 0, right: 300, width: 300, height: 200, toJSON() {},
  });
  const section = doc.createElement("div");
  scroller.append(section);
  let sectionTop = 0;
  section.getBoundingClientRect = () => ({
    top: sectionTop, bottom: sectionTop + 2050, left: 0, right: 300, width: 300, height: 2050,
    toJSON() {},
  });
  const removed = [];
  let dragNode = null;
  const windowed = createRowWindow(
    scroller,
    (entry) => {
      const row = doc.createElement("div");
      row.dataset.index = String(entry.index);
      row.tabIndex = 0;
      return row;
    },
    (node) => {
      removed.push(node.dataset.index);
    },
    () => dragNode,
  );
  const entries = [
    { index: 0, top: 0, end: 50, depth: 0 },
    { index: 1, top: 50, end: 100, depth: 0 },
    { index: 2, top: 1000, end: 1050, depth: 1 },
    { index: 3, top: 2000, end: 2050, depth: 1 },
  ];
  windowed.set(section, entries);
  windowed.update();
  assert.equal(section.classList.contains("pb-window-rows"), true);
  assert.equal(section.style.height, "2050px");
  const indexes = () =>
    [...section.children].map((node) => node.dataset.index).sort();
  assert.deepEqual(indexes(), ["0", "1"]);
  assert.equal(section.children[1].style.insetInlineStart, "0px");

  const row1 = [...section.children].find((node) => node.dataset.index === "1");
  row1.focus();
  sectionTop = -1000;
  windowed.update();
  assert.ok(indexes().includes("1"));
  assert.ok(indexes().includes("2"));
  row1.blur();
  windowed.update();
  assert.equal(indexes().includes("1"), false);
  assert.ok(removed.includes("1"));
  assert.deepEqual(indexes(), ["2"]);

  const row2 = [...section.children].find((node) => node.dataset.index === "2");
  dragNode = row2;
  sectionTop = -3000;
  windowed.update();
  assert.ok(indexes().includes("2"));
  dragNode = null;
  windowed.update();
  assert.equal(indexes().includes("2"), false);

  sectionTop = -2000;
  windowed.update();
  assert.ok(indexes().includes("3"));

  windowed.clear(section);
  assert.equal(section.classList.contains("pb-window-rows"), false);
  assert.equal(section.style.height, "");
  assert.equal(section.children.length, 0);
  assert.ok(removed.includes("3"));

  windowed.set(section, entries);
  sectionTop = 0;
  windowed.update();
  assert.ok(section.children.length > 0);
  const beforeDispose = removed.length;
  windowed.dispose();
  assert.ok(removed.length > beforeDispose);
  assert.equal(section.children.length, 0);
  assert.equal(section.classList.contains("pb-window-rows"), false);
  windowed.update();
  assert.equal(section.children.length, 0);
  dom.window.close();
});


test("mobile board prefs save preserves a newer disabled setting during debounce", async () => {
  const dom = createWorld();
  Object.defineProperty(dom.window.navigator, "userAgent", {
    value: "Mozilla/5.0 (Linux; Android 14) Mobile",
    configurable: true,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const { api, state } = makeBoardApi(dom, snapshot(), {
    values: { mobileEnabled: true, includeHostThreads: true },
  });
  const originalSet = api.storage.set;
  api.storage.set = async (next) => {
    const saved = await originalSet(next);
    api.emitStorage(saved);
    return saved;
  };
  const cleanup = await mount(container, api);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.ok(container.querySelector(".pb-root"));
  container.querySelector('.pb-head-actions button[aria-label="活动视图"]').click();
  api.emitStorage({ ...state.values, mobileEnabled: false });
  await new Promise((resolve) => setTimeout(resolve, 320));
  assert.equal(state.values.mobileEnabled, false);
  assert.equal(state.values.includeHostThreads, true);
  assert.match(container.textContent, /未在移动端启用/u);
  assert.equal(container.querySelector(".pb-root"), null);
  const snapshotCalls = state.calls.snapshot;
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(state.calls.snapshot, snapshotCalls);
  assert.equal(state.storageListeners.size, 1);
  cleanup();
  assert.equal(state.storageListeners.size, 0);
  dom.window.close();
});

test("mobile board prefs save preserves a disable that arrives while the write is in flight", async () => {
  const dom = createWorld();
  Object.defineProperty(dom.window.navigator, "userAgent", {
    value: "Mozilla/5.0 (Linux; Android 14) Mobile",
    configurable: true,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const { api, state } = makeBoardApi(dom, snapshot(), {
    values: { mobileEnabled: true, includeHostThreads: true },
  });
  const originalSet = api.storage.set;
  api.storage.set = async (next) => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    const saved = await originalSet(next);
    return saved;
  };
  const cleanup = await mount(container, api);
  await new Promise((resolve) => setTimeout(resolve, 80));
  container.querySelector('.pb-head-actions button[aria-label="活动视图"]').click();
  await new Promise((resolve) => setTimeout(resolve, 180));
  api.emitStorage({ ...state.values, mobileEnabled: false });
  await new Promise((resolve) => setTimeout(resolve, 520));
  assert.equal(state.values.mobileEnabled, false);
  assert.equal(state.values.includeHostThreads, true);
  assert.equal(container.querySelector(".pb-root"), null);
  assert.match(container.textContent, /未在移动端启用/u);
  const snapshotCalls = state.calls.snapshot;
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(state.calls.snapshot, snapshotCalls);
  cleanup();
  dom.window.close();
});

test("mobile mount failure cleans up, shows a retryable status, and can mount again", async () => {
  const dom = createWorld();
  Object.defineProperty(dom.window.navigator, "userAgent", {
    value: "Mozilla/5.0 (Linux; Android 14) Mobile",
    configurable: true,
  });
  const container = document.createElement("div");
  container.style.height = "12px";
  document.body.append(container);
  const { api, state } = makeBoardApi(dom, snapshot(), {
    values: { mobileEnabled: true },
  });
  let calls = 0;
  api.onLocaleChange = () => {
    calls += 1;
    if (calls === 2) {
      throw new Error("start failed");
    }
    return () => {};
  };
  const cleanup = await mount(container, api);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(container.querySelector(".pb-root"), null);
  assert.equal(container.style.height, "");
  const status = container.querySelector(".pb-mobile-disabled");
  assert.ok(status);
  assert.equal(status.getAttribute("role"), "status");
  assert.equal(status.getAttribute("aria-live"), "polite");
  assert.match(status.textContent, /加载失败/u);
  const retry = status.querySelector(".pb-mobile-retry");
  assert.ok(retry);
  retry.click();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.ok(container.querySelector(".pb-root"));
  assert.equal(container.querySelector(".pb-mobile-disabled"), null);
  assert.ok(state.calls.snapshot >= 1);
  cleanup();
  dom.window.close();
});

test("mobile activate handles a failing disposer and can register again", async () => {
  const dom = createWorld();
  Object.defineProperty(dom.window.navigator, "userAgent", {
    value: "Mozilla/5.0 (Linux; Android 14) Mobile",
    configurable: true,
  });
  const controller = new dom.window.AbortController();
  const disposers = [];
  let change;
  let registered = 0;
  let otherDisposed = 0;
  let throwOnce = true;
  await activate({
    signal: controller.signal,
    track: (dispose) => disposers.push(dispose),
    panels: {
      register: () => {
        registered += 1;
        return () => {
          if (throwOnce) {
            throwOnce = false;
            throw new Error("disposer failed");
          }
        };
      },
    },
    session: {
      getActive: () => null,
      onChange: () => () => {
        otherDisposed += 1;
      },
    },
    storage: {
      get: async () => ({ mobileEnabled: false }),
      onChange: (listener) => {
        change = listener;
        return () => {};
      },
    },
    backend: { invoke: async () => ({ sessions: [] }) },
  });
  change({ mobileEnabled: true });
  assert.equal(registered, 1);
  change({ mobileEnabled: false });
  assert.equal(otherDisposed, 1);
  change({ mobileEnabled: true });
  assert.equal(registered, 2);
  change({ mobileEnabled: false });
  controller.abort();
  for (const dispose of disposers) {
    dispose();
  }
  dom.window.close();
});

test("mobile activate failure shows a retryable error and recovers", async () => {
  const dom = createWorld();
  Object.defineProperty(dom.window.navigator, "userAgent", {
    value: "Mozilla/5.0 (Linux; Android 14) Mobile",
    configurable: true,
  });
  const controller = new dom.window.AbortController();
  const disposers = [];
  let change;
  let fail = true;
  let registered = 0;
  await activate({
    signal: controller.signal,
    track: (dispose) => disposers.push(dispose),
    panels: {
      register: () => {
        if (fail) {
          throw new Error("activate failed");
        }
        registered += 1;
        return () => {};
      },
    },
    storage: {
      get: async () => ({ mobileEnabled: false }),
      onChange: (listener) => {
        change = listener;
        return () => {};
      },
    },
    backend: { invoke: async () => ({ sessions: [] }) },
  });
  change({ mobileEnabled: true });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const error = document.querySelector(".pb-mobile-error");
  assert.ok(error);
  assert.equal(error.getAttribute("role"), "status");
  assert.match(error.textContent, /加载失败/u);
  fail = false;
  error.querySelector(".pb-mobile-retry").click();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(document.querySelector(".pb-mobile-error"), null);
  assert.equal(registered, 1);
  controller.abort();
  for (const dispose of disposers) {
    dispose();
  }
  dom.window.close();
});

test("watchMobileEnabled ignores aborted signals, recovers from read failures, and cleans up once", async () => {
  const aborted = new AbortController();
  aborted.abort();
  let onChangeCalls = 0;
  const cleanupAborted = await watchMobileEnabled(
    {
      onChange: () => {
        onChangeCalls += 1;
        throw new Error("should not subscribe");
      },
      get: async () => ({ mobileEnabled: true }),
    },
    aborted.signal,
    () => {},
  );
  assert.equal(onChangeCalls, 0);
  cleanupAborted();

  const controller = new AbortController();
  let listener;
  let stopCalls = 0;
  const applied = [];
  const pending = watchMobileEnabled(
    {
      get: async () => {
        throw new Error("settings unavailable");
      },
      onChange: (next) => {
        listener = next;
        return () => {
          stopCalls += 1;
        };
      },
    },
    controller.signal,
    (enabled, unavailable) => applied.push([enabled, unavailable]),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  listener({ mobileEnabled: true });
  const cleanup = await pending;
  assert.deepEqual(applied, [[true, false]]);
  cleanup();
  cleanup();
  assert.equal(stopCalls, 1);

  const retryController = new AbortController();
  let getCalls = 0;
  const retryApplied = [];
  const retryCleanup = await watchMobileEnabled(
    {
      get: async () => {
        getCalls += 1;
        if (getCalls === 1) {
          throw new Error("temporary failure");
        }
        return { mobileEnabled: true };
      },
      onChange: () => () => {},
    },
    retryController.signal,
    (enabled, unavailable) => retryApplied.push([enabled, unavailable]),
  );
  assert.equal(getCalls, 2);
  assert.deepEqual(retryApplied, [[true, false]]);
  retryCleanup();
});

test("isMobileDevice treats the desktop shell as desktop and keeps iPadOS detection", () => {
  const win = (userAgent, { touch = 0, ...extra } = {}) => ({
    navigator: { userAgent, maxTouchPoints: touch },
    ...extra,
  });
  assert.equal(
    isMobileDevice(win("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")),
    false,
  );
  assert.equal(
    isMobileDevice(win("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", { touch: 5 })),
    true,
  );
  assert.equal(
    isMobileDevice(
      win("Mozilla/5.0 (Linux; Android 14) Mobile", {
        __CODEXHOST_DESKTOP_SHELL__: true,
      }),
    ),
    false,
  );
  assert.equal(
    isMobileDevice(win("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", { touch: 10 })),
    false,
  );
  assert.equal(
    isMobileDevice(
      win("Mozilla/5.0 (X11; Linux x86_64)", {
        __codexhostAndroidHostSwitcher: { openHostSwitcher: () => {} },
      }),
    ),
    true,
  );
});

test("mobile disabled status is accessible, localized, and clears root inline styles", async () => {
  const dom = createWorld();
  Object.defineProperty(dom.window.navigator, "userAgent", {
    value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
    configurable: true,
  });
  const container = document.createElement("div");
  container.style.height = "12px";
  container.style.display = "block";
  document.body.append(container);
  const localeListeners = new Set();
  const { api } = makeBoardApi(dom, snapshot(), { values: { mobileEnabled: false } });
  api.locale = "zh-CN";
  api.onLocaleChange = (listener) => {
    localeListeners.add(listener);
    return () => localeListeners.delete(listener);
  };
  const cleanup = await mount(container, api);
  let status = container.querySelector(".pb-mobile-disabled");
  assert.ok(status);
  assert.equal(status.getAttribute("role"), "status");
  assert.equal(status.getAttribute("aria-live"), "polite");
  assert.match(status.textContent, /未在移动端启用/u);
  assert.equal(container.style.height, "");
  assert.equal(container.style.display, "");
  for (const listener of localeListeners) {
    listener("en");
  }
  status = container.querySelector(".pb-mobile-disabled");
  assert.match(status.textContent, /disabled on mobile/u);
  assert.equal(localeListeners.size, 1);
  api.emitStorage({ mobileEnabled: true });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(container.querySelector(".pb-root"));
  assert.equal(container.style.height, "100%");
  assert.equal(localeListeners.size, 2);
  api.emitStorage({ mobileEnabled: false });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(container.style.height, "");
  assert.equal(container.style.display, "");
  assert.equal(localeListeners.size, 1);
  api.emitStorage({ mobileEnabled: true });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(localeListeners.size, 2);
  api.emitStorage({ mobileEnabled: false });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(localeListeners.size, 1);
  cleanup();
  assert.equal(localeListeners.size, 0);
  dom.window.close();
});

test("board cleanup unsubscribes locale and color scheme listeners", async () => {
  const dom = createWorld();
  const container = document.createElement("div");
  document.body.append(container);
  const { api } = makeBoardApi(dom, snapshot());
  const localeListeners = new Set();
  const schemeListeners = new Set();
  api.onLocaleChange = (listener) => {
    localeListeners.add(listener);
    return () => localeListeners.delete(listener);
  };
  api.onColorSchemeChange = (listener) => {
    schemeListeners.add(listener);
    return () => schemeListeners.delete(listener);
  };
  const cleanup = await mountBoard(container, api);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(localeListeners.size, 1);
  assert.equal(schemeListeners.size, 1);
  cleanup();
  assert.equal(localeListeners.size, 0);
  assert.equal(schemeListeners.size, 0);
  const shell = container.querySelector(".pb-root");
  for (const listener of localeListeners) {
    listener("en");
  }
  assert.equal(container.querySelector(".pb-root"), shell);
  dom.window.close();
});
