import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { activate } from "./backend.mjs";
import { adapters, discoverAll, probe } from "./shared/discover/index.mjs";
import { hostAdapter } from "./shared/discover/host.mjs";
import { readBoardSnapshot } from "./shared/snapshot.mjs";
import { compressSnapshot, encodeSnapshot } from "./snapshot-transport.mjs";

process.env.CODEXHOST_EXTENSION_TEST = "1";

async function createThreads(database, rows, schema) {
  const db = new DatabaseSync(database);
  try {
    db.exec(
      schema ||
        "CREATE TABLE threads (id, rollout_path, created_at, updated_at, source, cwd, title, archived, archived_at, git_sha, git_branch, first_user_message, has_user_event);",
    );
    for (const row of rows) {
      db.exec(row);
    }
  } finally {
    db.close();
  }
}

async function withTempHome(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-review-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  const previousDataDir = process.env.CODEXHOST_DATA_DIR;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    process.env.CODEXHOST_DATA_DIR = "";
    await fn({ dir, home });
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    if (previousDataDir === undefined) {
      delete process.env.CODEXHOST_DATA_DIR;
    } else {
      process.env.CODEXHOST_DATA_DIR = previousDataDir;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

function snapshotTestBackend(handlers) {
  return {
    async invoke(method, params) {
      const value = await handlers.get(method)(params);
      const bytes = Buffer.byteLength(JSON.stringify({ id: 123, ok: true, value }));
      assert.ok(bytes <= 2 * 1024 * 1024, `${method} reply is ${bytes} bytes`);
      return value;
    },
  };
}

async function readSnapshot(handlers) {
  const backend = snapshotTestBackend(handlers);
  return readBoardSnapshot(backend, await backend.invoke("board.snapshot"));
}

function assertNoOrphans(sessions) {
  const ids = new Set();
  for (const session of sessions) {
    for (const id of [session.hostThreadId, session.threadId, session.nativeId]) {
      if (typeof id === "string" && id) {
        ids.add(id);
      }
    }
  }
  for (const session of sessions) {
    if (session.parentThreadId) {
      assert.ok(
        ids.has(session.parentThreadId),
        `orphan ${session.id} points at missing parent ${session.parentThreadId}`,
      );
    }
  }
}

test("host discovery keeps parent and child sharing one native session", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "project-board-host-"));
  try {
    const threads = path.join(root, "mapping-store", "threads");
    await mkdir(threads, { recursive: true });
    const makeRecord = (hostThreadId, title) => ({
      formatVersion: 1,
      hostThreadId,
      harnessId: "zcode",
      cwd: "/demo/ibmp",
      title,
      archived: false,
      nativeSessionRef: {
        harnessId: "zcode",
        nativeSessionId: "native-shared",
        locator: {},
        formatVersion: 1,
      },
    });
    await writeFile(
      path.join(threads, "parent.json"),
      JSON.stringify(makeRecord("host-parent", "Parent")),
    );
    await writeFile(
      path.join(threads, "child.json"),
      JSON.stringify(makeRecord("host-child", "Child")),
    );
    const sources = [];
    const records = await hostAdapter.discover({
      settings: { hostDataDir: root },
      sources,
    });
    assert.equal(records.length, 2);
    assert.equal(new Set(records.map((record) => record.id)).size, 2);
    assert.deepEqual(
      records.map((record) => record.title).sort(),
      ["Child", "Parent"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("discovers codex threads and ignores unrelated activity", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(home, { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    const codex = path.join(home, ".codex");
    await mkdir(codex, { recursive: true });
    await createThreads(path.join(codex, "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','真实标题',0,NULL,NULL,'main','first',1)",
      "INSERT INTO threads VALUES ('two','p',10,20,'cli','/demo/beta','',1,30,NULL,NULL,'fallback',1)",
    ]);
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
      activity: {
        read: async () => ({
          sessions: [{ threadId: "unrelated", state: "running", title: "private", updatedAt: 1 }],
        }),
      },
    });
    assert.equal(await handlers.get("board.cachedSnapshot")(), null);
    const first = await handlers.get("board.snapshot")();
    assert.equal(first.meta.index, "adapters");
    const codexSource = first.meta.adapters.find((item) => item.adapter === "codex");
    assert.equal(codexSource.total, 2);
    assert.equal(codexSource.withCwd, 2);
    assert.equal(codexSource.noCwd, 0);
    const codexRows = first.sessions.filter((row) => row.harnessId === "codex");
    assert.equal(codexRows.length, 2);
    assert.equal(codexRows[0].title, "真实标题");
    assert.equal(codexRows[0].gitBranch, "main");
    assert.equal(codexRows[1].archived, true);
    const fallback = first.sessions.find((row) => row.id === "activity:unrelated");
    assert.equal(fallback.cwd, "");
    assert.equal(fallback.title, "private");
    const cached = await handlers.get("board.cachedSnapshot")();
    assert.equal(cached.sessions.length, first.sessions.length);
    assert.equal(cached.generatedAt, first.generatedAt);
    const second = await handlers.get("board.snapshot")();
    assert.equal(second.sessions.length, first.sessions.length);
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("reads the Host configured projectless workspace root", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(home, { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await writeFile(
      path.join(dir, "projectless-workspace-settings-v1.json"),
      JSON.stringify({ root: "/Users/me/Chats" }),
    );
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await handlers.get("board.snapshot")();
    assert.equal(snapshot.meta.projectlessRoot, "/Users/me/Chats");
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("merges activity, tracks unread revisions, and persists seen state", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-db-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(home, { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    const codex = path.join(home, ".codex");
    await mkdir(codex, { recursive: true });
    await createThreads(path.join(codex, "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','真实标题',1,30,'s','main','first',1)",
    ]);
    const handlers = new Map();
    const notifications = [{ threadId: "one", kind: "completed", revision: 5 }];
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
      activity: {
        read: async () => ({
          sessions: [
            {
              threadId: "one",
              title: "真实标题",
              state: "completed",
              updatedAt: 21,
              harness: { id: "codex" },
              project: "/demo/alpha",
            },
          ],
          notifications,
        }),
      },
    });
    const first = await handlers.get("board.snapshot")();
    const one = first.sessions.find((item) => item.id === "codex:one");
    assert.equal(one.threadId, "one");
    assert.equal(one.updatedAtMs, 21000);
    assert.equal(one.unread, true);
    assert.equal(one.gitBranch, "main");
    await handlers.get("board.markSeen")({ threadIds: ["one"] });
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, "data", "seen.json"), "utf8")), {
      one: 5,
    });
    const second = await handlers.get("board.snapshot")();
    assert.equal(second.sessions.find((item) => item.id === "codex:one").unread, false);
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("probe reports every adapter without throwing on missing directories", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-probe-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    process.env.HOME = path.join(dir, "home");
    await mkdir(path.join(dir, "home"), { recursive: true });
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const report = await handlers.get("board.probe")();
    assert.ok(report.length >= 9);
    assert.ok(report.every((entry) => typeof entry.id === "string"));
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("open requests round-trip through the backend mailbox", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-open-"));
  try {
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
    });
    assert.deepEqual(
      await handlers.get("board.requestOpen")({ threadId: "thread-1", clientId: "window-a" }),
      { ok: true },
    );
    assert.deepEqual(await handlers.get("board.takeOpen")({ clientId: "window-b" }), {
      threadId: "",
    });
    assert.deepEqual(await handlers.get("board.takeOpen")({ clientId: "window-a" }), {
      threadId: "thread-1",
    });
    assert.deepEqual(await handlers.get("board.takeOpen")({ clientId: "window-a" }), {
      threadId: "",
    });
    await assert.rejects(() => handlers.get("board.requestOpen")({ threadId: "" }));
    await assert.rejects(() => handlers.get("board.requestOpen")({ threadId: "x", clientId: "" }));
    await handlers.get("board.requestOpen")({
      threadId: "a",
      clientId: "client-1",
      requestId: "req-1",
    });
    await handlers.get("board.requestOpen")({
      threadId: "b",
      clientId: "client-2",
      requestId: "req-2",
    });
    await handlers.get("board.requestOpen")({
      threadId: "duplicate",
      clientId: "client-1",
      requestId: "req-1",
    });
    assert.deepEqual(await handlers.get("board.takeOpen")({ clientId: "client-1" }), {
      threadId: "a",
    });
    assert.deepEqual(await handlers.get("board.takeOpen")({ clientId: "client-2" }), {
      threadId: "b",
    });
    assert.deepEqual(await handlers.get("board.takeOpen")({ clientId: "client-1" }), {
      threadId: "",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("workspace registry supplies titles, host pins and host archives", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-workspaces-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    await mkdir(path.join(dir, "web"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','Alpha',0,NULL,NULL,'main','first',1)",
      "INSERT INTO threads VALUES ('two','p',10,20,'cli','/demo/beta','Beta',0,NULL,NULL,'main','first',1)",
    ]);
    await writeFile(
      path.join(dir, "web", "workspaces.json"),
      JSON.stringify({
        items: [
          {
            workspaceId: "w1",
            path: "/demo/alpha",
            title: "Alpha Project",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        pinnedSessionIds: ["one"],
        archivedSessionIds: ["two"],
      }),
    );
    await mkdir(path.join(dir, "mapping-store", "thread-metadata"), { recursive: true });
    await writeFile(
      path.join(dir, "mapping-store", "thread-metadata", "one.json"),
      JSON.stringify({
        hostThreadId: "host-one",
        usageMeasurements: {
          nativeSessionRef: { harnessId: "codex", nativeSessionId: "one" },
        },
      }),
    );
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await handlers.get("board.snapshot")();
    assert.equal(snapshot.meta.workspaceRegistryAvailable, true);
    assert.equal(snapshot.meta.workspaces[0].title, "Alpha Project");
    const one = snapshot.sessions.find((item) => item.id === "codex:one");
    assert.equal(one.hostThreadId, "host-one");
    assert.equal(one.hostPinned, true);
    const two = snapshot.sessions.find((item) => item.id === "codex:two");
    assert.equal(two.archived, true);
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("approval notifications mark waiting with a wait kind", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-waitkind-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','Alpha',0,NULL,NULL,'main','first',1)",
    ]);
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
      activity: {
        read: async () => ({
          sessions: [
            {
              threadId: "one",
              title: "Alpha",
              state: "idle",
              updatedAt: 21,
              harness: { id: "codex" },
              project: "/demo/alpha",
            },
          ],
          notifications: [{ threadId: "one", kind: "approval", revision: 2 }],
        }),
      },
    });
    const snapshot = await handlers.get("board.snapshot")();
    const one = snapshot.sessions.find((item) => item.id === "codex:one");
    assert.equal(one.state, "waiting");
    assert.equal(one.waitKind, "approval");
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("session_index keeps the latest renamed title over the sqlite title", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-index-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','旧标题',0,NULL,NULL,'main','first',1)",
    ]);
    await writeFile(
      path.join(home, ".codex", "session_index.jsonl"),
      JSON.stringify({ id: "one", thread_name: "最新会话名", updated_at: "2026-12-12T00:00:00Z" }) +
        "\n",
    );
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await handlers.get("board.snapshot")();
    const one = snapshot.sessions.find((item) => item.id === "codex:one");
    assert.equal(one.title, "最新会话名");
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("host thread store adds external harness sessions with current titles", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-host-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','Alpha',0,NULL,NULL,'main','first',1)",
    ]);
    await mkdir(path.join(dir, "mapping-store", "threads"), { recursive: true });
    await mkdir(path.join(dir, "mapping-store", "delegations"), { recursive: true });
    await writeFile(
      path.join(dir, "mapping-store", "delegations", "delegation-1.json"),
      JSON.stringify({
        parentHostThreadId: "host-parent",
        childHostThreadId: "host-1",
      }),
    );
    await writeFile(
      path.join(dir, "mapping-store", "threads", "host-1.json"),
      JSON.stringify({
        hostThreadId: "host-1",
        harnessId: "deepseek-harness",
        cwd: "/Users/admin/Desktop/test",
        title: "外部 Harness 会话",
        archived: false,
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
        nativeSessionRef: {
          harnessId: "deepseek-harness",
          nativeSessionId: "session-1",
        },
        roleSnapshot: {
          slug: "frontend-designer",
          name: "前端设计师",
          avatar: "builtin:frontend-otter",
          accentColor: "rose",
        },
      }),
    );
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "codex,host" }),
      handle: (name, fn) => handlers.set(name, fn),
      harnesses: {
        describe: async (id) => ({
          id,
          name: "DeepSeek Harness",
          icon: "data:image/svg+xml;base64,PHN2Zy8+",
        }),
      },
    });
    const snapshot = await handlers.get("board.snapshot")();
    const external = snapshot.sessions.find((item) => item.id === "deepseek-harness:session-1");
    assert.equal(external.title, "外部 Harness 会话");
    assert.equal(external.roleSnapshot.name, "前端设计师");
    assert.equal(external.hostThreadId, "host-1");
    assert.equal(external.parentThreadId, "host-parent");
    assert.equal(external.cwd, "/Users/admin/Desktop/test");
    assert.equal(snapshot.meta.adapters.find((item) => item.adapter === "host").count, 1);
    assert.equal(
      snapshot.meta.harnessIcons["deepseek-harness"].icon.startsWith("data:image/"),
      true,
    );
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("codex recency ignores trailing thread_settings metadata", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-recency-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex", "sessions", "2026", "12", "09"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    const rollout = path.join(home, ".codex", "sessions", "2026", "12", "09", "rollout-one.jsonl");
    await writeFile(
      rollout,
      [
        JSON.stringify({
          timestamp: "2026-12-10T05:53:22.000Z",
          type: "event_msg",
          payload: { type: "task_started" },
        }),
        JSON.stringify({
          timestamp: "2026-12-10T05:53:30.000Z",
          type: "event_msg",
          payload: { type: "task_complete" },
        }),
        JSON.stringify({
          timestamp: "2026-12-13T07:15:59.000Z",
          type: "event_msg",
          payload: { type: "thread_settings_applied" },
        }),
      ].join("\n") + "\n",
    );
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      `INSERT INTO threads VALUES ('one','${rollout}',10,1797146159,'cli','/demo/alpha','Alpha',0,NULL,NULL,'main','first',1)`,
    ]);
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await handlers.get("board.snapshot")();
    const one = snapshot.sessions.find((item) => item.id === "codex:one");
    assert.equal(one.updatedAtMs, Date.parse("2026-12-10T05:53:30.000Z"));
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("codex native subagents expose their parent and nickname", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-subagent-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('parent','p',10,20,'vscode','/demo/alpha','Parent',0,NULL,NULL,'main','first',1)",
      `INSERT INTO threads VALUES ('child','p',10,20,'{"subagent":{"thread_spawn":{"parent_thread_id":"parent","agent_nickname":"Beauvoir"}}}','/demo/alpha','',0,NULL,NULL,'main','',1)`,
    ]);
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await handlers.get("board.snapshot")();
    const child = snapshot.sessions.find((item) => item.id === "codex:child");
    assert.equal(child.title, "Beauvoir");
    assert.equal(child.agentNickname, "Beauvoir");
    assert.equal(child.parentThreadId, "parent");
    assert.equal(child.subagent, true);
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("activity matches an existing thread by id instead of creating a duplicate", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-activity-id-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('same','p',10,20,'cli','/demo/alpha','Real title',0,NULL,NULL,'main','first',1)",
    ]);
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
      activity: {
        read: async () => ({
          sessions: [
            { threadId: "same", state: "running", title: "Different title", updatedAt: 100 },
          ],
        }),
      },
    });
    const snapshot = await handlers.get("board.snapshot")();
    assert.equal(snapshot.sessions.filter((item) => item.nativeId === "same").length, 1);
    assert.equal(
      snapshot.sessions.some((item) => item.id === "activity:same"),
      false,
    );
    assert.equal(snapshot.sessions.find((item) => item.id === "codex:same").state, "running");
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("mapped host identities match activity, markSeen and status lookup without duplicates", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-mapped-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    await mkdir(path.join(dir, "mapping-store", "thread-metadata"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','Alpha',0,NULL,NULL,'main','first',1)",
    ]);
    await writeFile(
      path.join(dir, "mapping-store", "thread-metadata", "one.json"),
      JSON.stringify({
        hostThreadId: "host-one",
        usageMeasurements: {
          nativeSessionRef: { harnessId: "codex", nativeSessionId: "one" },
        },
      }),
    );
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
      activity: {
        read: async () => ({
          sessions: [
            {
              threadId: "host-one",
              title: "Alpha",
              state: "idle",
              updatedAt: 21,
              harness: { id: "codex" },
              project: "/demo/alpha",
            },
          ],
          notifications: [{ threadId: "one", kind: "completed", revision: 7 }],
        }),
      },
    });
    const first = await handlers.get("board.snapshot")();
    assert.equal(first.sessions.filter((item) => item.nativeId === "one").length, 1);
    assert.equal(
      first.sessions.some((item) => item.id === "activity:host-one"),
      false,
    );
    const one = first.sessions.find((item) => item.id === "codex:one");
    assert.equal(one.hostThreadId, "host-one");
    assert.equal(one.unread, true);
    await handlers.get("board.markSeen")({ threadIds: ["host-one"] });
    assert.deepEqual(
      JSON.parse(
        await readFile(path.join(dir, "host-extension-data", "project-board", "seen.json"), "utf8"),
      ),
      {
        "host-one": 7,
      },
    );
    const second = await handlers.get("board.snapshot")();
    assert.equal(second.sessions.find((item) => item.id === "codex:one").unread, false);
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI status applies to the mapped host thread id", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-cli-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  const previousCli = process.env.CODEXHOST_CLI_PATH;
  const previousTest = process.env.CODEXHOST_EXTENSION_TEST;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    await mkdir(path.join(dir, "mapping-store", "thread-metadata"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','Alpha',0,NULL,NULL,'main','first',1)",
    ]);
    await writeFile(
      path.join(dir, "mapping-store", "thread-metadata", "one.json"),
      JSON.stringify({
        hostThreadId: "host-one",
        usageMeasurements: {
          nativeSessionRef: { harnessId: "codex", nativeSessionId: "one" },
        },
      }),
    );
    const cli = path.join(dir, "fake-codexhost");
    await writeFile(
      cli,
      '#!/bin/sh\nprintf \'%s\' \'{"threads":[{"threadId":"host-one","status":"running"}]}\'\n',
    );
    await chmod(cli, 0o755);
    process.env.CODEXHOST_CLI_PATH = cli;
    process.env.CODEXHOST_EXTENSION_TEST = "0";
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await handlers.get("board.snapshot")();
    assert.equal(snapshot.sessions.find((item) => item.id === "codex:one").state, "running");
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    if (previousCli === undefined) {
      delete process.env.CODEXHOST_CLI_PATH;
    } else {
      process.env.CODEXHOST_CLI_PATH = previousCli;
    }
    if (previousTest === undefined) {
      delete process.env.CODEXHOST_EXTENSION_TEST;
    } else {
      process.env.CODEXHOST_EXTENSION_TEST = previousTest;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("snapshot truncates long fields and keeps icons within the IPC budget", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-size-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    await mkdir(path.join(dir, "mapping-store", "threads"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    const longTitle = `${"长标题".repeat(120)}`;
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      `INSERT INTO threads VALUES ('long','p',10,20,'cli','/demo/alpha','${longTitle}',0,NULL,NULL,'main','first',1)`,
    ]);
    for (let index = 0; index < 20; index += 1) {
      const harnessId = `harness-${index}`;
      await writeFile(
        path.join(dir, "mapping-store", "threads", `host-${index}.json`),
        JSON.stringify({
          hostThreadId: `host-${index}`,
          harnessId,
          cwd: `/demo/h${index}`,
          title: "x".repeat(400),
          updatedAt: "2026-12-12T00:00:00.000Z",
          nativeSessionRef: { harnessId, nativeSessionId: `native-${index}` },
        }),
      );
    }
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "codex,host" }),
      handle: (name, fn) => handlers.set(name, fn),
      harnesses: {
        describe: async (id) => ({
          id,
          name: `Harness ${id}`,
          icon: `data:image/svg+xml;base64,${"A".repeat(60 * 1024)}`,
        }),
      },
    });
    const snapshot = await handlers.get("board.snapshot")();
    const bytes = Buffer.byteLength(JSON.stringify(snapshot));
    assert.ok(bytes < 2 * 1024 * 1024, `snapshot ${bytes} bytes`);
    assert.ok(snapshot.sessions.every((item) => item.title.length <= 120));
    assert.equal(
      snapshot.sessions.some((item) => "rolloutPath" in item),
      false,
    );
    const icons = Object.values(snapshot.meta.harnessIcons);
    assert.equal(icons.length, 21);
    assert.ok(icons.every((item) => typeof item.name === "string" && item.name.length > 0));
    assert.ok(icons.some((item) => !item.icon));
    assert.ok(icons.some((item) => typeof item.icon === "string"));
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("codex fallback reads large rollouts and tolerates old sqlite schemas", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-codex-compat-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    const rolloutDir = path.join(home, ".codex", "sessions", "2026", "12", "09");
    await mkdir(rolloutDir, { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    const rollout = path.join(rolloutDir, "rollout-big.jsonl");
    const first = JSON.stringify({
      type: "session_meta",
      payload: { id: "big", cwd: "/demo/big" },
    });
    const filler = Array.from({ length: 1200 }, () =>
      JSON.stringify({ type: "event_msg", payload: { text: "x".repeat(64) } }),
    ).join("\n");
    await writeFile(rollout, `${first}\n${filler}\n`);
    const wideFile = path.join(rolloutDir, "rollout-wide.jsonl");
    const wideFirst = JSON.stringify({
      type: "session_meta",
      payload: { id: "wide", cwd: "/demo/wide", padding: "p".repeat(90 * 1024) },
    });
    await writeFile(wideFile, `${wideFirst}\n${first}\n`);
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const fallback = await handlers.get("board.snapshot")();
    const big = fallback.sessions.find((item) => item.id === "codex:big");
    assert.ok(big);
    assert.equal(big.cwd, "/demo/big");
    const wide = fallback.sessions.find((item) => item.id === "codex:wide");
    assert.ok(wide);
    assert.equal(wide.cwd, "/demo/wide");

    const oldDir = path.join(dir, "old-home");
    await mkdir(path.join(oldDir, ".codex"), { recursive: true });
    process.env.HOME = oldDir;
    await createThreads(
      path.join(oldDir, ".codex", "state_5.sqlite"),
      ["INSERT INTO threads VALUES ('old', '/demo/old', 'Old title', 20, 10)"],
      "CREATE TABLE threads (id, cwd, title, updated_at, created_at);",
    );
    const oldHandlers = new Map();
    await activate({
      dataDir: path.join(dir, "old-data"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => oldHandlers.set(name, fn),
    });
    const oldSnapshot = await oldHandlers.get("board.snapshot")();
    const old = oldSnapshot.sessions.find((item) => item.id === "codex:old");
    assert.ok(old);
    assert.equal(old.title, "Old title");
    assert.equal(old.archived, false);
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("corrupt seen.json degrades gracefully and concurrent markSeen writes stay serialized", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-seen-"));
  try {
    const dataDir = path.join(dir, "data");
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, "seen.json"), "{broken");
    const handlers = new Map();
    await activate({
      dataDir,
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
      activity: {
        read: async () => ({
          notifications: [
            { threadId: "a", kind: "completed", revision: 3 },
            { threadId: "b", kind: "completed", revision: 4 },
          ],
        }),
      },
    });
    await Promise.all([
      handlers.get("board.markSeen")({ threadIds: ["a"] }),
      handlers.get("board.markSeen")({ threadIds: ["b"] }),
    ]);
    const saved = JSON.parse(await readFile(path.join(dataDir, "seen.json"), "utf8"));
    assert.equal(saved.a, 3);
    assert.equal(saved.b, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sources semantics: explicit lists win, empty falls back to defaults", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-sources-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    await mkdir(path.join(dir, "mapping-store", "threads"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','Alpha',0,NULL,NULL,'main','first',1)",
    ]);
    await writeFile(
      path.join(dir, "mapping-store", "threads", "host-1.json"),
      JSON.stringify({
        hostThreadId: "host-1",
        harnessId: "deepseek-harness",
        cwd: "/demo/ext",
        title: "External",
        updatedAt: "2026-12-12T00:00:00.000Z",
        nativeSessionRef: { harnessId: "deepseek-harness", nativeSessionId: "s1" },
      }),
    );
    const settings = { sources: "codex" };
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => settings,
      handle: (name, fn) => handlers.set(name, fn),
    });
    const explicit = await handlers.get("board.snapshot")();
    assert.equal(
      explicit.meta.adapters.some((item) => item.adapter === "host"),
      true,
    );
    assert.equal(
      explicit.sessions.some((item) => item.hostThreadId === "host-1"),
      true,
    );
    settings.sources = " , ";
    const commas = await handlers.get("board.snapshot")();
    assert.equal(
      commas.meta.adapters.some((item) => item.adapter === "host"),
      true,
    );
    assert.equal(
      commas.sessions.some((item) => item.hostThreadId === "host-1"),
      true,
    );
    settings.sources = "";
    settings.includeHostThreads = false;
    const disabled = await handlers.get("board.snapshot")();
    assert.equal(
      disabled.meta.adapters.some((item) => item.adapter === "host"),
      false,
    );
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("discoverAll enforces an absolute deadline and ignores late adapter results", async () => {
  const makeSlow = (id, delay = 200) => ({
    id,
    name: id,
    describe: () => [],
    async discover({ sources }) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      sources.push({ adapter: id, count: 1 });
      return [{ id: `${id}:1`, harnessId: id, nativeId: "1", title: id, cwd: "/demo/slow" }];
    },
  });
  const added = ["__slow1", "__slow2", "__slow3", "__slow4", "__slow5"].map((id) => makeSlow(id));
  adapters.push(...added);
  try {
    const started = Date.now();
    const result = await discoverAll({
      home: tmpdir(),
      env: {},
      settings: {
        sources: added.map((item) => item.id).join(","),
        includeHostThreads: false,
      },
      deadline: started + 80,
    });
    assert.ok(Date.now() - started < 500);
    assert.equal(result.sessions.length, 0);
    assert.equal(result.unfinished.length, added.length);
    assert.ok(result.remainingMs >= 0);
    assert.equal(
      result.sources.filter((item) => /Timed out|Skipped/u.test(item.error || "")).length,
      added.length,
    );
    await new Promise((resolve) => setTimeout(resolve, 240));
    assert.equal(result.sessions.length, 0);
    assert.equal(result.unfinished.length, added.length);
    assert.equal(result.sources.length, added.length);
  } finally {
    adapters.splice(adapters.length - added.length, added.length);
  }
});

test("probe enforces its deadline and limits concurrency", async () => {
  const saved = adapters.splice(0, adapters.length);
  const fake = (id, delay = 120) => ({
    id,
    name: id,
    describe: () => [`/demo/${id}`],
    async discover() {
      await new Promise((resolve) => setTimeout(resolve, delay));
      return [{ id: `${id}:1`, harnessId: id, nativeId: "1", title: id, cwd: "/demo" }];
    },
  });
  adapters.push(fake("__p1"), fake("__p2"), fake("__p3"), fake("__p4"));
  try {
    const started = Date.now();
    const report = await probe({ home: tmpdir(), env: {}, settings: {}, deadline: started + 60 });
    assert.ok(Date.now() - started < 500);
    const entries = report.filter((item) => item.id.startsWith("__p"));
    assert.equal(entries.length, 4);
    assert.ok(entries.every((item) => item.budgetExhausted || item.error));
    assert.ok(report.some((item) => item.supported === false));
  } finally {
    adapters.length = 0;
    adapters.push(...saved);
  }
});

test("snapshot and markSeen bound hanging settings and activity reads", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-budget-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  const previousDataDir = process.env.CODEXHOST_DATA_DIR;
  try {
    const home = path.join(dir, "home");
    await mkdir(home, { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    process.env.CODEXHOST_DATA_DIR = "";
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: () => new Promise(() => {}),
      handle: (name, fn) => handlers.set(name, fn),
      activity: { read: () => new Promise(() => {}) },
    });
    const snapshotStarted = Date.now();
    const snapshot = await handlers.get("board.snapshot")();
    assert.ok(Date.now() - snapshotStarted < 3500);
    assert.ok(Array.isArray(snapshot.sessions));
    const seenStarted = Date.now();
    const result = await handlers.get("board.markSeen")({ threadIds: ["late"] });
    assert.deepEqual(result, { ok: true });
    assert.ok(Date.now() - seenStarted < 2500);
    const activityStarted = Date.now();
    assert.equal(await handlers.get("activity")(), null);
    assert.ok(Date.now() - activityStarted < 2500);
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    if (previousDataDir === undefined) {
      delete process.env.CODEXHOST_DATA_DIR;
    } else {
      process.env.CODEXHOST_DATA_DIR = previousDataDir;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("node:sqlite failure falls back to the sqlite3 CLI", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-sqlite-fallback-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  const previousSqlite = process.env.SQLITE3_PATH;
  try {
    const home = path.join(dir, "home");
    const codex = path.join(home, ".codex");
    await mkdir(codex, { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    await writeFile(path.join(codex, "state_5.sqlite"), "this is not a sqlite database");
    const cli = path.join(dir, "fake-sqlite3");
    await writeFile(
      cli,
      `#!/bin/sh
if printf '%s' "$4" | grep -q pragma_table_info; then
  printf '%s' '[{"name":"id"},{"name":"cwd"},{"name":"title"},{"name":"updated_at"},{"name":"created_at"}]'
elif printf '%s' "$4" | grep -q "FROM threads"; then
  printf '%s' '[{"id":"cli-one","cwd":"/demo/cli","title":"From CLI","updated_at":20,"created_at":10}]'
else
  printf '%s' '[]'
fi
`,
    );
    await chmod(cli, 0o755);
    process.env.SQLITE3_PATH = cli;
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await handlers.get("board.snapshot")();
    const row = snapshot.sessions.find((item) => item.id === "codex:cli-one");
    assert.ok(row);
    assert.equal(row.title, "From CLI");
    assert.equal(row.cwd, "/demo/cli");
    assert.equal(snapshot.meta.adapters.find((item) => item.adapter === "codex").backend, "sqlite");
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    if (previousSqlite === undefined) {
      delete process.env.SQLITE3_PATH;
    } else {
      process.env.SQLITE3_PATH = previousSqlite;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("snapshot chunks keep all sessions, including running and pinned rows", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-priority-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  const previousDataDir = process.env.CODEXHOST_DATA_DIR;
  try {
    const home = path.join(dir, "home");
    const codex = path.join(home, ".codex");
    await mkdir(codex, { recursive: true });
    await mkdir(path.join(dir, "web"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    process.env.CODEXHOST_DATA_DIR = "";
    const longCwd = `/Users/demo/${"a".repeat(1600)}`;
    const database = path.join(codex, "state_5.sqlite");
    const db = new DatabaseSync(database);
    try {
      db.exec(
        "CREATE TABLE threads (id, rollout_path, created_at, updated_at, source, cwd, title, archived, archived_at, git_sha, git_branch, first_user_message, has_user_event);",
      );
      db.exec("BEGIN");
      const insert = db.prepare("INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
      for (let index = 0; index < 2240; index += 1) {
        insert.run(
          `s${index}`,
          "p",
          10,
          index <= 1 ? 1 : 1000 + index,
          "cli",
          index < 1942 ? longCwd : "/demo/other",
          `Title ${index}`,
          0,
          null,
          null,
          "main",
          "first",
          1,
        );
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    await writeFile(
      path.join(dir, "web", "workspaces.json"),
      JSON.stringify({
        items: [{ path: "/demo/alpha", title: "Alpha", workspaceId: "w1", sessionIds: [] }],
        pinnedSessionIds: ["s0"],
      }),
    );
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
      activity: {
        read: async () => ({
          sessions: [
            {
              threadId: "s1",
              title: "ignored",
              state: "running",
              updatedAt: 1,
              harness: { id: "codex" },
              project: "/demo/alpha",
            },
          ],
        }),
      },
    });
    const backend = snapshotTestBackend(handlers);
    const head = await backend.invoke("board.snapshot");
    assert.ok(head.chunkCount > 1);
    const snapshot = await readBoardSnapshot(backend, head);
    const compressed = await backend.invoke("board.cachedSnapshot", { encoding: "gzip" });
    assert.equal(compressed.encoding, "gzip-base64");
    assert.ok(Buffer.byteLength(JSON.stringify(compressed)) < 200 * 1024);
    assert.deepEqual(await readBoardSnapshot(backend, compressed), snapshot);
    assert.equal(snapshot.meta.truncated, false);
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) > 1800 * 1024);
    const ids = new Set(snapshot.sessions.map((item) => item.nativeId));
    assert.equal(snapshot.sessions.length, 2240);
    assert.equal(snapshot.sessions.filter((row) => row.cwd === longCwd).length, 1942);
    assert.ok(ids.has("s0"), "pinned session is preserved");
    assert.ok(ids.has("s1"), "running session is preserved");
    assert.ok(ids.has("s2239"), "newest inactive session is present");
    assert.deepEqual(await backend.invoke("board.cachedSnapshot"), head);
    const second = await backend.invoke("board.snapshot");
    assert.notEqual(second.snapshotId, head.snapshotId);
    assert.deepEqual(await readBoardSnapshot(backend, head), snapshot);
    const latest = await backend.invoke("board.snapshot");
    assert.equal(
      typeof (await backend.invoke("board.snapshotChunk", { snapshotId: head.snapshotId, index: 1 })),
      "string",
    );
    assert.deepEqual(await readBoardSnapshot(backend, head), snapshot);
    const fourth = await backend.invoke("board.snapshot");
    const fifth = await backend.invoke("board.snapshot");
    assert.notEqual(fourth.snapshotId, fifth.snapshotId);
    assert.equal(await backend.invoke("board.snapshotChunk", { snapshotId: head.snapshotId, index: 1 }), null);
    assert.deepEqual(
      await readBoardSnapshot(backend, head),
      await readBoardSnapshot(backend, fifth),
    );
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    if (previousDataDir === undefined) {
      delete process.env.CODEXHOST_DATA_DIR;
    } else {
      process.env.CODEXHOST_DATA_DIR = previousDataDir;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("snapshot reports when the Codex SQLite source hits its row limit", async () => {
  await withTempHome(async ({ dir, home }) => {
    const db = new DatabaseSync(path.join(home, ".codex", "state_5.sqlite"));
    try {
      db.exec(`
        CREATE TABLE threads (id TEXT, updated_at INTEGER, title TEXT, has_user_event INTEGER);
        WITH RECURSIVE sequence(n) AS (
          SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < 5001
        )
        INSERT INTO threads SELECT 'thread-' || n, n, 'Session ' || n, 1 FROM sequence;
      `);
    } finally {
      db.close();
    }
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const board = await readSnapshot(handlers);
    assert.equal(board.sessions.length, 5000);
    assert.equal(board.meta.truncated, false);
    assert.deepEqual(board.meta.incompleteSources, ["codex"]);
    assert.equal(board.meta.adapters.find((source) => source.limited)?.limit, 5000);
    assert.equal(board.sessions.some((row) => row.nativeId === "thread-1"), false);
  });
});

test("snapshot preserves oversized workspace metadata", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-meta-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  const previousDataDir = process.env.CODEXHOST_DATA_DIR;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    await mkdir(path.join(dir, "web"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    process.env.CODEXHOST_DATA_DIR = "";
    const sessionIds = Array.from(
      { length: 1000 },
      (_, index) => `session-${"x".repeat(200)}-${index}`,
    );
    const items = Array.from({ length: 5 }, (_, index) => ({
      path: `/demo/meta-${index}`,
      title: `Meta ${index}`,
      workspaceId: `w-${index}`,
      sessionIds,
    }));
    await writeFile(
      path.join(dir, "web", "workspaces.json"),
      JSON.stringify({ items, pinnedSessionIds: [], archivedSessionIds: [] }),
    );
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await readSnapshot(handlers);
    assert.equal(snapshot.meta.truncated, false);
    assert.equal(snapshot.meta.workspaces.length, items.length);
    for (const item of snapshot.meta.workspaces) {
      assert.deepEqual(item.sessionIds, sessionIds);
    }
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    if (previousDataDir === undefined) {
      delete process.env.CODEXHOST_DATA_DIR;
    } else {
      process.env.CODEXHOST_DATA_DIR = previousDataDir;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("snapshot chunks keep icons while session volume grows", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-icons-only-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  const previousDataDir = process.env.CODEXHOST_DATA_DIR;
  try {
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".codex"), { recursive: true });
    await mkdir(path.join(dir, "mapping-store", "threads"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    process.env.CODEXHOST_DATA_DIR = "";
    const cwd = `/Users/demo/${"a".repeat(1700)}`;
    for (let start = 0; start < 800; start += 50) {
      await Promise.all(
        Array.from({ length: Math.min(50, 800 - start) }, (_, offset) => {
          const index = start + offset;
          const harnessId = `harness-${index % 10}`;
          return writeFile(
            path.join(dir, "mapping-store", "threads", `host-${index}.json`),
            JSON.stringify({
              hostThreadId: `host-${index}`,
              harnessId,
              cwd,
              title: "Short",
              updatedAt: "2026-12-12T00:00:00.000Z",
              nativeSessionRef: { harnessId, nativeSessionId: `native-${index}` },
            }),
          );
        }),
      );
    }
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "host" }),
      handle: (name, fn) => handlers.set(name, fn),
      harnesses: {
        describe: async (id) => ({
          id,
          name: `Harness ${id}`,
          icon: `data:image/svg+xml;base64,${"A".repeat(60 * 1024)}`,
        }),
      },
    });
    const snapshot = await readSnapshot(handlers);
    assert.equal(snapshot.sessions.length, 800);
    assert.equal(snapshot.meta.truncated, false);
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) > 1800 * 1024);
    assert.ok(
      Object.values(snapshot.meta.harnessIcons).some(
        (item) => typeof item.icon === "string",
      ),
    );
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    if (previousDataDir === undefined) {
      delete process.env.CODEXHOST_DATA_DIR;
    } else {
      process.env.CODEXHOST_DATA_DIR = previousDataDir;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("snapshot chunks preserve aliased descendants and parents", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-aliases-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  const previousDataDir = process.env.CODEXHOST_DATA_DIR;
  try {
    const home = path.join(dir, "home");
    const codex = path.join(home, ".codex");
    await mkdir(codex, { recursive: true });
    await mkdir(path.join(dir, "mapping-store", "thread-metadata"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    process.env.CODEXHOST_DATA_DIR = "";
    await writeFile(
      path.join(dir, "mapping-store", "thread-metadata", "parent-native.json"),
      JSON.stringify({
        hostThreadId: "host-parent",
        usageMeasurements: {
          nativeSessionRef: { harnessId: "codex", nativeSessionId: "parent-native" },
        },
      }),
    );
    const longCwd = `/Users/demo/${"b".repeat(1700)}`;
    const database = path.join(codex, "state_5.sqlite");
    const db = new DatabaseSync(database);
    try {
      db.exec(
        "CREATE TABLE threads (id, rollout_path, created_at, updated_at, source, cwd, title, archived, archived_at, git_sha, git_branch, first_user_message, has_user_event);",
      );
      db.exec("BEGIN");
      const insert = db.prepare("INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
      insert.run(
        "parent-native",
        "p",
        10,
        2,
        "cli",
        longCwd,
        "Parent",
        0,
        null,
        null,
        "main",
        "",
        1,
      );
      insert.run(
        "child-native",
        "p",
        10,
        999999,
        '{"subagent":{"thread_spawn":{"parent_thread_id":"parent-native"}}}',
        longCwd,
        "Child",
        0,
        null,
        null,
        "main",
        "",
        1,
      );
      for (let index = 0; index < 1300; index += 1) {
        insert.run(
          `s${index}`,
          "p",
          10,
          1000 + index,
          "cli",
          longCwd,
          `S ${index}`,
          0,
          null,
          null,
          "main",
          "",
          1,
        );
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await readSnapshot(handlers);
    assert.equal(snapshot.meta.truncated, false);
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) > 1800 * 1024);
    const ids = new Set(snapshot.sessions.map((item) => item.nativeId));
    assert.equal(ids.has("parent-native"), true);
    assert.equal(ids.has("child-native"), true);
    assertNoOrphans(snapshot.sessions);
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    if (previousDataDir === undefined) {
      delete process.env.CODEXHOST_DATA_DIR;
    } else {
      process.env.CODEXHOST_DATA_DIR = previousDataDir;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("snapshot chunks preserve all pinned parent and child sessions", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "project-board-keep-overflow-"));
  const previousHome = process.env.HOME;
  const previousCodexHome = process.env.CODEX_HOME;
  const previousDataDir = process.env.CODEXHOST_DATA_DIR;
  try {
    const home = path.join(dir, "home");
    const codex = path.join(home, ".codex");
    await mkdir(codex, { recursive: true });
    await mkdir(path.join(dir, "web"), { recursive: true });
    await mkdir(path.join(dir, "mapping-store", "thread-metadata"), { recursive: true });
    process.env.HOME = home;
    process.env.CODEX_HOME = "";
    process.env.CODEXHOST_DATA_DIR = "";
    await writeFile(
      path.join(dir, "mapping-store", "thread-metadata", "parent-native.json"),
      JSON.stringify({
        hostThreadId: "host-parent",
        usageMeasurements: {
          nativeSessionRef: { harnessId: "codex", nativeSessionId: "parent-native" },
        },
      }),
    );
    const longCwd = `/Users/demo/${"c".repeat(1700)}`;
    const database = path.join(codex, "state_5.sqlite");
    const ids = [];
    const db = new DatabaseSync(database);
    try {
      db.exec(
        "CREATE TABLE threads (id, rollout_path, created_at, updated_at, source, cwd, title, archived, archived_at, git_sha, git_branch, first_user_message, has_user_event);",
      );
      db.exec("BEGIN");
      const insert = db.prepare("INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
      insert.run(
        "parent-native",
        "p",
        10,
        1,
        "cli",
        longCwd,
        "Parent",
        0,
        null,
        null,
        "main",
        "",
        1,
      );
      insert.run(
        "child-native",
        "p",
        10,
        999999,
        '{"subagent":{"thread_spawn":{"parent_thread_id":"parent-native"}}}',
        longCwd,
        "Child",
        0,
        null,
        null,
        "main",
        "",
        1,
      );
      ids.push("parent-native", "child-native");
      for (let index = 0; index < 1198; index += 1) {
        insert.run(
          `s${index}`,
          "p",
          10,
          1000 + index,
          "cli",
          longCwd,
          `S ${index}`,
          0,
          null,
          null,
          "main",
          "",
          1,
        );
        ids.push(`s${index}`);
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    await writeFile(
      path.join(dir, "web", "workspaces.json"),
      JSON.stringify({
        items: [{ path: "/demo/alpha", title: "Alpha", workspaceId: "w1", sessionIds: [] }],
        pinnedSessionIds: ids,
      }),
    );
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await readSnapshot(handlers);
    assert.equal(snapshot.meta.truncated, false);
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) > 1800 * 1024);
    const remaining = new Set(snapshot.sessions.map((item) => item.nativeId));
    assert.equal(remaining.has("parent-native"), true);
    assert.equal(remaining.has("child-native"), true);
    assert.equal(snapshot.sessions.length, ids.length);
    assertNoOrphans(snapshot.sessions);
  } finally {
    process.env.HOME = previousHome;
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
    if (previousDataDir === undefined) {
      delete process.env.CODEXHOST_DATA_DIR;
    } else {
      process.env.CODEXHOST_DATA_DIR = previousDataDir;
    }
    await rm(dir, { recursive: true, force: true });
  }
});


test("shared native sessions isolate notices, pins, archives and markSeen per host thread", async () => {
  await withTempHome(async ({ dir }) => {
    const threads = path.join(dir, "mapping-store", "threads");
    await mkdir(threads, { recursive: true });
    const makeRecord = (hostThreadId, title) => ({
      formatVersion: 1,
      hostThreadId,
      harnessId: "zcode",
      cwd: "/demo/ibmp",
      title,
      archived: false,
      nativeSessionRef: {
        harnessId: "zcode",
        nativeSessionId: "native-shared",
        locator: {},
        formatVersion: 1,
      },
    });
    await writeFile(
      path.join(threads, "host-a.json"),
      JSON.stringify(makeRecord("host-a", "Alpha")),
    );
    await writeFile(
      path.join(threads, "host-b.json"),
      JSON.stringify(makeRecord("host-b", "Beta")),
    );
    await mkdir(path.join(dir, "web"), { recursive: true });
    await writeFile(
      path.join(dir, "web", "workspaces.json"),
      JSON.stringify({
        items: [{ path: "/demo/ibmp", title: "IBMP", workspaceId: "w-ibmp", sessionIds: [] }],
        pinnedSessionIds: ["host-a"],
        archivedSessionIds: ["host-b"],
      }),
    );
    const activity = {
      sessions: [
        {
          threadId: "host-a",
          title: "Alpha",
          state: "idle",
          updatedAt: 30,
          harness: { id: "zcode" },
          project: "/demo/ibmp",
        },
        {
          threadId: "host-b",
          title: "Beta",
          state: "idle",
          updatedAt: 30,
          harness: { id: "zcode" },
          project: "/demo/ibmp",
        },
      ],
      notifications: [
        { threadId: "host-a", kind: "completed", revision: 5 },
        { threadId: "host-b", kind: "completed", revision: 4 },
      ],
    };
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "host" }),
      handle: (name, fn) => handlers.set(name, fn),
      activity: { read: async () => activity },
    });
    const first = await handlers.get("board.snapshot")();
    assert.equal(first.sessions.length, 2);
    const a = first.sessions.find((item) => item.hostThreadId === "host-a");
    const b = first.sessions.find((item) => item.hostThreadId === "host-b");
    assert.equal(a.unread, true);
    assert.equal(b.unread, true);
    assert.equal(a.hostPinned, true);
    assert.equal(b.hostPinned, false);
    assert.equal(a.archived, false);
    assert.equal(b.archived, true);
    await handlers.get("board.markSeen")({ threadIds: ["host-a"] });
    assert.deepEqual(
      JSON.parse(
        await readFile(
          path.join(dir, "host-extension-data", "project-board", "seen.json"),
          "utf8",
        ),
      ),
      { "host-a": 5 },
    );
    const second = await handlers.get("board.snapshot")();
    assert.equal(second.sessions.find((item) => item.hostThreadId === "host-a").unread, false);
    assert.equal(second.sessions.find((item) => item.hostThreadId === "host-b").unread, true);
  });
});

test("board summary counts active and unread activity", async () => {
  await withTempHome(async ({ dir }) => {
    const activity = {
      sessions: [
        { threadId: "run", state: "running" },
        { threadId: "wait", state: "waiting" },
        { threadId: "done", state: "idle" },
      ],
      notifications: [
        { threadId: "done", kind: "completed", revision: 4 },
        { threadId: "run", kind: "completed", revision: 2 },
      ],
    };
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
      activity: { read: async () => activity },
    });
    assert.deepEqual(await handlers.get("board.summary")(), {
      running: 1,
      waiting: 1,
      unread: 2,
      floatingStatus: true,
    });
    await handlers.get("board.markSeen")({ threadIds: ["done", "run"] });
    assert.deepEqual(await handlers.get("board.summary")(), {
      running: 1,
      waiting: 1,
      unread: 0,
      floatingStatus: true,
    });
  });
});

test("idle activity prewarm does not advance recency or downgrade running threads", async () => {
  await withTempHome(async ({ dir, home }) => {
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','Alpha',0,NULL,NULL,'main','first',1)",
    ]);
    const dataDir = path.join(dir, "data");
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, "seen.json"), JSON.stringify({ one: 5 }));
    const notice = (revision, kind = "completed") => [
      { threadId: "one", kind, revision },
    ];
    const activityItem = (state, updatedAt) => ({
      sessions: [
        {
          threadId: "one",
          title: "Alpha",
          state,
          updatedAt,
          harness: { id: "codex" },
          project: "/demo/alpha",
        },
      ],
    });
    let activity = { ...activityItem("idle", 30), notifications: notice(5) };
    const handlers = new Map();
    await activate({
      dataDir,
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
      activity: { read: async () => activity },
    });
    let snapshot = await handlers.get("board.snapshot")();
    let one = snapshot.sessions.find((item) => item.nativeId === "one");
    assert.equal(one.updatedAtMs, 20000);
    assert.equal(one.unread, false);

    activity = { ...activityItem("running", 40), notifications: notice(5) };
    snapshot = await handlers.get("board.snapshot")();
    one = snapshot.sessions.find((item) => item.nativeId === "one");
    assert.equal(one.state, "running");
    assert.equal(one.updatedAtMs, 40000);

    activity = { ...activityItem("idle", 50), notifications: notice(5) };
    snapshot = await handlers.get("board.snapshot")();
    one = snapshot.sessions.find((item) => item.nativeId === "one");
    assert.equal(one.state, "running");
    assert.equal(one.updatedAtMs, 40000);

    activity = { ...activityItem("idle", 60), notifications: notice(6) };
    snapshot = await handlers.get("board.snapshot")();
    one = snapshot.sessions.find((item) => item.nativeId === "one");
    assert.equal(one.state, "idle");
    assert.equal(one.unread, true);
    assert.equal(one.updatedAtMs, 60000);

    activity = { ...activityItem("idle", 70), notifications: notice(7, "approval") };
    snapshot = await handlers.get("board.snapshot")();
    one = snapshot.sessions.find((item) => item.nativeId === "one");
    assert.equal(one.state, "waiting");
    assert.equal(one.waitKind, "approval");
    assert.equal(one.updatedAtMs, 70000);
  });
});

test("completion identity survives activity revision resets", async () => {
  await withTempHome(async ({ dir, home }) => {
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/alpha','Alpha',0,NULL,NULL,'main','first',1)",
    ]);
    const dataDir = path.join(dir, "data");
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, "seen.json"), JSON.stringify({ one: 27 }));
    let activity = {
      epoch: "host-epoch",
      sessions: [{ threadId: "one", title: "Alpha", state: "completed", updatedAt: 30 }],
      notifications: [{ threadId: "one", key: '["one","turn-a"]', kind: "completed", revision: 18 }],
    };
    const makeHandlers = async () => {
      const handlers = new Map();
      await activate({
        dataDir,
        readSettings: async () => ({ sources: "codex" }),
        handle: (name, fn) => handlers.set(name, fn),
        activity: { read: async () => activity },
      });
      return handlers;
    };
    let handlers = await makeHandlers();
    let snapshot = await handlers.get("board.snapshot")();
    assert.equal(snapshot.sessions.find((item) => item.nativeId === "one").unread, true);
    await handlers.get("board.markSeen")({ threadIds: ["one"] });
    handlers = await makeHandlers();
    snapshot = await handlers.get("board.snapshot")();
    assert.equal(snapshot.sessions.find((item) => item.nativeId === "one").unread, false);
    activity = {
      ...activity,
      notifications: [{ threadId: "one", key: '["one","turn-b"]', kind: "completed", revision: 2 }],
    };
    await handlers.get("board.markSeen")({
      threadIds: ["one"],
      completionKeys: { one: '["one","turn-a"]' },
    });
    snapshot = await handlers.get("board.snapshot")();
    assert.equal(snapshot.sessions.find((item) => item.nativeId === "one").unread, true);
    assert.equal((await handlers.get("board.summary")()).unread, 1);
  });
});

test("native desktop projects supply workspaces and fall back to legacy JSON state", async () => {
  await withTempHome(async ({ dir, home }) => {
    await createThreads(path.join(home, ".codex", "state_5.sqlite"), [
      "INSERT INTO threads VALUES ('one','p',10,20,'cli','/demo/native','Native Thread',0,NULL,NULL,'main','first',1)",
    ]);
    await mkdir(path.join(dir, "web"), { recursive: true });
    await writeFile(
      path.join(dir, "web", "workspaces.json"),
      JSON.stringify({
        items: [
          { path: "/demo/legacy", title: "Legacy", workspaceId: "legacy", sessionIds: [] },
          { path: "/demo/native", title: "Native Project", workspaceId: "web-native", sessionIds: [] },
        ],
        pinnedSessionIds: [],
        archivedSessionIds: [],
      }),
    );
    const sqliteFile = path.join(home, ".codex", ".codex-global-state.sqlite");
    const db = new DatabaseSync(sqliteFile);
    try {
      db.exec("PRAGMA user_version = 1");
      db.exec("CREATE TABLE settings (scope TEXT, key TEXT, value TEXT)");
      const insert = db.prepare("INSERT INTO settings VALUES (?, ?, ?)");
      insert.run(
        "global",
        "local-projects",
        JSON.stringify({
          "proj-1": { id: "proj-1", name: "Native Project", rootPaths: ["/demo/native"] },
        }),
      );
      insert.run("global", "project-order", JSON.stringify(["proj-1"]));
      insert.run(
        "global",
        "thread-project-assignments",
        JSON.stringify({
          "host-one": { projectKind: "local", projectId: "proj-1" },
        }),
      );
    } finally {
      db.close();
    }
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
    });
    let snapshot = await handlers.get("board.snapshot")();
    assert.equal(snapshot.meta.workspaceRegistryAvailable, true);
    assert.deepEqual(
      snapshot.meta.workspaces.map((item) => ({
        path: item.path,
        title: item.title,
        workspaceId: item.workspaceId,
      })),
      [
        {
          path: "/demo/native",
          title: "Native Project",
          workspaceId: "codex-project:proj-1",
        },
      ],
    );
    assert.deepEqual(snapshot.meta.workspaces[0].sessionIds, ["host-one"]);

    await rm(sqliteFile);
    await writeFile(
      path.join(home, ".codex", ".codex-global-state.json"),
      JSON.stringify({
        "local-projects": {
          "proj-2": { id: "proj-2", name: "JSON Project", rootPaths: ["/demo/json"] },
        },
        "project-order": ["proj-2"],
      }),
    );
    snapshot = await handlers.get("board.snapshot")();
    assert.equal(snapshot.meta.workspaceRegistryAvailable, true);
    assert.equal(snapshot.meta.workspaces.length, 1);
    assert.equal(snapshot.meta.workspaces[0].path, "/demo/json");
    assert.equal(snapshot.meta.workspaces[0].title, "JSON Project");

    const bad = new DatabaseSync(sqliteFile);
    try {
      bad.exec("PRAGMA user_version = 99");
      bad.exec("CREATE TABLE settings (scope TEXT, key TEXT, value TEXT)");
    } finally {
      bad.close();
    }
    snapshot = await handlers.get("board.snapshot")();
    assert.equal(snapshot.meta.workspaceRegistryAvailable, false);
    assert.equal(snapshot.meta.workspaces[0].path, "/demo/legacy");
  });
});

test("group metadata keeps member identities while sanitizing display fields", async () => {
  await withTempHome(async ({ dir }) => {
    const groupsDir = path.join(dir, "mapping-store", "groups");
    await mkdir(groupsDir, { recursive: true });
    const members = Array.from({ length: 150 }, (_, index) => ({
      threadId: `thread-${"x".repeat(300)}-${index}`,
      displayName: "名".repeat(300),
      status: "a".repeat(80),
      roleSnapshot: {
        slug: "s".repeat(200),
        name: "角".repeat(300),
        avatar: "builtin:advisor-otter",
        accentColor: "c".repeat(100),
      },
    }));
    await writeFile(
      path.join(groupsDir, "room.json"),
      JSON.stringify({
        roomId: "r".repeat(300),
        title: "群".repeat(300),
        avatar: "builtin:studio-core-dev",
        defaultCwd: "/".repeat(3000),
        members,
      }),
    );
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      extensionDir: path.dirname(fileURLToPath(import.meta.url)),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await readSnapshot(handlers);
    const group = snapshot.meta.groups[0];
    assert.ok(group);
    assert.equal(group.avatar, "builtin:studio-core-dev");
    assert.equal(group.roomId, "r".repeat(300));
    assert.ok(group.title.length <= 120);
    assert.ok(group.defaultCwd.length <= 2048);
    assert.equal(group.members.length, members.length);
    assert.deepEqual(group.members.map((member) => member.threadId), members.map((member) => member.threadId));
    for (const member of group.members) {
      assert.ok(member.displayName.length <= 120);
      assert.ok(member.status.length <= 32);
      assert.ok(member.roleSnapshot.slug.length <= 80);
      assert.ok(member.roleSnapshot.name.length <= 120);
      assert.ok(member.roleSnapshot.avatar.length <= 120);
      assert.ok(member.roleSnapshot.accentColor.length <= 40);
    }
    assert.match(snapshot.meta.roleAvatars["advisor-otter"] || "", /^data:image\/webp;base64,/);
  });
});

test("snapshot chunks preserve all groups and members", async () => {
  await withTempHome(async ({ dir }) => {
    const groupsDir = path.join(dir, "mapping-store", "groups");
    await mkdir(groupsDir, { recursive: true });
    const writes = [];
    for (let index = 0; index < 200; index += 1) {
      const members = Array.from({ length: 100 }, (_, memberIndex) => ({
        threadId: `t-${index}-${memberIndex}`,
        displayName: `Member ${"x".repeat(200)}`,
        status: "active",
        roleSnapshot: { slug: "role", name: "N".repeat(200), avatar: "", accentColor: "" },
      }));
      writes.push(
        writeFile(
          path.join(groupsDir, `room-${index}.json`),
          JSON.stringify({
            roomId: `room-${index}`,
            title: `Room ${index}`,
            defaultCwd: "/demo/alpha",
            members,
          }),
        ),
      );
    }
    await Promise.all(writes);
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "host-extension-data", "project-board"),
      readSettings: async () => ({ sources: "codex" }),
      handle: (name, fn) => handlers.set(name, fn),
    });
    const snapshot = await readSnapshot(handlers);
    assert.equal(snapshot.meta.truncated, false);
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) > 1800 * 1024);
    assert.equal(snapshot.meta.groups.length, 200);
    for (const group of snapshot.meta.groups || []) {
      assert.equal(group.members.length, 100);
    }
  });
});



test("markSeen reports when an expected completion key no longer matches", async () => {
  await withTempHome(async ({ dir }) => {
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({}),
      handle: (name, fn) => handlers.set(name, fn),
      activity: {
        read: async () => ({
          notifications: [
            { threadId: "one", kind: "completed", key: '["one","turn-b"]', revision: 2 },
          ],
        }),
      },
    });
    const stale = await handlers.get("board.markSeen")({
      threadIds: ["one"],
      completionKeys: { one: '["one","turn-a"]' },
    });
    assert.deepEqual(stale, { ok: true, marked: false });
    const fresh = await handlers.get("board.markSeen")({
      threadIds: ["one"],
      completionKeys: { one: '["one","turn-b"]' },
    });
    assert.deepEqual(fresh, { ok: true, marked: true });
    const saved = JSON.parse(
      await readFile(path.join(dir, "data", "seen.json"), "utf8"),
    );
    assert.equal(saved.one.key, '["one","turn-b"]');

    const failing = new Map();
    await activate({
      dataDir: path.join(dir, "failing"),
      readSettings: async () => ({}),
      handle: (name, fn) => failing.set(name, fn),
      activity: {
        read: async () => {
          throw new Error("activity unavailable");
        },
      },
    });
    assert.deepEqual(
      await failing.get("board.markSeen")({
        threadIds: ["one"],
        completionKeys: { one: '["one","turn-b"]' },
      }),
      { ok: true, marked: false },
    );
  });
});

test("board summary flags unavailable activity instead of reporting zero counts", async () => {
  await withTempHome(async ({ dir }) => {
    const handlers = new Map();
    await activate({
      dataDir: path.join(dir, "data"),
      readSettings: async () => ({ floatingStatus: false }),
      handle: (name, fn) => handlers.set(name, fn),
      activity: {
        read: async () => {
          throw new Error("activity unavailable");
        },
      },
    });
    assert.deepEqual(await handlers.get("board.summary")(), {
      running: 0,
      waiting: 0,
      unread: 0,
      floatingStatus: false,
      unavailable: true,
    });
  });
});

test("snapshot text and compressed chunks preserve Unicode and large payloads", async () => {
  const snapshot = { value: "a" + "😀".repeat(700000) };
  const encoded = encodeSnapshot(snapshot);
  assert.ok(encoded.chunks.length > 1);
  for (const chunk of encoded.chunks) {
    const last = chunk.charCodeAt(chunk.length - 1);
    const first = chunk.charCodeAt(0);
    assert.equal(last >= 0xd800 && last <= 0xdbff, false);
    assert.equal(first >= 0xdc00 && first <= 0xdfff, false);
  }
  assert.equal(encoded.chunks.join(""), JSON.stringify(snapshot));
  const large = {
    sessions: [{ id: "large", title: randomBytes(2 * 1024 * 1024).toString("base64") }],
    meta: { workspaces: [{ path: "/demo", title: "项目 😀", sessionIds: ["large"] }] },
  };
  const compressed = compressSnapshot(encodeSnapshot(large));
  assert.equal(compressed.head.encoding, "gzip-base64");
  assert.ok(compressed.chunks.length > 1);
  const handlers = new Map([
    ["board.snapshotChunk", ({ index }) => compressed.chunks[index]],
  ]);
  const backend = snapshotTestBackend(handlers);
  for (const chunk of [compressed.head, ...compressed.chunks]) {
    assert.ok(Buffer.byteLength(JSON.stringify({ id: 1, ok: true, value: chunk })) < 2 * 1024 * 1024);
  }
  assert.deepEqual(await readBoardSnapshot(backend, compressed.head), large);
});
