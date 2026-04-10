import type { IndexManager } from "../storage/index-manager.js";
import { pinyin } from "pinyin-pro";

function matchesPrefix(id: string, prefix: string): boolean {
  return id.toLowerCase().startsWith(prefix.toLowerCase());
}

function matchesTitlePrefix(title: string, prefix: string): boolean {
  const lowerPrefix = prefix.toLowerCase();
  // 1. 直接匹配原标题前缀
  if (title.toLowerCase().startsWith(lowerPrefix)) return true;
  // 2. 匹配全拼前缀
  const fullPinyin = pinyin(title, { toneType: 'none', type: 'array' }).join('').toLowerCase();
  if (fullPinyin.startsWith(lowerPrefix)) return true;
  // 3. 匹配拼音首字母前缀
  const firstLetters = pinyin(title, { pattern: 'first', toneType: 'none', type: 'array' }).join('').toLowerCase();
  if (firstLetters.startsWith(lowerPrefix)) return true;
  return false;
}

async function loadCombinedIndexTasks(im: IndexManager): Promise<
  { task_id: string, title: string }[]
> {
  const [active, archive] = await Promise.all([
    im.loadActiveIndex(),
    im.loadArchiveIndex(),
  ]);
  const seen = new Set<string>();
  const out: { task_id: string, title: string }[] = [];
  for (const t of active.tasks) {
    if (!seen.has(t.task_id)) {
      seen.add(t.task_id);
      out.push({ task_id: t.task_id, title: t.title || '' });
    }
  }
  for (const t of archive.tasks) {
    if (!seen.has(t.task_id)) {
      seen.add(t.task_id);
      out.push({ task_id: t.task_id, title: t.title || '' });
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
  const matches = combined.filter((e) => 
    matchesPrefix(e.task_id, trimmed) || 
    matchesTitlePrefix(e.title, trimmed)
  );
  if (matches.length === 1) return { id: matches[0]!.task_id };
  if (matches.length === 0) return { error: `未找到任务：${trimmed}` };
  return {
    error: `匹配不唯一，请使用完整 UUID 或更精确的前缀：\n${matches.map((m) => `${m.task_id} | ${m.title}`).join("\n")}`,
  };
}
