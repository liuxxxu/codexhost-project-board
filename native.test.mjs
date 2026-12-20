import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  applySidebarStatusHints,
  groupSidebarRowFor,
  openGroupMenu,
  openThreadMenu,
  reorderSidebarPinnedSession,
  runNativeGroupAction,
  runNativeThreadAction,
  sidebarPinnedState,
  sidebarRowFor,
  startSessionInWorkspace,
  startProjectlessSession,
} from "./shared/native.mjs";

function createDocument() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <button aria-label="新会话">New session</button>
      <div data-row-key="session:t1"><span>First thread</span><span data-group-room-id="room-9"></span></div>
      <div data-row-key="recent:t2"><span>Recent thread</span></div>
      <div data-row-key="group:room-9" data-group-room-id="room-9">
        <span>Group room</span>
      </div>
      <div data-row-key="workspace:/Users/me/Develop/project/codexhost">
        <span>codexhost</span>
        <button aria-label="在“codexhost”中新建会话">+</button>
      </div>
      <div data-row-key="workspace:/Users/me/Desktop/test">
        <span>test</span>
        <button aria-label="在“test”中新建会话">+</button>
      </div>
      <div data-row-key="workspace:/Users/me/Develop/project/ibmp-frontend">
        <span>IBMP</span>
        <button aria-label="在“IBMP”中新建会话">+</button>
      </div>
    </div>
  </body></html>`);
  return { dom, doc: dom.window.document };
}

function mockMenuRect(menu) {
  menu.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 220,
    bottom: 180,
    width: 220,
    height: 180,
    toJSON() {},
  });
  return menu;
}

function appendMenu(doc, menu) {
  mockMenuRect(menu);
  doc.body.append(menu);
  return menu;
}

function realMenuItem(doc, label, keys = []) {
  const button = doc.createElement("button");
  button.type = "button";
  button.setAttribute("role", "menuitem");
  const labelSpan = doc.createElement("span");
  labelSpan.className = "itemLabel";
  labelSpan.textContent = label;
  const shortcut = doc.createElement("span");
  shortcut.setAttribute("aria-hidden", "true");
  shortcut.className = "shortcut";
  const keyList = doc.createElement("span");
  keyList.className = "keys";
  for (const key of keys) {
    const kbd = doc.createElement("kbd");
    kbd.textContent = key;
    keyList.append(kbd);
  }
  shortcut.append(keyList);
  button.append(labelSpan, shortcut);
  return button;
}

test("finds sidebar rows by host thread id", () => {
  const { doc } = createDocument();
  assert.equal(sidebarRowFor("t1", doc)?.dataset.rowKey, "session:t1");
  assert.equal(sidebarRowFor("t2", doc)?.dataset.rowKey, "recent:t2");
  assert.equal(sidebarRowFor("missing", doc), null);
  assert.equal(sidebarRowFor("", doc), null);
});

test("sidebarPinnedState reads pinned order and membership", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-sidebar-pinned="true">
        <div data-thread-pinned="true" data-thread-depth="0" data-row-key="session:p2"></div>
        <div data-thread-pinned="true" data-thread-depth="0" data-row-key="session:p1">
          <div data-thread-pinned="true" data-thread-depth="1" data-row-key="session:child"></div>
        </div>
        <div data-thread-pinned="true" data-thread-depth="0" data-row-key="session:p3"></div>
        <div role="treeitem" data-row-key="group:room-7" data-group-room-id="room-7"></div>
      </div>
    </div>
  </body></html>`);
  const doc = dom.window.document;
  markSidebarVisible(doc);
  assert.deepEqual(sidebarPinnedState(doc), {
    available: true,
    ids: ["p2", "p1", "p3"],
    members: ["p2", "p1", "child", "p3"],
    groupRoomIds: ["room-7"],
  });
  assert.deepEqual(sidebarPinnedState(new JSDOM("<body></body>").window.document), {
    available: false,
    ids: [],
    members: [],
    groupRoomIds: [],
  });
  dom.window.close();
});

function markSidebarVisible(doc) {
  const sidebar = doc.querySelector('[data-cx-region="sidebar"]');
  if (sidebar) {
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
}

test("sidebarPinnedState reads real pinned-group rows and ignores member sessions", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-sidebar-pinned="true">
        <div role="treeitem" data-row-key="pinned-group:room-a" data-group-room-id="room-a">
          <span data-group-prefix=""></span>
        </div>
        <div role="treeitem" data-row-key="recent-group:room-b"></div>
        <div role="treeitem" data-row-key="group:room-c" data-group-room-id="room-c"></div>
        <div role="treeitem" data-row-key="session:member" data-group-room-id="room-bad">
          <span data-group-prefix=""></span>
        </div>
      </div>
    </div>
  </body></html>`);
  const doc = dom.window.document;
  markSidebarVisible(doc);
  assert.deepEqual(sidebarPinnedState(doc).groupRoomIds, ["room-a", "room-b", "room-c"]);
  dom.window.close();
});

test("openThreadMenu re-anchors to the three-dot button after the sidebar expands", async () => {
  const { doc } = createDocument();
  const row = sidebarRowFor("t1", doc);
  const anchor = doc.createElement("button");
  doc.body.append(anchor);
  anchor.getBoundingClientRect = () => ({
    x: 300,
    y: 100,
    left: 300,
    top: 100,
    right: 330,
    bottom: 124,
    width: 30,
    height: 24,
    toJSON() {},
  });
  let seen = null;
  row.addEventListener("contextmenu", (event) => {
    seen = { x: event.clientX, y: event.clientY };
  });
  assert.equal(
    await openThreadMenu("t1", { x: 10, y: 10 }, doc, "", "", "", anchor),
    true,
  );
  assert.deepEqual(seen, { x: 318, y: 128 });
});

test("openThreadMenu dispatches a contextmenu on the session row", async () => {
  const { dom, doc } = createDocument();
  const row = sidebarRowFor("t1", doc);
  let seen = null;
  row.addEventListener("contextmenu", (event) => {
    seen = { x: event.clientX, y: event.clientY };
  });
  assert.equal(await openThreadMenu("t1", { x: 12, y: 34 }, doc), true);
  assert.deepEqual(seen, { x: 12, y: 34 });
  assert.equal(await openThreadMenu("missing", { x: 12, y: 34 }, doc), false);
  assert.equal(dom.window.document.querySelector('[role="menu"]'), null);
});

test("group rows open the group menu and project-less sessions use the global entry", async () => {
  const { dom, doc } = createDocument();
  const row = groupSidebarRowFor("room-9", doc);
  assert.ok(row);
  assert.equal(row.getAttribute("data-row-key"), "group:room-9");
  let seen = null;
  row.addEventListener("contextmenu", (event) => {
    seen = { x: event.clientX, y: event.clientY };
  });
  assert.equal(await openGroupMenu("room-9", { x: 5, y: 6 }, doc), true);
  assert.deepEqual(seen, { x: 5, y: 6 });
  assert.equal(await openGroupMenu("missing", { x: 5, y: 6 }, doc), false);

  const clicks = [];
  for (const button of doc.querySelectorAll("button")) {
    button.addEventListener("click", () => clicks.push(button.getAttribute("aria-label")));
  }
  assert.equal(startProjectlessSession(doc), true);
  assert.deepEqual(clicks, ["新会话"]);
  dom.window.close();
});

test("runNativeGroupAction matches the group menu labels", async () => {
  const { dom, doc } = createDocument();
  const row = groupSidebarRowFor("room-9", doc);
  let deleted = false;
  row.addEventListener("contextmenu", () => {
    const menu = doc.createElement("div");
    menu.setAttribute("role", "menu");
    for (const label of ["置顶群聊", "重命名", "删除群聊"]) {
      const button = doc.createElement("button");
      button.textContent = label;
      if (label === "删除群聊") {
        button.addEventListener("click", () => {
          deleted = true;
          menu.remove();
        });
      }
      menu.append(button);
    }
    appendMenu(doc, menu);
  });
  const result = await runNativeGroupAction("room-9", "groupDelete", { x: 1, y: 2 }, doc);
  assert.deepEqual(result, { opened: true, clicked: true });
  assert.equal(deleted, true);
  dom.window.close();
});

test("group actions wait for an asynchronously expanded group row", async () => {
  const { dom, doc } = createDocument();
  const row = groupSidebarRowFor("room-9", doc);
  row.remove();
  const sidebar = doc.querySelector('[data-cx-region="sidebar"]');
  const heading = doc.createElement("button");
  heading.setAttribute("data-row-key", "section:groups");
  heading.setAttribute("aria-expanded", "false");
  heading.addEventListener("click", () => {
    heading.setAttribute("aria-expanded", "true");
    dom.window.setTimeout(() => sidebar.append(row), 40);
  });
  sidebar.append(heading);
  let pinned = false;
  row.addEventListener("contextmenu", () => {
    const menu = doc.createElement("div");
    menu.setAttribute("role", "menu");
    const button = doc.createElement("button");
    button.textContent = "置顶群聊";
    button.addEventListener("click", () => { pinned = true; });
    menu.append(button);
    appendMenu(doc, menu);
  });
  assert.deepEqual(await runNativeGroupAction("room-9", "groupPin", {}, doc), {
    opened: true,
    clicked: true,
  });
  assert.equal(pinned, true);
  dom.window.close();
});

test("compact 132px sidebars count as visible", async () => {
  const html = [
    '<!doctype html><html><body>',
    '<div data-cx-region="sidebar">',
    '<div data-row-key="session:t1"></div>',
    '</div>',
    '<button aria-label="打开侧边栏"></button>',
    '</body></html>',
  ].join('');
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const sidebar = doc.querySelector('[data-cx-region="sidebar"]');
  sidebar.getBoundingClientRect = () => ({
    x: 0, y: 0, left: 0, top: 0, right: 132, bottom: 800, width: 132, height: 800, toJSON() {},
  });
  const open = doc.querySelector('button[aria-label="打开侧边栏"]');
  let opened = 0;
  open.getBoundingClientRect = () => ({
    x: 0, y: 0, left: 0, top: 0, right: 36, bottom: 36, width: 36, height: 36, toJSON() {},
  });
  open.addEventListener("click", () => {
    opened += 1;
  });
  let menu = null;
  const row = sidebarRowFor("t1", doc);
  row.addEventListener("contextmenu", (event) => {
    menu = { x: event.clientX, y: event.clientY };
  });
  assert.equal(await openThreadMenu("t1", { x: 10, y: 20 }, doc), true);
  assert.equal(opened, 0);
  assert.deepEqual(menu, { x: 10, y: 20 });
  dom.window.close();
});

test("reorderSidebarPinnedSession drives the sidebar pinned drag", async () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div data-cx-region="sidebar">
        <div data-sidebar-pinned="true">
          <div data-thread-pinned="true" data-thread-depth="0" data-row-key="session:a"></div>
          <div data-thread-pinned="true" data-thread-depth="0" data-row-key="session:b"></div>
          <div data-thread-pinned="true" data-thread-depth="0" data-row-key="session:c"></div>
        </div>
      </div>
    </body></html>`,
    { pretendToBeVisual: true },
  );
  const doc = dom.window.document;
  markSidebarVisible(doc);
  const section = doc.querySelector("[data-sidebar-pinned]");
  const rowFor = (id) => doc.querySelector(`[data-row-key="session:${id}"]`);
  let sourceId = "";
  const dragEnds = [];
  for (const id of ["a", "b", "c"]) {
    const row = rowFor(id);
    row.addEventListener("dragstart", () => {
      sourceId = id;
    });
    row.addEventListener("drop", (event) => {
      event.preventDefault();
      const target = rowFor(id);
      const source = rowFor(sourceId);
      if (event.clientY < 0) {
        target.after(source);
      } else {
        target.before(source);
      }
    });
    row.addEventListener("dragend", () => {
      dragEnds.push(id);
    });
  }
  const changed = await reorderSidebarPinnedSession("c", "a", "before", doc);
  assert.equal(changed, true);
  assert.deepEqual(sidebarPinnedState(doc).ids, ["c", "a", "b"]);
  assert.ok(dragEnds.length >= 1);
  dom.window.close();
});

test("runNativeThreadAction opens the native menu and clicks its item", async () => {
  const { doc } = createDocument();
  const row = sidebarRowFor("t1", doc);
  let archived = false;
  row.addEventListener("contextmenu", () => {
    const menu = doc.createElement("div");
    menu.setAttribute("role", "menu");
    for (const label of ["置顶", "重命名", "归档", "分叉"]) {
      const button = doc.createElement("button");
      button.textContent = label;
      if (label === "归档") {
        button.addEventListener("click", () => {
          archived = true;
          menu.remove();
        });
      }
      menu.append(button);
    }
    appendMenu(doc, menu);
  });
  const result = await runNativeThreadAction("t1", "archive", { x: 1, y: 2 }, doc);
  assert.deepEqual(result, { opened: true, clicked: true });
  assert.equal(archived, true);
  assert.equal(doc.querySelector('[role="menu"]'), null);
});

test("runNativeThreadAction reports a menu with no matching item", async () => {
  const { doc } = createDocument();
  const row = sidebarRowFor("t1", doc);
  row.addEventListener("contextmenu", () => {
    const menu = doc.createElement("div");
    menu.setAttribute("role", "menu");
    const button = doc.createElement("button");
    button.textContent = "置顶";
    menu.append(button);
    appendMenu(doc, menu);
  });
  const result = await runNativeThreadAction("t1", "archive", { x: 1, y: 2 }, doc, 50);
  assert.deepEqual(result, { opened: true, clicked: false });
});

test("startSessionInWorkspace clicks the matching workspace's new-session button", async () => {
  const { doc } = createDocument();
  let started = "";
  const buttons = [...doc.querySelectorAll('button[aria-label*="新建会话"]')];
  buttons[0].addEventListener("click", () => {
    started = "codexhost";
  });
  buttons[1].addEventListener("click", () => {
    started = "test";
  });
  buttons[2].addEventListener("click", () => {
    started = "ibmp";
  });
  assert.equal(
    await startSessionInWorkspace("/Users/me/Develop/project/ibmp-frontend", doc, "IBMP"),
    true,
  );
  assert.equal(started, "ibmp");
  assert.equal(await startSessionInWorkspace("/Users/me/Desktop/test", doc), true);
  assert.equal(started, "test");
  assert.equal(await startSessionInWorkspace("/Users/me/Develop/unknown", doc), false);
});

test("expands the Workspaces section before looking for a collapsed row", async () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="section:workspaces" aria-expanded="false"><span>工作区</span></div>
    </div>
  </body></html>`,
    { pretendToBeVisual: true },
  );
  const doc = dom.window.document;
  const section = doc.querySelector('[data-row-key="section:workspaces"]');
  let started = "";
  section.addEventListener("click", () => {
    section.setAttribute("aria-expanded", "true");
    const row = doc.createElement("div");
    row.dataset.rowKey = "workspace:/Users/me/Project";
    const label = doc.createElement("span");
    label.textContent = "Project";
    row.append(label);
    const button = doc.createElement("button");
    button.setAttribute("aria-label", "在“Project”中新建会话");
    button.addEventListener("click", () => {
      started = "project";
    });
    row.append(button);
    doc.querySelector('[data-cx-region="sidebar"]').append(row);
  });

  assert.equal(await startSessionInWorkspace("/Users/me/Project", doc), true);
  assert.equal(section.getAttribute("aria-expanded"), "true");
  assert.equal(started, "project");
  dom.window.close();
});

test("clicks the Workspaces section's show-all overflow before searching", async () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="section:workspaces" aria-expanded="true"><span>工作区</span></div>
      <button type="button" data-row-key="overflow:workspaces">展开显示</button>
    </div>
  </body></html>`,
    { pretendToBeVisual: true },
  );
  const doc = dom.window.document;
  const overflow = doc.querySelector('[data-row-key="overflow:workspaces"]');
  let started = "";
  overflow.addEventListener("click", () => {
    overflow.remove();
    const row = doc.createElement("div");
    row.dataset.rowKey = "workspace:/Users/me/Hidden";
    const label = doc.createElement("span");
    label.textContent = "Hidden";
    row.append(label);
    const button = doc.createElement("button");
    button.setAttribute("aria-label", "在“Hidden”中新建会话");
    button.addEventListener("click", () => {
      started = "hidden";
    });
    row.append(button);
    doc.querySelector('[data-cx-region="sidebar"]').append(row);
  });

  assert.equal(await startSessionInWorkspace("/Users/me/Hidden", doc), true);
  assert.equal(started, "hidden");
  dom.window.close();
});

test("linked child rows and collapsed parents are expanded before the menu", async () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:parent"><button data-thread-icon-toggle aria-expanded="false">p</button></div>
    </div>
  </body></html>`,
    { pretendToBeVisual: true },
  );
  const doc = dom.window.document;
  const toggle = doc.querySelector("[data-thread-icon-toggle]");
  toggle.addEventListener("click", () => {
    toggle.setAttribute("aria-expanded", "true");
    const linked = doc.createElement("div");
    linked.dataset.rowKey = "linked:group:child";
    doc.querySelector('[data-cx-region="sidebar"]').append(linked);
  });
  let seen = null;
  doc.querySelector('[data-row-key="session:parent"]').addEventListener("click", () => {});
  assert.equal(await openThreadMenu("child", { x: 1, y: 2 }, doc, "parent"), true);
  const linked = doc.querySelector('[data-row-key="linked:group:child"]');
  linked.addEventListener("contextmenu", (event) => {
    seen = { x: event.clientX, y: event.clientY };
  });
  assert.equal(seen, null);
  // Dispatch again now that the linked row exists and observe the menu.
  assert.equal(await openThreadMenu("child", { x: 3, y: 4 }, doc, "parent"), true);
  assert.deepEqual(seen, { x: 3, y: 4 });
  dom.window.close();
});

test("applySidebarStatusHints maps native row status to session state", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:run"><span data-session-status="ongoing"></span></div>
      <div data-row-key="session:wait"><span data-session-status="warning"></span></div>
      <div data-row-key="session:done"><span data-session-status="done"></span></div>
      <div data-row-key="session:idle"><span data-session-status="idle"></span></div>
      <div data-row-key="session:active-done" aria-selected="true"><span data-session-status="done"></span></div>
    </div>
  </body></html>`);
  const sessions = [
    { hostThreadId: "run", state: "idle", unread: false },
    { hostThreadId: "wait", state: "idle", unread: false },
    { hostThreadId: "done", state: "idle", unread: false },
    { hostThreadId: "idle", state: "running", unread: true },
    { hostThreadId: "active-done", state: "idle", unread: true },
  ];
  assert.equal(applySidebarStatusHints(sessions, dom.window.document), true);
  assert.equal(sessions[0].state, "running");
  assert.equal(sessions[1].state, "waiting");
  assert.equal(sessions[2].unread, true);
  assert.equal(sessions[3].state, "idle");
  assert.equal(sessions[3].unread, false);
  assert.equal(sessions[4].unread, false);
  dom.window.close();
});

test("a stable rendered session row without a status means idle", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:missing"><span></span></div>
    </div>
  </body></html>`);
  const session = { hostThreadId: "missing", state: "running", unread: true };
  const options = { previousStatuses: new Map(), unreadIds: new Set() };
  assert.equal(applySidebarStatusHints([session], dom.window.document, options), false);
  assert.equal(session.state, "running");
  assert.equal(session.unread, true);
  assert.equal(applySidebarStatusHints([session], dom.window.document, options), true);
  assert.equal(session.state, "idle");
  assert.equal(session.unread, false);
  dom.window.close();
});

test("done marks unread while idle clears it", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:t1"><span data-session-status="done"></span></div>
    </div>
  </body></html>`);
  const session = { hostThreadId: "t1", state: "idle", unread: false };
  const options = { previousStatuses: new Map(), unreadIds: new Set() };
  assert.equal(applySidebarStatusHints([session], dom.window.document, options), true);
  assert.equal(session.unread, true);
  const idleRow = dom.window.document.querySelector('[data-row-key="session:t1"]');
  idleRow.setAttribute("aria-selected", "true");
  assert.equal(applySidebarStatusHints([session], dom.window.document, options), true);
  assert.equal(session.unread, false);
  dom.window.close();
});

test("workspace row matching is exact and rejects substring collisions", async () => {
  const dom2 = new JSDOM(
    `<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="workspace:/Users/me/Develop/project/test-2">
        <span>test-2</span>
        <button aria-label="在“test-2”中新建会话">+</button>
      </div>
    </div>
  </body></html>`,
  );
  const doc2 = dom2.window.document;
  let started = false;
  doc2.querySelector("button").addEventListener("click", () => {
    started = true;
  });
  assert.equal(
    await startSessionInWorkspace("/Users/me/Develop/project/test", doc2, "test"),
    false,
  );
  assert.equal(started, false);
  assert.equal(await startSessionInWorkspace("/Users/me/Develop/project/test-2", doc2), true);
  assert.equal(started, true);
  dom2.window.close();
});

test("collapsed parents wait for a lazily rendered child row", async () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:parent"><button data-thread-icon-toggle aria-expanded="false">p</button></div>
    </div>
  </body></html>`,
    { pretendToBeVisual: true },
  );
  const doc = dom.window.document;
  const toggle = doc.querySelector("[data-thread-icon-toggle]");
  toggle.addEventListener("click", () => {
    toggle.setAttribute("aria-expanded", "true");
    setTimeout(() => {
      const linked = doc.createElement("div");
      linked.dataset.rowKey = "linked:group:child";
      doc.querySelector('[data-cx-region="sidebar"]').append(linked);
    }, 140);
  });
  assert.equal(await openThreadMenu("child", { x: 1, y: 2 }, doc, "parent"), true);
  assert.ok(doc.querySelector('[data-row-key="linked:group:child"]'));
  dom.window.close();
});

test("running to idle clears the stale completion flag", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:t1"><span data-session-status="idle"></span></div>
    </div>
  </body></html>`);
  const session = { hostThreadId: "t1", state: "idle", unread: true };
  const options = { previousStatuses: new Map([["t1", "ongoing"]]), unreadIds: new Set() };
  assert.equal(applySidebarStatusHints([session], dom.window.document, options), true);
  assert.equal(session.unread, false);
  options.previousStatuses.set("t1", "idle");
  assert.equal(applySidebarStatusHints([session], dom.window.document, options), false);
  assert.equal(session.unread, false);
  dom.window.close();
});

test("runNativeThreadAction matches a pin label with a shortcut suffix", async () => {
  const { doc } = createDocument();
  const row = sidebarRowFor("t1", doc);
  let unpinned = false;
  row.addEventListener("contextmenu", () => {
    const menu = doc.createElement("div");
    menu.setAttribute("role", "menu");
    const button = doc.createElement("button");
    button.textContent = "取消置顶 ⌘P";
    button.addEventListener("click", () => {
      unpinned = true;
      menu.remove();
    });
    menu.append(button);
    appendMenu(doc, menu);
  });
  const result = await runNativeThreadAction("t1", "unpin", { x: 1, y: 2 }, doc, 100);
  assert.equal(result.clicked, true);
  assert.equal(unpinned, true);
});

test("a sidebar terminal status wins over a stale backend running state", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:run"><span data-session-status="done"></span></div>
    </div>
  </body></html>`);
  const session = { hostThreadId: "run", state: "running", unread: false };
  assert.equal(applySidebarStatusHints([session], dom.window.document), true);
  assert.equal(session.state, "idle");
  assert.equal(session.unread, true);
  dom.window.close();
});

test("runNativeThreadAction finds a reused menu node", async () => {
  const { doc } = createDocument();
  const menu = doc.createElement("div");
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  appendMenu(doc, menu);
  const row = sidebarRowFor("t1", doc);
  let archived = false;
  row.addEventListener("contextmenu", () => {
    menu.hidden = false;
    menu.replaceChildren();
    const button = doc.createElement("button");
    button.textContent = "归档";
    button.addEventListener("click", () => {
      archived = true;
    });
    menu.append(button);
  });
  const result = await runNativeThreadAction("t1", "archive", { x: 1, y: 2 }, doc, 100);
  assert.deepEqual(result, { opened: true, clicked: true });
  assert.equal(archived, true);
});

test("runNativeThreadAction dispatches pointer events for pointer-only menu items", async () => {
  const { doc } = createDocument();
  const row = sidebarRowFor("t1", doc);
  let pointerDown = false;
  row.addEventListener("contextmenu", () => {
    const menu = doc.createElement("div");
    menu.setAttribute("role", "menu");
    const button = doc.createElement("button");
    button.textContent = "归档";
    button.addEventListener("pointerdown", () => {
      pointerDown = true;
    });
    menu.append(button);
    appendMenu(doc, menu);
  });
  const result = await runNativeThreadAction("t1", "archive", { x: 1, y: 2 }, doc, 100);
  assert.deepEqual(result, { opened: true, clicked: true });
  assert.equal(pointerDown, true);
});

test("workspace row title matching ignores trailing counts and action buttons", async () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="workspace:w-2">
        <span class="titleText">test-2</span>
        <span class="count">3</span>
        <button aria-label="在“test-2”中新建会话">+</button>
      </div>
    </div>
  </body></html>`,
  );
  const doc = dom.window.document;
  let started = false;
  doc.querySelector("button").addEventListener("click", () => {
    started = true;
  });
  assert.equal(await startSessionInWorkspace("/Users/me/Develop/project/test", doc, "test"), false);
  assert.equal(started, false);
  assert.equal(await startSessionInWorkspace("/Users/me/Develop/project/test-2", doc), true);
  assert.equal(started, true);
  dom.window.close();
});

test("a terminal sidebar status overrides running and waiting projections", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:run"><span data-session-status="done"></span></div>
      <div data-row-key="session:wait"><span data-session-status="idle"></span></div>
    </div>
  </body></html>`);
  const sessions = [
    { hostThreadId: "run", state: "running", unread: false },
    { hostThreadId: "wait", state: "waiting", unread: false },
  ];
  const options = {
    previousStatuses: new Map([
      ["run", "ongoing"],
      ["wait", "ongoing"],
    ]),
    unreadIds: new Set(),
  };
  assert.equal(applySidebarStatusHints(sessions, dom.window.document, options), true);
  assert.equal(sessions[0].state, "idle");
  assert.equal(sessions[0].unread, true);
  assert.equal(sessions[1].state, "idle");
  assert.equal(sessions[1].unread, false);
  assert.equal(options.unreadIds.size, 1);
  dom.window.close();
});

test("sidebar pending labels reveal the wait kind immediately", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:t1"><span data-session-status="warning">等待审批</span></div>
    </div>
  </body></html>`);
  const session = { hostThreadId: "t1", state: "idle", unread: true, waitKind: "" };
  const options = { previousStatuses: new Map(), unreadIds: new Set(["t1"]) };
  assert.equal(applySidebarStatusHints([session], dom.window.document, options), true);
  assert.equal(session.state, "waiting");
  assert.equal(session.unread, false);
  assert.equal(options.unreadIds.has("t1"), false);
  assert.equal(session.waitKind, "approval");
  dom.window.document.querySelector("[data-session-status]").textContent = "计划待审";
  assert.equal(applySidebarStatusHints([session], dom.window.document, options), true);
  assert.equal(session.waitKind, "plan");
  dom.window.document.querySelector("[data-session-status]").textContent = "等待回答";
  assert.equal(applySidebarStatusHints([session], dom.window.document, options), true);
  assert.equal(session.waitKind, "question");
  dom.window.close();
});

test("a collapsed parent summary supplies aggregate child completion", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:parent">
        <span data-thread-summary>
          <span>14 个子会话</span><span data-thread-tree-activity="completed"> · 1 未读</span>
        </span>
      </div>
    </div>
  </body></html>`);
  const session = { hostThreadId: "parent", state: "idle", unread: false };
  assert.equal(applySidebarStatusHints([session], dom.window.document), true);
  assert.deepEqual(session.childSummary, { running: 0, waiting: 0, completed: 1 });
  assert.equal(session.unread, true);
  dom.window.close();
});

test("matches real MenuItemButton labels and shortcut DOM", async () => {
  const cases = [
    { label: "置顶会话", keys: ["⌘", "⇧", "P"], action: "pin" },
    { label: "归档会话", keys: ["⌘", "⇧", "A"], action: "archive" },
    { label: "取消归档", keys: ["⌘", "⇧", "U"], action: "unarchive" },
    { label: "取消置顶", keys: ["⌘", "P"], action: "unpin" },
    { label: "分叉会话", keys: [], action: "fork" },
    { label: "Pin session", keys: ["Ctrl", "Shift", "P"], action: "pin" },
    { label: "Archive session", keys: ["Ctrl", "Shift", "A"], action: "archive" },
    { label: "Unarchive session", keys: ["Ctrl", "Shift", "U"], action: "unarchive" },
    { label: "Unpin session", keys: ["Ctrl", "Shift", "P"], action: "unpin" },
    { label: "Fork session", keys: [], action: "fork" },
  ];
  for (const item of cases) {
    const { doc } = createDocument();
    const row = sidebarRowFor("t1", doc);
    let clicks = 0;
    let text = "";
    row.addEventListener("contextmenu", () => {
      const menu = doc.createElement("div");
      menu.setAttribute("role", "menu");
      const button = realMenuItem(doc, item.label, item.keys);
      text = button.textContent;
      button.addEventListener("click", () => {
        clicks += 1;
      });
      menu.append(button);
      appendMenu(doc, menu);
    });
    const result = await runNativeThreadAction("t1", item.action, { x: 1, y: 2 }, doc, 100);
    assert.deepEqual(result, { opened: true, clicked: true }, item.label);
    assert.equal(clicks, 1, `${item.label} triggers once`);
    assert.ok(text.includes(item.label));
    if (item.keys.length) {
      assert.match(text, /\u2318|Ctrl/u);
    }
  }
});

test("CSS-hidden and stale unchanged menus are not clicked", async () => {
  const { doc } = createDocument();
  const style = doc.createElement("style");
  style.textContent = ".css-hidden{display:none}";
  doc.head.append(style);
  const row = sidebarRowFor("t1", doc);
  let clicked = 0;
  const hiddenMenu = doc.createElement("div");
  hiddenMenu.setAttribute("role", "menu");
  hiddenMenu.className = "css-hidden";
  const hiddenButton = doc.createElement("button");
  hiddenButton.textContent = "归档会话";
  hiddenButton.addEventListener("click", () => {
    clicked += 1;
  });
  hiddenMenu.append(hiddenButton);
  appendMenu(doc, hiddenMenu);
  const hiddenResult = await runNativeThreadAction("t1", "archive", { x: 1, y: 2 }, doc, 50);
  assert.equal(hiddenResult.clicked, false);
  assert.equal(clicked, 0);

  const { doc: staleDoc } = createDocument();
  const staleRow = sidebarRowFor("t1", staleDoc);
  const staleMenu = staleDoc.createElement("div");
  staleMenu.setAttribute("role", "menu");
  const staleButton = staleDoc.createElement("button");
  staleButton.textContent = "归档会话";
  staleButton.addEventListener("click", () => {
    clicked += 1;
  });
  staleMenu.append(staleButton);
  appendMenu(staleDoc, staleMenu);
  staleRow.addEventListener("contextmenu", () => {});
  const staleResult = await runNativeThreadAction("t1", "archive", { x: 1, y: 2 }, staleDoc, 50);
  assert.equal(staleResult.clicked, false);
  assert.equal(clicked, 0);
  row.ownerDocument.defaultView.close();
  staleDoc.defaultView.close();
});

test("locally read ids suppress done until explicit idle, running, or a new completion", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:t1"><span data-session-status="done"></span></div>
    </div>
  </body></html>`);
  const doc = dom.window.document;
  const session = { hostThreadId: "t1", state: "idle", unread: true };
  const options = {
    previousStatuses: new Map(),
    unreadIds: new Set(["t1"]),
    readIds: new Set(["t1"]),
  };
  assert.equal(applySidebarStatusHints([session], doc, options), true);
  assert.equal(session.unread, false);
  assert.equal(options.readIds.has("t1"), true);

  const row = doc.querySelector('[data-row-key="session:t1"]');
  row.querySelector("[data-session-status]").setAttribute("data-session-status", "ongoing");
  assert.equal(applySidebarStatusHints([session], doc, options), true);
  assert.equal(session.state, "running");
  assert.equal(options.readIds.has("t1"), false);
  row.querySelector("[data-session-status]").setAttribute("data-session-status", "idle");
  assert.equal(applySidebarStatusHints([session], doc, options), true);
  row.querySelector("[data-session-status]").setAttribute("data-session-status", "done");
  assert.equal(applySidebarStatusHints([session], doc, options), true);
  assert.equal(session.unread, true);
  dom.window.close();
});

test("a new collapsed completion clears local read suppression", () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div data-cx-region="sidebar">
      <div data-row-key="session:t1" data-session-status="done">
        <span data-thread-summary>
          <span data-thread-tree-activity="completed">1 未读</span>
        </span>
      </div>
    </div>
  </body></html>`);
  const doc = dom.window.document;
  const session = { hostThreadId: "t1", state: "idle", unread: false };
  const options = {
    previousStatuses: new Map(),
    unreadIds: new Set(),
    readIds: new Set(["t1"]),
  };
  assert.equal(applySidebarStatusHints([session], doc, options), true);
  assert.equal(session.unread, false);
  assert.equal(options.readIds.has("t1"), true);
  const summary = doc.querySelector('[data-thread-tree-activity="completed"]');
  summary.textContent = "2 未读";
  assert.equal(applySidebarStatusHints([session], doc, options), true);
  assert.equal(options.readIds.has("t1"), false);
  assert.equal(session.unread, true);
  dom.window.close();
});

function collapsedSidebarDocument() {
  const { dom, doc } = createDocument();
  const sidebar = doc.querySelector('[data-cx-region="sidebar"]');
  const state = { shown: false, showClicks: 0, hideClicks: 0 };
  const apply = () => {
    sidebar.getBoundingClientRect = () =>
      state.shown
        ? { x: 0, y: 0, left: 0, top: 0, right: 308, bottom: 800, width: 308, height: 800, toJSON() {} }
        : { x: -320, y: 0, left: -320, top: 0, right: -12, bottom: 800, width: 308, height: 800, toJSON() {} };
  };
  apply();
  const control = (label, rect) => {
    const button = doc.createElement("button");
    button.setAttribute("aria-label", label);
    button.getBoundingClientRect = () => ({ ...rect, toJSON() {} });
    doc.body.append(button);
    return button;
  };
  const show = control("打开侧边栏", {
    x: 12, y: 4, left: 12, top: 4, right: 48, bottom: 40, width: 36, height: 36,
  });
  show.addEventListener("click", () => {
    state.showClicks += 1;
    state.shown = true;
    apply();
  });
  const hide = control("收起侧边栏", {
    x: 268, y: 14, left: 268, top: 14, right: 296, bottom: 42, width: 28, height: 28,
  });
  hide.addEventListener("click", () => {
    state.hideClicks += 1;
    state.shown = false;
    apply();
  });
  return { dom, doc, state };
}

test("openThreadMenu expands a collapsed sidebar so its menu can be seen", async () => {
  const { dom, doc, state } = collapsedSidebarDocument();
  const row = sidebarRowFor("t1", doc);
  let seen = null;
  row.addEventListener("contextmenu", (event) => {
    seen = { x: event.clientX, y: event.clientY };
  });
  assert.equal(await openThreadMenu("t1", { x: 10, y: 20 }, doc), true);
  assert.equal(state.showClicks, 1);
  assert.equal(state.shown, true);
  assert.deepEqual(seen, { x: 10, y: 20 });
  dom.window.close();
});

test("openThreadMenu hides the drawer it opened once the menu closes", async () => {
  const { dom, doc, state } = collapsedSidebarDocument();
  const row = sidebarRowFor("t1", doc);
  let menu = null;
  row.addEventListener("contextmenu", () => {
    menu = doc.createElement("div");
    menu.setAttribute("role", "menu");
    appendMenu(doc, menu);
  });
  assert.equal(await openThreadMenu("t1", { x: 10, y: 20 }, doc), true);
  assert.ok(menu);
  await new Promise((resolve) => setTimeout(resolve, 250));
  menu.remove();
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal(state.hideClicks, 1);
  assert.equal(state.shown, false);
  dom.window.close();
});

test("runNativeThreadAction expands the collapsed sidebar and puts it back", async () => {
  const { dom, doc, state } = collapsedSidebarDocument();
  const row = sidebarRowFor("t1", doc);
  let archived = false;
  row.addEventListener("contextmenu", () => {
    const menu = doc.createElement("div");
    menu.setAttribute("role", "menu");
    const button = doc.createElement("button");
    button.textContent = "归档";
    button.addEventListener("click", () => {
      archived = true;
      menu.remove();
    });
    menu.append(button);
    appendMenu(doc, menu);
  });
  const result = await runNativeThreadAction("t1", "archive", { x: 1, y: 2 }, doc);
  assert.deepEqual(result, { opened: true, clicked: true });
  assert.equal(archived, true);
  assert.equal(state.showClicks, 1);
  assert.equal(state.hideClicks, 1);
  assert.equal(state.shown, false);
  dom.window.close();
});

test("an already visible sidebar is left alone", async () => {
  const { dom, doc } = createDocument();
  const sidebar = doc.querySelector('[data-cx-region="sidebar"]');
  sidebar.getBoundingClientRect = () => ({
    x: 0, y: 0, left: 0, top: 0, right: 280, bottom: 800, width: 280, height: 800, toJSON() {},
  });
  const show = doc.createElement("button");
  show.setAttribute("aria-label", "打开侧边栏");
  show.getBoundingClientRect = () => ({
    x: 12, y: 4, left: 12, top: 4, right: 48, bottom: 40, width: 36, height: 36, toJSON() {},
  });
  let clicks = 0;
  show.addEventListener("click", () => {
    clicks += 1;
  });
  doc.body.append(show);
  assert.equal(await openThreadMenu("t1", { x: 1, y: 2 }, doc), true);
  assert.equal(clicks, 0);
  dom.window.close();
});
