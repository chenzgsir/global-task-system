# Global Task System (GTS) 用户使用文档
## 概述
Global Task System 是 OpenClaw 内置的全局任务管理系统，支持多Agent协同、跨会话同步、权限控制、数据备份、统计报表、全文搜索等能力，可用于管理个人任务、项目协作、Agent任务调度等场景。

## 核心特性
✅ 完整任务生命周期管理（创建、编辑、暂停、恢复、完成、取消、归档）
✅ 多Agent协同能力，支持任务分配、上下文共享、执行结果自动同步
✅ 跨会话实时同步，任务变更自动通知所有活跃会话
✅ 高级筛选能力，支持按状态、优先级、负责人、标签等多维度筛选
✅ 权限控制，支持公开/私有任务，不同角色操作权限隔离
✅ 数据可靠性保障，自动备份、快照、异常恢复机制
✅ 多格式导出，支持Markdown、JSON、CSV格式导出
✅ 任务附件管理，支持文件上传、下载、列表查看
✅ 统计报表，支持任务全维度统计与趋势分析
✅ 全文搜索，支持标题/描述/标签搜索与拼音匹配
✅ 任务克隆，基于模板快速创建新任务

## 安装与启用
GTS 是 OpenClaw 内置插件，默认已启用，无需额外安装。在任意会话输入 `/task help` 即可查看帮助信息。

## 快速开始
### 1. 创建任务
```bash
# 基础创建
/task new 任务标题 --desc="任务描述" --priority=high --deadline=2026-04-15

# 创建私有任务（仅创建者和负责人可见）
/task new 私有任务 --visibility=private

# 分配任务给指定Agent
/task new Agent执行任务 --assignee=agent:worker
```
**参数说明**：
- `--desc/-d`：任务描述
- `--priority/-p`：优先级：`low`/`medium`/`high`/`urgent`，默认 `medium`
- `--deadline`：截止时间，支持 `YYYY-MM-DD` 或 ISO 格式
- `--visibility`：可见性：`public`（公开，默认）/`private`（私有）
- `--assignee/-a`：负责人，支持用户ID或AgentID

### 2. 查看任务
```bash
# 查看活跃任务列表
/task list

# 查看所有任务（包含归档）
/task list --all

# 按优先级筛选
/task list --priority=high

# 按状态筛选
/task list --status=completed

# 查看任务详情（支持ID前缀匹配）
/task show <任务ID/前缀>
```

### 3. 更新任务
```bash
# 修改任务标题和截止时间
/task update <任务ID/前缀> --title="新标题" --deadline=2026-04-20

# 暂停任务
/task pause <任务ID/前缀>

# 恢复任务
/task resume <任务ID/前缀>

# 取消任务
/task cancel <任务ID/前缀>

# 归档已完成/已取消的任务
/task archive <任务ID/前缀>

# 恢复归档任务
/task unarchive <任务ID/前缀>
```

### 4. 任务进度管理
```bash
# 添加/更新任务步骤
/task step <任务ID/前缀> 步骤名称 --status=pending --assignee=agent:worker
# 步骤状态：pending/doing/done/failed

# 追加执行日志
/task log <任务ID/前缀> "日志内容" --sender=agent:test

# 查看任务日志
/task logs <任务ID/前缀> [--tail=20] [--date=2026-04-10] [--sender=agent:test]
```

### 5. 附件管理
```bash
# 上传附件
/task attachment upload <任务ID/前缀> <本地文件路径>

# 查看附件列表
/task attachment list <任务ID/前缀>

# 下载附件
/task attachment download <任务ID/前缀> <附件文件名> <保存路径>

# 删除附件
/task attachment delete <任务ID/前缀> <附件文件名>
```

### 6. 数据管理
```bash
# 导出任务
/task export <任务ID/前缀> [markdown|json|csv]

# 系统健康检查
/task health

# 恢复异常任务
/task recover

# 创建全量备份
/task backup create --keep=7 # 保留最近7天备份

# 从备份恢复
/task backup restore <备份文件路径>
```

## 最佳实践
1. **任务命名规范**：任务标题简洁明了，包含核心信息，避免过长
2. **优先级使用建议**：
   - `urgent`：立即处理，1小时内响应
   - `high`：当天处理
   - `medium`：3天内处理
   - `low`：一周内处理
3. **私有任务**：敏感任务使用`--visibility=private`确保仅授权人员可见
4. **定期归档**：已完成/取消的任务及时归档，保持任务列表整洁
5. **数据备份**：定期执行`/task backup create`备份任务数据，避免丢失

## 命令参考
| 命令 | 功能说明 |
|------|----------|
| `/task new` | 创建新任务 |
| `/task list` | 查看任务列表，支持筛选 |
| `/task show` | 查看任务详情 |
| `/task update` | 更新任务元信息 |
| `/task pause` | 暂停任务 |
| `/task resume` | 恢复任务 |
| `/task cancel` | 取消任务 |
| `/task retry` | 重试失败的任务 |
| `/task archive` | 归档已完成/取消的任务 |
| `/task unarchive` | 恢复归档任务到活跃区 |
| `/task step` | 更新任务步骤状态 |
| `/task log` | 追加任务执行日志 |
| `/task logs` | 查看任务执行日志 |
| `/task attachment` | 任务附件管理（简写`/task att`） |
| `/task export` | 导出任务为指定格式 |
| `/task health` | 系统健康检查 |
| `/task recover` | 恢复异常中断的任务 |
| `/task backup` | 全量数据备份与恢复 |
| `/task rebuild-index` | 重建全局任务索引 |
| `/task help` | 查看帮助信息 |
| `/task quit` | 退出当前任务上下文 |

## 故障排除
### 任务列表显示不一致
执行 `/task rebuild-index --scope=all` 重建全局索引即可。
### 任务文件损坏
执行 `/task recover` 自动恢复，或从备份文件恢复。
### 权限不足无法访问任务
私有任务仅创建者和负责人可访问，若需要访问请联系任务创建者授权。

## 版本信息
当前版本：V1.2.1
发布时间：2026-04-24
