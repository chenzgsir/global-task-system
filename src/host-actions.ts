/**
 * OpenClaw 宿主在插件命令 handler 的返回值中识别并实现。
 * 插件侧无法代替宿主执行 /new；须由后端在收到 host_actions 后 fork 会话并加载 context_files。
 */
export const GLOBAL_TASK_HOST_ACTION_SCHEMA = "1.0" as const;

export interface TaskHostActionRequestNewSession {
  type: "global-task-system.requestNewSession";
  schema: typeof GLOBAL_TASK_HOST_ACTION_SCHEMA;
  task_id: string;
  mode: "view" | "edit";
  /** 相对 workspace 根路径，建议注入助理上下文的文件 */
  context_files: string[];
  summary: string;
}

export type TaskHostAction = TaskHostActionRequestNewSession;

export interface TaskCommandResult {
  text: string;
  host_actions?: TaskHostAction[];
}
