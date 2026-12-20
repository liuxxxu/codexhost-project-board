import path from "node:path";
import { expandHome, walkTranscripts } from "./common.mjs";
import { codexAdapter } from "./codex.mjs";
import { dshAdapter } from "./dsh.mjs";
import { grokAdapter } from "./grok.mjs";
import { hostAdapter } from "./host.mjs";
import { kiroAdapter } from "./kiro.mjs";
import { readJsonlSession } from "./jsonl.mjs";

function transcriptAdapter({ id, name, root, format, envKey }) {
  return {
    id,
    name,
    describe({ home, env }) {
      return [expandHome(env?.[envKey] || root(home), home)];
    },
    async discover({ home, env, sources }) {
      const directory = expandHome(env?.[envKey] || root(home), home);
      const files = await walkTranscripts(directory, 2);
      const records = [];
      for (const file of files) {
        const item = await readJsonlSession(file, id, format);
        if (item) {
          records.push(item);
        }
      }
      sources.push({ adapter: id, root: directory, count: records.length });
      return records;
    },
  };
}

const claudeAdapter = transcriptAdapter({
  id: "claude-code",
  name: "Claude Code",
  root: (home) => path.join(home, ".claude/projects"),
  envKey: "CLAUDE_CONFIG_DIR",
  format: "claude",
});

claudeAdapter.describe = ({ home, env }) => {
  const base = expandHome(env?.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), home);
  return [path.join(base, "projects")];
};
claudeAdapter.discover = async ({ home, env, sources }) => {
  const base = expandHome(env?.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), home);
  const directory = path.join(base, "projects");
  const files = await walkTranscripts(directory, 2);
  const records = [];
  for (const file of files) {
    const item = await readJsonlSession(file, "claude-code", "claude");
    if (item) {
      records.push(item);
    }
  }
  sources.push({ adapter: "claude-code", root: directory, count: records.length });
  return records;
};

const qoderAdapter = transcriptAdapter({
  id: "qoder",
  name: "Qoder",
  root: (home) => path.join(home, ".qoder/projects"),
  format: "claude",
});
qoderAdapter.describe = ({ home, env }) => {
  const base = expandHome(env?.QODER_HOME || path.join(home, ".qoder"), home);
  return [path.join(base, "projects")];
};
qoderAdapter.discover = async ({ home, env, sources }) => {
  const base = expandHome(env?.QODER_HOME || path.join(home, ".qoder"), home);
  const directory = path.join(base, "projects");
  const files = await walkTranscripts(directory, 2);
  const records = [];
  for (const file of files) {
    const item = await readJsonlSession(file, "qoder", "claude");
    if (item) {
      records.push(item);
    }
  }
  sources.push({ adapter: "qoder", root: directory, count: records.length });
  return records;
};

const codebuddyAdapter = transcriptAdapter({
  id: "codebuddy",
  name: "CodeBuddy",
  root: (home) => path.join(home, ".codebuddy/projects"),
  format: "claude",
});
codebuddyAdapter.describe = ({ home, env }) => {
  const base = expandHome(env?.CODEBUDDY_CONFIG_DIR || path.join(home, ".codebuddy"), home);
  return [path.join(base, "projects")];
};
codebuddyAdapter.discover = async ({ home, env, sources }) => {
  const base = expandHome(env?.CODEBUDDY_CONFIG_DIR || path.join(home, ".codebuddy"), home);
  const directory = path.join(base, "projects");
  const files = await walkTranscripts(directory, 2);
  const records = [];
  for (const file of files) {
    const item = await readJsonlSession(file, "codebuddy", "claude");
    if (item) {
      records.push(item);
    }
  }
  sources.push({ adapter: "codebuddy", root: directory, count: records.length });
  return records;
};

const piAdapter = transcriptAdapter({
  id: "pi",
  name: "Pi",
  root: (home) => path.join(home, ".pi/agent/sessions"),
  envKey: "PI_CODING_AGENT_SESSION_DIR",
  format: "pi",
});

const ompAdapter = transcriptAdapter({
  id: "omp",
  name: "OMP",
  root: (home) => path.join(home, ".omp/agent/sessions"),
  envKey: "OMP_SESSION_DIR",
  format: "omp",
});

export const adapters = [
  codexAdapter,
  hostAdapter,
  dshAdapter,
  claudeAdapter,
  qoderAdapter,
  codebuddyAdapter,
  piAdapter,
  ompAdapter,
  grokAdapter,
  kiroAdapter,
];

export const unsupported = [
  {
    id: "antigravity",
    reason:
      "Native sessions live in an encrypted protobuf database; not readable without Antigravity's runtime.",
  },
  {
    id: "copilot",
    reason:
      "GitHub Copilot CLI keeps no portable transcript on disk (session-state only holds live-operation locks).",
  },
  {
    id: "cursor-cli",
    reason:
      "ACP sessions store turns in a protobuf SQLite store; metadata alone does not yield a title.",
  },
  { id: "devin", reason: "Cloud-only sessions; no local transcript store." },
  { id: "doubao", reason: "Cloud-only sessions; no local transcript store." },
  { id: "hermes", reason: "Gateway-owned sessions; no local transcript store." },
  {
    id: "kimi-code",
    reason:
      "Session index exists only after a Kimi session is created; this machine has no Kimi store.",
  },
  { id: "minimax-code", reason: "Cloud-only sessions; no local transcript store." },
  {
    id: "opencode",
    reason: "Sessions are served by a local server's storage; no stable read-only transcript path.",
  },
  { id: "qwen-code", reason: "No local transcript store on this machine." },
  {
    id: "workbuddy",
    reason: "Native session history is not exposed on disk; only live process markers are present.",
  },
  { id: "workbuddy-cn", reason: "No local session store." },
  { id: "zcode", reason: "Cloud project sessions; no local transcript store." },
  { id: "qoder-cn", reason: "No local transcript store." },
];

export function registry() {
  const entries = adapters.map((adapter) => ({
    id: adapter.id,
    name: adapter.name,
    supported: true,
  }));
  for (const item of unsupported) {
    entries.push({ id: item.id, name: item.id, supported: false, reason: item.reason });
  }
  return entries;
}

function enabledAdapters(settings) {
  const raw = typeof settings?.sources === "string" ? settings.sources.trim() : "";
  let ids = raw
    ? raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
  if (!ids.length) {
    ids = ["codex"];
  }
  if (settings?.includeHostThreads !== false) {
    if (!ids.includes("host")) {
      ids.push("host");
    }
  } else {
    ids = ids.filter((id) => id !== "host");
  }
  return adapters.filter((adapter) => ids.includes(adapter.id));
}

function settleWithin(promise, timeoutMs) {
  if (!(timeoutMs > 0)) {
    return Promise.resolve({ timedOut: true, value: undefined });
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({ timedOut: true, value: undefined });
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, value });
      },
      (error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({
          timedOut: false,
          value: {
            sessions: [],
            sources: [{ adapter: "", error: String(error?.message || error) }],
          },
        });
      },
    );
  });
}

export async function discoverAll({ home, env, settings = {}, timeoutMs = 5000, deadline }) {
  const selected = enabledAdapters(settings);
  const absoluteDeadline =
    typeof deadline === "number" && Number.isFinite(deadline) ? deadline : Date.now() + timeoutMs;
  const results = new Array(selected.length);
  const dispatched = new Set();
  const unfinished = [];
  const concurrency = Math.min(3, selected.length);
  let next = 0;
  const run = async () => {
    while (next < selected.length) {
      if (Date.now() >= absoluteDeadline) {
        break;
      }
      const index = next;
      next += 1;
      dispatched.add(index);
      const adapter = selected[index];
      const bucket = [];
      const work = Promise.resolve()
        .then(() => adapter.discover({ home, env, settings, sources: bucket }))
        .then(
          (sessions) => ({ sessions, sources: bucket }),
          (error) => ({
            sessions: [],
            sources: [{ adapter: adapter.id, error: String(error?.message || error) }],
          }),
        );
      const remaining = absoluteDeadline - Date.now();
      const outcome = await settleWithin(work, remaining);
      if (outcome.timedOut) {
        unfinished.push(adapter.id);
        results[index] = {
          sessions: [],
          sources: [{ adapter: adapter.id, error: "Timed out after snapshot budget" }],
        };
      } else {
        results[index] = outcome.value;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, run));
  for (let index = 0; index < selected.length; index += 1) {
    if (dispatched.has(index)) {
      continue;
    }
    const adapter = selected[index];
    unfinished.push(adapter.id);
    results[index] = {
      sessions: [],
      sources: [{ adapter: adapter.id, error: "Skipped: snapshot budget exhausted" }],
    };
  }
  const sessions = [];
  const sources = [];
  for (const result of results) {
    if (!result) {
      continue;
    }
    sessions.push(...result.sessions);
    sources.push(...result.sources);
  }
  return {
    sessions,
    sources,
    unfinished,
    remainingMs: Math.max(0, absoluteDeadline - Date.now()),
  };
}

function safeRoots(adapter, args) {
  try {
    const roots = adapter.describe(args);
    return Array.isArray(roots) ? roots : [];
  } catch {
    return [];
  }
}

export async function probe({
  home,
  env = process.env,
  settings = {},
  timeoutMs = 7000,
  deadline,
}) {
  const absoluteDeadline =
    typeof deadline === "number" && Number.isFinite(deadline) ? deadline : Date.now() + timeoutMs;
  const report = new Array(adapters.length);
  const concurrency = Math.min(3, adapters.length);
  let next = 0;
  const run = async () => {
    while (next < adapters.length) {
      if (Date.now() >= absoluteDeadline) {
        break;
      }
      const index = next;
      next += 1;
      const adapter = adapters[index];
      const base = {
        id: adapter.id,
        name: adapter.name,
        roots: safeRoots(adapter, { home, env, settings }),
      };
      const bucket = [];
      const remaining = absoluteDeadline - Date.now();
      const work = Promise.resolve()
        .then(() => adapter.discover({ home, env, settings, sources: bucket }))
        .then(
          (sessions) => ({ ok: true, sessions }),
          (error) => ({ ok: false, error: String(error?.message || error) }),
        );
      const outcome = await settleWithin(work, remaining);
      if (outcome.timedOut) {
        report[index] = { ...base, error: "Timed out after probe budget", budgetExhausted: true };
      } else if (!outcome.value.ok) {
        report[index] = { ...base, error: outcome.value.error };
      } else {
        const sessions = outcome.value.sessions;
        report[index] = {
          ...base,
          count: sessions.length,
          sample: sessions.slice(0, 3),
          fields: sessions[0] ? Object.keys(sessions[0]) : [],
        };
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, run));
  for (let index = 0; index < adapters.length; index += 1) {
    if (report[index]) {
      continue;
    }
    const adapter = adapters[index];
    report[index] = {
      id: adapter.id,
      name: adapter.name,
      roots: safeRoots(adapter, { home, env, settings }),
      error: "Skipped: probe budget exhausted",
      budgetExhausted: true,
    };
  }
  const entries = report.filter(Boolean);
  for (const item of unsupported) {
    entries.push({ id: item.id, supported: false, reason: item.reason });
  }
  return entries;
}
