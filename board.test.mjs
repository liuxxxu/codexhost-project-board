import test from "node:test";
import assert from "node:assert/strict";
import {
  sectionFor,
  groupSessions,
  filterSessions,
  visibleRows,
  relativeTime,
  isScratchCwd,
  isProjectlessCwd,
  shortestUniqueSuffix,
} from "./shared/board.mjs";
import { sectionLabel } from "./shared/i18n.mjs";

test("calendar sections, priorities, grouping and filters", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const day = (offset) => new Date(2026, 5, 15 - offset, 10).getTime();
  const base = {
    id: "a",
    harnessId: "codex",
    cwd: "/a",
    title: "Alpha",
    state: "idle",
    unread: false,
    updatedAtMs: day(0),
  };
  assert.equal(sectionFor(base, now), "today");
  assert.equal(sectionFor({ ...base, updatedAtMs: day(1) }, now), "yesterday");
  assert.equal(sectionFor({ ...base, updatedAtMs: day(2) }, now), "twoDays");
  assert.equal(sectionFor({ ...base, updatedAtMs: day(6) }, now), "week");
  assert.equal(sectionLabel("zh-CN", "week", { ...base, updatedAtMs: day(6) }, now), "近一周");
  assert.equal(sectionFor({ ...base, updatedAtMs: day(7) }, now), "older");
  assert.equal(sectionFor({ ...base, state: "waiting", unread: true }, now), "waiting");
  assert.equal(sectionFor({ ...base, state: "running", unread: true }, now), "running");
  assert.equal(sectionFor({ ...base, unread: true }, now), "unread");
  assert.equal(sectionFor({ ...base, state: "waiting" }, now, ["a"]), "pinned");

  const rows = [
    base,
    { ...base, id: "b", cwd: "/b", title: "Beta", state: "running", updatedAtMs: day(1) },
  ];
  assert.equal(groupSessions(rows, {}, "alpha", now).length, 1);
  assert.equal(groupSessions(rows, {}, "beta", now)[0].key, "/b");
  assert.equal(groupSessions(rows, { status: "running" }, "", now)[0].key, "/b");
  assert.equal(groupSessions(rows, { hidden: ["/a"] }, "", now).length, 1);
  assert.equal(groupSessions(rows, { view: "list" }, "", now)[0].key, "*");
  assert.equal(groupSessions(rows, { view: "list" }, "", now)[0].total, 2);
  assert.equal(groupSessions(rows, { sort: "manual", order: ["/b", "/a"] }, "", now)[0].key, "/b");
  assert.equal(groupSessions(rows, { pinned: ["/b"] }, "", now)[0].key, "/b");
  assert.equal(groupSessions(rows, { threadPins: ["a"] }, "", now)[0].sections[0].id, "pinned");

  assert.equal(groupSessions([{ ...base, archived: true }], {}, "", now).length, 0);
  assert.equal(
    groupSessions([{ ...base, archived: true }], { filter: "showArchived" }, "", now).length,
    1,
  );
  assert.equal(
    groupSessions([{ ...base, archived: true }], { filter: "onlyArchived" }, "", now)[0].total,
    1,
  );
  assert.equal(
    groupSessions(
      [
        { ...base, title: "Alpha" },
        { ...base, id: "c", title: "Gamma", state: "idle" },
      ],
      { filter: "hideArchived" },
      "gamma",
      now,
    )[0].total,
    1,
  );

  const limited = groupSessions(
    [base, { ...base, id: "b", updatedAtMs: day(6) }],
    { colLimit: 1 },
    "",
    now,
  )[0];
  assert.equal(visibleRows(limited, { colLimit: 1 }).length, 1);
  assert.equal(visibleRows(limited, { colLimit: 0 }).length, 2);
  assert.equal(visibleRows(limited, { showOlder: false, colLimit: 0 }).length, 2);
  const olderOnly = groupSessions(
    [base, { ...base, id: "old", updatedAtMs: day(8) }],
    { colLimit: 0 },
    "",
    now,
  )[0];
  assert.equal(visibleRows(olderOnly, { showOlder: false, colLimit: 0 }).length, 1);

  assert.equal(relativeTime(now - 1000, "zh-CN", now), "刚刚");
  assert.equal(relativeTime(now - 120 * 60000, "zh-CN", now), "2 小时前");
  assert.match(relativeTime(day(1), "zh-CN", now), /^昨天 \d{2}:\d{2}$/u);
  assert.match(relativeTime(day(2), "zh-CN", now), /^前天 \d{2}:\d{2}$/u);
  assert.match(relativeTime(day(6), "zh-CN", now), /^周.+ \d{2}:\d{2}$/u);
  assert.match(relativeTime(day(7), "zh-CN", now), /月/u);
  assert.equal(groupSessions([{ ...base, cwd: "" }], {}, "", now)[0].key, "");
});

test("session type filters keep groups, members and regular sessions distinct", () => {
  const now = Date.now();
  const base = {
    harnessId: "codex",
    archived: false,
    unread: false,
    state: "idle",
    updatedAtMs: now,
    createdAtMs: now,
    cwd: "/Users/me/Demo/one",
    title: "One",
  };
  const rows = [
    { ...base, id: "session:a", sourceId: "session:a" },
    { ...base, id: "group:room", sourceId: "group:room", isGroup: true, groupRoomId: "room" },
    {
      ...base,
      id: "session:member",
      sourceId: "session:member",
      groupMember: true,
      groupParentId: "group:room",
      parentThreadId: "group:room",
    },
    {
      ...base,
      id: "session:pinned",
      sourceId: "session:pinned",
      hostPinned: true,
    },
  ];
  assert.deepEqual(
    filterSessions(rows, { onlyGroups: true, filter: "hideArchived", status: "all" }).map(
      (row) => row.id,
    ),
    ["group:room", "session:member"],
  );
  assert.deepEqual(
    filterSessions(rows, { onlyRegular: true, filter: "hideArchived", status: "all" }).map(
      (row) => row.id,
    ),
    ["session:a"],
  );
  assert.deepEqual(
    filterSessions(
      rows,
      { onlyPinned: true, onlyGroups: true, filter: "hideArchived", status: "all" },
    ).map((row) => row.id),
    ["group:room", "session:member", "session:pinned"],
  );
  rows[1].state = "running";
  assert.deepEqual(
    filterSessions(
      rows,
      { statuses: ["running"], onlyGroups: true, filter: "hideArchived" },
    ).map((row) => row.id),
    ["group:room"],
  );
  rows[3].state = "running";
  assert.deepEqual(
    filterSessions(
      rows,
      {
        statuses: ["running"],
        onlyPinned: true,
        onlyGroups: true,
        filter: "hideArchived",
      },
    ).map((row) => row.id),
    ["group:room", "session:pinned"],
  );
});

test("host pinned order decides the pinned section order", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const rows = () => [
    ["a", now - 3000],
    ["b", now - 2000],
    ["c", now - 1000],
    ["d", now],
  ].map(([id, updatedAtMs]) => ({
    id,
    harnessId: "codex",
    cwd: "/Users/me/Pinned",
    title: id,
    state: "idle",
    unread: false,
    archived: false,
    hostPinned: true,
    hostThreadId: id,
    threadId: id,
    nativeId: id,
    updatedAtMs,
    createdAtMs: updatedAtMs,
  }));

  const columns = groupSessions(rows(), { pinnedOrder: ["c", "a", "b"] }, "", now);
  const pinned = columns[0].sections.find((section) => section.id === "pinned");
  assert.ok(pinned);
  assert.deepEqual(
    pinned.rows.map((row) => row.id),
    ["c", "a", "b", "d"],
  );

  const reversed = groupSessions(rows(), { pinnedOrder: ["b", "c", "a"] }, "", now);
  assert.deepEqual(
    reversed[0].sections.find((section) => section.id === "pinned").rows.map((row) => row.id),
    ["b", "c", "a", "d"],
  );
});

test("group members keep their delegated children nested", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const base = {
    harnessId: "codex",
    cwd: "/Users/me/Demo",
    state: "idle",
    unread: false,
    archived: false,
    updatedAtMs: now,
    createdAtMs: now,
  };
  const columns = groupSessions(
    [
      {
        ...base,
        id: "group:room",
        hostThreadId: "group:room",
        threadId: "group:room",
        nativeId: "room",
        title: "Room",
        isGroup: true,
      },
      {
        ...base,
        id: "codex:member",
        hostThreadId: "member",
        threadId: "member",
        nativeId: "member",
        title: "Member",
        parentThreadId: "group:room",
      },
      {
        ...base,
        id: "codex:delegated",
        hostThreadId: "delegated",
        threadId: "delegated",
        nativeId: "delegated",
        title: "Delegated",
        parentThreadId: "member",
      },
    ],
    { threadPins: [] },
    "",
    now,
  );
  const group = columns[0].sections.flatMap((section) => section.rows)[0];
  assert.equal(group.id, "group:room");
  assert.equal(group.children[0].id, "codex:member");
  assert.equal(group.children[0].children[0].id, "codex:delegated");
});

test("a collapsed parent summary marks its subtree unread", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const base = {
    harnessId: "codex",
    cwd: "/Users/me/Demo",
    state: "idle",
    unread: false,
    archived: false,
    updatedAtMs: now,
    createdAtMs: now,
  };
  const parent = {
    ...base,
    id: "codex:parent",
    hostThreadId: "parent",
    threadId: "parent",
    nativeId: "parent",
    title: "Parent",
    childSummary: { running: 0, waiting: 0, completed: 1 },
  };
  const child = {
    ...base,
    id: "codex:child",
    hostThreadId: "child",
    threadId: "child",
    nativeId: "child",
    title: "Child",
    parentThreadId: "parent",
  };
  const columns = groupSessions([parent, child], {}, "", now);
  const rows = columns[0].sections.flatMap((section) => section.rows);
  assert.equal(rows[0].subtreeState, "unread");
  assert.equal(columns[0].sections[0].id, "unread");
});

test("scratch workspaces are hidden by default and can be restored", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const scratch = [
    "/tmp/patch",
    "/private/tmp/cx_probe",
    "/var/folders/xy/T/board",
    "/Users/me/.codex/worktrees/9cde/vorssaint-utils",
    "/Users/me/.codexhost/worktrees/board/fix-dsh",
    "/Users/me/.copilot/chats/825c4721",
    "/Users/me/Develop/project/codex-host.worktrees/feat-a",
    "/Users/me/Documents/Codex/2026-12-10/new-chat",
  ];
  for (const cwd of scratch) {
    assert.equal(isScratchCwd(cwd), true, cwd);
  }
  for (const cwd of [
    "/Users/me/Develop/project/codex-host",
    "/Users/me/Documents/Codex/report",
    "/Users/me/Develop/project/worktrees-project",
    "/Users/me/tmp-project",
    "",
  ]) {
    assert.equal(isScratchCwd(cwd), false, cwd);
  }

  const base = {
    id: "real",
    harnessId: "codex",
    cwd: "/Users/me/Develop/project/codex-host",
    title: "Real",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const rows = [
    base,
    { ...base, id: "tmp", cwd: "/private/tmp/cx_probe", title: "Scratch" },
    { ...base, id: "chat", cwd: "/Users/me/Documents/Codex/2026-12-10/new-chat" },
    { ...base, id: "none", cwd: "", title: "Ungrouped" },
  ];
  const hidden = groupSessions(rows, { defaultWorkspace: false }, "", now);
  assert.equal(hidden.length, 2);
  assert.ok(hidden.some((column) => column.key === ""));
  assert.ok(hidden.every((column) => !isScratchCwd(column.key)));
  assert.equal(hidden.find((column) => column.key === "").total, 1);

  const grouped = groupSessions(rows, { defaultWorkspace: true }, "", now);
  assert.ok(grouped.some((column) => column.key === "*default*"));
  assert.equal(
    grouped.find((column) => column.key === "*default*").total,
    1,
  );

  const shown = groupSessions(rows, { hideScratch: false, defaultWorkspace: false }, "", now);
  assert.equal(shown.length, 4);
  assert.ok(shown.some((column) => column.key === "/private/tmp/cx_probe"));
});

test("a project-less parent joins its child's workspace instead of the default column", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const parent = {
    id: "deepseek-harness:parent",
    harnessId: "deepseek-harness",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/Users/me/Documents/Codex/2026-12-10/dsh-pi-thread",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "codex:child",
    harnessId: "codex",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: "/Users/me/Desktop/test",
    title: "Child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 1000,
  };
  const columns = groupSessions([parent, child], { defaultWorkspace: true }, "", now);
  assert.equal(columns.length, 1);
  assert.equal(columns[0].key, "/Users/me/Desktop/test");
  assert.equal(parent.groupCwd, "/Users/me/Desktop/test");
  assert.equal(columns[0].sections.flatMap((section) => section.rows)[0].id, parent.id);
});

test("project-less detection follows the Host configured root", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const root = "/Users/me/Chats";
  const cwd = `${root}/2026-12-15/new-chat`;
  assert.equal(isProjectlessCwd(cwd, root), true);
  assert.equal(isProjectlessCwd(cwd), false);
  assert.equal(isScratchCwd(cwd, root), true);
  const session = {
    id: "codex:chat",
    harnessId: "codex",
    cwd,
    title: "Chat",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const columns = groupSessions(
    [session],
    { defaultWorkspace: true, projectlessRoot: root },
    "",
    now,
  );
  assert.equal(columns[0].key, "*default*");
});

test("same-name projects use the shortest unique path suffix", () => {
  assert.equal(shortestUniqueSuffix("/a/project", ["/a/project", "/b/other"]), "project");
  assert.equal(shortestUniqueSuffix("/a/project", ["/a/project", "/b/project"]), "a/project");
  assert.equal(
    shortestUniqueSuffix("/Users/me/Desktop/test", [
      "/Users/me/Desktop/test",
      "/Users/me/Develop/test",
    ]),
    "Desktop/test",
  );

  const now = new Date(2026, 5, 15, 12).getTime();
  const base = {
    id: "x",
    harnessId: "codex",
    title: "One",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const columns = groupSessions(
    [
      { ...base, id: "one", cwd: "/Users/me/Desktop/test" },
      { ...base, id: "two", cwd: "/Users/me/Develop/test" },
    ],
    {},
    "",
    now,
  );
  assert.deepEqual(columns.map((column) => column.name).sort(), ["Desktop/test", "Develop/test"]);
});

test("workspace titles and tree order come from the host registry", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const workspaces = [
    {
      path: "/Users/me/Desktop/test",
      title: "My Test",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      path: "/Users/me/Develop/test",
      title: "Develop Test",
      createdAt: "2026-02-01T00:00:00.000Z",
    },
    { path: "/Users/me/Develop/project", title: "", createdAt: "2026-03-01T00:00:00.000Z" },
  ];
  const base = {
    harnessId: "codex",
    title: "One",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const rows = [
    { ...base, id: "a", nativeId: "a", cwd: "/Users/me/Desktop/test" },
    { ...base, id: "b", nativeId: "b", cwd: "/Users/me/Develop/test" },
    { ...base, id: "c", nativeId: "c", cwd: "/Users/me/Develop/project" },
    { ...base, id: "d", nativeId: "d", cwd: "/Users/me/Stray" },
  ];

  const columns = groupSessions(rows, { workspaces }, "", now);
  assert.deepEqual(columns.map((column) => column.name).sort(), [
    "Develop Test",
    "My Test",
    "Stray",
    "project",
  ]);
  assert.ok(columns.some((column) => column.key === "/Users/me/Stray"));

  const scoped = groupSessions(rows, { workspaces }, "", now);
  assert.equal(scoped.length, 4);
  assert.equal(
    scoped.some((column) => column.key === "/Users/me/Stray"),
    true,
  );

  const nestedRows = [
    { ...base, id: "n1", nativeId: "n1", cwd: "/Users/me/Tree" },
    { ...base, id: "n2", nativeId: "n2", cwd: "/Users/me/Tree/child" },
  ];
  const nestedWorkspaces = [
    { path: "/Users/me/Tree", title: "", createdAt: "2025-01-01T00:00:00.000Z" },
    { path: "/Users/me/Tree/child", title: "", createdAt: "2026-01-01T00:00:00.000Z" },
  ];
  assert.deepEqual(
    groupSessions(
      nestedRows,
      {
        workspaces: nestedWorkspaces,
        view: "tree",
      },
      "",
      now,
    ).map((column) => column.key),
    ["/Users/me/Tree", "/Users/me/Tree/child"],
  );

  const tree = groupSessions(rows, { workspaces, view: "tree" }, "", now);
  assert.deepEqual(
    tree.map((column) => column.key),
    [
      "/Users/me/Develop/project",
      "/Users/me/Develop/test",
      "/Users/me/Desktop/test",
      "/Users/me/Stray",
    ],
  );
});

test("waiting sessions rank approval before question before unknown", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const base = {
    id: "a",
    harnessId: "codex",
    cwd: "/a",
    title: "A",
    state: "waiting",
    unread: false,
    updatedAtMs: now,
  };
  const rows = [
    { ...base, id: "q", waitKind: "question", updatedAtMs: now - 1000 },
    { ...base, id: "u", title: "U", updatedAtMs: now },
    { ...base, id: "a", title: "B", waitKind: "approval", updatedAtMs: now - 5000 },
  ];
  const column = groupSessions(rows, {}, "", now)[0];
  const waiting = column.sections.find((section) => section.id === "waiting");
  assert.deepEqual(
    waiting.rows.map((row) => row.waitKind || "unknown"),
    ["approval", "question", "unknown"],
  );
});

test("only-archived keeps old archived sessions visible when older is off", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const archivedOld = {
    id: "archived",
    harnessId: "codex",
    cwd: "/a",
    title: "Old archived",
    state: "idle",
    unread: false,
    archived: true,
    updatedAtMs: new Date(2026, 5, 1, 10).getTime(),
  };
  const columns = groupSessions(
    [archivedOld],
    { filter: "onlyArchived", showOlder: false, colLimit: 0 },
    "",
    now,
  );
  assert.equal(columns.length, 1);
  assert.equal(visibleRows(columns[0], { showOlder: false, filter: "onlyArchived" }).length, 1);
});

test("delegated child sessions nest under their parent and leave top-level lists", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const parent = {
    id: "codex:parent",
    harnessId: "codex",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/a",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    ...parent,
    id: "deepseek-harness:child",
    harnessId: "deepseek-harness",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    title: "Child",
    updatedAtMs: now - 1000,
  };
  const columns = groupSessions([parent, child], {}, "", now);
  assert.equal(columns.length, 1);
  const rows = columns[0].sections.flatMap((section) => section.rows);
  assert.deepEqual(
    rows.map((row) => row.id),
    ["codex:parent"],
  );
  assert.equal(parent.children.length, 1);
  assert.equal(parent.children[0].id, "deepseek-harness:child");

  const second = groupSessions([parent, child], {}, "", now);
  assert.equal(second[0].sections.flatMap((section) => section.rows)[0].children.length, 1);
});

test("a scratch-hidden parent with a visible child is promoted into the child column", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const parent = {
    id: "deepseek-harness:parent",
    harnessId: "deepseek-harness",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/private/tmp/scratch-parent",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "codex:child",
    harnessId: "codex",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: "/Users/me/Develop/project/child",
    title: "Child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 1000,
  };
  const columns = groupSessions([parent, child], { hideScratch: true }, "", now);
  assert.equal(columns.length, 1);
  assert.equal(columns[0].key, "/Users/me/Develop/project/child");
  const rows = columns[0].sections.flatMap((section) => section.rows);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, parent.id);
  assert.equal(parent.groupCwd, "/Users/me/Develop/project/child");
  assert.equal(parent.children.length, 1);
});

test("scratch child threads stay nested under a visible parent", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const parent = {
    id: "codex:parent",
    harnessId: "codex",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/Users/me/Develop/project/x",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "deepseek-harness:child",
    harnessId: "deepseek-harness",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: "/tmp/task",
    title: "Child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 1000,
  };
  const columns = groupSessions([parent, child], { hideScratch: true }, "", now);
  assert.equal(columns.length, 1);
  assert.equal(columns[0].key, "/Users/me/Develop/project/x");
  assert.deepEqual(
    columns[0].sections.flatMap((section) => section.rows).map((row) => row.id),
    [parent.id],
  );
  assert.equal(parent.children.length, 1);
  assert.equal(parent.children[0].id, child.id);
});

test("cross-workspace delegated children nest under their parent", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const workspaces = [
    { path: "/Users/me/App", title: "App" },
    { path: "/Users/me/Lib", title: "Lib" },
  ];
  const parent = {
    id: "codex:parent",
    harnessId: "codex",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/Users/me/App",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "codex:child",
    harnessId: "codex",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: "/Users/me/Lib",
    title: "Child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 1000,
  };
  const columns = groupSessions([parent, child], { workspaces, hideScratch: true }, "", now);
  assert.deepEqual(
    columns.map((column) => column.key),
    ["/Users/me/App"],
  );
  assert.equal(parent.children.length, 1);
  assert.equal(parent.children[0].id, child.id);
});

test("workspace session membership overrides a stale cwd", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const workspaces = [{ path: "/Users/me/New", title: "New", sessionIds: ["host-1"] }];
  const session = {
    id: "zcode:sess_1",
    harnessId: "zcode",
    nativeId: "sess_1",
    hostThreadId: "host-1",
    cwd: "/Users/me/Old",
    title: "Moved",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const columns = groupSessions([session], { workspaces }, "", now);
  assert.equal(columns.length, 1);
  assert.equal(columns[0].key, "/Users/me/New");
  assert.equal(columns[0].name, "New");
});

test("parents sort and section by the latest child update", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const parent = {
    id: "deepseek-harness:parent",
    harnessId: "deepseek-harness",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/Users/me/Develop/project/x",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now - 30 * 3600 * 1000,
  };
  const child = {
    id: "deepseek-harness:child",
    harnessId: "deepseek-harness",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: "/Users/me/Develop/project/x",
    title: "Child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 10 * 60 * 1000,
  };
  const other = {
    ...parent,
    id: "codex:other",
    nativeId: "other",
    hostThreadId: "host-other",
    title: "Other",
    updatedAtMs: now - 4 * 3600 * 1000,
  };
  const columns = groupSessions([parent, child, other], { hideScratch: true }, "", now);
  assert.equal(columns.length, 1);
  const rows = columns[0].sections.find((section) => section.id === "today").rows;
  assert.deepEqual(
    rows.map((row) => row.id),
    [parent.id, other.id],
  );
  assert.equal(sectionFor(parent, now), "today");
});

test("a child unread moves its parent group into the unread section", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const parent = {
    id: "deepseek-harness:parent",
    harnessId: "deepseek-harness",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/Users/me/Develop/project/x",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "deepseek-harness:child",
    harnessId: "deepseek-harness",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: "/Users/me/Develop/project/x",
    title: "Child",
    state: "idle",
    unread: true,
    updatedAtMs: now - 1000,
  };
  const columns = groupSessions([parent, child], { hideScratch: true }, "", now);
  const unread = columns[0].sections.find((section) => section.id === "unread");
  assert.deepEqual(
    unread.rows.map((row) => row.id),
    [parent.id],
  );
  assert.equal(parent.children[0].id, child.id);
  assert.equal(sectionFor(parent, now), "unread");
});

test("recent mode orders columns by the latest effective update", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const workspaces = [
    { path: "/Users/me/A", title: "A" },
    { path: "/Users/me/B", title: "B" },
  ];
  const a = {
    id: "codex:a",
    harnessId: "codex",
    nativeId: "a",
    cwd: "/Users/me/A",
    title: "A thread",
    state: "idle",
    unread: false,
    updatedAtMs: now - 10 * 3600 * 1000,
  };
  const b = {
    id: "codex:b",
    harnessId: "codex",
    nativeId: "b",
    cwd: "/Users/me/B",
    title: "B thread",
    state: "idle",
    unread: false,
    updatedAtMs: now - 3600 * 1000,
  };
  const columns = groupSessions(
    [a, b],
    {
      workspaces,
      hideScratch: true,
      sort: "recent",
    },
    "",
    now,
  );
  assert.deepEqual(
    columns.map((column) => column.key),
    ["/Users/me/B", "/Users/me/A"],
  );
});

test("pinned children stay nested and also appear as a pinned copy", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const parent = {
    id: "deepseek-harness:parent",
    harnessId: "deepseek-harness",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/Users/me/Develop/project/x",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "deepseek-harness:child",
    harnessId: "deepseek-harness",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: "/Users/me/Develop/project/x",
    title: "Child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 1000,
  };
  const columns = groupSessions(
    [parent, child],
    { hideScratch: true, threadPins: [child.id] },
    "",
    now,
  );
  const pinned = columns[0].sections.find((section) => section.id === "pinned");
  assert.deepEqual(
    pinned.rows.map((row) => row.sourceId),
    [child.id],
  );
  assert.equal(pinned.rows[0].id, `${child.id}#pin-copy`);
  assert.equal(pinned.rows[0].pinCopy, true);
  assert.equal(parent.children[0].id, child.id);
  assert.equal(columns[0].total, 2);
});

test("hidden projects use the effective workspace key and status filters use subtree state", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const workspaces = [{ path: "/Users/me/New", title: "New", sessionIds: ["host-1"] }];
  const moved = {
    id: "zcode:sess_1",
    harnessId: "zcode",
    nativeId: "sess_1",
    hostThreadId: "host-1",
    cwd: "/Users/me/Old",
    title: "Moved",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  assert.equal(
    groupSessions([moved], { workspaces, hidden: ["/Users/me/New"] }, "", now).length,
    0,
  );
  assert.equal(
    groupSessions([moved], { workspaces, hidden: ["/Users/me/Old"] }, "", now).length,
    0,
  );

  const parent = {
    id: "codex:parent",
    harnessId: "codex",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/Users/me/App",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "codex:child",
    harnessId: "codex",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: "/Users/me/Other",
    title: "Child",
    state: "running",
    unread: false,
    updatedAtMs: now,
  };
  const hiddenChild = groupSessions([parent, child], { hidden: ["/Users/me/Other"] }, "", now);
  assert.equal(hiddenChild.length, 1);
  assert.equal(hiddenChild[0].sections[0].id, "today");
  assert.equal(parent.subtreeState, "idle");

  const unreadChild = { ...child, state: "idle", unread: true };
  const filtered = groupSessions([parent, unreadChild], { status: "unread" }, "", now);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].sections[0].id, "unread");
  assert.equal(filtered[0].sections[0].rows[0].id, parent.id);

  const searched = groupSessions([parent, unreadChild], {}, "Parent", now);
  assert.equal(searched[0].sections[0].id, "unread");
  assert.equal(searched[0].sections[0].rows[0].children[0].id, unreadChild.id);
});

test("search and status filters retain the complete matching conversation tree", () => {
  const base = { cwd: "/demo", state: "idle", updatedAtMs: Date.now() };
  const rows = [
    { ...base, id: "group:room", title: "Room", isGroup: true },
    { ...base, id: "member", hostThreadId: "member", title: "Member", parentThreadId: "group:room", groupMember: true },
    { ...base, id: "child", hostThreadId: "child", title: "Needle", parentThreadId: "member", state: "running" },
    { ...base, id: "other", title: "Other", parentThreadId: "member" },
    { ...base, id: "unrelated", title: "Unrelated" },
  ];
  for (const [settings, query] of [
    [{}, "Member"],
    [{}, "Needle"],
    [{ activityOnly: true }, ""],
    [{ status: "running" }, ""],
    [{ statuses: ["running"] }, ""],
  ]) {
    const columns = groupSessions(rows, settings, query);
    const parent = columns.flatMap((column) => column.sections.flatMap((section) => section.rows))[0];
    assert.equal(parent.id, "group:room");
    assert.equal(parent.children[0].id, "member");
    assert.deepEqual(parent.children[0].children.map((child) => child.id).sort(), ["child", "other"]);
    assert.equal(columns[0].total, 4);
  }
});

test("section labels use the effective update date and windows scratch paths are hidden", () => {
  const now = new Date(2026, 5, 16, 12).getTime();
  const old = new Date(2026, 5, 10, 10).getTime();
  const label = sectionLabel(
    "zh-CN",
    "today",
    { updatedAtMs: old, effectiveUpdatedAtMs: now },
    now,
  );
  assert.ok(label.includes("今天"));
  assert.ok(isScratchCwd("C:\\Users\\me\\AppData\\Local\\Temp\\board"));
  assert.ok(isScratchCwd("C:\\Users\\me\\Documents\\Codex\\2026-12-10\\new-chat"));
  assert.equal(isScratchCwd("/Users/me/Develop/project/worktrees/feature"), false);
});

test("explicit workspace assignment wins over scratch child promotion", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const codexPath = "/Users/me/Develop/project/codex-host";
  const testPath = "/Users/me/Desktop/test";
  const parent = {
    id: "deepseek-harness:parent",
    harnessId: "deepseek-harness",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/Users/me/Documents/Codex/2026-12-10/dsh-pi-thread",
    groupCwd: codexPath,
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const testChild = {
    id: "deepseek-harness:test-child",
    harnessId: "deepseek-harness",
    nativeId: "test-child",
    hostThreadId: "host-test-child",
    parentThreadId: "host-parent",
    cwd: testPath,
    title: "Test child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 1000,
  };
  const codexChild = {
    id: "deepseek-harness:codex-child",
    harnessId: "deepseek-harness",
    nativeId: "codex-child",
    hostThreadId: "host-codex-child",
    parentThreadId: "host-parent",
    cwd: codexPath,
    title: "Codex child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 2000,
  };
  const workspaces = [
    { path: testPath, title: "test" },
    { path: codexPath, title: "codex-host" },
  ];
  const columns = groupSessions(
    [parent, testChild, codexChild],
    { workspaces, hideScratch: true, defaultWorkspace: true },
    "",
    now,
  );
  assert.deepEqual(
    columns.map((column) => column.key),
    [codexPath],
  );
  assert.equal(parent.groupCwd, codexPath);
  assert.deepEqual(
    (parent.children || []).map((child) => child.id).sort(),
    [codexChild.id, testChild.id],
  );
});

test("workspace registry membership wins over scratch child promotion", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const codexPath = "/Users/me/Develop/project/codex-host";
  const testPath = "/Users/me/Desktop/test";
  const parent = {
    id: "deepseek-harness:parent",
    harnessId: "deepseek-harness",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/Users/me/Documents/Codex/2026-12-10/dsh-pi-thread",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "deepseek-harness:child",
    harnessId: "deepseek-harness",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: testPath,
    title: "Child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 1000,
  };
  const workspaces = [
    { path: testPath, title: "test" },
    { path: codexPath, title: "codex-host", sessionIds: ["host-parent"] },
  ];
  const columns = groupSessions(
    [parent, child],
    { workspaces, hideScratch: true, defaultWorkspace: true },
    "",
    now,
  );
  assert.deepEqual(
    columns.map((column) => column.key),
    [codexPath],
  );
  assert.equal(parent.groupCwd, undefined);
});

test("an active scratch parent follows its child into the child project", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const parent = {
    id: "deepseek-harness:parent",
    harnessId: "deepseek-harness",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/private/tmp/scratch-parent",
    title: "Parent",
    state: "running",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "qoder:child",
    harnessId: "qoder",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: "/Users/me/Develop/project/real",
    title: "Child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 1000,
  };
  const columns = groupSessions([parent, child], { hideScratch: true }, "", now);
  assert.deepEqual(
    columns.map((column) => column.key),
    ["/Users/me/Develop/project/real"],
  );
  assert.equal(parent.groupCwd, "/Users/me/Develop/project/real");
  assert.equal(parent.children[0].id, child.id);
  groupSessions([parent], { hideScratch: false }, "", now);
  assert.equal(parent.groupCwd, undefined);
});

test("parentThreadId aliases nest children and bubble subtree state", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const parent = {
    id: "codex:parent-native",
    harnessId: "codex",
    nativeId: "parent-native",
    hostThreadId: "host-parent",
    cwd: "/Users/me/App",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now - 30 * 60 * 1000,
  };
  const makeChild = (id, nativeId, parentThreadId) => ({
    id,
    harnessId: "deepseek-harness",
    nativeId,
    hostThreadId: `host-${nativeId}`,
    parentThreadId,
    cwd: "/Users/me/App",
    title: nativeId,
    state: "running",
    unread: false,
    updatedAtMs: now - 1000,
  });
  const nativeChild = makeChild(
    "deepseek-harness:child-native",
    "child-native",
    "parent-native",
  );
  const columns = groupSessions([parent, nativeChild], {}, "", now);
  assert.equal(columns.length, 1);
  const topRows = columns[0].sections.flatMap((section) => section.rows);
  assert.deepEqual(
    topRows.map((row) => row.id),
    [parent.id],
  );
  assert.equal(parent.children.length, 1);
  assert.equal(parent.children[0].id, nativeChild.id);
  assert.equal(parent.effectiveUpdatedAtMs, nativeChild.updatedAtMs);
  assert.equal(parent.subtreeState, "running");

  const idChild = makeChild(
    "deepseek-harness:child-id",
    "child-id",
    "codex:parent-native",
  );
  const second = groupSessions([parent, idChild], {}, "", now);
  assert.equal(second[0].sections.flatMap((section) => section.rows)[0].children[0].id, idChild.id);
});


test("workspace titles participate in session search", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const workspaces = [
    {
      path: "/Users/me/Develop/project/codex-host",
      title: "Codex Host Project",
      sessionIds: ["host-1"],
    },
    { path: "/Users/me/Other", title: "Other Project", sessionIds: [] },
  ];
  const session = {
    id: "zcode:sess_1",
    harnessId: "zcode",
    nativeId: "sess_1",
    hostThreadId: "host-1",
    cwd: "/Users/me/Stale",
    title: "Unrelated title",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  assert.equal(
    filterSessions([session], { workspaces }, "codex host project").length,
    1,
  );
  assert.equal(
    filterSessions([{ ...session, cwd: "/Users/me/Other" }], { workspaces }, "other project").length,
    1,
  );
  assert.equal(filterSessions([session], { workspaces }, "missing project").length, 0);
});

test("stale groupCwd does not hide scratch parents from child promotion", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const childPath = "/Users/me/Develop/project/child";
  const workspaces = [{ path: childPath, title: "child", sessionIds: [] }];
  const parent = {
    id: "deepseek-harness:parent",
    harnessId: "deepseek-harness",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/private/tmp/scratch-parent",
    groupCwd: "/Users/me/Old",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "codex:child",
    harnessId: "codex",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: childPath,
    title: "Child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 1000,
  };
  const columns = groupSessions(
    [parent, child],
    { workspaces, hideScratch: true, defaultWorkspace: true },
    "",
    now,
  );
  assert.deepEqual(
    columns.map((column) => column.key),
    [childPath],
  );
  assert.equal(parent.groupCwd, childPath);
  assert.equal(parent.children[0].id, child.id);
});

test("a scratch child with registered workspace membership pulls its parent along", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const registeredPath = "/Users/me/Develop/project/registered";
  const workspaces = [
    { path: registeredPath, title: "registered", sessionIds: ["host-child"] },
  ];
  const parent = {
    id: "deepseek-harness:parent",
    harnessId: "deepseek-harness",
    nativeId: "parent",
    hostThreadId: "host-parent",
    cwd: "/private/tmp/scratch-parent",
    title: "Parent",
    state: "idle",
    unread: false,
    updatedAtMs: now,
  };
  const child = {
    id: "deepseek-harness:child",
    harnessId: "deepseek-harness",
    nativeId: "child",
    hostThreadId: "host-child",
    parentThreadId: "host-parent",
    cwd: "/private/tmp/scratch-child",
    title: "Child",
    state: "idle",
    unread: false,
    updatedAtMs: now - 1000,
  };
  const columns = groupSessions(
    [parent, child],
    { workspaces, hideScratch: true, defaultWorkspace: true },
    "",
    now,
  );
  assert.deepEqual(
    columns.map((column) => column.key),
    [registeredPath],
  );
  assert.equal(parent.groupCwd, registeredPath);
});

test("status filters preserve parent-child structure for legacy and multi-select statuses", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const base = {
    harnessId: "codex",
    cwd: "/Users/me/Develop/project/demo",
    archived: false,
    updatedAtMs: now,
    createdAtMs: now,
  };
  const makeRows = () => [
    {
      ...base,
      id: "codex:parent",
      hostThreadId: "host-parent",
      threadId: "host-parent",
      nativeId: "parent",
      title: "Parent",
      state: "idle",
      unread: false,
    },
    {
      ...base,
      id: "codex:child",
      hostThreadId: "host-child",
      threadId: "host-child",
      nativeId: "child",
      parentThreadId: "host-parent",
      title: "Child",
      state: "idle",
      unread: true,
      updatedAtMs: now - 1000,
    },
  ];
  for (const settings of [{ status: "unread" }, { statuses: ["unread"] }]) {
    const columns = groupSessions(makeRows(), { ...settings, hideScratch: true }, "", now);
    assert.equal(columns.length, 1);
    const rows = columns[0].sections.flatMap((section) => section.rows);
    assert.deepEqual(
      rows.map((row) => row.id),
      ["codex:parent"],
    );
    assert.equal(rows[0].children[0].id, "codex:child");
    assert.equal(columns[0].total, 2);
  }

  const scratchParent = {
    ...base,
    id: "codex:scratch",
    hostThreadId: "host-scratch",
    threadId: "host-scratch",
    nativeId: "scratch",
    cwd: "/private/tmp/scratch-parent",
    title: "Scratch Parent",
    state: "idle",
    unread: false,
  };
  const scratchChild = {
    ...base,
    id: "codex:real-child",
    hostThreadId: "host-real-child",
    threadId: "host-real-child",
    nativeId: "real-child",
    parentThreadId: "host-scratch",
    cwd: "/Users/me/Develop/project/child",
    title: "Real Child",
    state: "idle",
    unread: true,
    updatedAtMs: now - 1000,
  };
  const scratchColumns = groupSessions(
    [scratchParent, scratchChild],
    { statuses: ["unread"], hideScratch: true },
    "",
    now,
  );
  assert.equal(scratchColumns.length, 1);
  assert.equal(scratchColumns[0].key, "/Users/me/Develop/project/child");
  const scratchRows = scratchColumns[0].sections.flatMap((section) => section.rows);
  assert.deepEqual(
    scratchRows.map((row) => row.id),
    ["codex:scratch"],
  );
  assert.equal(scratchRows[0].children[0].id, "codex:real-child");
  assert.equal(scratchColumns[0].total, 2);
});

test("onlyGroups keeps delegated descendants of group members", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const base = {
    harnessId: "codex",
    cwd: "/Users/me/Demo",
    state: "idle",
    unread: false,
    archived: false,
    updatedAtMs: now,
    createdAtMs: now,
  };
  const makeRows = () => [
    {
      ...base,
      id: "group:room",
      hostThreadId: "group:room",
      threadId: "group:room",
      nativeId: "room",
      title: "Room",
      isGroup: true,
    },
    {
      ...base,
      id: "codex:member",
      hostThreadId: "member",
      threadId: "member",
      nativeId: "member",
      title: "Member",
      parentThreadId: "group:room",
      groupMember: true,
      groupParentId: "group:room",
    },
    {
      ...base,
      id: "codex:delegated",
      hostThreadId: "delegated",
      threadId: "delegated",
      nativeId: "delegated",
      title: "Delegated",
      parentThreadId: "member",
    },
  ];
  const columns = groupSessions(
    makeRows(),
    { onlyGroups: true, filter: "hideArchived", status: "all", threadPins: [] },
    "",
    now,
  );
  assert.equal(columns.length, 1);
  const rows = columns[0].sections.flatMap((section) => section.rows);
  assert.deepEqual(
    rows.map((row) => row.id),
    ["group:room"],
  );
  assert.equal(rows[0].children[0].id, "codex:member");
  assert.equal(rows[0].children[0].children[0].id, "codex:delegated");
  assert.equal(columns[0].total, 3);

  const regular = groupSessions(
    makeRows(),
    { onlyRegular: true, filter: "hideArchived", status: "all", threadPins: [] },
    "",
    now,
  );
  assert.equal(regular.length, 0);
});

test("activity-only filtering ignores session-type filters", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const rows = [
    {
      id: "idle",
      harnessId: "codex",
      cwd: "/a",
      title: "Idle",
      state: "idle",
      unread: false,
      updatedAtMs: now,
    },
    {
      id: "run",
      harnessId: "codex",
      cwd: "/a",
      title: "Running",
      state: "running",
      unread: false,
      updatedAtMs: now,
    },
  ];
  const settings = {
    activityOnly: true,
    onlyRegular: true,
  };
  assert.deepEqual(
    filterSessions(rows, settings).map((row) => row.id),
    ["run"],
  );
  assert.deepEqual(
    filterSessions(rows, { activityOnly: true, onlyPinned: true }).map((row) => row.id),
    ["run"],
  );
  assert.deepEqual(
    filterSessions(rows, { onlyRegular: true }).map((row) => row.id),
    ["idle", "run"],
  );
});
