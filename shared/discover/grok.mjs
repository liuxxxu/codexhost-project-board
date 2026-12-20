import path from "node:path";
import {
  cleanTitle,
  listDirectories,
  readJson,
  readText,
  session,
  timestampMs,
} from "./common.mjs";

export const grokAdapter = {
  id: "grok",
  name: "Grok",
  describe({ home }) {
    return [path.join(home, ".grok/sessions")];
  },
  async discover({ home, sources }) {
    const root = path.join(home, ".grok/sessions");
    const records = [];
    for (const encoded of await listDirectories(root)) {
      const directory = path.join(root, encoded.name);
      for (const child of await listDirectories(directory)) {
        const summary = await readJson(path.join(directory, child.name, "summary.json"));
        if (!summary) {
          continue;
        }
        const info = summary.info || {};
        const updatedAt = timestampMs(summary.updated_at || summary.last_active_at);
        const title =
          cleanTitle(summary.session_summary) ||
          cleanTitle(info.title) ||
          (await firstGrokPrompt(path.join(directory, child.name, "chat_history.jsonl")));
        records.push(
          session({
            harnessId: "grok",
            nativeId: info.id || child.name,
            title,
            cwd: info.cwd || decodeDirectory(encoded.name),
            updatedAtMs: updatedAt,
            createdAtMs: timestampMs(summary.created_at),
            source: "summary",
          }),
        );
      }
    }
    sources.push({ adapter: "grok", root, count: records.length });
    return records;
  },
};

function decodeDirectory(name) {
  try {
    return decodeURIComponent(name);
  } catch {
    return "";
  }
}

async function firstGrokPrompt(file) {
  const text = await readText(file, 2 * 1024 * 1024);
  if (!text) {
    return "";
  }
  for (const line of text.split("\n")) {
    if (!line.includes('"type":"user"')) {
      continue;
    }
    try {
      const row = JSON.parse(line);
      const content = Array.isArray(row.content)
        ? row.content.map((part) => part?.text || "").join(" ")
        : String(row.content || "");
      if (!content || /^<user_info>/u.test(content.trim()) || /<system-reminder>/u.test(content)) {
        continue;
      }
      const prompt = content.match(/<user_query>([\s\S]*?)(?:<\/user_query>|$)/u)?.[1];
      const title = cleanTitle(prompt || content);
      if (title) {
        return title;
      }
    } catch {
      // Ignore torn transcript lines.
    }
  }
  return "";
}
