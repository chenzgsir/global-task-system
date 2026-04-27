import fs from "node:fs/promises";
import path from "node:path";
import type { TaskFrontMatter, TaskStep } from "../types.js";
import { nowUtcIso } from "../utils/time.js";
import { resolveWorkspaceRoot } from "../config.js";
import { glob } from "node:fs";

export interface TaskSnapshot {
  version: string;
  timestamp: string;
  reason: string;
  task_id: string;
  front_matter: Omit<TaskFrontMatter, "steps">;
  steps: TaskStep[];
  recent_log_path: string | null;
  context: Record<string, string>;
  source_file: string;
}

export interface SnapshotResult {
  ok: boolean;
  snapshotPath?: string;
  message: string;
}

const SNAPSHOT_VERSION = "1.0";
const DEFAULT_MAX_SNAPSHOTS = 20;
const DEFAULT_MAX_SIZE_MB = 50;

/**
 * 创建任务快照
 */
export async function createTaskSnapshot(
  workspaceRoot: string,
  taskId: string,
  frontMatter: TaskFrontMatter,
  options?: {
    reason?: string;
    recentLogPath?: string | null;
    context?: Record<string, string>;
    sourceFile?: string;
  }
): Promise<SnapshotResult> {
  const root = resolveWorkspaceRoot(workspaceRoot);
  const snapshotDir = path.join(root, "task-snapshots", taskId);
  await fs.mkdir(snapshotDir, { recursive: true });

  const timestamp = nowUtcIso();
  const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
  const snapshotPath = path.join(snapshotDir, filename);

  const { steps, ...fmWithoutSteps } = frontMatter;

  const snapshot: TaskSnapshot = {
    version: SNAPSHOT_VERSION,
    timestamp,
    reason: options?.reason ?? "manual",
    task_id: taskId,
    front_matter: fmWithoutSteps,
    steps: JSON.parse(JSON.stringify(steps)),
    recent_log_path: options?.recentLogPath ?? null,
    context: options?.context ?? {},
    source_file: options?.sourceFile ?? `tasks/active/${taskId}.md`,
  };

  await fs.writeFile(snapshotPath, JSON.stringify(snapshot, null, 2) + "\n", "utf8");

  // 应用保留策略
  await enforceRetentionPolicy(snapshotDir, {
    maxSnapshots: DEFAULT_MAX_SNAPSHOTS,
    maxSizeMB: DEFAULT_MAX_SIZE_MB,
  });

  return {
    ok: true,
    snapshotPath,
    message: `快照已创建：${snapshotPath}`,
  };
}

/**
 * 保留策略：限制快照数量和总大小
 */
async function enforceRetentionPolicy(
  snapshotDir: string,
  policy: { maxSnapshots: number; maxSizeMB: number }
): Promise<void> {
  try {
    const files = await fs.readdir(snapshotDir);
    const snapshots = await Promise.all(
      files
        .filter((f) => f.endsWith(".json"))
        .map(async (f) => {
          const p = path.join(snapshotDir, f);
          const stat = await fs.stat(p);
          return { path: p, name: f, mtime: stat.mtime, size: stat.size };
        })
    );

    // 按修改时间排序（旧的在后）
    snapshots.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());

    // 1. 限制数量
    let toDelete = snapshots.slice(policy.maxSnapshots);

    // 2. 限制总大小
    const maxBytes = policy.maxSizeMB * 1024 * 1024;
    let totalSize = snapshots.reduce((sum, s) => sum + s.size, 0);
    for (const s of snapshots) {
      if (toDelete.includes(s)) continue;
      if (totalSize <= maxBytes) break;
      if (!toDelete.includes(s)) {
        toDelete.push(s);
        totalSize -= s.size;
      }
    }

    for (const s of toDelete) {
      try {
        await fs.unlink(s.path);
      } catch {
        // 忽略删除失败
      }
    }
  } catch {
    // 保留策略失败不影响快照创建
  }
}

/**
 * 列出任务的所有快照
 */
export async function listTaskSnapshots(
  workspaceRoot: string,
  taskId: string
): Promise<{ ok: boolean; snapshots: Array<{ path: string; timestamp: string; reason: string; size: number }>; message: string }> {
  const root = resolveWorkspaceRoot(workspaceRoot);
  const snapshotDir = path.join(root, "task-snapshots", taskId);

  try {
    await fs.access(snapshotDir);
  } catch {
    return { ok: true, snapshots: [], message: "暂无快照" };
  }

  const files = await fs.readdir(snapshotDir);
  const snapshots = await Promise.all(
    files
      .filter((f) => f.endsWith(".json"))
      .map(async (f) => {
        const p = path.join(snapshotDir, f);
        const stat = await fs.stat(p);
        let reason = "unknown";
        let timestamp = f.replace(/\.json$/, "");
        try {
          const raw = await fs.readFile(p, "utf8");
          const data = JSON.parse(raw) as Partial<TaskSnapshot>;
          reason = data.reason ?? "unknown";
          if (data.timestamp) timestamp = data.timestamp;
        } catch {
          // ignore
        }
        return {
          path: p,
          timestamp,
          reason,
          size: stat.size,
        };
      })
  );

  snapshots.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return {
    ok: true,
    snapshots,
    message: `任务 ${taskId} 共有 ${snapshots.length} 个快照`,
  };
}

/**
 * 自动快照管理器
 * 每 intervalMs 毫秒为活跃任务创建快照
 */
export class AutoSnapshotManager {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private workspaceRoot: string,
    private intervalMs: number = 5 * 60 * 1000 // 默认5分钟
  ) {}

  start(callback: (taskId: string, result: SnapshotResult) => void | Promise<void>): void {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(async () => {
      try {
        const root = resolveWorkspaceRoot(this.workspaceRoot);
        const tasksDir = path.join(root, "tasks", "active");
        let files: string[] = [];
        try {
          files = await fs.readdir(tasksDir);
        } catch {
          return;
        }
        const mdFiles = files.filter((f) => f.endsWith(".md"));
        for (const file of mdFiles) {
          const taskId = file.replace(/\.md$/, "");
          // 异步创建快照，不阻塞定时器
          try {
            const { Task } = await import("../storage/task.js");
            const { IndexManager } = await import("../storage/index-manager.js");
            const im = new IndexManager(root);
            const task = await im.readTask(taskId);
            if (!task) continue;
            // 仅对 in_progress 和 failed 状态的任务自动快照
            if (task.frontMatter.status !== "in_progress" && task.frontMatter.status !== "failed") {
              continue;
            }
            const result = await createTaskSnapshot(root, taskId, task.frontMatter, {
              reason: "auto",
              sourceFile: `tasks/active/${taskId}.md`,
            });
            await callback(taskId, result);
          } catch {
            // 单个任务快照失败不影响其他任务
          }
        }
      } catch {
        // 自动快照周期失败不终止定时器
      }
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
  }
}
