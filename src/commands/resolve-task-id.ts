import type { IndexManager } from "../storage/index-manager.js";

function matchesPrefix(id: string, prefix: string): boolean {
  return id.toLowerCase().startsWith(prefix.toLowerCase());
}

async function loadCombinedIndexTasks(im: IndexManager): Promise<
  { task_id: string }[]
> {
  const [active, archive] = await Promise.all([
    im.loadActiveIndex(),
    im.loadArchiveIndex(),
  ]);
  const seen = new Set<string>();
  const out: { task_id: string }[] = [];
  for (const t of active.tasks) {
    if (!seen.has(t.task_id)) {
      seen.add(t.task_id);
      out.push({ task_id: t.task_id });
    }
  }
  for (const t of archive.tasks) {
    if (!seen.has(t.task_id)) {
      seen.add(t.task_id);
      out.push({ task_id: t.task_id });
    }
  }
  return out;
}

/**
 * 解析完整 UUID 或唯一前缀；在活跃与归档索引中查找。
 */
export async function resolveTaskId(
  im: IndexManager,
  idOrPrefix: string
): Promise<{ id: string } | { error: string }> {
  const trimmed = idOrPrefix.trim();
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      trimmed
    )
  ) {
    const t = await im.readTask(trimmed);
    return t ? { id: trimmed } : { error: `未找到任务：${trimmed}` };
  }
  const combined = await loadCombinedIndexTasks(im);
  const matches = combined.filter((e) => matchesPrefix(e.task_id, trimmed));
  if (matches.length === 1) return { id: matches[0]!.task_id };
  if (matches.length === 0) return { error: `未找到任务：${trimmed}` };
  return {
    error: `ID 前缀不唯一，请使用完整 UUID：\n${matches.map((m) => m.task_id).join("\n")}`,
  };
}
