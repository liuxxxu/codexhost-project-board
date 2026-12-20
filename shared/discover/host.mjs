import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { cleanTitle, session } from "./common.mjs";

function timestamp(value) {
  const stamp = Date.parse(value);
  return Number.isNaN(stamp) ? 0 : stamp;
}

/**
 * Threads already managed by CodexHost (including external harnesses such as
 * DeepSeek Harness, ZCode, WorkBuddy, Pi, Claude Code, ...). The host's thread
 * store is the same source the sidebar shows, so titles and cwd are current.
 */
export const hostAdapter = {
  id: "host",
  name: "CodexHost",
  describe({ settings }) {
    const root = typeof settings?.hostDataDir === "string" ? settings.hostDataDir : "";
    return [path.join(root, "mapping-store", "threads")];
  },
  async discover({ settings, sources }) {
    const root = typeof settings?.hostDataDir === "string" ? settings.hostDataDir : "";
    const directory = path.join(root, "mapping-store", "threads");
    let files;
    try {
      files = await readdir(directory);
    } catch {
      sources.push({ adapter: "host", root: directory, count: 0 });
      return [];
    }
    const records = [];
    const seenHostThreads = new Set();
    for (const name of files) {
      if (!name.endsWith(".json")) {
        continue;
      }
      try {
        const value = JSON.parse(await readFile(path.join(directory, name), "utf8"));
        const hostThreadId = value?.hostThreadId;
        const harnessId = value?.harnessId;
        const nativeId = value?.nativeSessionRef?.nativeSessionId || hostThreadId;
        if (
          typeof hostThreadId !== "string" ||
          typeof harnessId !== "string" ||
          typeof nativeId !== "string" ||
          typeof value?.cwd !== "string"
        ) {
          continue;
        }
        if (seenHostThreads.has(hostThreadId)) {
          continue;
        }
        seenHostThreads.add(hostThreadId);
        const title = typeof value.title === "string" ? value.title : "";
        const roleSnapshot =
          value.roleSnapshot && typeof value.roleSnapshot === "object"
            ? {
                slug:
                  typeof value.roleSnapshot.slug === "string"
                    ? value.roleSnapshot.slug.slice(0, 80)
                    : "",
                name:
                  typeof value.roleSnapshot.name === "string"
                    ? value.roleSnapshot.name.slice(0, 120)
                    : "",
                avatar:
                  typeof value.roleSnapshot.avatar === "string"
                    ? value.roleSnapshot.avatar.slice(0, 120)
                    : "",
                accentColor:
                  typeof value.roleSnapshot.accentColor === "string"
                    ? value.roleSnapshot.accentColor.slice(0, 40)
                    : "",
              }
            : undefined;
        records.push({
          ...session({
            harnessId,
            nativeId,
            title: cleanTitle(title || roleSnapshot?.name || nativeId, 120),
            cwd: typeof value.cwd === "string" ? value.cwd.slice(0, 2048) : "",
            updatedAtMs: timestamp(value.updatedAt),
            createdAtMs: timestamp(value.createdAt),
            archived: value.archived === true,
            source: "host",
          }),
          hostThreadId,
          threadId: hostThreadId,
          parentThreadId: value.subagent?.parentHostThreadId || value.attachedToThreadId || "",
          ...(value.subagent && typeof value.subagent === "object" ? { subagent: true } : {}),
          ...(roleSnapshot ? { roleSnapshot } : {}),
        });
      } catch {
        // A half-written thread record is retried on the next snapshot.
      }
    }
    const ids = new Set();
    for (const record of records) {
      if (!ids.has(record.id)) {
        ids.add(record.id);
        continue;
      }
      record.id = `${record.harnessId}:${record.hostThreadId}`;
      ids.add(record.id);
    }
    sources.push({ adapter: "host", root: directory, count: records.length });
    return records;
  },
};
