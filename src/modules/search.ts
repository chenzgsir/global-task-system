import type { IndexManager } from "../storage/index-manager.js";
import type { Priority, TaskStatus } from "../types.js";
import { pinyin } from "pinyin-pro";

export interface SearchOptions {
  query: string;
  status?: TaskStatus[];
  priority?: Priority[];
  assignee?: string[];
  tags?: string[];
  includeArchive?: boolean;
  limit?: number;
}

export interface SearchResult {
  task_id: string;
  title: string;
  status: TaskStatus;
  priority: Priority;
  matchedFields: string[];
  score: number;
}

function normalizeQuery(q: string): string {
  return q.trim().toLowerCase();
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

function getPinyinTokens(text: string): string[] {
  const full = pinyin(text, { toneType: "none", type: "array" })
    .join("")
    .toLowerCase();
  const first = pinyin(text, { pattern: "first", toneType: "none", type: "array" })
    .join("")
    .toLowerCase();
  return [full, first];
}

function matchesField(
  queryTokens: string[],
  fieldValue: string,
  fieldPinyin: string[]
): boolean {
  const lower = fieldValue.toLowerCase();
  return queryTokens.every(
    (qt) =>
      lower.includes(qt) || fieldPinyin.some((p) => p.includes(qt))
  );
}

function scoreMatch(
  queryTokens: string[],
  title: string,
  titlePinyin: string[],
  description: string,
  descPinyin: string[],
  tags: string[]
): { score: number; fields: string[] } {
  let score = 0;
  const fields: string[] = [];

  // 标题匹配权重最高
  if (matchesField(queryTokens, title, titlePinyin)) {
    score += 10;
    fields.push("title");
    // 完全匹配加分
    const lowerTitle = title.toLowerCase();
    for (const qt of queryTokens) {
      if (lowerTitle.includes(qt)) score += 2;
    }
  }

  // 描述匹配
  if (matchesField(queryTokens, description, descPinyin)) {
    score += 5;
    fields.push("description");
  }

  // 标签匹配
  const tagStr = tags.join(" ").toLowerCase();
  const allMatch = queryTokens.every((qt) => tagStr.includes(qt));
  if (allMatch) {
    score += 3;
    fields.push("tags");
  }

  return { score, fields };
}

export async function searchTasks(
  im: IndexManager,
  options: SearchOptions
): Promise<SearchResult[]> {
  const query = normalizeQuery(options.query);
  if (!query) return [];

  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];

  const activeIdx = await im.loadActiveIndex();
  const archiveIdx = options.includeArchive
    ? await im.loadArchiveIndex()
    : { tasks: [] };

  let candidates = [...activeIdx.tasks, ...archiveIdx.tasks];

  // 前置过滤
  if (options.status && options.status.length > 0) {
    candidates = candidates.filter((t) => options.status!.includes(t.status));
  }
  if (options.priority && options.priority.length > 0) {
    candidates = candidates.filter((t) =>
      options.priority!.includes(t.priority)
    );
  }
  if (options.assignee && options.assignee.length > 0) {
    candidates = candidates.filter((t) =>
      t.assignees.some((a) => options.assignee!.includes(a))
    );
  }

  // 读取完整任务以搜索描述和标签
  const results: SearchResult[] = [];
  for (const entry of candidates) {
    const task = await im.readTask(entry.task_id);
    if (!task) continue;
    const fm = task.frontMatter;

    const titlePinyin = getPinyinTokens(fm.title);
    const descPinyin = getPinyinTokens(fm.description);

    const { score, fields } = scoreMatch(
      queryTokens,
      fm.title,
      titlePinyin,
      fm.description,
      descPinyin,
      fm.tags
    );

    if (score > 0) {
      results.push({
        task_id: entry.task_id,
        title: fm.title,
        status: fm.status,
        priority: fm.priority,
        matchedFields: fields,
        score,
      });
    }
  }

  results.sort((a, b) => b.score - a.score);

  const limit = options.limit ?? 20;
  return results.slice(0, limit);
}

export function formatSearchResults(
  results: SearchResult[],
  query: string
): string {
  if (results.length === 0) {
    return `未找到匹配 "${query}" 的任务`;
  }

  const lines: string[] = [];
  lines.push(`🔍 搜索结果 "${query}"：共 ${results.length} 条`);
  lines.push("");

  for (const r of results) {
    const fields = r.matchedFields.map((f) => {
      if (f === "title") return "标题";
      if (f === "description") return "描述";
      if (f === "tags") return "标签";
      return f;
    });
    lines.push(
      `- ${r.task_id} | ${r.title} | ${r.status} | ${r.priority} | 匹配:${fields.join(",")}`
    );
  }

  return lines.join("\n");
}
