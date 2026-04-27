import type { ActiveIndexEntry, Priority, TaskStatus } from "../types.js";
import type { IndexManager } from "../storage/index-manager.js";
import fs from "node:fs/promises";
import path from "node:path";

export type BoardGroupBy = "status" | "assignee" | "priority" | "tag";

export interface BoardOptions {
  outputPath?: string;
  groupBy?: BoardGroupBy;
  title?: string;
}

const STATUS_ORDER: TaskStatus[] = [
  "in_progress",
  "pending",
  "paused",
  "failed",
  "completed",
  "canceled",
  "archived",
];

const STATUS_LABELS: Record<TaskStatus, string> = {
  pending: "待处理",
  in_progress: "进行中",
  paused: "已暂停",
  failed: "失败",
  completed: "已完成",
  canceled: "已取消",
  archived: "已归档",
};

const PRIORITY_COLORS: Record<Priority, string> = {
  low: "#22c55e",
  medium: "#3b82f6",
  high: "#f59e0b",
  urgent: "#ef4444",
};

const PRIORITY_LABELS: Record<Priority, string> = {
  low: "低",
  medium: "中",
  high: "高",
  urgent: "紧急",
};

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isOverdue(entry: ActiveIndexEntry): boolean {
  if (!entry.deadline) return false;
  return entry.deadline < new Date().toISOString() && entry.status !== "completed" && entry.status !== "archived" && entry.status !== "canceled";
}

function groupTasks(
  tasks: ActiveIndexEntry[],
  groupBy: BoardGroupBy
): Map<string, ActiveIndexEntry[]> {
  const groups = new Map<string, ActiveIndexEntry[]>();

  if (groupBy === "status") {
    for (const s of STATUS_ORDER) {
      groups.set(s, []);
    }
    for (const t of tasks) {
      const arr = groups.get(t.status) ?? [];
      arr.push(t);
      groups.set(t.status, arr);
    }
  } else if (groupBy === "assignee") {
    for (const t of tasks) {
      const keys = t.assignees.length > 0 ? t.assignees : ["(未分配)"];
      for (const k of keys) {
        const arr = groups.get(k) ?? [];
        arr.push(t);
        groups.set(k, arr);
      }
    }
  } else if (groupBy === "priority") {
    const priorities: Priority[] = ["urgent", "high", "medium", "low"];
    for (const p of priorities) {
      groups.set(p, []);
    }
    for (const t of tasks) {
      const arr = groups.get(t.priority) ?? [];
      arr.push(t);
      groups.set(t.priority, arr);
    }
  } else if (groupBy === "tag") {
    for (const t of tasks) {
      const taskModule = t as any;
      const tags: string[] = taskModule.tags ?? [];
      const keys = tags.length > 0 ? tags : ["(无标签)"];
      for (const k of keys) {
        const arr = groups.get(k) ?? [];
        arr.push(t);
        groups.set(k, arr);
      }
    }
  }

  return groups;
}

function renderCard(entry: ActiveIndexEntry): string {
  const prioColor = PRIORITY_COLORS[entry.priority];
  const prioLabel = PRIORITY_LABELS[entry.priority];
  const overdueClass = isOverdue(entry) ? "card-overdue" : "";
  const deadlineStr = entry.deadline ? `📅 ${formatDate(entry.deadline)}` : "";
  const assigneesStr = entry.assignees.length > 0 ? `👤 ${entry.assignees.map(a => a.replace(/^agent:|^user:/, "")).join(", ")}` : "";
  const blockedBadge = entry.blocked ? `<span class="badge badge-blocked">阻塞</span>` : "";

  return `
    <div class="task-card ${overdueClass}" data-status="${entry.status}" data-priority="${entry.priority}" data-assignees="${entry.assignees.join(",")}" data-tags="${(entry as any).tags?.join(",") ?? ""}">
      <div class="card-header">
        <span class="priority-dot" style="background:${prioColor}" title="优先级:${prioLabel}"></span>
        <span class="task-title">${escapeHtml(entry.title)}</span>
      </div>
      <div class="card-meta">
        ${deadlineStr ? `<span class="meta-item">${deadlineStr}</span>` : ""}
        ${assigneesStr ? `<span class="meta-item">${assigneesStr}</span>` : ""}
      </div>
      <div class="card-badges">
        <span class="badge" style="background:${prioColor}20;color:${prioColor};border:1px solid ${prioColor}40">${prioLabel}</span>
        <span class="badge badge-status-${entry.status}">${STATUS_LABELS[entry.status]}</span>
        ${blockedBadge}
      </div>
    </div>
  `.trim();
}

function renderBoardHTML(
  groups: Map<string, ActiveIndexEntry[]>,
  groupBy: BoardGroupBy,
  title: string
): string {
  const columns: string[] = [];

  for (const [key, tasks] of groups) {
    const columnTitle =
      groupBy === "status"
        ? STATUS_LABELS[key as TaskStatus] ?? key
        : groupBy === "priority"
        ? PRIORITY_LABELS[key as Priority] ?? key
        : escapeHtml(key);

    const cards = tasks.map(renderCard).join("\n");

    columns.push(`
      <div class="board-column" data-group="${escapeHtml(key)}">
        <div class="column-header">
          <span class="column-title">${columnTitle}</span>
          <span class="column-count">${tasks.length}</span>
        </div>
        <div class="column-body">
          ${cards || '<div class="empty-state">暂无任务</div>'}
        </div>
      </div>
    `);
  }

  const groupButtons = [
    { key: "status", label: "按状态" },
    { key: "assignee", label: "按负责人" },
    { key: "priority", label: "按优先级" },
    { key: "tag", label: "按标签" },
  ];

  const filterButtons = [
    { key: "all", label: "全部" },
    { key: "in_progress", label: "进行中" },
    { key: "pending", label: "待处理" },
    { key: "failed", label: "失败" },
    { key: "completed", label: "已完成" },
  ];

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: #f3f4f6;
      color: #1f2937;
      padding: 20px;
      min-height: 100vh;
    }
    .header {
      max-width: 1600px;
      margin: 0 auto 20px;
    }
    .header h1 {
      font-size: 24px;
      margin-bottom: 12px;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
    }
    .toolbar-section {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .toolbar-label {
      font-size: 13px;
      color: #6b7280;
      font-weight: 500;
    }
    .btn-group {
      display: flex;
      gap: 2px;
      background: #e5e7eb;
      padding: 2px;
      border-radius: 6px;
    }
    .btn {
      padding: 5px 12px;
      border: none;
      background: transparent;
      cursor: pointer;
      font-size: 13px;
      border-radius: 4px;
      color: #374151;
      transition: all 0.15s;
    }
    .btn:hover { background: rgba(255,255,255,0.5); }
    .btn.active { background: #fff; color: #111827; font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,0.05); }
    .board {
      max-width: 1600px;
      margin: 0 auto;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
      gap: 16px;
      align-items: start;
    }
    .board-column {
      background: #fff;
      border-radius: 12px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.08);
      overflow: hidden;
    }
    .column-header {
      padding: 14px 16px;
      border-bottom: 1px solid #f3f4f6;
      display: flex;
      justify-content: space-between;
      align-items: center;
      position: sticky;
      top: 0;
      background: #fff;
      z-index: 1;
    }
    .column-title { font-weight: 600; font-size: 14px; }
    .column-count {
      background: #f3f4f6;
      color: #6b7280;
      font-size: 12px;
      padding: 2px 8px;
      border-radius: 10px;
      font-weight: 600;
    }
    .column-body { padding: 12px; display: flex; flex-direction: column; gap: 10px; }
    .task-card {
      background: #fafafa;
      border: 1px solid #e5e7eb;
      border-radius: 8px;
      padding: 12px;
      cursor: pointer;
      transition: all 0.15s;
    }
    .task-card:hover {
      border-color: #d1d5db;
      box-shadow: 0 2px 8px rgba(0,0,0,0.06);
      transform: translateY(-1px);
    }
    .card-overdue { border-left: 3px solid #ef4444; }
    .card-header { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
    .priority-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
    .task-title { font-weight: 500; font-size: 13px; line-height: 1.4; word-break: break-word; }
    .card-meta { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
    .meta-item { font-size: 11px; color: #6b7280; }
    .card-badges { display: flex; flex-wrap: wrap; gap: 4px; }
    .badge {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 4px;
      font-weight: 500;
    }
    .badge-status-pending { background: #f3f4f6; color: #6b7280; }
    .badge-status-in_progress { background: #dbeafe; color: #1d4ed8; }
    .badge-status-paused { background: #fef3c7; color: #b45309; }
    .badge-status-failed { background: #fee2e2; color: #b91c1c; }
    .badge-status-completed { background: #d1fae5; color: #047857; }
    .badge-status-canceled { background: #f3f4f6; color: #9ca3af; }
    .badge-status-archived { background: #f3f4f6; color: #9ca3af; }
    .badge-blocked { background: #fee2e2; color: #b91c1c; }
    .empty-state { text-align: center; padding: 24px 0; color: #9ca3af; font-size: 13px; }
    .task-card.hidden { display: none; }
    @media (max-width: 640px) {
      .board { grid-template-columns: 1fr; }
      body { padding: 12px; }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>${escapeHtml(title)}</h1>
    <div class="toolbar">
      <div class="toolbar-section">
        <span class="toolbar-label">分组:</span>
        <div class="btn-group" id="groupBy">
          ${groupButtons.map(b => `<button class="btn ${b.key === groupBy ? "active" : ""}" data-group="${b.key}">${b.label}</button>`).join("")}
        </div>
      </div>
      <div class="toolbar-section">
        <span class="toolbar-label">筛选:</span>
        <div class="btn-group" id="filter">
          ${filterButtons.map(b => `<button class="btn ${b.key === "all" ? "active" : ""}" data-filter="${b.key}">${b.label}</button>`).join("")}
        </div>
      </div>
    </div>
  </div>
  <div class="board" id="board">
    ${columns.join("\n")}
  </div>
  <script>
    (function() {
      const board = document.getElementById('board');
      const filterBtns = document.querySelectorAll('#filter .btn');
      let currentFilter = 'all';

      filterBtns.forEach(btn => {
        btn.addEventListener('click', () => {
          filterBtns.forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          currentFilter = btn.dataset.filter;
          applyFilter();
        });
      });

      function applyFilter() {
        const cards = board.querySelectorAll('.task-card');
        cards.forEach(card => {
          const status = card.dataset.status;
          if (currentFilter === 'all' || status === currentFilter) {
            card.classList.remove('hidden');
          } else {
            card.classList.add('hidden');
          }
        });
        updateColumnCounts();
      }

      function updateColumnCounts() {
        const columns = board.querySelectorAll('.board-column');
        columns.forEach(col => {
          const visible = col.querySelectorAll('.task-card:not(.hidden)').length;
          col.querySelector('.column-count').textContent = visible;
        });
      }
    })();
  </script>
</body>
</html>`;
}

export async function generateTaskBoard(
  im: IndexManager,
  options: BoardOptions = {}
): Promise<{ outputPath: string; taskCount: number }> {
  const activeIdx = await im.loadActiveIndex();
  const tasks = activeIdx.tasks;

  const groupBy = options.groupBy ?? "status";
  const title = options.title ?? "任务看板";

  const workspaceRoot = im.getWorkspaceRoot();
  const defaultOutput = path.join(workspaceRoot, "tasks", "board.html");
  const outputPath = options.outputPath ?? defaultOutput;

  const groups = groupTasks(tasks, groupBy);
  const html = renderBoardHTML(groups, groupBy, title);

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, html, "utf-8");

  return { outputPath, taskCount: tasks.length };
}
