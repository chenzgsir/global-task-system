/**
 * 事件系统模块 (V1.4.0)
 * 提供任务生命周期事件的发布订阅机制，为 webhook、通知等外部集成提供统一入口。
 */

import { TaskFrontMatter, TaskStep } from "../types.js";

/** 任务相关事件类型 */
export type TaskEventType =
  | "task:created"
  | "task:updated"
  | "task:status_changed"
  | "task:completed"
  | "task:failed"
  | "task:paused"
  | "task:resumed"
  | "task:archived"
  | "task:unarchived"
  | "task:deleted"
  | "task:approved"
  | "step:updated"
  | "log:added"
  | "alert:triggered";

/** 事件基础结构 */
export interface TaskEvent<T = unknown> {
  /** 事件类型 */
  type: TaskEventType;
  /** 事件发生时间 (ISO 8601 UTC) */
  timestamp: string;
  /** 关联任务ID */
  task_id: string;
  /** 事件载荷 */
  payload: T;
  /** 事件唯一ID */
  event_id: string;
}

/** task:created 事件载荷 */
export interface TaskCreatedPayload {
  title: string;
  creator: string;
  priority: string;
  status: string;
  assignees: string[];
  deadline: string | null;
  description: string;
}

/** task:updated 事件载荷 */
export interface TaskUpdatedPayload {
  changed_fields: string[];
  old_values: Record<string, unknown>;
  new_values: Record<string, unknown>;
  updated_by: string;
}

/** task:status_changed 事件载荷 */
export interface TaskStatusChangedPayload {
  old_status: string;
  new_status: string;
  changed_by: string;
  reason?: string;
}

/** task:completed 事件载荷 */
export interface TaskCompletedPayload {
  completed_by: string;
  completed_at: string;
  steps_done: number;
  steps_total: number;
}

/** task:failed 事件载荷 */
export interface TaskFailedPayload {
  failed_at: string;
  last_error: string | null;
  step_id?: string;
}

/** task:approved 事件载荷 */
export interface TaskApprovedPayload {
  accepted_by: string;
  accepted_at: string;
  acceptance_status: string;
}

/** step:updated 事件载荷 */
export interface StepUpdatedPayload {
  step_id: string;
  old_status: string;
  new_status: string;
  updated_by: string;
}

/** log:added 事件载荷 */
export interface LogAddedPayload {
  sender: string;
  log_preview: string;
  log_length: number;
}

/** alert:triggered 事件载荷 */
export interface AlertTriggeredPayload {
  level: "info" | "warning" | "critical";
  code: string;
  message: string;
  deadline?: string | null;
}

/** 事件处理器类型 */
export type EventHandler<T = unknown> = (event: TaskEvent<T>) => void | Promise<void>;

/** 简单的事件总线实现 */
class EventBus {
  private handlers = new Map<TaskEventType, Set<EventHandler>>();
  private wildcardHandlers = new Set<EventHandler>();

  /** 订阅特定事件类型 */
  on<T>(type: TaskEventType, handler: EventHandler<T>): () => void {
    if (!this.handlers.has(type)) {
      this.handlers.set(type, new Set());
    }
    this.handlers.get(type)!.add(handler as EventHandler);
    return () => this.off(type, handler);
  }

  /** 订阅所有事件 */
  onAny(handler: EventHandler): () => void {
    this.wildcardHandlers.add(handler);
    return () => this.wildcardHandlers.delete(handler);
  }

  /** 取消订阅 */
  off<T>(type: TaskEventType, handler: EventHandler<T>): void {
    this.handlers.get(type)?.delete(handler as EventHandler);
  }

  /** 发布事件（异步执行，不阻塞调用方） */
  emit<T>(event: TaskEvent<T>): void {
    // 先执行通配处理器
    for (const handler of this.wildcardHandlers) {
      this.runHandler(handler, event).catch(() => {});
    }
    // 再执行特定类型处理器
    const specific = this.handlers.get(event.type);
    if (specific) {
      for (const handler of specific) {
        this.runHandler(handler, event).catch(() => {});
      }
    }
  }

  private async runHandler<T>(handler: EventHandler<T>, event: TaskEvent<T>): Promise<void> {
    try {
      await handler(event);
    } catch {
      // 事件处理器失败不应影响主流程
    }
  }

  /** 清除所有处理器 */
  clear(): void {
    this.handlers.clear();
    this.wildcardHandlers.clear();
  }

  /** 获取某类型处理器数量 */
  handlerCount(type?: TaskEventType): number {
    if (type) {
      return this.handlers.get(type)?.size ?? 0;
    }
    let total = this.wildcardHandlers.size;
    for (const set of this.handlers.values()) {
      total += set.size;
    }
    return total;
  }
}

/** 全局事件总线单例 */
export const taskEventBus = new EventBus();

/** 生成事件ID */
function generateEventId(): string {
  return `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** 构造标准任务事件 */
export function createTaskEvent<T>(
  type: TaskEventType,
  taskId: string,
  payload: T
): TaskEvent<T> {
  return {
    type,
    timestamp: new Date().toISOString(),
    task_id: taskId,
    payload,
    event_id: generateEventId(),
  };
}

/** 便捷方法：发送 task:created 事件 */
export function emitTaskCreated(task: TaskFrontMatter): void {
  taskEventBus.emit(
    createTaskEvent<TaskCreatedPayload>("task:created", task.task_id, {
      title: task.title,
      creator: task.creator,
      priority: task.priority,
      status: task.status,
      assignees: task.assignees,
      deadline: task.deadline,
      description: task.description,
    })
  );
}

/** 便捷方法：发送 task:status_changed 事件 */
export function emitTaskStatusChanged(
  taskId: string,
  oldStatus: string,
  newStatus: string,
  changedBy: string,
  reason?: string
): void {
  taskEventBus.emit(
    createTaskEvent<TaskStatusChangedPayload>("task:status_changed", taskId, {
      old_status: oldStatus,
      new_status: newStatus,
      changed_by: changedBy,
      reason,
    })
  );
  // 状态到达终态时发送更具体的事件
  if (newStatus === "completed") {
    // 由调用方在获取到完整 task 后 emitTaskCompleted
  } else if (newStatus === "failed") {
    // 由调用方 emitTaskFailed
  }
}

/** 便捷方法：发送 task:completed 事件 */
export function emitTaskCompleted(
  taskId: string,
  completedBy: string,
  stepsDone: number,
  stepsTotal: number
): void {
  taskEventBus.emit(
    createTaskEvent<TaskCompletedPayload>("task:completed", taskId, {
      completed_by: completedBy,
      completed_at: new Date().toISOString(),
      steps_done: stepsDone,
      steps_total: stepsTotal,
    })
  );
}

/** 便捷方法：发送 task:failed 事件 */
export function emitTaskFailed(
  taskId: string,
  lastError: string | null,
  stepId?: string
): void {
  taskEventBus.emit(
    createTaskEvent<TaskFailedPayload>("task:failed", taskId, {
      failed_at: new Date().toISOString(),
      last_error: lastError,
      step_id: stepId,
    })
  );
}

/** 便捷方法：发送 task:approved 事件 */
export function emitTaskApproved(taskId: string, acceptedBy: string, acceptanceStatus: string): void {
  taskEventBus.emit(
    createTaskEvent<TaskApprovedPayload>("task:approved", taskId, {
      accepted_by: acceptedBy,
      accepted_at: new Date().toISOString(),
      acceptance_status: acceptanceStatus,
    })
  );
}

/** 便捷方法：发送 step:updated 事件 */
export function emitStepUpdated(
  taskId: string,
  stepId: string,
  oldStatus: string,
  newStatus: string,
  updatedBy: string
): void {
  taskEventBus.emit(
    createTaskEvent<StepUpdatedPayload>("step:updated", taskId, {
      step_id: stepId,
      old_status: oldStatus,
      new_status: newStatus,
      updated_by: updatedBy,
    })
  );
}

/** 便捷方法：发送 log:added 事件 */
export function emitLogAdded(
  taskId: string,
  sender: string,
  logContent: string
): void {
  const preview = logContent.slice(0, 200);
  taskEventBus.emit(
    createTaskEvent<LogAddedPayload>("log:added", taskId, {
      sender,
      log_preview: preview,
      log_length: logContent.length,
    })
  );
}

/** 便捷方法：发送 task:deleted 事件 */
export function emitTaskDeleted(taskId: string, deletedBy: string, title: string): void {
  taskEventBus.emit(
    createTaskEvent("task:deleted", taskId, {
      deleted_by: deletedBy,
      title,
    })
  );
}

/** 便捷方法：发送 task:archived / task:unarchived 事件 */
export function emitTaskArchived(taskId: string, action: "archived" | "unarchived", by: string): void {
  const type = action === "archived" ? "task:archived" : "task:unarchived";
  taskEventBus.emit(createTaskEvent(type, taskId, { by }));
}
