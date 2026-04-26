import fs from "node:fs/promises";
import path from "node:path";
import { resolveWorkspaceRoot } from "../config.js";
import { IndexManager } from "../storage/index-manager.js";

export interface CleanResult {
  ok: boolean;
  deletedTasks: string[];
  deletedSnapshots: number;
  deletedLogs: number;
  totalFreedBytes: number;
  message: string;
}

export interface CleanOptions {
  /** 归档任务保留天数，默认30 */
  days?: number;
  /** 仅预览不删除 */
  dryRun?: boolean;
  /** 是否包含快照清理 */
  includeSnapshots?: boolean;
  /** 是否包含日志清理 */
  includeLogs?: boolean;
}

/**
 * 清理超过指定天数的已归档任务及孤儿数据
 * 默认不碰 active/ 目录下的任务
 */
export async function cleanArchivedTasks(
  workspaceRoot?: string,
  options: CleanOptions = {}
): Promise<CleanResult> {
  const root = resolveWorkspaceRoot(workspaceRoot);
  const days = options.days ?? 30;
  const dryRun = options.dryRun ?? false;
  const includeSnapshots = options.includeSnapshots ?? false;
  const includeLogs = options.includeLogs ?? false;

  const cutoffTime = Date.now() - days * 24 * 60 * 60 * 1000;
  const im = new IndexManager(root);

  const result: CleanResult = {
    ok: true,
    deletedTasks: [],
    deletedSnapshots: 0,
    deletedLogs: 0,
    totalFreedBytes: 0,
    message: "",
  };

  // 1. 加载归档索引
  let archiveIndex;
  try {
    archiveIndex = await im.loadArchiveIndex();
  } catch {
    return { ...result, message: "归档索引不存在，无需清理" };
  }

  const tasksToDelete: Array<{ taskId: string; mtime: Date; path: string }> = [];

  for (const entry of archiveIndex.tasks) {
    const archivedPath = path.join(root, "tasks", "archived", `${entry.task_id}.md`);
    try {
      const stat = await fs.stat(archivedPath);
      if (stat.mtime.getTime() < cutoffTime) {
        tasksToDelete.push({ taskId: entry.task_id, mtime: stat.mtime, path: archivedPath });
      }
    } catch {
      // 文件不存在，跳过
    }
  }

  // 2. 删除旧归档任务
  for (const item of tasksToDelete) {
    try {
      const stat = await fs.stat(item.path);
      if (!dryRun) {
        await fs.unlink(item.path);
      }
      result.deletedTasks.push(item.taskId);
      result.totalFreedBytes += stat.size;
    } catch {
      // 忽略删除失败
    }
  }

  // 3. 清理孤儿快照（任务已不存在的快照目录）
  if (includeSnapshots) {
    const snapshotDir = path.join(root, "task-snapshots");
    try {
      await fs.access(snapshotDir);
      const snapshotDirs = await fs.readdir(snapshotDir, { withFileTypes: true });
      const allTaskIds = new Set([
        ...archiveIndex.tasks.map((t) => t.task_id),
      ]);
      // 同时加载活跃索引
      try {
        const activeIndex = await im.loadActiveIndex();
        for (const t of activeIndex.tasks) allTaskIds.add(t.task_id);
      } catch {
        // ignore
      }

      for (const dir of snapshotDirs) {
        if (!dir.isDirectory()) continue;
        const taskId = dir.name;
        if (!allTaskIds.has(taskId)) {
          const dirPath = path.join(snapshotDir, taskId);
          try {
            const files = await fs.readdir(dirPath);
            let dirSize = 0;
            for (const f of files) {
              const fp = path.join(dirPath, f);
              const st = await fs.stat(fp);
              dirSize += st.size;
            }
            if (!dryRun) {
              await fs.rm(dirPath, { recursive: true, force: true });
            }
            result.deletedSnapshots += files.length;
            result.totalFreedBytes += dirSize;
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // 快照目录不存在
    }
  }

  // 4. 清理旧日志
  if (includeLogs) {
    const logsDir = path.join(root, "task-logs");
    try {
      await fs.access(logsDir);
      const logDirs = await fs.readdir(logsDir, { withFileTypes: true });
      for (const dir of logDirs) {
        if (!dir.isDirectory()) continue;
        const taskLogDir = path.join(logsDir, dir.name);
        const files = await fs.readdir(taskLogDir);
        for (const file of files) {
          const fp = path.join(taskLogDir, file);
          try {
            const st = await fs.stat(fp);
            if (st.mtime.getTime() < cutoffTime) {
              if (!dryRun) {
                await fs.unlink(fp);
              }
              result.deletedLogs++;
              result.totalFreedBytes += st.size;
            }
          } catch {
            // ignore
          }
        }
        // 如果目录空了，尝试删除
        if (!dryRun) {
          try {
            const remaining = await fs.readdir(taskLogDir);
            if (remaining.length === 0) {
              await fs.rmdir(taskLogDir);
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // 日志目录不存在
    }
  }

  // 5. 重新构建归档索引（如果删除了任务）
  if (result.deletedTasks.length > 0 && !dryRun) {
    try {
      await im.rebuildIndex({ scope: "archive", dryRun: false });
    } catch {
      // ignore
    }
  }

  const freedMB = (result.totalFreedBytes / (1024 * 1024)).toFixed(2);
  const mode = dryRun ? "[预览模式]" : "";
  result.message = `${mode}清理完成：删除 ${result.deletedTasks.length} 个归档任务、${result.deletedSnapshots} 个孤儿快照、${result.deletedLogs} 个日志文件，释放约 ${freedMB} MB`;

  return result;
}
