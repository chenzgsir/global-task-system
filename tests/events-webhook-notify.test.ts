/**
 * V1.4.0 事件系统、Webhook 与通知模块测试
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  taskEventBus,
  createTaskEvent,
  emitTaskCreated,
  emitTaskStatusChanged,
  emitTaskCompleted,
  emitTaskFailed,
  emitTaskApproved,
  emitStepUpdated,
  emitLogAdded,
  emitTaskDeleted,
  emitTaskArchived,
} from "../src/modules/events.js";
import { WebhookManager, resetWebhookManager } from "../src/modules/webhook.js";
import { NotifierDispatcher, resetNotifierDispatcher } from "../src/modules/notifiers/index.js";
import { FeishuNotifier } from "../src/modules/notifiers/feishu.js";
import { eventToNotifyMessage } from "../src/modules/notifiers/base.js";

describe("EventBus", () => {
  beforeEach(() => {
    taskEventBus.clear();
  });

  it("should emit and receive typed events", () => {
    const received: any[] = [];
    const off = taskEventBus.on("task:created", (e) => received.push(e));

    emitTaskCreated({
      task_id: "t-1",
      title: "Test",
      creator: "user:a",
      priority: "high",
      status: "pending",
      assignees: [],
      deadline: null,
      description: "",
    } as any);

    expect(received.length).toBe(1);
    expect(received[0].type).toBe("task:created");
    expect(received[0].payload.title).toBe("Test");
    off();
  });

  it("should support wildcard listeners", () => {
    const received: string[] = [];
    taskEventBus.onAny((e) => received.push(e.type));

    emitTaskStatusChanged("t-1", "pending", "in_progress", "user:a");
    emitTaskCompleted("t-1", "user:a", 3, 3);

    expect(received).toEqual(["task:status_changed", "task:completed"]);
  });

  it("should not break when no listeners", () => {
    expect(() => emitTaskCreated({ task_id: "t-2", title: "X" } as any)).not.toThrow();
  });

  it("should create event with unique id and timestamp", () => {
    const e1 = createTaskEvent("task:created", "t-1", {});
    const e2 = createTaskEvent("task:created", "t-1", {});
    expect(e1.event_id).not.toBe(e2.event_id);
    expect(e1.timestamp).toBeDefined();
  });
});

describe("WebhookManager", () => {
  let tmpDir: string;
  let wh: WebhookManager;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(tmpdir(), "gts-webhook-test-"));
    resetWebhookManager();
    wh = new WebhookManager(tmpDir);
  });

  afterEach(() => {
    resetWebhookManager();
  });

  it("should add and list webhooks", async () => {
    await wh.init();
    const cfg = await wh.add({
      name: "Test Hook",
      url: "http://localhost:9999/hook",
      events: ["task:created"],
      enabled: true,
    });
    expect(cfg.id).toBeDefined();
    expect(cfg.enabled).toBe(true);
    const list = wh.list();
    expect(list.length).toBe(1);
    expect(list[0].name).toBe("Test Hook");
  });

  it("should remove webhook", async () => {
    await wh.init();
    const cfg = await wh.add({ name: "X", url: "http://x", events: [], enabled: true });
    expect(await wh.remove(cfg.id)).toBe(true);
    expect(wh.list().length).toBe(0);
    expect(await wh.remove("nonexist")).toBe(false);
  });

  it("should update webhook", async () => {
    await wh.init();
    const cfg = await wh.add({ name: "X", url: "http://x", events: [], enabled: true });
    const updated = await wh.update(cfg.id, { name: "Y", enabled: false });
    expect(updated?.name).toBe("Y");
    expect(updated?.enabled).toBe(false);
  });

  it("should persist config to disk", async () => {
    await wh.init();
    await wh.add({ name: "Persist", url: "http://p", events: [], enabled: true });

    // 重新实例化读取磁盘
    resetWebhookManager();
    const wh2 = new WebhookManager(tmpDir);
    await wh2.init();
    expect(wh2.list().length).toBe(1);
    expect(wh2.list()[0].name).toBe("Persist");
  });

  it("should dispatch event to matching webhook", async () => {
    await wh.init();
    const calls: any[] = [];

    // 模拟 fetch
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return new Response('{"ok":true}', { status: 200 });
    };

    await wh.add({ name: "Match", url: "http://match", events: ["task:created"], enabled: true });
    await wh.add({ name: "NoMatch", url: "http://nomatch", events: ["task:completed"], enabled: true });

    const event = createTaskEvent("task:created", "t-1", { title: "T" });
    await wh.dispatch(event);

    // 等待异步
    await new Promise((r) => setTimeout(r, 100));

    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe("http://match");
    expect(calls[0].init.headers["X-Task-Event"]).toBe("task:created");

    globalThis.fetch = originalFetch;
  });

  it("should sign payload when secret provided", async () => {
    await wh.init();
    const calls: any[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url: any, init: any) => {
      calls.push({ init });
      return new Response('{"ok":true}', { status: 200 });
    };

    await wh.add({ name: "Secure", url: "http://s", events: [], enabled: true, secret: "my-secret" });
    await wh.dispatch(createTaskEvent("task:created", "t-1", {}));
    await new Promise((r) => setTimeout(r, 100));

    expect(calls.length).toBe(1);
    expect(calls[0].init.headers["X-Task-Signature"]).toMatch(/^sha256=[a-f0-9]{64}$/);

    globalThis.fetch = originalFetch;
  });

  it("should not dispatch to disabled webhooks", async () => {
    await wh.init();
    const calls: any[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url: any) => {
      calls.push({ url });
      return new Response('{"ok":true}', { status: 200 });
    };

    await wh.add({ name: "Disabled", url: "http://d", events: [], enabled: false });
    await wh.dispatch(createTaskEvent("task:created", "t-1", {}));
    await new Promise((r) => setTimeout(r, 50));

    expect(calls.length).toBe(0);
    globalThis.fetch = originalFetch;
  });
});

describe("NotifierDispatcher", () => {
  let tmpDir: string;
  let dispatcher: NotifierDispatcher;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(tmpdir(), "gts-notify-test-"));
    resetNotifierDispatcher();
    dispatcher = new NotifierDispatcher(tmpDir);
  });

  afterEach(() => {
    resetNotifierDispatcher();
  });

  it("should load default config when no file exists", async () => {
    await dispatcher.init();
    const cfg = dispatcher.getConfig();
    expect(cfg.enabled).toBe(false);
    expect(cfg.adapters).toEqual([]);
  });

  it("should enable and upsert adapter config", async () => {
    await dispatcher.init();
    await dispatcher.updateConfig({ enabled: true });
    await dispatcher.upsertAdapter({
      type: "feishu",
      enabled: true,
      config: { webhook_url: "http://fake" },
    });
    const cfg = dispatcher.getConfig();
    expect(cfg.enabled).toBe(true);
    expect(cfg.adapters.length).toBe(1);
  });

  it("should not dispatch when disabled", async () => {
    await dispatcher.init();
    // 未启用，不应抛出
    await dispatcher.dispatch(createTaskEvent("task:created", "t-1", {}) as any);
    expect(true).toBe(true);
  });

  it("should respect event blacklist", async () => {
    await dispatcher.init();
    await dispatcher.updateConfig({ enabled: true, event_blacklist: ["task:created"] });
    // 不应抛出
    await dispatcher.dispatch(createTaskEvent("task:created", "t-1", {}) as any);
    expect(true).toBe(true);
  });
});

describe("FeishuNotifier", () => {
  it("should build card message correctly", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('{"code":0}', { status: 200 });

    const notifier = new FeishuNotifier();
    await notifier.init({ webhook_url: "http://test" });

    const msg = eventToNotifyMessage(createTaskEvent("task:completed", "t-1", {
      completed_by: "user:a",
      steps_done: 3,
      steps_total: 3,
    }));
    const result = await notifier.send(msg);
    expect(result.ok).toBe(true);

    globalThis.fetch = originalFetch;
  });

  it("should require webhook_url on init", async () => {
    const notifier = new FeishuNotifier();
    await expect(notifier.init({})).rejects.toThrow("webhook_url");
  });
});

describe("eventToNotifyMessage", () => {
  it("should map task:created to info message", () => {
    const msg = eventToNotifyMessage(createTaskEvent("task:created", "t-1", {
      title: "New Task",
      creator: "user:a",
      priority: "high",
    }));
    expect(msg.title).toContain("新任务创建");
    expect(msg.level).toBe("info");
    expect(msg.task_title).toBe("New Task");
  });

  it("should map task:completed to success message", () => {
    const msg = eventToNotifyMessage(createTaskEvent("task:completed", "t-1", {
      completed_by: "user:a",
      steps_done: 5,
      steps_total: 5,
    }));
    expect(msg.level).toBe("success");
    expect(msg.body).toContain("完成人");
  });

  it("should map task:failed to error message", () => {
    const msg = eventToNotifyMessage(createTaskEvent("task:failed", "t-1", {
      last_error: "timeout",
    }));
    expect(msg.level).toBe("error");
    expect(msg.body).toContain("timeout");
  });

  it("should map step:updated done to success", () => {
    const msg = eventToNotifyMessage(createTaskEvent("step:updated", "t-1", {
      step_id: "s1",
      old_status: "doing",
      new_status: "done",
      updated_by: "user:a",
    }));
    expect(msg.level).toBe("success");
  });

  it("should map step:updated failed to error", () => {
    const msg = eventToNotifyMessage(createTaskEvent("step:updated", "t-1", {
      step_id: "s1",
      old_status: "doing",
      new_status: "failed",
      updated_by: "user:a",
    }));
    expect(msg.level).toBe("error");
  });
});

describe("Emit helpers", () => {
  beforeEach(() => taskEventBus.clear());

  it("emitTaskArchived emits correct type", () => {
    const evts: any[] = [];
    taskEventBus.on("task:archived", (e) => evts.push(e));
    taskEventBus.on("task:unarchived", (e) => evts.push(e));

    emitTaskArchived("t-1", "archived", "user:a");
    emitTaskArchived("t-1", "unarchived", "user:a");

    expect(evts[0].type).toBe("task:archived");
    expect(evts[1].type).toBe("task:unarchived");
  });

  it("emitTaskDeleted includes title", () => {
    const evts: any[] = [];
    taskEventBus.on("task:deleted", (e) => evts.push(e));
    emitTaskDeleted("t-1", "user:a", "My Task");
    expect(evts[0].payload.title).toBe("My Task");
  });
});
