/**
 * 飞书 Webhook 通知适配器 (V1.4.0)
 * 通过飞书自定义机器人 Webhook 发送任务事件消息卡片。
 */

import { createHmac } from "node:crypto";
import { NotifierAdapter, NotifyMessage } from "./base.js";

export interface FeishuNotifierConfig {
  /** 飞书自定义机器人 Webhook URL */
  webhook_url: string;
  /** 签名密钥（如果启用了安全设置） */
  secret?: string;
  /** @提及的用户 open_id 列表（可选） */
  at_user_ids?: string[];
}

export class FeishuNotifier implements NotifierAdapter {
  readonly name = "feishu";
  available = false;
  private config?: FeishuNotifierConfig;

  async init(config: Record<string, unknown>): Promise<void> {
    const cfg = config as unknown as FeishuNotifierConfig;
    if (!cfg.webhook_url || typeof cfg.webhook_url !== "string") {
      throw new Error("飞书通知适配器需要 webhook_url");
    }
    this.config = cfg;
    this.available = true;
  }

  async send(message: NotifyMessage): Promise<{ ok: boolean; error?: string }> {
    if (!this.available || !this.config) {
      return { ok: false, error: "飞书适配器未初始化" };
    }

    try {
      const card = this.buildCard(message);
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const signature = this.config.secret
        ? this.genSignature(timestamp, this.config.secret)
        : "";

      const body: Record<string, unknown> = {
        msg_type: "interactive",
        card,
      };
      if (signature) {
        body.timestamp = timestamp;
        body.sign = signature;
      }

      const res = await fetch(this.config.webhook_url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });

      const data = (await res.json()) as any;
      if (data?.code !== 0) {
        return { ok: false, error: `飞书 API 错误: ${data?.msg ?? res.statusText}` };
      }
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) };
    }
  }

  private genSignature(timestamp: string, secret: string): string {
    const str = `${timestamp}\n${secret}`;
    return createHmac("sha256", secret).update(str).digest("base64");
  }

  private buildCard(message: NotifyMessage): Record<string, unknown> {
    const colorMap: Record<string, string> = {
      info: "blue",
      success: "green",
      warning: "yellow",
      error: "red",
    };

    const header = {
      template: colorMap[message.level] ?? "blue",
      title: {
        tag: "plain_text",
        content: message.title,
      },
    };

    const elements: Record<string, unknown>[] = [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: message.body,
        },
      },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**任务ID**: ${message.task_id}`,
        },
      },
      {
        tag: "note",
        elements: [
          {
            tag: "plain_text",
            content: `事件: ${message.event_type} · ${new Date(message.timestamp).toLocaleString("zh-CN")}`,
          },
        ],
      },
    ];

    // 如果有 @ 用户列表，追加 at 元素
    if (this.config?.at_user_ids && this.config.at_user_ids.length > 0) {
      for (const uid of this.config.at_user_ids) {
        elements.push({
          tag: "div",
          text: {
            tag: "lark_md",
            content: `<at id="${uid}"></at>`,
          },
        });
      }
    }

    return { header, elements };
  }
}
