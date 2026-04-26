/**
 * 通知调度器 (V1.4.0)
 * 统一管理所有通知适配器的注册、初始化和事件分发。
 */

import { readFile, writeFile, mkdir } from "fs/promises";
import { existsSync } from "fs";
import path from "path";
import { TaskEvent } from "../events.js";
import { NotifierAdapter, NotifyMessage, eventToNotifyMessage } from "./base.js";
import { FeishuNotifier, FeishuNotifierConfig } from "./feishu.js";
import { resolveWorkspaceRoot, taskPaths } from "../../config.js";

export interface NotifierConfigEntry {
  /** 适配器类型 */
  type: "feishu" | string;
  /** 是否启用 */
  enabled: boolean;
  /** 适配器专属配置 */
  config: Record<string, unknown>;
}

export interface NotifiersConfig {
  /** 全局开关 */
  enabled: boolean;
  /** 适配器列表 */
  adapters: NotifierConfigEntry[];
  /** 不发送通知的事件类型黑名单 */
  event_blacklist?: string[];
}

const DEFAULT_CONFIG: NotifiersConfig = {
  enabled: false,
  adapters: [],
  event_blacklist: [],
};

export class NotifierDispatcher {
  private configPath: string;
  private config: NotifiersConfig = DEFAULT_CONFIG;
  private adapters = new Map<string, NotifierAdapter>();
  private initialized = false;

  constructor(workspaceRoot?: string) {
    const root = workspaceRoot ?? resolveWorkspaceRoot();
    const { tasksDir } = taskPaths(root);
    this.configPath = path.join(tasksDir, "..", "notifiers.json");
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.loadConfig();
    if (this.config.enabled) {
      await this.setupAdapters();
    }
    this.initialized = true;
  }

  private async loadConfig(): Promise<void> {
    if (existsSync(this.configPath)) {
      try {
        const raw = await readFile(this.configPath, "utf-8");
        this.config = { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
      } catch {
        this.config = { ...DEFAULT_CONFIG };
      }
    } else {
      this.config = { ...DEFAULT_CONFIG };
      await this.saveConfig();
    }
  }

  private async saveConfig(): Promise<void> {
    await mkdir(path.dirname(this.configPath), { recursive: true });
    await writeFile(this.configPath, JSON.stringify(this.config, null, 2));
  }

  private async setupAdapters(): Promise<void> {
    for (const entry of this.config.adapters) {
      if (!entry.enabled) continue;
      let adapter: NotifierAdapter | null = null;
      try {
        switch (entry.type) {
          case "feishu":
            adapter = new FeishuNotifier();
            break;
          default:
            continue;
        }
        if (adapter.init) {
          await adapter.init(entry.config);
        }
        if (adapter.available) {
          this.adapters.set(entry.type, adapter);
        }
      } catch (err: any) {
        // 单个适配器初始化失败不影响其他适配器
        console.error(`[NotifierDispatcher] 初始化 ${entry.type} 失败:`, err?.message ?? err);
      }
    }
  }

  /** 接收任务事件并分发给所有可用适配器 */
  async dispatch(event: TaskEvent): Promise<void> {
    if (!this.config.enabled) return;
    if (this.config.event_blacklist?.includes(event.type)) return;

    const message = eventToNotifyMessage(event);
    for (const [name, adapter] of this.adapters) {
      try {
        const result = await adapter.send(message);
        if (!result.ok) {
          console.error(`[NotifierDispatcher] ${name} 发送失败:`, result.error);
        }
      } catch (err: any) {
        console.error(`[NotifierDispatcher] ${name} 异常:`, err?.message ?? err);
      }
    }
  }

  /** 获取当前配置 */
  getConfig(): NotifiersConfig {
    return { ...this.config, adapters: this.config.adapters.map((a) => ({ ...a })) };
  }

  /** 更新配置并重新加载适配器 */
  async updateConfig(patch: Partial<NotifiersConfig>): Promise<void> {
    this.config = { ...this.config, ...patch };
    await this.saveConfig();
    // 重新初始化适配器
    for (const adapter of this.adapters.values()) {
      if (adapter.destroy) {
        await adapter.destroy().catch(() => {});
      }
    }
    this.adapters.clear();
    if (this.config.enabled) {
      await this.setupAdapters();
    }
  }

  /** 添加或更新适配器配置 */
  async upsertAdapter(entry: NotifierConfigEntry): Promise<void> {
    const idx = this.config.adapters.findIndex((a) => a.type === entry.type);
    if (idx >= 0) {
      this.config.adapters[idx] = entry;
    } else {
      this.config.adapters.push(entry);
    }
    await this.saveConfig();
    // 热重载该适配器
    const existing = this.adapters.get(entry.type);
    if (existing?.destroy) {
      await existing.destroy().catch(() => {});
    }
    if (this.config.enabled && entry.enabled) {
      let adapter: NotifierAdapter | null = null;
      switch (entry.type) {
        case "feishu":
          adapter = new FeishuNotifier();
          break;
      }
      if (adapter && adapter.init) {
        await adapter.init(entry.config);
        if (adapter.available) {
          this.adapters.set(entry.type, adapter);
        }
      }
    }
  }

  /** 获取已加载的适配器列表 */
  listAdapters(): { name: string; available: boolean }[] {
    return Array.from(this.adapters.entries()).map(([name, a]) => ({
      name,
      available: a.available,
    }));
  }
}

/** 全局调度器单例 */
let _dispatcher: NotifierDispatcher | null = null;

export function getNotifierDispatcher(workspaceRoot?: string): NotifierDispatcher {
  if (!_dispatcher) {
    _dispatcher = new NotifierDispatcher(workspaceRoot);
  }
  return _dispatcher;
}

export function resetNotifierDispatcher(): void {
  _dispatcher = null;
}
