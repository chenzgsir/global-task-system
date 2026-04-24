export type TaskStatus =
  | "pending"
  | "in_progress"
  | "paused"
  | "failed"
  | "completed"
  | "canceled"
  | "archived";

export type Priority = "low" | "medium" | "high" | "urgent";

export interface TaskStep {
  id: string;
  title: string;
  status: "pending" | "doing" | "done" | "failed";
  assignee: string | null;
  depends_on: string[];
  mutex_group: string | null;
  completed_at: string | null;
  error_at?: string | null;
  error_code?: string | null;
  error_message?: string | null;
}

export interface TaskFrontMatter {
  schema_version: string;
  revision: number;
  task_id: string;
  title: string;
  description: string;
  creator: string;
  visibility: "private" | "public";
  read_only_assignees?: string[];
  created_at: string;
  updated_at: string;
  deadline: string | null;
  priority: Priority;
  status: TaskStatus;
  last_error: string | null;
  assignees: string[];
  dependencies: string[];
  tags: string[];
  acceptance_status: string;
  accepted_by: string | null;
  accepted_at: string | null;
  steps: TaskStep[];
  readme_path?: string | null;
}

export interface ActiveIndexEntry {
  task_id: string;
  title: string;
  status: TaskStatus;
  priority: Priority;
  deadline: string | null;
  created_at: string;
  updated_at: string;
  assignees: string[];
  path: string;
  blocked: boolean;
  block_reason: string | null;
  visibility: "private" | "public";
  creator: string;
  /** 任务级依赖ID列表，用于增量计算阻塞标志（V1.2.0） */
  dependencies?: string[];
}

export interface ActiveIndex {
  version: string;
  task_count: number;
  last_updated: string;
  tasks: ActiveIndexEntry[];
}

export interface RebuildState {
  version: string;
  /** 相对 tasksDir 的路径 -> 上次编入索引时的 mtime ms */
  file_mtimes: Record<string, number>;
  last_full_rebuild_at: string;
}

/** 当前对话锚定的任务（tasks/.task-session.json） */
export type TaskSessionMode = "view" | "edit";

export interface TaskSessionFocus {
  version: string;
  task_id: string;
  mode: TaskSessionMode;
  /** 首次聚焦该 task_id 的时间（同任务切换 view/edit 不重置） */
  focused_at: string;
  updated_at: string;
}

/** 告警模块输出的结构化项（供 /task alerts 与宿主消费） */
export type TaskAlertLevel = "info" | "warning" | "critical";

export interface TaskAlert {
  level: TaskAlertLevel;
  task_id: string;
  title: string;
  code: string;
  message: string;
  /** 可选：关联 deadline ISO（UTC Z） */
  deadline?: string | null;
}

/** 自动路由：下一步可执行步骤建议 */
export interface RunnableStepHint {
  step_id: string;
  title: string;
  assignee: string | null;
  mutex_group: string | null;
}

/** 任务附件元数据 */
export interface TaskAttachment {
  attachment_id: string;
  task_id: string;
  filename: string;
  size: number;
  content_type: string;
  uploaded_by: string;
  uploaded_at: string;
  sha256_hash?: string;
}

/** 附件上传结果 */
export interface AttachmentUploadResult {
  ok: boolean;
  attachment?: TaskAttachment;
  message: string;
  saved_path?: string;
}

/** 附件下载结果 */
export interface AttachmentDownloadResult {
  ok: boolean;
  message: string;
  content?: Buffer;
  attachment?: TaskAttachment;
}

/** OpenClaw 工具调用上下文 */
export interface OpenClawToolContext {
  callTool: (toolName: string, params: Record<string, any>) => Promise<any>;
}

