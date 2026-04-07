import type { Priority, TaskFrontMatter } from "../types.js";
import { Task } from "../storage/task.js";

export interface TaskUpdatePatch {
  title?: string;
  description?: string;
  priority?: Priority;
  deadline?: string | null;
  tags?: string[];
  assignees?: string[];
  dependencies?: string[];
  visibility?: "private" | "public";
}

/**
 * 将 CLI/API 补丁合并进任务（统一 bump revision，由 Task.bumpRevision 处理）。
 */
export function applyTaskMetadataPatch(task: Task, patch: TaskUpdatePatch): Task {
  const fm = task.frontMatter;
  const next: Partial<TaskFrontMatter> = {};
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.description !== undefined) next.description = patch.description;
  if (patch.priority !== undefined) next.priority = patch.priority;
  if (patch.deadline !== undefined) next.deadline = patch.deadline;
  if (patch.tags !== undefined) next.tags = [...patch.tags];
  if (patch.assignees !== undefined) next.assignees = [...patch.assignees];
  if (patch.dependencies !== undefined) next.dependencies = [...patch.dependencies];
  if (patch.visibility !== undefined) next.visibility = patch.visibility;
  return task.bumpRevision(next);
}

export function parseCommaList(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return parts;
}
