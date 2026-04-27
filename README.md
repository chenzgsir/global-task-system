# Global Task System (全局任务系统)
OpenClaw 生态下的分布式多Agent协同任务管理系统

## 🎯 核心特性
- **全生命周期管理**：支持任务从创建、分配、执行、暂停、恢复、归档到删除的完整流程
- **多Agent协同**：天然支持子Agent任务分配、上下文同步、进度上报，适合团队化协作
- **跨会话同步**：文件系统级实时监控，多会话任务状态自动同步，冲突自动合并
- **高级权限控制**：支持任务可见性（公开/私有）、角色权限（创建者/负责人/访客）
- **增强特性**：
  - 🔒 lock-watchdog：自动清理过期锁文件，避免并发写入冲突
  - 📝 readme-sync：自动生成任务README和全局任务总览
  - ✅ todo-sync：任务步骤与正文待办列表双向同步，全局待办汇总
  - 🔔 事件与通知（V1.4.0）：任务全生命周期事件自动触发，支持 Webhook 推送与飞书等第三方通知适配器
  - 📊 可视化看板与数据分析（V1.5.0）：支持生成 HTML 看板和多维度数据报告

## 🚀 快速开始
### 安装
```bash
npm install @openclaw/global-task-system
```

### 基础使用
```bash
# 创建任务
/task new "开发用户登录模块" --desc="支持手机号+验证码登录" --deadline=2026-04-20 --priority=high --assign=agent:frontend-dev

# 查看任务列表
/task list

# 更新任务进度
/task step <task-id> 1 --status=done

# 追加执行日志
/task log <task-id> "完成前端页面开发，正在联调接口"

# 统计报表
/task stats

# 全文搜索（支持拼音）
/task search 登录
/task search denglu

# 克隆任务
/task clone <task-id> "新任务标题"

# 验收任务
/task approve <task-id> --by=user:reviewer

# 创建快照
/task snapshot <task-id> --reason="里程碑"

# 清理归档任务
/task clean --days=30 --dry-run

# 解锁死锁步骤
/task unlock <task-id> s1 --force

# 可视化看板与数据分析（V1.5.0）
/task board --group-by=status
/task report --period=30d --format=html

# Webhook 管理（V1.4.0）
/task webhook add 我的通知 http://example.com/webhook --events=task:completed --secret=mysecret
/task webhook list
/task webhook test <webhook-id>
```

更多完整命令请查看 [使用文档](./docs/usage.md)

## 📦 技术架构
- 存储层：基于文件系统，任务以Markdown格式存储，支持Front Matter元数据
- 索引层：全局JSON索引，支持快速查询、筛选、排序
- 核心层：任务状态机、权限校验、并发控制
- 增强层：锁看门狗、README同步、待办同步模块

## ✅ 状态
- 当前版本：V1.5.0 可视化看板与数据分析版
- 测试覆盖率：100%，所有功能测试通过（108个测试）
- 性能：支持1000+任务批量创建 < 7s，列表查询 < 5ms，全文搜索 < 100ms

## 📚 文档
- [开发计划](./DEVELOPMENT_PLAN.md)
- [开发进度](./DEVELOPMENT_PROGRESS.md)
- [设计文档](./global-task-system-design.md)
- [使用文档](./docs/usage.md)
- [高级功能文档](./docs/advanced-features.md)

## 🛠️ 开发
```bash
# 安装依赖
npm install

# 运行测试
npm test

# 构建
npm run build
```

## 📄 License
MIT
