import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { IndexManager } from "../src/storage/index-manager.js";
import { Task } from "../src/storage/task.js";

describe("IndexManager", () => {
  let tmp: string;
  let im: IndexManager;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gts-"));
    im = new IndexManager(tmp);
  });

  it("saveTask 写入 md 并维护 active_index.json", async () => {
    const task = Task.createNew({
      taskId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      title: "索引测试",
    });
    await im.saveTask(task);
    const idx = await im.loadActiveIndex();
    expect(idx.task_count).toBe(1);
    expect(idx.tasks[0]?.task_id).toBe(task.frontMatter.task_id);
    expect(idx.tasks[0]?.path).toBe(`active/${task.frontMatter.task_id}.md`);
    const again = await im.readTask(task.frontMatter.task_id);
    expect(again?.frontMatter.title).toBe("索引测试");
  });

  it("deleteTask 移除文件与索引项", async () => {
    const task = Task.createNew({
      taskId: "bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee",
      title: "待删",
    });
    await im.saveTask(task);
    const r = await im.deleteTask(task.frontMatter.task_id, { force: true });
    expect(r.ok).toBe(true);
    const idx = await im.loadActiveIndex();
    expect(idx.tasks.length).toBe(0);
    const missing = await im.readTask(task.frontMatter.task_id);
    expect(missing).toBeNull();
  });

  it("rebuild-index 全量重建", async () => {
    const task = Task.createNew({
      taskId: "cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee",
      title: "重建",
    });
    await im.saveTask(task);
    await fs.unlink(path.join(tmp, "tasks", "active_index.json"));
    const r = await im.rebuildIndex({});
    expect(r.count).toBe(1);
    const idx = await im.loadActiveIndex();
    expect(idx.tasks[0]?.title).toBe("重建");
  });
});
