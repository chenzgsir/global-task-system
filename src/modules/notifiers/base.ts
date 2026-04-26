/**
 * 通知适配器基础接口 (V1.4.0)
 */

import { TaskEvent } from "../events.js";

/** 通知消息类型 */
export type NotifyLevel = "info" | "success" | "warning" | "error";

/** 通知消息结构 */
export interface NotifyMessage {
  /** 消息标题 */
  title: string;
  /** 消息正文（支持 Markdown） */
  body: string;
  /** 消息级别 */
  level: NotifyLevel;
  /** 关联任务ID */
  task_id: string;
  /** 任务标题 */
  task_title: string;
  /** 触发时间 */
  timestamp: string;
  /** 原始事件类型 */
  event_type: string;
  /** 可点击的任务链接（如果宿主支持） */
  task_url?: string;
}

/** 通知适配器接口 */
export interface NotifierAdapter {
  /** 适配器名称 */
  readonly name: string;
  /** 是否可用（配置正确且初始化成功） */
  readonly available: boolean;

  /** 发送通知 */
  send(message: NotifyMessage): Promise<{ ok: boolean; error?: string }>;

  /** 初始化适配器 */
  init?(config: Record<string, unknown>): Promise<void>;

  /** 销毁适配器 */
  destroy?(): Promise<void>;
}

/** 将 TaskEvent 转换为 NotifyMessage */
export function eventToNotifyMessage(event: TaskEvent): NotifyMessage {
  const base: NotifyMessage = {
    title: `[${event.type}]`,
    body: "",
    level: "info",
    task_id: event.task_id,
    task_title: (event.payload as any)?.title ?? event.task_id,
    timestamp: event.timestamp,
    event_type: event.type,
  };

  switch (event.type) {
    case "task:created": {
      const p = event.payload as { title: string; creator: string; priority: string };
      base.title = `🆕 新任务创建: ${p.title}`;
      base.body = `**创建者**: ${p.creator}\n**优先级**: ${p.priority}`;
      base.level = "info";
      base.task_title = p.title;
      break;
    }
    case "task:status_changed": {
      const p = event.payload as { old_status: string; new_status: string; changed_by: string; reason?: string };
      base.title = `🔄 任务状态变更: ${p.old_status} → ${p.new_status}`;
      base.body = `**操作人**: ${p.changed_by}${p.reason ? `\n**原因**: ${p.reason}` : ""}`;
      base.level = p.new_status === "failed" ? "error" : p.new_status === "completed" ? "success" : "info";
      break;
    }
    case "task:completed": {
      const p = event.payload as { completed_by: string; steps_done: number; steps_total: number };
      base.title = `✅ 任务已完成`;
      base.body = `**完成人**: ${p.completed_by}\n**步骤进度**: ${p.steps_done}/${p.steps_total}`;
      base.level = "success";
      break;
    }
    case "task:failed": {
      const p = event.payload as { last_error: string | null };
      base.title = `❌ 任务失败`;
      base.body = p.last_error ? `**错误**: ${p.last_error}` : "任务执行失败";
      base.level = "error";
      break;
    }
    case "task:approved": {
      const p = event.payload as { accepted_by: string };
      base.title = `🎉 任务已验收`;
      base.body = `**验收人**: ${p.accepted_by}`;
      base.level = "success";
      break;
    }
    case "step:updated": {
      const p = event.payload as { step_id: string; old_status: string; new_status: string; updated_by: string };
      base.title = `📝 步骤更新: ${p.step_id}`;
      base.body = `**状态**: ${p.old_status} → ${p.new_status}\n**操作人**: ${p.updated_by}`;
      base.level = p.new_status === "failed" ? "error" : p.new_status === "done" ? "success" : "info";
      break;
    }
    case "log:added": {
      const p = event.payload as { sender: string; log_preview: string };
      base.title = `📝 新日志`;
      base.body = `**发送者**: ${p.sender}\n**内容**: ${p.log_preview}`;
      base.level = "info";
      break;
    }
    case "alert:triggered": {
      const p = event.payload as { level: string; message: string };
      base.title = `🔔 告警: ${p.message}`;
      base.body = `**级别**: ${p.level}`;
      base.level = (p.level === "critical" ? "error" : p.level === "warning" ? "warning" : "info") as NotifyLevel;
      break;
    }
    default:
      base.body = JSON.stringify(event.payload, null, 2);
  }

  return base;
}
