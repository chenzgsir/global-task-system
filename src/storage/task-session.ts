import fs from "node:fs/promises";
import type { TaskSessionFocus, TaskSessionMode } from "../types.js";
import { atomicWriteFile } from "../utils/fs-atomic.js";
import { nowUtcIso } from "../utils/time.js";
import { taskPaths } from "../config.js";
import type { Task } from "./task.js";
import { renderOpenclawTaskBootstrap } from "./openclaw-bootstrap.js";

const SESSION_VERSION = "1.0";

function sessionPathForRoot(workspaceRoot: string): string {
  return taskPaths(workspaceRoot).taskSessionPath;
}

function isValidMode(m: unknown): m is TaskSessionMode {
  return m === "view" || m === "edit";
}

export async function readTaskSession(
  workspaceRoot: string
): Promise<TaskSessionFocus | null> {
  const p = sessionPathForRoot(workspaceRoot);
  try {
    const raw = await fs.readFile(p, "utf8");
    const data = JSON.parse(raw) as Partial<TaskSessionFocus>;
    if (
      !data?.task_id ||
      typeof data.task_id !== "string" ||
      !isValidMode(data.mode) ||
      typeof data.focused_at !== "string" ||
      typeof data.updated_at !== "string"
    ) {
      return null;
    }
    return {
      version: data.version ?? SESSION_VERSION,
      task_id: data.task_id,
      mode: data.mode,
      focused_at: data.focused_at,
      updated_at: data.updated_at,
    };
  } catch (e: unknown) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === "ENOENT") return null;
    throw e;
  }
}

export async function setTaskSession(
  workspaceRoot: string,
  params: { task_id: string; mode: TaskSessionMode }
): Promise<TaskSessionFocus> {
  const prev = await readTaskSession(workspaceRoot);
  const now = nowUtcIso();
  const focused_at =
    prev?.task_id === params.task_id ? prev.focused_at : now;
  const focus: TaskSessionFocus = {
    version: SESSION_VERSION,
    task_id: params.task_id,
    mode: params.mode,
    focused_at,
    updated_at: now,
  };
  const p = sessionPathForRoot(workspaceRoot);
  await atomicWriteFile(p, JSON.stringify(focus, null, 2) + "\n");
  return focus;
}

export async function clearTaskSession(workspaceRoot: string): Promise<void> {
  const p = sessionPathForRoot(workspaceRoot);
  try {
    await fs.unlink(p);
  } catch (e: unknown) {
    const err = e as NodeJS.ErrnoException;
    if (err.code !== "ENOENT") throw e;
  }
}

/** 写入 tasks/.openclaw-task-bootstrap.md（与 setTaskSession 配套） */
export async function writeOpenclawTaskBootstrapFile(
  workspaceRoot: string,
  task: Task,
  mode: TaskSessionMode
): Promise<void> {
  const p = taskPaths(workspaceRoot).openclawTaskBootstrapPath;
  const md = renderOpenclawTaskBootstrap(task, mode);
  await atomicWriteFile(p, md);
}
