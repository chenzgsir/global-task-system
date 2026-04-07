import fs from "node:fs/promises";
import path from "node:path";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { resolveWorkspaceRoot } from "../config.js";
import { nowUtcIso } from "../utils/time.js";

export interface BackupResult {
  ok: boolean;
  backupPath?: string;
  size?: number;
  message: string;
}

/**
 * 创建全量任务备份
 * @param workspaceRoot 工作区根目录
 * @param keepDays 保留备份天数，默认7天
 */
export async function createFullBackup(workspaceRoot?: string, keepDays: number = 7): Promise<BackupResult> {
  const root = resolveWorkspaceRoot(workspaceRoot);
  const tasksDir = path.join(root, "tasks");
  const backupDir = path.join(root, "backups");

  // 创建备份目录
  await fs.mkdir(backupDir, { recursive: true });

  // 检查任务目录是否存在
  try {
    await fs.access(tasksDir);
  } catch (e) {
    return { ok: false, message: "任务目录不存在，无需备份" };
  }

  // 生成备份文件名
  const timestamp = nowUtcIso().replace(/[:T]/g, "-").replace(/\.\d+Z$/, "");
  const backupFileName = `gts-backup-${timestamp}.tar.gz`;
  const backupPath = path.join(backupDir, backupFileName);

  try {
    // 使用tar打包并gzip压缩
    const { execa } = await import("execa");
    await execa("tar", ["-czf", backupPath, "-C", root, "tasks"], { stdio: "ignore" });

    // 清理旧备份
    const files = await fs.readdir(backupDir);
    const cutoffTime = Date.now() - keepDays * 24 * 60 * 60 * 1000;
    for (const file of files) {
      if (file.startsWith("gts-backup-") && file.endsWith(".tar.gz")) {
        const filePath = path.join(backupDir, file);
        const stat = await fs.stat(filePath);
        if (stat.mtime.getTime() < cutoffTime) {
          await fs.unlink(filePath);
        }
      }
    }

    const stat = await fs.stat(backupPath);
    return {
      ok: true,
      backupPath,
      size: stat.size,
      message: `备份成功：${backupPath}（大小：${formatFileSize(stat.size)}），已清理${keepDays}天前的旧备份`
    };
  } catch (e) {
    return { ok: false, message: `备份失败：${(e as Error).message}` };
  }
}

/**
 * 从备份恢复
 * @param backupPath 备份文件路径
 * @param workspaceRoot 工作区根目录
 * @param overwrite 是否覆盖现有任务，默认false
 */
export async function restoreFromBackup(backupPath: string, workspaceRoot?: string, overwrite: boolean = false): Promise<BackupResult> {
  const root = resolveWorkspaceRoot(workspaceRoot);
  
  try {
    await fs.access(backupPath);
  } catch (e) {
    return { ok: false, message: "备份文件不存在" };
  }

  const tempDir = path.join(root, "temp-restore");
  await fs.mkdir(tempDir, { recursive: true });

  try {
    // 解压到临时目录
    const { execa } = await import("execa");
    await execa("tar", ["-xzf", backupPath, "-C", tempDir], { stdio: "ignore" });

    const restoredTasksDir = path.join(tempDir, "tasks");
    const targetTasksDir = path.join(root, "tasks");

    if (overwrite) {
      // 覆盖现有任务
      await fs.rm(targetTasksDir, { recursive: true, force: true });
      await fs.rename(restoredTasksDir, targetTasksDir);
    } else {
      // 合并到现有任务，不覆盖
      const files = await fs.readdir(restoredTasksDir, { withFileTypes: true });
      for (const file of files) {
        const srcPath = path.join(restoredTasksDir, file.name);
        const destPath = path.join(targetTasksDir, file.name);
        if (file.isDirectory()) {
          await fs.cp(srcPath, destPath, { recursive: true, force: false });
        } else {
          await fs.copyFile(srcPath, destPath, fs.constants.COPYFILE_EXCL);
        }
      }
    }

    // 清理临时目录
    await fs.rm(tempDir, { recursive: true, force: true });

    return {
      ok: true,
      message: `恢复成功：${backupPath} → ${targetTasksDir}（覆盖模式：${overwrite ? "开启" : "关闭"}）`
    };
  } catch (e) {
    await fs.rm(tempDir, { recursive: true, force: true });
    return { ok: false, message: `恢复失败：${(e as Error).message}` };
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
