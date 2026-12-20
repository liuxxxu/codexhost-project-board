import path from "node:path";
import {
  MAX_TRANSCRIPT_BYTES,
  absoluteCwd,
  cleanTitle,
  fileStat,
  parseJsonLines,
  readText,
  record,
  session,
  textContent,
  timestampMs,
} from "./common.mjs";

const sessionCache = new Map();
const MAX_CACHED_SESSIONS = 4000;

/**
 * Reads the transcript layouts shared by Claude Code, Qoder, CodeBuddy, Pi and OMP.
 * Each layout only exposes facts its native client already wrote; nothing is inferred
 * from a running process.
 */
export async function readJsonlSession(file, harnessId, format) {
  const info = await fileStat(file);
  if (!info || !info.isFile() || info.size > MAX_TRANSCRIPT_BYTES) {
    return null;
  }
  const cacheKey = `${harnessId}\u0000${format}\u0000${file}`;
  const cached = sessionCache.get(cacheKey);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return cached.item ? Object.assign({}, cached.item) : null;
  }
  const text = await readText(file, MAX_TRANSCRIPT_BYTES);
  if (!text) {
    return null;
  }
  const rows = parseJsonLines(text);
  const parsed =
    format === "pi" || format === "omp"
      ? parseTurnTranscript(rows, format)
      : parseClaudeTranscript(rows);
  let result = null;
  if (parsed && parsed.hasUser) {
    const nativeId = parsed.id || filePathId(file);
    if (nativeId) {
      result = session({
        harnessId,
        nativeId,
        title: parsed.title,
        cwd: absoluteCwd(parsed.cwd) || (await recoverDirectoryCwd(file)),
        updatedAtMs: parsed.updatedAt || info.mtimeMs,
        createdAtMs: parsed.createdAt,
        archived: false,
        source: "transcript",
      });
    }
  }
  sessionCache.set(cacheKey, {
    mtimeMs: info.mtimeMs,
    size: info.size,
    item: result ? Object.assign({}, result) : null,
  });
  if (sessionCache.size > MAX_CACHED_SESSIONS) {
    sessionCache.delete(sessionCache.keys().next().value);
  }
  return result;
}

async function recoverDirectoryCwd(file) {
  const name = path.basename(path.dirname(file));
  if (!name.startsWith("-") || name.startsWith("--")) {
    return "";
  }
  const parts = name.slice(1).split("-").filter(Boolean);
  if (!parts.length) {
    return "";
  }
  let current = `/${parts[0]}`;
  if (!(await fileStat(current))?.isDirectory()) {
    return "";
  }
  let found = "";
  async function walk(index, base) {
    if (found) {
      return true;
    }
    if (index === parts.length) {
      found = base;
      return true;
    }
    const next = parts[index];
    for (const candidate of [`${base}/${next}`, `${base}-${next}`]) {
      if ((await fileStat(candidate))?.isDirectory() && (await walk(index + 1, candidate))) {
        return true;
      }
    }
    return false;
  }
  await walk(1, current);
  return found;
}

function filePathId(file) {
  const name = file.split(/[\\/]/u).pop() || "";
  return name.replace(/\.jsonl$/u, "");
}

function parseClaudeTranscript(rows) {
  let id = "";
  let cwd = "";
  let title = "";
  let generatedTitle = "";
  let firstPrompt = "";
  let hasUser = false;
  let updatedAt = 0;
  for (const row of rows) {
    if (!record(row)) {
      continue;
    }
    if (row.isSidechain === true) {
      return null;
    }
    if (typeof row.sessionId === "string" && !id) {
      id = row.sessionId;
    }
    if (!cwd) {
      cwd = absoluteCwd(row.cwd);
    }
    const stamp = timestampMs(row.timestamp);
    if (stamp > updatedAt) {
      updatedAt = stamp;
    }
    if (row.type === "custom-title") {
      title = cleanTitle(row.customTitle || row.title);
    } else if (row.type === "ai-title") {
      generatedTitle = cleanTitle(row.aiTitle || row.title);
    } else if (row.type === "summary" && !generatedTitle) {
      generatedTitle = cleanTitle(row.summary);
    } else if (row.type === "user" && row.isMeta !== true) {
      const text = userPrompt(row);
      if (text) {
        hasUser = true;
        if (!firstPrompt) {
          firstPrompt = text;
        }
      }
    }
  }
  return { id, cwd, title: title || generatedTitle || firstPrompt, hasUser, updatedAt };
}

function userPrompt(row) {
  const message = record(row.message);
  const raw =
    typeof message?.content === "string" ? message.content : textContent(message?.content);
  if (!raw || raw.startsWith("<local-command-caveat>")) {
    return "";
  }
  const cleaned = cleanTitle(raw);
  return cleaned.startsWith("Caveat:") ? "" : cleaned;
}

function parseTurnTranscript(rows, format) {
  let header = null;
  let title = "";
  let firstPrompt = "";
  let hasUser = false;
  let updatedAt = 0;
  for (const row of rows) {
    if (!record(row)) {
      continue;
    }
    if (row.type === "session") {
      if (header) {
        return null;
      }
      header = { id: row.id, cwd: row.cwd, createdAt: timestampMs(row.timestamp) };
      continue;
    }
    if (format === "pi" && row.type === "session_info") {
      title = cleanTitle(row.name) || title;
      continue;
    }
    if (format === "omp" && row.type === "title") {
      title = cleanTitle(row.title) || title;
      continue;
    }
    const stamp = timestampMs(row.timestamp);
    if (stamp > updatedAt) {
      updatedAt = stamp;
    }
    const message = record(row.message);
    if (format === "pi" && row.type === "message" && message?.role === "user") {
      const text = cleanTitle(textContent(message.content));
      if (text) {
        hasUser = true;
        firstPrompt = firstPrompt || text;
      }
      const messageStamp = timestampMs(message.timestamp);
      if (messageStamp > updatedAt) {
        updatedAt = messageStamp;
      }
    }
    if (format === "omp" && row.type === "message" && message?.role === "user") {
      const text = cleanTitle(textContent(message.content));
      if (text) {
        hasUser = true;
        firstPrompt = firstPrompt || text;
      }
    }
  }
  if (!header || typeof header.id !== "string" || !header.id) {
    return null;
  }
  return {
    id: header.id,
    cwd: header.cwd,
    title: title || firstPrompt,
    hasUser,
    updatedAt,
    createdAt: header.createdAt,
  };
}
