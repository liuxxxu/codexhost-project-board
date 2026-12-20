import path from "node:path";
import { listFiles, readJson, readText, session, timestampMs } from "./common.mjs";

export const dshAdapter = {
  id: "deepseek-harness",
  name: "DeepSeek Harness",
  describe({ home }) {
    return [
      path.join(home, ".dsh/storages/session_projcache/sessions"),
      path.join(home, ".dsh/storages/workspace.json"),
    ];
  },
  async discover({ home, sources }) {
    const directory = path.join(home, ".dsh/storages/session_projcache/sessions");
    const workspace = await readJson(path.join(home, ".dsh/storages/workspace.json"));
    const archivedIds = new Set(
      Array.isArray(workspace?.global?.archivedSessionIds)
        ? workspace.global.archivedSessionIds
        : [],
    );
    const pinnedIds = new Set(
      Array.isArray(workspace?.global?.pinnedSessionIds) ? workspace.global.pinnedSessionIds : [],
    );
    const records = [];
    const files = await listFiles(directory);
    for (const entry of files) {
      if (!entry.name.endsWith(".json")) {
        continue;
      }
      const file = path.join(directory, entry.name);
      const text = await readText(file, 4 * 1024 * 1024);
      let value;
      try {
        value = text ? JSON.parse(text) : null;
      } catch {
        value = null;
      }
      const record = value?.record;
      if (!record || typeof record !== "object") {
        continue;
      }
      const base = entry.name.replace(/\.json$/u, "");
      const nativeId = `session-${base}`;
      const identity = record.identity || {};
      const rows = record.rows || {};
      const title = rows.title?.val || rows.titleInput?.val?.first?.text || "";
      const lastPrompt = timestampMs(rows.sessionListMetadata?.val?.lastPromptAt);
      const createdAt = timestampMs(identity.createdAt);
      records.push(
        session({
          harnessId: "deepseek-harness",
          nativeId,
          title,
          cwd: identity.cwd || "",
          updatedAtMs: lastPrompt || createdAt,
          createdAtMs: createdAt,
          archived: archivedIds.has(nativeId),
          source: "projcache",
          pinned: pinnedIds.has(nativeId),
        }),
      );
    }
    sources.push({
      adapter: "deepseek-harness",
      root: directory,
      count: records.length,
      archived: archivedIds.size,
    });
    return records;
  },
};
