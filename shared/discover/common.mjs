import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

export const MAX_TRANSCRIPT_BYTES = 8 * 1024 * 1024;

export function expandHome(value, home) {
  if (!value) {
    return "";
  }
  if (value === "~") {
    return home;
  }
  if (value.startsWith("~/")) {
    return path.join(home, value.slice(2));
  }
  return path.resolve(value);
}

export async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

export async function readText(file, limit = MAX_TRANSCRIPT_BYTES) {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > limit) {
      return null;
    }
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

export function parseJsonLines(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      rows.push(JSON.parse(line));
    } catch {
      // Transcripts are append-only; torn lines carry no usable data.
    }
  }
  return rows;
}

export function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

export function textContent(content) {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((part) => record(part)?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join(" ");
}

export function cleanTitle(value, limit = 120) {
  if (typeof value !== "string") {
    return "";
  }
  const text = value
    .replace(/<[^>]*>/gu, " ")
    .replace(/&lt;[^&]*&gt;/gu, " ")
    .replace(/[\s\u0000-\u001f]+/gu, " ")
    .trim();
  if (!text) {
    return "";
  }
  const chars = [...text];
  return chars.length > limit ? `${chars.slice(0, limit - 1).join("")}…` : text;
}

export function timestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return 0;
}

export function absoluteCwd(value) {
  return typeof value === "string" && path.isAbsolute(value) && !value.includes("\u0000")
    ? path.resolve(value)
    : "";
}

export async function listDirectories(directory) {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory());
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      return [];
    }
    throw error;
  }
}

export async function listFiles(directory) {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile());
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      return [];
    }
    throw error;
  }
}

export async function fileStat(file) {
  try {
    return await stat(file);
  } catch {
    return null;
  }
}

export function session({
  harnessId,
  nativeId,
  title,
  cwd,
  updatedAtMs,
  createdAtMs = 0,
  archived = false,
  gitBranch = "",
  source = "",
  pinned = false,
}) {
  return {
    id: `${harnessId}:${nativeId}`,
    nativeId,
    harnessId,
    title: cleanTitle(title || "", 120),
    cwd: cwd || "",
    updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
    createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : 0,
    archived: Boolean(archived),
    gitBranch: typeof gitBranch === "string" ? gitBranch.slice(0, 120) : "",
    source,
    pinned: Boolean(pinned),
  };
}

export async function walkTranscripts(root, depth = 2) {
  const files = [];
  async function visit(directory, level) {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory() && level > 0) {
        await visit(full, level - 1);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        files.push(full);
      }
    }
  }
  await visit(root, depth);
  return files;
}
