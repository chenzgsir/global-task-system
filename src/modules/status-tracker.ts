import type { TaskStatus } from "../types.js";

export type LifecycleOp = "pause" | "resume" | "retry" | "cancel" | "archive";

/**
 * 任务级状态迁移（与设计文档 §3.1 对齐）。
 * archive 为「业务归档」前置校验：仅允许 completed / canceled 进入归档流程。
 */
export function nextStatusForOp(
  current: TaskStatus,
  op: LifecycleOp
): { ok: true; next: TaskStatus } | { ok: false; message: string } {
  switch (op) {
    case "pause":
      if (current === "in_progress") return { ok: true, next: "paused" };
      return {
        ok: false,
        message: `无法暂停：当前状态为 ${current}，仅 in_progress 可暂停`,
      };
    case "resume":
      if (current === "paused") return { ok: true, next: "in_progress" };
      return {
        ok: false,
        message: `无法恢复：当前状态为 ${current}，仅 paused 可恢复为 in_progress`,
      };
    case "retry":
      if (current === "failed") return { ok: true, next: "in_progress" };
      return {
        ok: false,
        message: `无法 retry：当前状态为 ${current}，仅 failed 可重试`,
      };
    case "cancel":
      if (current === "archived") {
        return { ok: false, message: "已归档任务不可取消" };
      }
      if (current === "canceled") {
        return { ok: false, message: "任务已是 canceled" };
      }
      return { ok: true, next: "canceled" };
    case "archive":
      if (current === "completed" || current === "canceled") {
        return { ok: true, next: "archived" };
      }
      return {
        ok: false,
        message: `无法归档：当前状态为 ${current}，仅 completed 或 canceled 可归档`,
      };
    default:
      return { ok: false, message: "未知操作" };
  }
}

/** 步骤状态是否视为「进行中」（用于互斥组与任务级 in_progress 推断） */
export function stepIsActive(status: string): boolean {
  return status === "doing";
}
