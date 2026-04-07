import type { ActiveIndexEntry, TaskAlert, TaskAlertLevel, TaskStatus } from "../types.js";

function parseDeadlineIso(deadline: string | null): number | null {
  if (!deadline) return null;
  const t = Date.parse(deadline);
  if (Number.isNaN(t)) return null;
  return t;
}

function isTerminalForDeadline(status: TaskStatus): boolean {
  return (
    status === "completed" ||
    status === "archived" ||
    status === "canceled"
  );
}

/**
 * 基于活跃索引条目扫描告警（截止逾期、失败态等）。
 * `nowMs` 便于测试注入。
 */
export function collectIndexAlerts(
  entries: ActiveIndexEntry[],
  nowMs: number = Date.now()
): TaskAlert[] {
  const alerts: TaskAlert[] = [];
  for (const e of entries) {
    if (e.status === "failed") {
      alerts.push({
        level: "critical",
        task_id: e.task_id,
        title: e.title,
        code: "TASK_FAILED",
        message: "任务处于 failed，请检查步骤与 last_error，必要时 /task retry",
      });
    }
    const dl = parseDeadlineIso(e.deadline);
    if (dl !== null && !isTerminalForDeadline(e.status) && dl < nowMs) {
      const level: TaskAlertLevel =
        e.status === "in_progress" ? "critical" : "warning";
      alerts.push({
        level,
        task_id: e.task_id,
        title: e.title,
        code: "DEADLINE_OVERDUE",
        message: `截止时间已过（UTC ${e.deadline}），当前状态 ${e.status}`,
        deadline: e.deadline,
      });
    }
    if (e.blocked && e.block_reason && e.status === "pending") {
      alerts.push({
        level: "info",
        task_id: e.task_id,
        title: e.title,
        code: "TASK_BLOCKED",
        message: e.block_reason,
      });
    }
  }
  return alerts;
}

export function formatAlertsMarkdown(alerts: TaskAlert[]): string {
  if (alerts.length === 0) return "（无告警）";
  const byLevel = (l: TaskAlert["level"]) =>
    alerts.filter((a) => a.level === l);
  const lines: string[] = [`共 ${alerts.length} 条告警`];
  for (const level of ["critical", "warning", "info"] as const) {
    const xs = byLevel(level);
    if (!xs.length) continue;
    lines.push(`\n### ${level}`);
    for (const a of xs) {
      lines.push(
        `- \`${a.code}\` **${a.task_id}** ${a.title}\n  ${a.message}`
      );
    }
  }
  return lines.join("\n");
}
