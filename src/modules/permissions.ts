import type { TaskFrontMatter } from "../types.js";

export type PermissionAction = 
  | "view"
  | "edit"
  | "delete"
  | "assign"
  | "change_status"
  | "add_attachment"
  | "archive";

export interface PermissionCheckResult {
  allowed: boolean;
  reason?: string;
}

/**
 * 检查用户对任务的操作权限
 * @param task 任务元数据
 * @param userId 当前用户ID（格式如 user:xxx, agent:xxx）
 * @param action 要执行的操作
 */
export function checkTaskPermission(
  task: Pick<TaskFrontMatter, "visibility" | "creator" | "assignees" | "read_only_assignees">,
  userId: string | undefined,
  action: PermissionAction
): PermissionCheckResult {
  // 未登录用户默认只能查看公开任务
  if (!userId) {
    if (action === "view" && task.visibility === "public") {
      return { allowed: true };
    }
    return { allowed: false, reason: "未授权用户无法执行该操作" };
  }

  // 任务创建者拥有所有权限
  if (task.creator === userId) {
    return { allowed: true };
  }

  // 任务负责人拥有编辑、状态变更等权限
  const isAssignee = task.assignees.includes(userId);
  if (isAssignee) {
    switch (action) {
      case "view":
      case "edit":
      case "change_status":
      case "add_attachment":
        return { allowed: true };
      case "delete":
      case "archive":
      case "assign":
        return { allowed: false, reason: "负责人无删除/归档/分配权限" };
      default:
        return { allowed: false, reason: "未知操作权限" };
    }
  }

  // 只读分配人：仅可查看任务详情和日志，不可修改
  const isReadOnly = task.read_only_assignees?.includes(userId) ?? false;
  if (isReadOnly) {
    if (action === "view" || action === "add_attachment") {
      return { allowed: true };
    }
    return { allowed: false, reason: "只读用户无编辑/删除/归档/分配权限" };
  }

  // 公开任务所有人可查看
  if (action === "view" && task.visibility === "public") {
    return { allowed: true };
  }

  // 私有任务只有创建者、负责人和只读分配人可访问
  if (task.visibility === "private") {
    return { allowed: false, reason: "私有任务仅创建者、负责人和只读用户可访问" };
  }

  return { allowed: false, reason: "无操作权限" };
}
