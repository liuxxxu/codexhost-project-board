import path from "node:path";
import {
  cleanTitle,
  fileStat,
  listDirectories,
  parseJsonLines,
  readJson,
  readText,
  record,
  session,
  textContent,
  timestampMs,
} from "./common.mjs";

export const kiroAdapter = {
  id: "kiro-cli",
  name: "Kiro",
  describe({ home }) {
    return [path.join(home, ".kiro/sessions")];
  },
  async discover({ home, sources }) {
    const root = path.join(home, ".kiro/sessions");
    const records = [];
    for (const workspace of await listDirectories(root)) {
      if (workspace.name === "cli") {
        continue;
      }
      for (const child of await listDirectories(path.join(root, workspace.name))) {
        const directory = path.join(root, workspace.name, child.name);
        const meta = await readJson(path.join(directory, "session.json"));
        const messageText = await readText(path.join(directory, "messages.jsonl"), 4 * 1024 * 1024);
        if (!meta || meta.id !== child.name || !messageText) {
          continue;
        }
        const workspacePath = Array.isArray(meta.workspacePaths) ? meta.workspacePaths[0] : "";
        if (typeof workspacePath !== "string" || !path.isAbsolute(workspacePath)) {
          continue;
        }
        let firstUser = "";
        for (const row of parseJsonLines(messageText)) {
          const payload = record(row)?.payload;
          if (record(payload)?.type === "user") {
            firstUser = cleanTitle(textContent(payload.content));
            if (firstUser) {
              break;
            }
          }
        }
        if (!firstUser) {
          continue;
        }
        const info = await fileStat(path.join(directory, "messages.jsonl"));
        records.push(
          session({
            harnessId: "kiro-cli",
            nativeId: meta.id,
            title: cleanTitle(meta.title) || firstUser,
            cwd: path.resolve(workspacePath),
            updatedAtMs: timestampMs(meta.lastModifiedAt) || info?.mtimeMs || 0,
            source: "session",
          }),
        );
      }
    }
    sources.push({ adapter: "kiro-cli", root, count: records.length });
    return records;
  },
};
