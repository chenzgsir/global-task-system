import type { IndexManager } from "../storage/index-manager.js";
import type { ActiveIndexEntry, Priority, TaskStatus } from "../types.js";
import fs from "node:fs/promises";
import path from "node:path";

export type ReportPeriod = "7d" | "30d" | "90d";
export type ReportFormat = "md" | "html";

export interface ReportOptions {
  period?: ReportPeriod;
  format?: ReportFormat;
  outputPath?: string;
  title?: string;
}

const STATUS_LABELS: Record<TaskStatus, string> = {
  pending: "待处理",
  in_progress: "进行中",
  paused: "已暂停",
  failed: "失败",
  completed: "已完成",
  canceled: "已取消",
  archived: "已归档",
};

const PRIORITY_LABELS: Record<Priority, string> = {
  low: "低",
  medium: "中",
  high: "高",
  urgent: "紧急",
};

function daysAgoIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function daysBetween(start: string, end: string): number {
  const a = new Date(start).getTime();
  const b = new Date(end).getTime();
  return (b - a) / (1000 * 60 * 60 * 24);
}

function asciiBar(value: number, max: number, width = 20): string {
  if (max <= 0) return "";
  const filled = Math.round((value / max) * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

interface DailyTrend {
  date: string;
  created: number;
  completed: number;
}

function computeDailyTrend(tasks: ActiveIndexEntry[], days: number): DailyTrend[] {
  const result: DailyTrend[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - i);
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const dayStart = `${dateStr}T00:00:00Z`;
    const dayEnd = `${dateStr}T23:59:59Z`;
    const created = tasks.filter((t) => t.created_at >= dayStart && t.created_at <= dayEnd).length;
    const completed = tasks.filter(
      (t) =>
        (t.status === "completed" || t.status === "archived") &&
        t.updated_at >= dayStart &&
        t.updated_at <= dayEnd
    ).length;
    result.push({ date: dateStr, created, completed });
  }
  return result;
}

function computeTagStats(tasks: ActiveIndexEntry[]): Map<string, number> {
  const stats = new Map<string, number>();
  for (const t of tasks) {
    const tags: string[] = (t as any).tags ?? [];
    for (const tag of tags) {
      stats.set(tag, (stats.get(tag) ?? 0) + 1);
    }
  }
  return stats;
}

function computeAssigneeStats(tasks: ActiveIndexEntry[]) {
  const stats: Record<
    string,
    { total: number; completed: number; inProgress: number; avgCompletionDays: number | null }
  > = {};

  for (const t of tasks) {
    const keys = t.assignees.length > 0 ? t.assignees : ["(未分配)"];
    for (const k of keys) {
      if (!stats[k]) {
        stats[k] = { total: 0, completed: 0, inProgress: 0, avgCompletionDays: null };
      }
      stats[k].total++;
      if (t.status === "completed" || t.status === "archived") {
        stats[k].completed++;
      } else if (t.status === "in_progress") {
        stats[k].inProgress++;
      }
    }
  }

  // 计算平均完成时间（按任务粒度）
  for (const k of Object.keys(stats)) {
    let totalDays = 0;
    let count = 0;
    for (const t of tasks) {
      const keys = t.assignees.length > 0 ? t.assignees : ["(未分配)"];
      if (!keys.includes(k)) continue;
      if ((t.status === "completed" || t.status === "archived") && t.created_at) {
        const days = daysBetween(t.created_at, t.updated_at || t.created_at);
        if (days >= 0) {
          totalDays += days;
          count++;
        }
      }
    }
    if (count > 0) {
      stats[k].avgCompletionDays = Math.round((totalDays / count) * 10) / 10;
    }
  }

  return stats;
}

export async function generateTaskReport(
  im: IndexManager,
  options: ReportOptions = {}
): Promise<{ outputPath: string; taskCount: number }> {
  const period = options.period ?? "30d";
  const format = options.format ?? "md";
  const title = options.title ?? `任务数据分析报告 (${period})`;
  const periodDays = period === "7d" ? 7 : period === "30d" ? 30 : 90;

  const activeIdx = await im.loadActiveIndex();
  const archiveIdx = await im.loadArchiveIndex();
  const allTasks = [...activeIdx.tasks, ...archiveIdx.tasks];

  const workspaceRoot = im.getWorkspaceRoot();
  const defaultName = `report-${period}.${format}`;
  const defaultOutput = path.join(workspaceRoot, "tasks", defaultName);
  const outputPath = options.outputPath ?? defaultOutput;

  const cutoff = daysAgoIso(periodDays);
  const recentTasks = allTasks.filter((t) => t.created_at >= cutoff || t.updated_at >= cutoff);

  const trend = computeDailyTrend(allTasks, periodDays);
  const tagStats = computeTagStats(allTasks);
  const assigneeStats = computeAssigneeStats(allTasks);

  if (format === "html") {
    const html = renderHtmlReport({ title, period, periodDays, allTasks, recentTasks, trend, tagStats, assigneeStats, activeIdx });
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, html, "utf-8");
  } else {
    const md = renderMarkdownReport({ title, period, periodDays, allTasks, recentTasks, trend, tagStats, assigneeStats, activeIdx });
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, md, "utf-8");
  }

  return { outputPath, taskCount: allTasks.length };
}

interface ReportData {
  title: string;
  period: string;
  periodDays: number;
  allTasks: ActiveIndexEntry[];
  recentTasks: ActiveIndexEntry[];
  trend: DailyTrend[];
  tagStats: Map<string, number>;
  assigneeStats: Record<string, { total: number; completed: number; inProgress: number; avgCompletionDays: number | null }>;
  activeIdx: { tasks: ActiveIndexEntry[] };
}

function renderMarkdownReport(data: ReportData): string {
  const { title, periodDays, allTasks, recentTasks, trend, tagStats, assigneeStats, activeIdx } = data;

  const now = new Date().toISOString();
  const lines: string[] = [];

  lines.push(`# ${title}`);
  lines.push("");
  lines.push(`生成时间: ${formatDate(now)}`);
  lines.push(`统计周期: 近 ${periodDays} 天`);
  lines.push("");

  // 总体概览
  lines.push("## 📊 总体概览");
  lines.push("");
  const total = allTasks.length;
  const active = activeIdx.tasks.length;
  const completed = allTasks.filter((t) => t.status === "completed" || t.status === "archived").length;
  const overdue = allTasks.filter((t) => t.deadline && t.deadline < now && t.status !== "completed" && t.status !== "archived" && t.status !== "canceled").length;
  const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;

  lines.push(`| 指标 | 数值 |`);
  lines.push(`|------|------|`);
  lines.push(`| 任务总数 | ${total} |`);
  lines.push(`| 活跃任务 | ${active} |`);
  lines.push(`| 已完成 | ${completed} |`);
  lines.push(`| 完成率 | ${completionRate}% |`);
  lines.push(`| 逾期任务 | ${overdue} |`);
  lines.push("");

  // 状态分布
  lines.push("## 📋 状态分布");
  lines.push("");
  const statusOrder: TaskStatus[] = ["in_progress", "pending", "paused", "failed", "completed", "canceled", "archived"];
  const maxStatus = Math.max(...statusOrder.map((s) => allTasks.filter((t) => t.status === s).length), 1);
  for (const s of statusOrder) {
    const count = allTasks.filter((t) => t.status === s).length;
    if (count > 0) {
      lines.push(`- ${STATUS_LABELS[s]}: ${count} ${asciiBar(count, maxStatus)}`);
    }
  }
  lines.push("");

  // 优先级分布
  lines.push("## 🎯 优先级分布");
  lines.push("");
  const priorities: Priority[] = ["urgent", "high", "medium", "low"];
  const maxPriority = Math.max(...priorities.map((p) => allTasks.filter((t) => t.priority === p).length), 1);
  for (const p of priorities) {
    const count = allTasks.filter((t) => t.priority === p).length;
    if (count > 0) {
      lines.push(`- ${PRIORITY_LABELS[p]}: ${count} ${asciiBar(count, maxPriority)}`);
    }
  }
  lines.push("");

  // 近期趋势
  lines.push(`## 📈 每日趋势（近 ${periodDays} 天）`);
  lines.push("");
  lines.push("```");
  const maxTrend = Math.max(...trend.map((d) => Math.max(d.created, d.completed)), 1);
  for (const d of trend) {
    const createdBar = "█".repeat(Math.round((d.created / maxTrend) * 10));
    const completedBar = "░".repeat(Math.round((d.completed / maxTrend) * 10));
    lines.push(`${d.date} 创建:${String(d.created).padStart(2)} ${createdBar.padEnd(10)} 完成:${String(d.completed).padStart(2)} ${completedBar}`);
  }
  lines.push("```");
  lines.push("");

  // 负责人效能
  lines.push("## 👤 负责人效能");
  lines.push("");
  const assigneeEntries = Object.entries(assigneeStats).sort((a, b) => b[1].total - a[1].total);
  if (assigneeEntries.length > 0) {
    lines.push(`| 负责人 | 总任务 | 已完成 | 进行中 | 完成率 | 平均耗时 |`);
    lines.push(`|--------|--------|--------|--------|--------|----------|`);
    for (const [name, s] of assigneeEntries) {
      const rate = s.total > 0 ? Math.round((s.completed / s.total) * 100) : 0;
      const avg = s.avgCompletionDays !== null ? `${s.avgCompletionDays}天` : "-";
      const displayName = name.replace(/^agent:|^user:/, "");
      lines.push(`| ${displayName} | ${s.total} | ${s.completed} | ${s.inProgress} | ${rate}% | ${avg} |`);
    }
    lines.push("");
  }

  // 标签分析
  if (tagStats.size > 0) {
    lines.push("## 🏷️ 标签分析");
    lines.push("");
    const sortedTags = Array.from(tagStats.entries()).sort((a, b) => b[1] - a[1]);
    const maxTag = sortedTags[0]?.[1] ?? 1;
    for (const [tag, count] of sortedTags.slice(0, 15)) {
      lines.push(`- ${tag}: ${count} ${asciiBar(count, maxTag)}`);
    }
    lines.push("");
  }

  // 近期活跃任务
  if (recentTasks.length > 0) {
    lines.push("## 🔔 近期活跃任务");
    lines.push("");
    const sorted = recentTasks
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, 10);
    for (const t of sorted) {
      lines.push(`- [${t.status}] ${t.title} (${formatDate(t.updated_at)})`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function renderHtmlReport(data: ReportData): string {
  const { title, periodDays, allTasks, trend, tagStats, assigneeStats, activeIdx } = data;

  const now = new Date().toISOString();
  const total = allTasks.length;
  const active = activeIdx.tasks.length;
  const completed = allTasks.filter((t) => t.status === "completed" || t.status === "archived").length;
  const overdue = allTasks.filter((t) => t.deadline && t.deadline < now && t.status !== "completed" && t.status !== "archived" && t.status !== "canceled").length;
  const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;

  const statusOrder: TaskStatus[] = ["in_progress", "pending", "paused", "failed", "completed", "canceled", "archived"];
  const statusData = statusOrder
    .map((s) => ({ label: STATUS_LABELS[s], count: allTasks.filter((t) => t.status === s).length, color: statusColor(s) }))
    .filter((d) => d.count > 0);

  const priorities: Priority[] = ["urgent", "high", "medium", "low"];
  const priorityData = priorities
    .map((p) => ({ label: PRIORITY_LABELS[p], count: allTasks.filter((t) => t.priority === p).length, color: priorityColor(p) }))
    .filter((d) => d.count > 0);

  const trendLabels = trend.map((d) => d.date.slice(5));
  const trendCreated = trend.map((d) => d.created);
  const trendCompleted = trend.map((d) => d.completed);

  const tagEntries = Array.from(tagStats.entries()).sort((a, b) => b[1] - a[1]).slice(0, 15);
  const tagLabels = tagEntries.map(([t]) => t);
  const tagCounts = tagEntries.map(([, c]) => c);

  const assigneeEntries = Object.entries(assigneeStats).sort((a, b) => b[1].total - a[1].total);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)}</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;background:#f8fafc;color:#1e293b;padding:24px}
.container{max-width:1200px;margin:0 auto}
h1{font-size:22px;margin-bottom:4px}
.subtitle{color:#64748b;font-size:13px;margin-bottom:20px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin-bottom:24px}
.card{background:#fff;border-radius:12px;padding:20px;box-shadow:0 1px 3px rgba(0,0,0,0.06)}
.card h3{font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px}
.card .value{font-size:28px;font-weight:700;color:#0f172a}
.card .value.success{color:#10b981}
.card .value.danger{color:#ef4444}
.section{background:#fff;border-radius:12px;padding:20px;margin-bottom:20px;box-shadow:0 1px 3px rgba(0,0,0,0.06)}
.section h2{font-size:16px;margin-bottom:16px;color:#0f172a}
.chart-container{position:relative;height:260px}
.table{width:100%;border-collapse:collapse;font-size:13px}
.table th,.table td{padding:10px 12px;text-align:left;border-bottom:1px solid #e2e8f0}
.table th{color:#64748b;font-weight:600;font-size:11px;text-transform:uppercase}
.badge{font-size:11px;padding:2px 8px;border-radius:4px;font-weight:500}
.tag-cloud{display:flex;flex-wrap:wrap;gap:8px}
.tag-item{background:#e2e8f0;padding:6px 12px;border-radius:6px;font-size:13px}
.tag-item .count{color:#64748b;margin-left:4px}
@media(max-width:640px){body{padding:12px}.grid{grid-template-columns:1fr 1fr}}
</style>
</head>
<body>
<div class="container">
<h1>${escapeHtml(title)}</h1>
<div class="subtitle">生成时间: ${formatDate(now)} · 统计周期: 近 ${periodDays} 天</div>

<div class="grid">
  <div class="card"><h3>任务总数</h3><div class="value">${total}</div></div>
  <div class="card"><h3>活跃任务</h3><div class="value">${active}</div></div>
  <div class="card"><h3>完成率</h3><div class="value success">${completionRate}%</div></div>
  <div class="card"><h3>逾期任务</h3><div class="value ${overdue > 0 ? "danger" : ""}">${overdue}</div></div>
</div>

<div class="section">
<h2>📈 每日趋势</h2>
<div class="chart-container"><canvas id="trendChart"></canvas></div>
</div>

<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">
  <div class="section">
    <h2>📋 状态分布</h2>
    <div class="chart-container"><canvas id="statusChart"></canvas></div>
  </div>
  <div class="section">
    <h2>🎯 优先级分布</h2>
    <div class="chart-container"><canvas id="priorityChart"></canvas></div>
  </div>
</div>

<div class="section">
<h2>👤 负责人效能</h2>
<table class="table">
<thead><tr><th>负责人</th><th>总任务</th><th>已完成</th><th>进行中</th><th>完成率</th><th>平均耗时</th></tr></thead>
<tbody>
${assigneeEntries.map(([name, s]) => {
  const rate = s.total > 0 ? Math.round((s.completed / s.total) * 100) : 0;
  const avg = s.avgCompletionDays !== null ? `${s.avgCompletionDays}天` : "-";
  const displayName = escapeHtml(name.replace(/^agent:|^user:/, ""));
  return `<tr><td>${displayName}</td><td>${s.total}</td><td>${s.completed}</td><td>${s.inProgress}</td><td>${rate}%</td><td>${avg}</td></tr>`;
}).join("")}
</tbody>
</table>
</div>

<div class="section">
<h2>🏷️ 热门标签</h2>
<div class="chart-container"><canvas id="tagChart"></canvas></div>
</div>

</div>

<script>
const commonOptions={responsive:true,maintainAspectRatio:false,plugins:{legend:{position:'bottom',labels:{boxWidth:12,font:{size:11}}}}};

new Chart(document.getElementById('trendChart'),{
  type:'line',
  data:{
    labels:${JSON.stringify(trendLabels)},
    datasets:[
      {label:'创建',data:${JSON.stringify(trendCreated)},borderColor:'#3b82f6',backgroundColor:'rgba(59,130,246,0.1)',tension:0.3,fill:true},
      {label:'完成',data:${JSON.stringify(trendCompleted)},borderColor:'#10b981',backgroundColor:'rgba(16,185,129,0.1)',tension:0.3,fill:true}
    ]
  },
  options:{...commonOptions,scales:{y:{beginAtZero:true,ticks:{stepSize:1}}}}
});

new Chart(document.getElementById('statusChart'),{
  type:'doughnut',
  data:{
    labels:${JSON.stringify(statusData.map(d=>d.label))},
    datasets:[{data:${JSON.stringify(statusData.map(d=>d.count))},backgroundColor:${JSON.stringify(statusData.map(d=>d.color))}}]
  },
  options:commonOptions
});

new Chart(document.getElementById('priorityChart'),{
  type:'bar',
  data:{
    labels:${JSON.stringify(priorityData.map(d=>d.label))},
    datasets:[{label:'任务数',data:${JSON.stringify(priorityData.map(d=>d.count))},backgroundColor:${JSON.stringify(priorityData.map(d=>d.color))},borderRadius:4}]
  },
  options:{...commonOptions,scales:{y:{beginAtZero:true,ticks:{stepSize:1}}}}
});

new Chart(document.getElementById('tagChart'),{
  type:'bar',
  data:{
    labels:${JSON.stringify(tagLabels)},
    datasets:[{label:'任务数',data:${JSON.stringify(tagCounts)},backgroundColor:'#6366f1',borderRadius:4}]
  },
  options:{...commonOptions,scales:{y:{beginAtZero:true,ticks:{stepSize:1}}}}
});
</script>
</body>
</html>`;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function statusColor(s: TaskStatus): string {
  const colors: Record<TaskStatus, string> = {
    pending: "#9ca3af",
    in_progress: "#3b82f6",
    paused: "#f59e0b",
    failed: "#ef4444",
    completed: "#10b981",
    canceled: "#6b7280",
    archived: "#d1d5db",
  };
  return colors[s];
}

function priorityColor(p: Priority): string {
  const colors: Record<Priority, string> = {
    low: "#22c55e",
    medium: "#3b82f6",
    high: "#f59e0b",
    urgent: "#ef4444",
  };
  return colors[p];
}
