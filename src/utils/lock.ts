import lockfile from "proper-lockfile";
import path from "node:path";
import { ensureDir } from "./fs-atomic.js";

const LOCK_OPTS = {
  stale: 30_000,
  retries: { retries: 5, minTimeout: 50 },
  /** 锁路径在首次加锁前不存在，不能对占位路径做 realpath */
  realpath: false,
};

export async function withTasksLock<T>(
  tasksDir: string,
  fn: () => Promise<T>
): Promise<T> {
  await ensureDir(tasksDir);
  const lockTarget = path.join(tasksDir, ".gts-write");
  const release = await lockfile.lock(lockTarget, LOCK_OPTS);
  try {
    return await fn();
  } finally {
    await release();
  }
}
