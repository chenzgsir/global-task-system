import fs from "node:fs/promises";
import path from "node:path";
import type { ActiveIndex, ActiveIndexEntry, RebuildState, TaskStatus } from "../types.js";
import { taskPaths } from "../config.js";
import { computeDependencyBlock } from "../modules/route-scheduler.js";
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

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export class IndexManager {
  private readonly root: string;
  private readonly paths: ReturnType<typeof taskPaths>;

  constructor(workspaceRoot: string) {
    this.root = workspaceRoot;
    this.paths = taskPaths(workspaceRoot);
  }

  getWorkspaceRoot(): string {
    return this.root;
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

  async loadArchiveIndex(): Promise<ActiveIndex> {
    try {
      const raw = await fs.readFile(this.paths.archiveIndexPath, "utf8");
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

  private async writeArchiveIndex(index: ActiveIndex): Promise<void> {
    const normalized: ActiveIndex = {
      ...index,
      task_count: index.tasks.length,
      last_updated: nowUtcIso(),
    };
    await atomicWriteFile(
      this.paths.archiveIndexPath,
      JSON.stringify(normalized, null, 2) + "\n"
    );
  }

  private activeTaskFilePath(taskId: string): string {
    return path.join(this.paths.activeDir, `${taskId}.md`);
  }

  private archivedTaskFilePath(taskId: string): string {
    return path.join(this.paths.archivedDir, `${taskId}.md`);
  }

  async locateTaskFile(taskId: string): Promise<"active" | "archived" | null> {
    if (await pathExists(this.activeTaskFilePath(taskId))) return "active";
    if (await pathExists(this.archivedTaskFilePath(taskId))) return "archived";
    return null;
  }

  async readTask(taskId: string): Promise<Task | null> {
    const loc = await this.locateTaskFile(taskId);
    const filePath =
      loc === "active"
        ? this.activeTaskFilePath(taskId)
        : loc === "archived"
          ? this.archivedTaskFilePath(taskId)
          : null;
    if (!filePath) return null;
    try {
      const raw = await fs.readFile(filePath, "utf8");
      return Task.parse(raw);
    } catch (e: unknown) {
      const err = e as NodeJS.ErrnoException;
      if (err.code === "ENOENT") return null;
      throw e;
    }
  }

  /** 先落盘 .md，再更新索引（设计 2.5）；新任务仅写入 active/ */
  async saveTask(task: Task, options?: { skipRecompute?: boolean }): Promise<void> {
    await this.ensureLayout();
    const taskId = task.frontMatter.task_id;
    const loc = await this.locateTaskFile(taskId);
    const md = task.toMarkdown();

    await withTasksLock(this.paths.tasksDir, async () => {
      const filePath =
        loc === "archived"
          ? this.archivedTaskFilePath(taskId)
          : this.activeTaskFilePath(taskId);

      await atomicWriteFile(filePath, md);

      if (loc === "archived") {
        const aidx = await this.loadActiveIndex();
        aidx.tasks = aidx.tasks.filter((t) => t.task_id !== taskId);
        await this.writeActiveIndex(aidx);
        const arc = await this.loadArchiveIndex();
        const entry = task.toIndexEntry("archived");
        const ix = arc.tasks.findIndex((t) => t.task_id === entry.task_id);
        if (ix >= 0) arc.tasks[ix] = entry;
        else arc.tasks.push(entry);
        await this.writeArchiveIndex(arc);
      } else {
        const arc = await this.loadArchiveIndex();
        arc.tasks = arc.tasks.filter((t) => t.task_id !== taskId);
        await this.writeArchiveIndex(arc);
        const aidx = await this.loadActiveIndex();
        const entry = task.toIndexEntry("active");
        const ix = aidx.tasks.findIndex((t) => t.task_id === entry.task_id);
        if (ix >= 0) aidx.tasks[ix] = entry;
        else aidx.tasks.push(entry);
        await this.writeActiveIndex(aidx);
      }

      if (!options?.skipRecompute) {
        await this.recomputeBlockedFlagsUnlocked();
      }
      const rel =
        loc === "archived"
          ? `archived/${taskId}.md`
          : `active/${taskId}.md`;
      await this.touchRebuildStateForPath(rel);
    });
  }

  /**
   * 批量保存任务，仅最后计算一次阻塞标志，显著提升批量创建性能。
   */
  async saveTasksBulk(tasks: Task[]): Promise<void> {
    if (tasks.length === 0) return;
    await this.ensureLayout();

    await withTasksLock(this.paths.tasksDir, async () => {
      for (const task of tasks) {
        const taskId = task.frontMatter.task_id;
        const loc = await this.locateTaskFile(taskId);
        const md = task.toMarkdown();
        const filePath =
          loc === "archived"
            ? this.archivedTaskFilePath(taskId)
            : this.activeTaskFilePath(taskId);
        await atomicWriteFile(filePath, md);

        if (loc === "archived") {
          const aidx = await this.loadActiveIndex();
          aidx.tasks = aidx.tasks.filter((t) => t.task_id !== taskId);
          await this.writeActiveIndex(aidx);
          const arc = await this.loadArchiveIndex();
          const entry = task.toIndexEntry("archived");
          const ix = arc.tasks.findIndex((t) => t.task_id === entry.task_id);
          if (ix >= 0) arc.tasks[ix] = entry;
          else arc.tasks.push(entry);
          await this.writeArchiveIndex(arc);
        } else {
          const arc = await this.loadArchiveIndex();
          arc.tasks = arc.tasks.filter((t) => t.task_id !== taskId);
          await this.writeArchiveIndex(arc);
          const aidx = await this.loadActiveIndex();
          const entry = task.toIndexEntry("active");
          const ix = aidx.tasks.findIndex((t) => t.task_id === entry.task_id);
          if (ix >= 0) aidx.tasks[ix] = entry;
          else aidx.tasks.push(entry);
          await this.writeActiveIndex(aidx);
        }
      }

      await this.recomputeBlockedFlagsUnlocked();

      for (const task of tasks) {
        const taskId = task.frontMatter.task_id;
        const loc = await this.locateTaskFile(taskId);
        const rel =
          loc === "archived"
            ? `archived/${taskId}.md`
            : `active/${taskId}.md`;
        await this.touchRebuildStateForPath(rel);
      }
    });
  }

  /**
   * 将 active 下任务移至 archived/，维护双索引（completed|canceled → archived）。
   */
  async archiveTask(taskId: string): Promise<{ ok: boolean; message: string }> {
    await this.ensureLayout();
    return withTasksLock(this.paths.tasksDir, async () => {
      const loc = await this.locateTaskFile(taskId);
      if (loc !== "active") {
        return {
          ok: false,
          message:
            loc === "archived"
              ? `任务已在归档目录：${taskId}`
              : `任务不存在：${taskId}`,
        };
      }
      const raw = await fs.readFile(this.activeTaskFilePath(taskId), "utf8");
      const task = Task.parse(raw);
      const st = task.frontMatter.status;
      if (st !== "completed" && st !== "canceled") {
        return {
          ok: false,
          message: `仅 completed 或 canceled 可归档，当前为 ${st}`,
        };
      }
      const next = task.bumpRevision({ status: "archived" });
      const dest = this.archivedTaskFilePath(taskId);
      await atomicWriteFile(dest, next.toMarkdown());
      try {
        await fs.unlink(this.activeTaskFilePath(taskId));
      } catch (e: unknown) {
        const err = e as NodeJS.ErrnoException;
        if (err.code !== "ENOENT") throw e;
      }
      await this.removeStepLocksForTask(taskId);

      const aidx = await this.loadActiveIndex();
      aidx.tasks = aidx.tasks.filter((t) => t.task_id !== taskId);
      await this.writeActiveIndex(aidx);

      const arc = await this.loadArchiveIndex();
      const entry = next.toIndexEntry("archived");
      const ix = arc.tasks.findIndex((t) => t.task_id === entry.task_id);
      if (ix >= 0) arc.tasks[ix] = entry;
      else arc.tasks.push(entry);
      await this.writeArchiveIndex(arc);

      await this.recomputeBlockedFlagsUnlocked();
      await this.touchRebuildStateForPath(`archived/${taskId}.md`);
      return { ok: true, message: `已归档任务 ${taskId}（archived/${taskId}.md）` };
    });
  }

  /**
   * 将 archived/ 下任务移回 active/，恢复为 completed 状态。
   */
  async unarchiveTask(taskId: string): Promise<{ ok: boolean; message: string }> {
    await this.ensureLayout();
    return withTasksLock(this.paths.tasksDir, async () => {
      const loc = await this.locateTaskFile(taskId);
      if (loc !== "archived") {
        return {
          ok: false,
          message:
            loc === "active"
              ? `任务已在活跃目录：${taskId}`
              : `任务不存在：${taskId}`,
        };
      }
      const raw = await fs.readFile(this.archivedTaskFilePath(taskId), "utf8");
      const task = Task.parse(raw);
      const next = task.bumpRevision({ status: "completed" });
      const dest = this.activeTaskFilePath(taskId);
      await atomicWriteFile(dest, next.toMarkdown());
      try {
        await fs.unlink(this.archivedTaskFilePath(taskId));
      } catch (e: unknown) {
        const err = e as NodeJS.ErrnoException;
        if (err.code !== "ENOENT") throw e;
      }

      const arc = await this.loadArchiveIndex();
      arc.tasks = arc.tasks.filter((t) => t.task_id !== taskId);
      await this.writeArchiveIndex(arc);

      const aidx = await this.loadActiveIndex();
      const entry = next.toIndexEntry("active");
      const ix = aidx.tasks.findIndex((t) => t.task_id === entry.task_id);
      if (ix >= 0) aidx.tasks[ix] = entry;
      else aidx.tasks.push(entry);
      await this.writeActiveIndex(aidx);

      await this.recomputeBlockedFlagsUnlocked();
      await this.touchRebuildStateForPath(`active/${taskId}.md`);
      return { ok: true, message: `已恢复任务 ${taskId}（active/${taskId}.md）` };
    });
  }

  private async removeStepLocksForTask(taskId: string): Promise<void> {
    let names: string[] = [];
    try {
      names = await fs.readdir(this.paths.activeDir);
    } catch {
      return;
    }
    const prefix = `${taskId}.step-`;
    for (const n of names) {
      if (n.startsWith(prefix) && n.endsWith(".lock")) {
        try {
          await fs.unlink(path.join(this.paths.activeDir, n));
        } catch {
          /* 忽略 */
        }
      }
    }
  }

  private async recomputeBlockedFlagsUnlocked(): Promise<void> {
    const activeIdx = await this.loadActiveIndex();
    const archiveIdx = await this.loadArchiveIndex();
    const statusMap = new Map<string, TaskStatus>();
    for (const e of activeIdx.tasks) statusMap.set(e.task_id, e.status);
    for (const e of archiveIdx.tasks) statusMap.set(e.task_id, e.status);

    const newTasks: ActiveIndexEntry[] = [];
    for (const e of activeIdx.tasks) {
      // V1.2.0 优化：优先使用索引中的依赖信息，避免文件读取
      const deps = e.dependencies;
      // 如果索引中缺少依赖信息（旧数据），回退到文件读取
      if (!Array.isArray(deps)) {
        const t = await this.readTask(e.task_id);
        if (!t) {
          newTasks.push({ ...e, blocked: false, block_reason: null });
          continue;
        }
        const fm = t.frontMatter;
        const { blocked, block_reason } = computeDependencyBlock(
          fm.dependencies,
          statusMap
        );
        newTasks.push({
          ...e,
          title: fm.title,
          status: fm.status,
          priority: fm.priority,
          deadline: fm.deadline,
          updated_at: fm.updated_at,
          assignees: [...fm.assignees],
          visibility: fm.visibility,
          creator: fm.creator,
          blocked,
          block_reason,
          dependencies: [...fm.dependencies],
        });
        continue;
      }

      const { blocked, block_reason } = computeDependencyBlock(deps, statusMap);
      newTasks.push({
        ...e,
        blocked,
        block_reason,
      });
    }
    await this.writeActiveIndex({ ...activeIdx, tasks: newTasks });
  }

  async deleteTask(
    taskId: string,
    options: { force?: boolean } = {}
  ): Promise<{ ok: boolean; message: string }> {
    await this.ensureLayout();
    return withTasksLock(this.paths.tasksDir, async () => {
      const loc = await this.locateTaskFile(taskId);
      if (!loc) {
        return { ok: false, message: `任务不存在：${taskId}` };
      }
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
      const filePath =
        loc === "active"
          ? this.activeTaskFilePath(taskId)
          : this.archivedTaskFilePath(taskId);
      try {
        await fs.unlink(filePath);
      } catch (e: unknown) {
        const err = e as NodeJS.ErrnoException;
        if (err.code !== "ENOENT") throw e;
      }
      if (loc === "active") {
        await this.removeStepLocksForTask(taskId);
        const aidx = await this.loadActiveIndex();
        aidx.tasks = aidx.tasks.filter((t) => t.task_id !== taskId);
        await this.writeActiveIndex(aidx);
      } else {
        const arc = await this.loadArchiveIndex();
        arc.tasks = arc.tasks.filter((t) => t.task_id !== taskId);
        await this.writeArchiveIndex(arc);
      }
      await this.recomputeBlockedFlagsUnlocked();
      return { ok: true, message: `已删除任务 ${taskId}` };
    });
  }

  async rebuildIndex(options: {
    dryRun?: boolean;
    fast?: boolean;
    scope?: "active" | "archive" | "all";
  }): Promise<{ message: string; count: number }> {
    const scope = options.scope ?? "active";
    await this.ensureLayout();

    if (scope === "active") {
      return this.rebuildActiveOnly(options);
    }
    if (scope === "archive") {
      return this.rebuildArchiveOnly(options);
    }
    const a = await this.rebuildActiveOnly(options);
    const b = await this.rebuildArchiveOnly(options);
    return {
      message:
        `[rebuild-index] all: active ${a.count} + archive ${b.count} 条` +
        (options.dryRun ? " [dry-run，未写入]" : ""),
      count: a.count + b.count,
    };
  }

  private async rebuildActiveOnly(options: {
    dryRun?: boolean;
    fast?: boolean;
  }): Promise<{ message: string; count: number }> {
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
        nextTasks.push(task.toIndexEntry("active"));
        state.file_mtimes[rel] = mtimeMs;
      }

      const message =
        `[rebuild-index] active: ${nextTasks.length} 条` +
        (options.fast && usedFast ? "（已启用 --fast）" : "（全量扫描）") +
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
        await this.recomputeBlockedFlagsUnlocked();
      }

      return { message, count: nextTasks.length };
    });
  }

  private async rebuildArchiveOnly(options: {
    dryRun?: boolean;
    fast?: boolean;
  }): Promise<{ message: string; count: number }> {
    return withTasksLock(this.paths.tasksDir, async () => {
      const files = await fs.readdir(this.paths.archivedDir);
      const mdFiles = files.filter((f) => f.endsWith(".md"));
      const prev = await this.loadArchiveIndex();
      const state = await this.loadRebuildState();
      const nextTasks: ActiveIndexEntry[] = [];
      let usedFast = false;

      for (const name of mdFiles) {
        const rel = `archived/${name}`;
        const full = path.join(this.paths.archivedDir, name);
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
        nextTasks.push(task.toIndexEntry("archived"));
        state.file_mtimes[rel] = mtimeMs;
      }

      const message =
        `[rebuild-index] archive: ${nextTasks.length} 条` +
        (options.fast && usedFast ? "（已启用 --fast）" : "（全量扫描）") +
        (options.dryRun ? " [dry-run，未写入]" : "");

      if (!options.dryRun) {
        await this.writeArchiveIndex({
          version: INDEX_VERSION,
          task_count: nextTasks.length,
          last_updated: nowUtcIso(),
          tasks: nextTasks,
        });
        state.last_full_rebuild_at = nowUtcIso();
        await this.saveRebuildState(state);
        await this.recomputeBlockedFlagsUnlocked();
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
