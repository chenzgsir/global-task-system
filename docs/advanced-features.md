# 全局任务系统增强功能使用文档

## 1. 锁看门狗 (Lock Watchdog)
### 功能说明
自动清理过期的任务步骤锁，避免因为异常退出导致的锁无法释放问题。

### 特性
- 自动扫描过期锁文件并清理
- 支持步骤级别的锁申请、续租和释放
- 损坏的锁文件自动识别并清理
- 可配置扫描间隔

### 配置
在配置文件中添加以下配置：
```yaml
lock_watchdog:
  enabled: true
  scan_interval: 30000 # 扫描间隔，单位毫秒，默认30秒
  lock_ttl: 300000 # 锁过期时间，单位毫秒，默认5分钟
```

### API 使用
```typescript
import { LockWatchdog } from './src/modules/lock-watchdog.js'

// 申请锁
const lockAcquired = await LockWatchdog.acquireLock('task-id', 'step-id', 'holder-id')

// 续租锁
const lockRenewed = await LockWatchdog.renewLock('task-id', 'step-id', 'holder-id')

// 释放锁
await LockWatchdog.releaseLock('task-id', 'step-id', 'holder-id')

// 手动扫描清理过期锁
const result = await LockWatchdog.scanAndCleanExpiredLocks()
console.log(`总共扫描${result.total}个锁，清理${result.cleaned}个过期锁`)

// 启动看门狗自动扫描
LockWatchdog.start()

// 停止看门狗
LockWatchdog.stop()
```

## 2. README 自动同步 (Readme Sync)
### 功能说明
自动为每个任务生成README文件，包含任务状态、进度、负责人等信息，并自动生成全局任务总览README。

### 特性
- 自动生成任务专属README，包含完整任务元数据
- 自动更新README中的任务状态和进度
- 保留用户自定义的README内容，仅替换自动生成区域
- 自动生成全局任务总览README，展示所有活跃任务
- 支持自定义README路径

### 使用方法
```typescript
import { ReadmeSync } from './src/modules/readme-sync.js'

// 同步单个任务的README
const readmePath = await ReadmeSync.syncTaskReadme(task)

// 同步所有任务的README并生成全局总览
const result = await ReadmeSync.syncAllTasksReadme()
console.log(`总共同步${result.total}个任务，更新${result.updated}个README`)
```

### 全局README位置
全局任务总览自动保存到 `tasks/README.md`，包含所有活跃任务的状态、优先级、截止时间、负责人等信息。

## 3. 待办事项同步 (Todo Sync)
### 功能说明
实现任务步骤与Markdown待办事项的双向同步，支持勾选待办自动更新步骤状态，步骤变更自动更新待办列表。

### 特性
- 步骤到待办的单向同步：根据任务步骤自动生成待办列表
- 待办到步骤的单向同步：勾选待办自动更新对应步骤的状态
- 保留自定义待办项：不属于任何步骤的待办项不会被覆盖
- 自动生成全局待办汇总，展示所有未完成的步骤
- 支持待办项的状态标签（进行中/失败）和负责人标注

### 使用方法
```typescript
import { TodoSync } from './src/modules/todo-sync.js'

// 同步单个任务的待办（从步骤到待办）
const result = await TodoSync.syncTaskTodo(task, 'from-steps')
console.log(`任务待办已更新: ${result.updated}`)

// 同步单个任务的待办（从待办到步骤）
const result = await TodoSync.syncTaskTodo(task, 'to-steps')
console.log(`步骤状态已更新: ${result.updated}`)

// 同步所有任务的待办并生成全局待办汇总
const result = await TodoSync.syncAllTodos()
console.log(`总共同步${result.total}个任务，更新${result.updated}个待办列表`)
```

### 全局待办汇总位置
全局待办汇总自动保存到 `tasks/TODO.md`，包含所有未完成的步骤，按任务分组展示。

## 4. 命令行使用
### 启用增强功能
所有增强功能默认已启用，无需额外配置。
- 锁看门狗会在系统启动时自动启动
- README同步会在任务状态变更时自动触发
- 待办同步会在任务保存时自动触发

### 手动触发同步
```bash
# 同步所有任务的README
./bin/task readme-sync

# 同步所有任务的待办
./bin/task todo-sync

# 清理过期锁
./bin/task lock-cleanup
```
