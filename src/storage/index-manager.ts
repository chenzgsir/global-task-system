import fs from "node:fs/promises";
import path from "node:path";
import type { ActiveIndex, ActiveIndexEntry, RebuildState } from "../types.js";
import { taskPaths } from "../config.js";
import { Task } from "./task.js";
import { atomicWriteFile, ensureDir } from "../utils/fs-atomic.js";
import { withTasksLock } from "../utils/lock.js";
import { nowUtcIso } from "../utils/time.js";

const INDEX_VERSION = "1.0";

function emptyIndex(): ActiveIndex {
  return {
    version: INDEX_VERSION,
    task_count: 0,
    last_updated: nowUtcIso(),
    tasks: [],
  };
}

export class IndexManager {
  private readonly root: string;
  private readonly paths: ReturnType<typeof taskPaths>;

  constructor(workspaceRoot: string) {
    this.root = workspaceRoot;
    this.paths = taskPaths(workspaceRoot);
  }

  async ensureLayout(): Promise<void> {
    await ensureDir(this.paths.activeDir);
    await ensureDir(this.paths.archivedDir);
  }

  async loadActiveIndex(): Promise<ActiveIndex> {
    try {
      const raw = await fs.readFile(this.paths.activeIndexPath, "utf8");
      const data = JSON.parse(raw) as ActiveIndex;
      if (!data.tasks || !Array.isArray(data.tasks)) return emptyIndex();
      return {
        ...data,
        version: data.version ?? INDEX_VERSION,
        task_count: data.tasks.length,
      };
    } catch (e: unknown) {
      const err = e as NodeJS.ErrnoException;
      if (err.code === "ENOENT") return emptyIndex();
      throw e;
    }
  }

  private async writeActiveIndex(index: ActiveIndex): Promise<void> {
    const normalized: ActiveIndex = {
      ...index,
      task_count: index.tasks.length,
      last_updated: nowUtcIso(),
    };
    await atomicWriteFile(
      this.paths.activeIndexPath,
      JSON.stringify(normalized, null, 2) + "\n"
    );
  }

  private taskFilePath(taskId: string): string {
    return path.join(this.paths.activeDir, `${taskId}.md`);
  }

  /** 先落盘 .md，再更新 active_index（设计 2.5） */
  async saveTask(task: Task): Promise<void> {
    await this.ensureLayout();
    const md = task.toMarkdown();
    const filePath = this.taskFilePath(task.frontMatter.task_id);
    await withTasksLock(this.paths.tasksDir, async () => {
      await atomicWriteFile(filePath, md);
      const index = await this.loadActiveIndex();
      const entry = task.toIndexEntry();
      const idx = index.tasks.findIndex((t) => t.task_id === entry.task_id);
      if (idx >= 0) index.tasks[idx] = entry;
      else index.tasks.push(entry);
      await this.writeActiveIndex(index);
      await this.touchRebuildStateForPath(`active/${task.frontMatter.task_id}.md`);
    });
  }

  async readTask(taskId: string): Promise<Task | null> {
    const filePath = this.taskFilePath(taskId);
    try {
      const raw = await fs.readFile(filePath, "utf8");
      return Task.parse(raw);
    } catch (e: unknown) {
      const err = e as NodeJS.ErrnoException;
      if (err.code === "ENOENT") return null;
      throw e;
    }
  }

  async deleteTask(
    taskId: string,
    options: { force?: boolean } = {}
  ): Promise<{ ok: boolean; message: string }> {
    await this.ensureLayout();
    const filePath = this.taskFilePath(taskId);
    return withTasksLock(this.paths.tasksDir, async () => {
      const existing = await this.readTask(taskId);
      if (!existing) {
        return { ok: false, message: `任务不存在：${taskId}` };
      }
      const st = existing.frontMatter.status;
      const deletable =
        options.force ||
        st === "canceled" ||
        st === "archived" ||
        st === "pending";
      if (!deletable) {
        return {
          ok: false,
          message:
            `任务状态为 ${st}，默认禁止删除。请使用 /task delete ${taskId} --force`,
        };
      }
      try {
        await fs.unlink(filePath);
      } catch (e: unknown) {
        const err = e as NodeJS.ErrnoException;
        if (err.code !== "ENOENT") throw e;
      }
      const index = await this.loadActiveIndex();
      index.tasks = index.tasks.filter((t) => t.task_id !== taskId);
      await this.writeActiveIndex(index);
      return { ok: true, message: `已删除任务 ${taskId}` };
    });
  }

  async rebuildIndex(options: {
    dryRun?: boolean;
    fast?: boolean;
    scope?: "active" | "archive" | "all";
  }): Promise<{ message: string; count: number }> {
    const scope = options.scope ?? "active";
    if (scope !== "active") {
      return {
        message: "V0.1 仅支持 scope=active 的索引重建",
        count: 0,
      };
    }
    await this.ensureLayout();
    return withTasksLock(this.paths.tasksDir, async () => {
      const files = await fs.readdir(this.paths.activeDir);
      const mdFiles = files.filter((f) => f.endsWith(".md"));
      const prev = await this.loadActiveIndex();
      const state = await this.loadRebuildState();
      const nextTasks: ActiveIndexEntry[] = [];
      let usedFast = false;

      for (const name of mdFiles) {
        const rel = `active/${name}`;
        const full = path.join(this.paths.activeDir, name);
        const stat = await fs.stat(full);
        const mtimeMs = stat.mtimeMs;
        const taskId = name.replace(/\.md$/, "");

        if (options.fast && state.file_mtimes[rel] === mtimeMs) {
          const kept = prev.tasks.find((t) => t.task_id === taskId);
          if (kept) {
            nextTasks.push(kept);
            usedFast = true;
            continue;
          }
        }

        const raw = await fs.readFile(full, "utf8");
        const task = Task.parse(raw);
        nextTasks.push(task.toIndexEntry());
        state.file_mtimes[rel] = mtimeMs;
      }

      const message =
        `[rebuild-index] active: ${nextTasks.length} 条` +
        (options.fast && usedFast ? "（已启用 --fast 跳过未改 mtime）" : "（全量扫描）") +
        (options.dryRun ? " [dry-run，未写入]" : "");

      if (!options.dryRun) {
        await this.writeActiveIndex({
          version: INDEX_VERSION,
          task_count: nextTasks.length,
          last_updated: nowUtcIso(),
          tasks: nextTasks,
        });
        state.last_full_rebuild_at = nowUtcIso();
        await this.saveRebuildState(state);
      }

      return { message, count: nextTasks.length };
    });
  }

  private async loadRebuildState(): Promise<RebuildState> {
    try {
      const raw = await fs.readFile(this.paths.rebuildStatePath, "utf8");
      return JSON.parse(raw) as RebuildState;
    } catch {
      return {
        version: "1.0",
        file_mtimes: {},
        last_full_rebuild_at: "",
      };
    }
  }

  private async saveRebuildState(state: RebuildState): Promise<void> {
    await atomicWriteFile(
      this.paths.rebuildStatePath,
      JSON.stringify(state, null, 2) + "\n"
    );
  }

  private async touchRebuildStateForPath(relPath: string): Promise<void> {
    try {
      const full = path.join(this.paths.tasksDir, relPath);
      const stat = await fs.stat(full);
      const state = await this.loadRebuildState();
      state.file_mtimes[relPath] = stat.mtimeMs;
      await this.saveRebuildState(state);
    } catch {
      /* 忽略 */
    }
  }
}
