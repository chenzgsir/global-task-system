import type { TaskFrontMatter, TaskStatus } from "../types.js";
import { IndexManager } from "../storage/index-manager.js";
import { Task } from "../storage/task.js";
import { nowUtcIso } from "../utils/time.js";

export interface AbnormalTask {
  task_id: string;
  title: string;
  status: TaskStatus;
  updated_at: string;
  abnormal_reason: "interrupted" | "stuck_in_progress" | "deadline_overdue";
  suggestion: string;
}

/**
 * 扫描异常任务：启动时检测未正常结束的任务
 */
export async function scanAbnormalTasks(im: IndexManager): Promise<AbnormalTask[]> {
  const index = await im.loadActiveIndex();
  const abnormal: AbnormalTask[] = [];
  const now = new Date();

  for (const taskMeta of index.tasks) {
    // 1. 检测状态为in_progress但超过24小时未更新的任务，可能中断了
    if (taskMeta.status === "in_progress") {
      const updatedAt = new Date(taskMeta.updated_at);
      const diffHours = (now.getTime() - updatedAt.getTime()) / (1000 * 60 * 60);
      if (diffHours > 24) {
        abnormal.push({
          task_id: taskMeta.task_id,
          title: taskMeta.title,
          status: taskMeta.status,
          updated_at: taskMeta.updated_at,
          abnormal_reason: "stuck_in_progress",
          suggestion: "任务已超过24小时未更新，可能已中断，建议检查进度或标记为失败/暂停"
        });
      }
    }

    // 2. 检测有doing状态步骤但任务状态不是in_progress的，可能状态异常
    const task = await im.readTask(taskMeta.task_id);
    if (task) {
      const hasDoingStep = task.frontMatter.steps.some(s => s.status === "doing");
      if (hasDoingStep && taskMeta.status !== "in_progress" && taskMeta.status !== "paused") {
        abnormal.push({
          task_id: taskMeta.task_id,
          title: taskMeta.title,
          status: taskMeta.status,
          updated_at: taskMeta.updated_at,
          abnormal_reason: "interrupted",
          suggestion: "任务包含进行中的步骤但整体状态异常，可能上次执行被中断，建议恢复或重置步骤状态"
        });
      }
    }

    // 3. 检测已过截止时间但未完成的任务
    if (taskMeta.deadline && taskMeta.status !== "completed" && taskMeta.status !== "canceled" && taskMeta.status !== "archived") {
      const deadline = new Date(taskMeta.deadline);
      if (deadline < now) {
        abnormal.push({
          task_id: taskMeta.task_id,
          title: taskMeta.title,
          status: taskMeta.status,
          updated_at: taskMeta.updated_at,
          abnormal_reason: "deadline_overdue",
          suggestion: "任务已超过截止时间未完成，建议更新截止时间或标记为完成/取消"
        });
      }
    }
  }

  return abnormal;
}

/**
 * 自动恢复异常任务（可选）
 */
export async function autoRecoverTask(im: IndexManager, taskId: string): Promise<{ ok: boolean; message: string }> {
  const task = await im.readTask(taskId);
  if (!task) return { ok: false, message: "任务不存在" };

  const fm = task.frontMatter;
  // 恢复规则：将所有doing状态的步骤重置为pending，任务状态改为pending
  const newSteps = fm.steps.map(s => 
    s.status === "doing" ? { ...s, status: "pending" as const } : s
  );

  const nextTask = task.bumpRevision({
    status: "pending",
    steps: newSteps,
    last_error: "系统自动恢复：上次执行异常中断，步骤已重置为待执行"
  });

  await im.saveTask(nextTask);
  return { ok: true, message: `任务 ${taskId} 已自动恢复，状态重置为pending，进行中的步骤已重置` };
}
