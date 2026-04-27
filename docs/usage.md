# 全局任务系统使用文档

## 快速开始

### 基础命令

#### 1. 创建任务
```bash
/task new <任务标题> [--desc=任务描述] [--deadline=2026-04-10] [--priority=high] [--assign=agent:developer] [--visibility=private]
```
- 优先级可选：low/medium/high/urgent
- 可见性：public（默认）/private

#### 2. 查看任务列表
```bash
# 查看活跃任务
/task list

# 查看归档任务
/task list --archive

# 按状态筛选
/task list --status=in_progress

# 按优先级筛选
/task list --priority=urgent

# 按负责人筛选
/task list --assignee=agent:developer
```

#### 3. 查看任务详情
```bash
# 查看指定任务
/task show <任务ID|前缀>

# 查看完整内容
/task show <任务ID> --full
```

#### 4. 编辑任务
```bash
/task edit <任务ID|前缀>
```

#### 5. 更新任务信息
```bash
/task update <任务ID> [--title=新标题] [--desc=新描述] [--priority=urgent] [--deadline=2026-04-15] [--assign=agent:new_owner]
```

#### 6. 任务状态管理
```bash
# 暂停任务
/task pause <任务ID>

# 恢复任务
/task resume <任务ID>

# 取消任务
/task cancel <任务ID> [--reason=不再需要]

# 重试失败任务
/task retry <任务ID> [stepId]

# 验收任务（仅 completed 状态可验收）
/task approve <任务ID> [--by=验收人]

# 归档任务
/task archive <任务ID>

# 恢复归档任务
/task unarchive <任务ID>

# 删除任务
/task delete <任务ID> [--force]
```

#### 7. 步骤管理
```bash
# 更新步骤状态
/task step <任务ID> <stepId> --status=done

# 分配步骤负责人
/task step <任务ID> <stepId> --assignee=agent:worker
```

#### 8. 日志管理
```bash
# 追加日志
/task log <任务ID> "日志内容" [--sender=user:ctive]

# 查看日志
/task logs <任务ID> [--tail=100] [--date=2026-04-07] [--sender=agent:worker]
```

#### 9. 统计报表
```bash
# 查看活跃任务统计
/task stats

# 包含归档任务的统计
/task stats --archive
```
输出包括：任务总数、按状态/优先级分布、完成率、逾期任务数、负责人工作量、近期趋势等。

#### 10. 全文搜索
```bash
# 按关键词搜索（支持标题、描述、标签）
/task search <关键词>

# 搜索并过滤状态
/task search 登录 --status=pending,in_progress

# 搜索并过滤优先级
/task search API --priority=high

# 搜索并指定负责人
/task search 测试 --assignee=agent:qa

# 包含归档任务搜索
/task search 旧功能 --archive

# 限制返回数量
/task search 功能 --limit=10
```
搜索支持拼音：
- 全拼搜索：`/task search denglu` 可匹配 "登录"
- 首字母搜索：`/task search dl` 可匹配 "登录"

#### 11. 克隆任务
```bash
# 克隆任务（默认标题添加 "(复制)"）
/task clone <任务ID|前缀>

# 克隆并指定新标题
/task clone <任务ID|前缀> "新任务标题"
```
克隆会：
- 复制任务元数据（标题、描述、优先级等）
- 复制步骤结构（但重置为 pending 状态）
- 清空依赖关系和完成记录
- 生成新的任务ID

#### 12. 导出任务
```bash
# 导出为Markdown
/task export <任务ID> markdown

# 导出为JSON
/task export <任务ID> json

# 导出为CSV
/task export <任务ID> csv
```

#### 13. 附件管理
```bash
# 上传附件
/task attachment upload <任务ID> <本地文件路径> [--sender=上传者]

# 列出附件
/task attachment list <任务ID>

# 下载附件
/task attachment download <任务ID> <附件ID|文件名> [--output=保存路径]

# 删除附件
/task attachment delete <任务ID> <附件ID>
```

#### 14. 系统管理
```bash
# 系统健康检查（扫描异常任务）
/task health

# 恢复异常任务
/task recover <任务ID>

# 创建任务快照
/task snapshot <任务ID> [--reason=里程碑说明]

# 查看任务快照列表
/task snapshot list <任务ID>

# 清理归档任务与孤儿数据
/task clean [--days=30] [--dry-run] [--include-snapshots] [--include-logs]
```
清理命令说明：
- `--days=N`：清理N天前的归档任务（默认30天）
- `--dry-run`：预览模式，不实际删除
- `--include-snapshots`：同时清理任务已不存在的孤儿快照
- `--include-logs`：同时清理旧日志文件
- 默认不删除 active/ 目录下的活跃任务

```bash
# 创建全量备份
/task backup create [--keep=7]

# 从备份恢复
/task backup restore <备份路径> [--overwrite]
```

#### 15. Webhook 与通知（V1.4.0）
```bash
# 查看已配置的 webhook
/task webhook list

# 添加 webhook
/task webhook add <名称> <URL> [--events=task:created,task:completed] [--secret=密钥]
# 示例：订阅所有任务完成事件
/task webhook add 我的通知 http://example.com/webhook --events=task:completed --secret=mysecret

# 删除 webhook
/task webhook remove <webhookID>

# 更新 webhook
/task webhook update <webhookID> [--url=新地址] [--enabled=false]

# 发送测试事件
/task webhook test <webhookID>
```
Webhook 特性：
- 支持按事件类型过滤，空事件列表表示监听全部事件
- 请求头带 `X-Task-Signature`（HMAC-SHA256 签名，需配置 secret）
- 失败时自动指数退避重试（最多3次）
- 投递记录保存到 `webhook-deliveries.jsonl`

通知适配器配置（`notifiers.json`）：
- 支持飞书自定义机器人 Webhook 发送交互式卡片消息
- 可配置事件黑名单过滤不需要的通知

#### 16. 可视化看板与数据分析（V1.5.0）
```bash
# 生成 HTML 任务看板
/task board [--group-by=status|assignee|priority|tag] [--output=path]
# 示例：按优先级分组生成看板
/task board --group-by=priority
# 示例：指定输出路径
/task board --output=~/Desktop/task-board.html

# 生成数据分析报告
/task report [--period=7d|30d|90d] [--format=md|html] [--output=path]
# 示例：生成近30天的 HTML 报告
/task report --period=30d --format=html
# 示例：生成近7天的 Markdown 报告
/task report --period=7d --format=md --output=~/Desktop/report.md
```
看板特性：
- 响应式布局，支持桌面端和移动端浏览器
- 任务卡片展示标题、优先级色标、截止日期、负责人、标签
- 支持按状态筛选（全部/进行中/待处理/失败/已完成）
- 默认输出到 `tasks/board.html`

报告特性：
- Markdown 报告含 ASCII 图表，可在任意编辑器查看
- HTML 报告使用 Chart.js 渲染交互式图表（饼图、柱状图、折线图）
- 统计维度：总体概览、状态分布、优先级分布、每日趋势、负责人效能、热门标签
- 默认输出到 `tasks/report-<period>.md` 或 `tasks/report-<period>.html`

#### 17. 增强功能
```bash
# 同步任务 README
/task readme sync <任务ID|all> [--dry-run]

# 同步任务待办列表
/task todo sync <任务ID|all> [--direction=from-steps|to-steps] [--dry-run]
```

#### 18. 其他命令
```bash
# 查看任务告警（逾期、失败任务）
/task alerts

# 查看下一步可执行步骤
/task next <任务ID>

# 重建索引
/task rebuild-index [--scope=all]

# 退出当前任务会话
/task quit
```
