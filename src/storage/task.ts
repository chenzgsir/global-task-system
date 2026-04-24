import YAML from "yaml";
import type { Priority, TaskFrontMatter, TaskStatus } from "../types.js";
import { nowUtcIso } from "../utils/time.js";

const FM_BOUNDARY = "---";

function defaultBody(taskId: string): string {
  return `## 任务进度
（V0.1：步骤见 YAML \`steps\`）

## 待办事项
- [ ] 初始化任务范围

## 执行日志
> 完整日志目录：task-logs/${taskId}/（V0.1 未启用）

## 上下文变量
（可选）KEY=value

## 附件
- 大文件：见 task-assets/${taskId}/
`;
}

export class Task {
  readonly frontMatter: TaskFrontMatter;
  readonly body: string;

  constructor(frontMatter: TaskFrontMatter, body: string) {
    this.frontMatter = frontMatter;
    this.body = body;
  }

  static createNew(params: {
    taskId: string;
    title: string;
    description?: string;
    creator?: string;
    visibility?: "private" | "public";
    priority?: Priority;
    deadline?: string | null;
    assignees?: string[];
    tags?: string[];
    status?: TaskStatus;
  }): Task {
    const ts = nowUtcIso();
    const fm: TaskFrontMatter = {
      schema_version: "1.0",
      revision: 1,
      task_id: params.taskId,
      title: params.title,
      description: params.description ?? "",
      creator: params.creator ?? "user:default",
      visibility: params.visibility ?? "private",
      created_at: ts,
      updated_at: ts,
      deadline: params.deadline ?? null,
      priority: params.priority ?? "medium",
      status: params.status ?? "pending",
      last_error: null,
      assignees: params.assignees ?? [],
      dependencies: [],
      tags: params.tags ?? [],
      acceptance_status: "pending",
      accepted_by: null,
      accepted_at: null,
      steps: [],
    };
    return new Task(fm, defaultBody(params.taskId));
  }

  toMarkdown(): string {
    const yaml = YAML.stringify(this.frontMatter, {
      lineWidth: 0,
      defaultStringType: "QUOTE_DOUBLE",
    });
    return `${FM_BOUNDARY}\n${yaml}${FM_BOUNDARY}\n${this.body.trimEnd()}\n`;
  }

  static parse(markdown: string): Task {
    if (!markdown.startsWith(FM_BOUNDARY)) {
      throw new Error("任务文件缺少 YAML Front Matter");
    }
    const end = markdown.indexOf(`\n${FM_BOUNDARY}\n`, 3);
    if (end === -1) {
      throw new Error("任务文件 Front Matter 未闭合");
    }
    const yamlBlock = markdown.slice(3, end);
    const body = markdown.slice(end + 5);
    const data = YAML.parse(yamlBlock) as Partial<TaskFrontMatter>;
    if (!data?.task_id || !data?.title) {
      throw new Error("任务元数据缺少 task_id 或 title");
    }
    const fm: TaskFrontMatter = {
      schema_version: data.schema_version ?? "1.0",
      revision: typeof data.revision === "number" ? data.revision : 1,
      task_id: data.task_id,
      title: data.title,
      description: data.description ?? "",
      creator: data.creator ?? "user:default",
      visibility: data.visibility === "public" ? "public" : "private",
      created_at: data.created_at ?? nowUtcIso(),
      updated_at: data.updated_at ?? nowUtcIso(),
      deadline: data.deadline ?? null,
      priority: data.priority ?? "medium",
      status: data.status ?? "pending",
      last_error: data.last_error ?? null,
      assignees: Array.isArray(data.assignees) ? data.assignees : [],
      dependencies: Array.isArray(data.dependencies) ? data.dependencies : [],
      tags: Array.isArray(data.tags) ? data.tags : [],
      acceptance_status: data.acceptance_status ?? "pending",
      accepted_by: data.accepted_by ?? null,
      accepted_at: data.accepted_at ?? null,
      steps: Array.isArray(data.steps) ? data.steps : [],
    };
    if (data.read_only_assignees) fm.read_only_assignees = data.read_only_assignees;
    if (data.readme_path !== undefined) fm.readme_path = data.readme_path;
    return new Task(fm, body);
  }

  bumpRevision(updates: Partial<TaskFrontMatter>): Task {
    const next: TaskFrontMatter = {
      ...this.frontMatter,
      ...updates,
      updated_at: nowUtcIso(),
      revision: this.frontMatter.revision + 1,
    };
    return new Task(next, this.body);
  }

  withStatus(status: TaskStatus): Task {
    return this.bumpRevision({ status });
  }

  toIndexPath(kind: "active" | "archived" = "active"): string {
    const id = this.frontMatter.task_id;
    return kind === "archived" ? `archived/${id}.md` : `active/${id}.md`;
  }

  toIndexEntry(kind: "active" | "archived" = "active"): import("../types.js").ActiveIndexEntry {
    const fm = this.frontMatter;
    return {
      task_id: fm.task_id,
      title: fm.title,
      status: fm.status,
      priority: fm.priority,
      deadline: fm.deadline,
      created_at: fm.created_at,
      updated_at: fm.updated_at,
      assignees: [...fm.assignees],
      path: this.toIndexPath(kind),
      blocked: false,
      block_reason: null,
      visibility: fm.visibility,
      creator: fm.creator,
      dependencies: [...fm.dependencies],
    };
  }
}
