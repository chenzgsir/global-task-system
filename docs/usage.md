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

#### 9. 导出任务
```bash
# 导出为Markdown
/task export <任务ID> markdown

# 导出为JSON
/task export <任务ID> json

# 导出为CSV
/task export <任务ID> csv
```

#### 10. 附件管理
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

#### 11. 系统管理
```bash
# 系统健康检查（扫描异常任务）
/task health

# 恢复异常任务
/task recover <任务ID>

# 创建全量备份
/task backup create [--keep=7]

# 从备份恢复
/task backup restore <备份路径> [--overwrite]
```

#### 12. 增强功能
```bash
# 同步任务 README
/task readme sync <任务ID|all> [--dry-run]

# 同步任务待办列表
/task todo sync <任务ID|all> [--direction=from-steps|to-steps] [--dry-run]
```

#### 13. 其他命令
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
