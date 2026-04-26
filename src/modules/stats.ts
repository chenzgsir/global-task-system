import type { IndexManager } from "../storage/index-manager.js";
import type { ActiveIndexEntry, Priority, TaskStatus } from "../types.js";

export interface TaskStats {
  total: number;
  byStatus: Record<TaskStatus, number>;
  byPriority: Record<Priority, number>;
  overdueCount: number;
  completionRate: number;
  avgCompletionTimeDays: number | null;
  assigneeWorkload: Record<string, number>;
  recentTrend: {
    createdLast7d: number;
    completedLast7d: number;
    createdLast30d: number;
    completedLast30d: number;
  };
  blockedCount: number;
}

const ALL_STATUSES: TaskStatus[] = [
  "pending",
  "in_progress",
  "paused",
  "failed",
  "completed",
  "canceled",
  "archived",
];

const ALL_PRIORITIES: Priority[] = ["low", "medium", "high", "urgent"];

function daysAgoIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function daysBetween(start: string, end: string): number {
  const a = new Date(start).getTime();
  const b = new Date(end).getTime();
  const diff = b - a;
  return diff / (1000 * 60 * 60 * 24);
}

export async function computeTaskStats(
  im: IndexManager,
  options: { includeArchive?: boolean } = {}
): Promise<TaskStats> {
  const activeIdx = await im.loadActiveIndex();
  const archiveIdx = options.includeArchive
    ? await im.loadArchiveIndex()
    : { tasks: [] };

  const allTasks = [...activeIdx.tasks, ...archiveIdx.tasks];

  const byStatus: Record<string, number> = {};
  for (const s of ALL_STATUSES) byStatus[s] = 0;
  for (const t of allTasks) {
    byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
  }

  const byPriority: Record<string, number> = {};
  for (const p of ALL_PRIORITIES) byPriority[p] = 0;
  for (const t of allTasks) {
    byPriority[t.priority] = (byPriority[t.priority] ?? 0) + 1;
  }

  const now = new Date().toISOString();
  const overdueCount = allTasks.filter(
    (t) => t.deadline && t.deadline < now && t.status !== "completed" && t.status !== "archived" && t.status !== "canceled"
  ).length;

  const doneCount =
    (byStatus["completed"] ?? 0) + (byStatus["archived"] ?? 0);
  const completionRate =
    allTasks.length > 0 ? doneCount / allTasks.length : 0;

  // 平均完成时间（仅 completed/archived 任务）
  let totalCompletionDays = 0;
  let completedTasksWithTime = 0;
  for (const t of allTasks) {
    if ((t.status === "completed" || t.status === "archived") && t.created_at) {
      const days = daysBetween(t.created_at, t.updated_at || t.created_at);
      if (days >= 0) {
        totalCompletionDays += days;
        completedTasksWithTime++;
      }
    }
  }
  const avgCompletionTimeDays =
    completedTasksWithTime > 0
      ? Math.round((totalCompletionDays / completedTasksWithTime) * 10) / 10
      : null;

  const assigneeWorkload: Record<string, number> = {};
  for (const t of allTasks) {
    if (t.status === "completed" || t.status === "archived" || t.status === "canceled") continue;
    for (const a of t.assignees) {
      assigneeWorkload[a] = (assigneeWorkload[a] ?? 0) + 1;
    }
    if (t.assignees.length === 0) {
      assigneeWorkload["(未分配)"] = (assigneeWorkload["(未分配)"] ?? 0) + 1;
    }
  }

  const d7 = daysAgoIso(7);
  const d30 = daysAgoIso(30);

  const createdLast7d = allTasks.filter((t) => t.created_at >= d7).length;
  const completedLast7d = allTasks.filter(
    (t) =>
      (t.status === "completed" || t.status === "archived") &&
      t.updated_at >= d7
  ).length;
  const createdLast30d = allTasks.filter((t) => t.created_at >= d30).length;
  const completedLast30d = allTasks.filter(
    (t) =>
      (t.status === "completed" || t.status === "archived") &&
      t.updated_at >= d30
  ).length;

  const blockedCount = activeIdx.tasks.filter((t) => t.blocked).length;

  return {
    total: allTasks.length,
    byStatus: byStatus as Record<TaskStatus, number>,
    byPriority: byPriority as Record<Priority, number>,
    overdueCount,
    completionRate,
    avgCompletionTimeDays,
    assigneeWorkload,
    recentTrend: {
      createdLast7d,
      completedLast7d,
      createdLast30d,
      completedLast30d,
    },
    blockedCount,
  };
}

export function formatStatsMarkdown(
  stats: TaskStats,
  options: { includeArchive?: boolean } = {}
): string {
  const scope = options.includeArchive ? "全部（含归档）" : "活跃";
  const lines: string[] = [];

  lines.push(`📊 任务统计（${scope}）`);
  lines.push("");
  lines.push(`总计：${stats.total} 个任务`);
  lines.push("");

  lines.push("【按状态】");
  for (const s of ALL_STATUSES) {
    const count = stats.byStatus[s] ?? 0;
    if (count > 0) {
      const bar = "█".repeat(Math.min(count, 20));
      lines.push(`  ${s.padEnd(12)} ${count.toString().padStart(4)} ${bar}`);
    }
  }
  lines.push("");

  lines.push("【按优先级】");
  for (const p of ALL_PRIORITIES) {
    const count = stats.byPriority[p] ?? 0;
    if (count > 0) {
      const bar = "█".repeat(Math.min(count, 20));
      lines.push(`  ${p.padEnd(12)} ${count.toString().padStart(4)} ${bar}`);
    }
  }
  lines.push("");

  const ratePct = Math.round(stats.completionRate * 100);
  lines.push(`完成率：${ratePct}%`);
  lines.push(
    `平均完成时间：${
      stats.avgCompletionTimeDays !== null
        ? `${stats.avgCompletionTimeDays} 天`
        : "暂无数据"
    }`
  );
  lines.push(`逾期任务：${stats.overdueCount} 个`);
  lines.push(`被阻塞任务：${stats.blockedCount} 个`);
  lines.push("");

  lines.push("【近期趋势】");
  lines.push(`  近7天  创建 ${stats.recentTrend.createdLast7d} / 完成 ${stats.recentTrend.completedLast7d}`);
  lines.push(`  近30天 创建 ${stats.recentTrend.createdLast30d} / 完成 ${stats.recentTrend.completedLast30d}`);
  lines.push("");

  const assignees = Object.entries(stats.assigneeWorkload).sort(
    (a, b) => b[1] - a[1]
  );
  if (assignees.length > 0) {
    lines.push("【负责人工作量（仅进行中）】");
    for (const [name, count] of assignees.slice(0, 10)) {
      const bar = "█".repeat(Math.min(count, 20));
      lines.push(`  ${name.padEnd(16)} ${count.toString().padStart(3)} ${bar}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
