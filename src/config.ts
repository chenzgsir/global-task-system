import path from "node:path";

/** 工作区根目录：优先 OPENCLAW_WORKSPACE，否则 ~/.openclaw/workspace */
export function resolveWorkspaceRoot(override?: string): string {
  if (override) return path.resolve(override);
  const env = process.env.OPENCLAW_WORKSPACE;
  if (env) return path.resolve(env);
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  return path.join(home, ".openclaw", "workspace");
}

export function taskPaths(workspaceRoot: string) {
  const tasksDir = path.join(workspaceRoot, "tasks");
  return {
    tasksDir,
    activeDir: path.join(tasksDir, "active"),
    archivedDir: path.join(tasksDir, "archived"),
    activeIndexPath: path.join(tasksDir, "active_index.json"),
    activeIndexTmpPath: path.join(tasksDir, "active_index.json.tmp"),
    archiveIndexPath: path.join(tasksDir, "archive_index.json"),
    rebuildStatePath: path.join(tasksDir, ".rebuild-state.json"),
    taskSessionPath: path.join(tasksDir, ".task-session.json"),
    openclawTaskBootstrapPath: path.join(tasksDir, ".openclaw-task-bootstrap.md"),
    taskLogsRoot: path.join(workspaceRoot, "task-logs"),
  };
}

export function taskLogDir(workspaceRoot: string, taskId: string): string {
  return path.join(taskPaths(workspaceRoot).taskLogsRoot, taskId);
}
