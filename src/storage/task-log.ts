import fs from "node:fs/promises";
import path from "node:path";
import lockfile from "proper-lockfile";
import { taskLogDir } from "../config.js";
import { ensureDir } from "../utils/fs-atomic.js";
import { nowUtcIso } from "../utils/time.js";

const LOG_FILENAME = /^\d{4}-\d{2}-\d{2}\.log$/;

export interface ParsedTaskLogLine {
  at: string;
  sender?: string;
  message: string;
}

/**
 * 与 appendTaskLogLine 写入格式对称：`[ISO] message` 或 `[ISO] sender message`
 *（sender 须匹配 user:|agent:|system: 前缀）。
 */
export function parseTaskLogLine(line: string): ParsedTaskLogLine | null {
  const trimmed = line.trimEnd();
  if (!trimmed) return null;
  const m = trimmed.match(/^\[([^\]]+)\]\s+(.*)$/);
  if (!m) return null;
  const at = m[1]!;
  const rest = m[2]!;
  const tok = rest.match(/^((?:user|agent|system):[^\s]+)\s+(.*)$/);
  if (tok) {
    return { at, sender: tok[1], message: tok[2] ?? "" };
  }
  return { at, message: rest };
}

export async function readTaskLogTail(params: {
  workspaceRoot: string;
  taskId: string;
  /** 仅读某日 YYYY-MM-DD.log */
  date?: string;
  tailLines: number;
  senderFilter?: string;
}): Promise<{ text: string; entries: ParsedTaskLogLine[]; emptyReason?: string }> {
  const dir = taskLogDir(params.workspaceRoot, params.taskId);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (e: unknown) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === "ENOENT") {
      return {
        text: "",
        entries: [],
        emptyReason: "尚无日志目录（可先 /task log 追加）",
      };
    }
    throw e;
  }

  let files: string[];
  if (params.date) {
    files = [`${params.date}.log`];
  } else {
    files = names.filter((f) => LOG_FILENAME.test(f)).sort();
  }

  const rawLines: string[] = [];
  for (const f of files) {
    const p = path.join(dir, f);
    try {
      const raw = await fs.readFile(p, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        if (line.trim() !== "") rawLines.push(line);
      }
    } catch (e: unknown) {
      const err = e as NodeJS.ErrnoException;
      if (err.code === "ENOENT" && params.date) {
        return {
          text: "",
          entries: [],
          emptyReason: `指定日期无日志文件：${params.date}.log`,
        };
      }
      if (err.code !== "ENOENT") throw e;
    }
  }

  let parsed = rawLines
    .map(parseTaskLogLine)
    .filter((x): x is ParsedTaskLogLine => x != null);

  if (params.senderFilter) {
    const sf = params.senderFilter;
    parsed = parsed.filter(
      (e) => e.sender === sf || (e.sender?.includes(sf) ?? false)
    );
  }

  parsed = parsed.slice(-Math.max(1, params.tailLines));
  const text = parsed
    .map((e) =>
      e.sender
        ? `[${e.at}] ${e.sender} ${e.message}`
        : `[${e.at}] ${e.message}`
    )
    .join("\n");

  return { text, entries: parsed };
}

const LOG_LOCK_OPTS = {
  stale: 30_000,
  retries: { retries: 5, minTimeout: 50 },
  realpath: false,
};

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * 向 task-logs/&lt;task-id&gt;/YYYY-MM-DD.log 追加一行（独占锁）。
 * 不修改任务 .md 的 revision（与设计 5.3 一致）。
 */
export async function appendTaskLogLine(params: {
  workspaceRoot: string;
  taskId: string;
  message: string;
  sender?: string;
}): Promise<{ logPath: string }> {
  const day = new Date().toISOString().slice(0, 10);
  const dir = taskLogDir(params.workspaceRoot, params.taskId);
  await ensureDir(dir);
  const logPath = path.join(dir, `${day}.log`);
  if (!(await pathExists(logPath))) {
    await fs.writeFile(logPath, "", "utf8");
  }
  const line =
    `[${nowUtcIso()}]` +
    (params.sender ? ` ${params.sender}` : "") +
    ` ${params.message.replace(/\r?\n/g, " ")}\n`;

  const release = await lockfile.lock(logPath, LOG_LOCK_OPTS);
  try {
    await fs.appendFile(logPath, line, "utf8");
  } finally {
    await release();
  }
  return { logPath };
}

