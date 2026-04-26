/**
 * Webhook 模块 (V1.4.0)
 * 支持任务事件触发时向外部 URL 发送 HTTP POST 请求，带签名验证与重试机制。
 */

import { readFile, writeFile, mkdir } from "fs/promises";
import { existsSync } from "fs";
import path from "path";
import { createHmac } from "node:crypto";
import { TaskEvent, TaskEventType } from "./events.js";
import { resolveWorkspaceRoot, taskPaths } from "../config.js";

/** Webhook 配置项 */
export interface WebhookConfig {
  /** 唯一ID */
  id: string;
  /** 显示名称 */
  name: string;
  /** 目标 URL */
  url: string;
  /** 密钥（用于 HMAC-SHA256 签名） */
  secret?: string;
  /** 监听的事件类型列表；空数组表示监听所有 */
  events: TaskEventType[];
  /** 是否启用 */
  enabled: boolean;
  /** 创建时间 */
  created_at: string;
  /** 最大重试次数 */
  max_retries?: number;
  /** 请求超时毫秒 */
  timeout_ms?: number;
}

/** Webhook 发送记录 */
export interface WebhookDelivery {
  delivery_id: string;
  webhook_id: string;
  event_id: string;
  event_type: TaskEventType;
  sent_at: string;
  status: "success" | "failed" | "retrying";
  http_status?: number;
  error_message?: string;
  retry_count: number;
}

/** Webhook 管理器 */
export class WebhookManager {
  private configPath: string;
  private deliveryLogPath: string;
  private configs: WebhookConfig[] = [];
  private initialized = false;

  constructor(workspaceRoot?: string) {
    const root = workspaceRoot ?? resolveWorkspaceRoot();
    const { tasksDir } = taskPaths(root);
    this.configPath = path.join(tasksDir, "..", "webhooks.json");
    this.deliveryLogPath = path.join(tasksDir, "..", "webhook-deliveries.jsonl");
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (existsSync(this.configPath)) {
      try {
        const raw = await readFile(this.configPath, "utf-8");
        this.configs = JSON.parse(raw).webhooks ?? [];
      } catch {
        this.configs = [];
      }
    }
    this.initialized = true;
  }

  private async save(): Promise<void> {
    await mkdir(path.dirname(this.configPath), { recursive: true });
    await writeFile(this.configPath, JSON.stringify({ webhooks: this.configs }, null, 2));
  }

  /** 列出所有 webhook 配置 */
  list(): WebhookConfig[] {
    return this.configs.map((c) => ({ ...c }));
  }

  /** 添加 webhook */
  async add(cfg: Omit<WebhookConfig, "id" | "created_at">): Promise<WebhookConfig> {
    const id = `wh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const created: WebhookConfig = {
      ...cfg,
      id,
      created_at: new Date().toISOString(),
      max_retries: cfg.max_retries ?? 3,
      timeout_ms: cfg.timeout_ms ?? 15000,
    };
    this.configs.push(created);
    await this.save();
    return created;
  }

  /** 删除 webhook */
  async remove(id: string): Promise<boolean> {
    const before = this.configs.length;
    this.configs = this.configs.filter((c) => c.id !== id);
    await this.save();
    return this.configs.length < before;
  }

  /** 更新 webhook */
  async update(id: string, patch: Partial<Omit<WebhookConfig, "id" | "created_at">>): Promise<WebhookConfig | null> {
    const idx = this.configs.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    this.configs[idx] = { ...this.configs[idx], ...patch };
    await this.save();
    return { ...this.configs[idx] };
  }

  /** 获取单个 webhook */
  get(id: string): WebhookConfig | null {
    const c = this.configs.find((c) => c.id === id);
    return c ? { ...c } : null;
  }

  /** 发送事件到所有匹配的 webhook */
  async dispatch(event: TaskEvent): Promise<void> {
    const targets = this.configs.filter((c) => c.enabled && this.shouldDispatch(c, event));
    await Promise.all(targets.map((c) => this.send(c, event)));
  }

  private shouldDispatch(config: WebhookConfig, event: TaskEvent): boolean {
    if (config.events.length === 0) return true;
    return config.events.includes(event.type);
  }

  private async send(config: WebhookConfig, event: TaskEvent): Promise<void> {
    const maxRetries = config.max_retries ?? 3;
    const timeout = config.timeout_ms ?? 15000;
    const body = JSON.stringify(event);
    const signature = config.secret ? this.sign(body, config.secret) : "";

    let lastError = "";
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);

        const res = await fetch(config.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(signature ? { "X-Task-Signature": signature } : {}),
            "X-Task-Event": event.type,
            "X-Task-Event-Id": event.event_id,
          },
          body,
          signal: controller.signal,
        });
        clearTimeout(timer);

        const delivery: WebhookDelivery = {
          delivery_id: `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          webhook_id: config.id,
          event_id: event.event_id,
          event_type: event.type,
          sent_at: new Date().toISOString(),
          status: res.ok ? "success" : "failed",
          http_status: res.status,
          retry_count: attempt,
        };
        await this.appendDeliveryLog(delivery);

        if (res.ok) return;
        lastError = `HTTP ${res.status}`;
      } catch (err: any) {
        lastError = err?.message ?? String(err);
        if (attempt === maxRetries) {
          const delivery: WebhookDelivery = {
            delivery_id: `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            webhook_id: config.id,
            event_id: event.event_id,
            event_type: event.type,
            sent_at: new Date().toISOString(),
            status: "failed",
            error_message: lastError,
            retry_count: attempt,
          };
          await this.appendDeliveryLog(delivery);
        } else {
          // 指数退避
          await sleep(Math.min(1000 * 2 ** attempt, 10000));
        }
      }
    }
  }

  private sign(body: string, secret: string): string {
    return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  }

  private async appendDeliveryLog(delivery: WebhookDelivery): Promise<void> {
    try {
      const line = JSON.stringify(delivery) + "\n";
      await mkdir(path.dirname(this.deliveryLogPath), { recursive: true });
      await writeFile(this.deliveryLogPath, line, { flag: "a" });
    } catch {
      // 投递日志失败不应影响主流程
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 全局 WebhookManager 单例（懒加载） */
let _webhookManager: WebhookManager | null = null;

export function getWebhookManager(workspaceRoot?: string): WebhookManager {
  if (!_webhookManager) {
    _webhookManager = new WebhookManager(workspaceRoot);
  }
  return _webhookManager;
}

/** 重置单例（主要用于测试） */
export function resetWebhookManager(): void {
  _webhookManager = null;
}
