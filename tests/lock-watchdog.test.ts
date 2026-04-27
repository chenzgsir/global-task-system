import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs/promises'
import path from 'path'
import { LockWatchdog } from '../src/modules/lock-watchdog.js'
import { resolveWorkspaceRoot } from '../src/config.js'
import { executeTaskCommand } from '../src/commands/task-commands.js'
import { IndexManager } from '../src/storage/index-manager.js'
import { Task } from '../src/storage/task.js'

// 设置测试用临时工作区
process.env.OPENCLAW_WORKSPACE = path.resolve(__dirname, '../tmp-test-workspace')
const rootDir = resolveWorkspaceRoot()
const testTaskId = 'test-task-123'
const testStepId = 'step-1'
const testAgentId = 'agent-test-001'

vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })

describe('LockWatchdog', () => {
  beforeEach(async () => {
    // 确保tasks/active目录存在
    const activeDir = path.join(rootDir, 'tasks', 'active')
    await fs.rm(activeDir, { recursive: true, force: true })
    await fs.mkdir(activeDir, { recursive: true })
    
    LockWatchdog.stop()
  })

  afterEach(() => {
    LockWatchdog.stop()
    vi.clearAllTimers()
  })

  it('should acquire step lock successfully when no lock exists', async () => {
    const result = await LockWatchdog.acquireStepLock(testTaskId, testStepId, testAgentId, 60)
    expect(result).toBe(true)
    
    // 检查锁文件是否存在
    const lockPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.step-${testStepId}.lock`)
    const exists = await fs.access(lockPath).then(() => true).catch(() => false)
    expect(exists).toBe(true)
    
    // 检查锁文件内容
    const content = await fs.readFile(lockPath, 'utf-8')
    const lock = JSON.parse(content)
    expect(lock.holder_agent_id).toBe(testAgentId)
    expect(lock.lease_until).toBeDefined()
  })

  it('should renew lock when same holder acquires again before expiration', async () => {
    // 第一次获取锁
    await LockWatchdog.acquireStepLock(testTaskId, testStepId, testAgentId, 60)
    const lockPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.step-${testStepId}.lock`)
    const firstContent = await fs.readFile(lockPath, 'utf-8')
    const firstLock = JSON.parse(firstContent)
    
    // 等待一段时间后续租
    vi.advanceTimersByTime(10000)
    const result = await LockWatchdog.acquireStepLock(testTaskId, testStepId, testAgentId, 60)
    expect(result).toBe(true)
    
    const secondContent = await fs.readFile(lockPath, 'utf-8')
    const secondLock = JSON.parse(secondContent)
    expect(new Date(secondLock.lease_until).getTime()).toBeGreaterThan(new Date(firstLock.lease_until).getTime())
  })

  it('should return false when lock is held by another agent and not expired', async () => {
    // 第一个agent获取锁
    await LockWatchdog.acquireStepLock(testTaskId, testStepId, 'agent-other-001', 60)
    
    // 第二个agent尝试获取锁
    const result = await LockWatchdog.acquireStepLock(testTaskId, testStepId, testAgentId, 60)
    expect(result).toBe(false)
  })

  it('should acquire lock when existing lock is expired', async () => {
    // 获取锁，有效期只有1秒
    await LockWatchdog.acquireStepLock(testTaskId, testStepId, 'agent-other-001', 1)
    
    // 等待2秒，让锁过期
    vi.advanceTimersByTime(2000)
    
    // 尝试获取锁
    const result = await LockWatchdog.acquireStepLock(testTaskId, testStepId, testAgentId, 60)
    expect(result).toBe(true)
    
    // 检查锁的持有者是否已经更新
    const lockPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.step-${testStepId}.lock`)
    const content = await fs.readFile(lockPath, 'utf-8')
    const lock = JSON.parse(content)
    expect(lock.holder_agent_id).toBe(testAgentId)
  })

  it('should release lock successfully', async () => {
    // 获取锁
    await LockWatchdog.acquireStepLock(testTaskId, testStepId, testAgentId, 60)
    const lockPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.step-${testStepId}.lock`)
    let exists = await fs.access(lockPath).then(() => true).catch(() => false)
    expect(exists).toBe(true)
    
    // 释放锁
    const result = await LockWatchdog.releaseStepLock(testTaskId, testStepId, testAgentId)
    expect(result).toBe(true)
    
    // 检查锁是否已删除
    exists = await fs.access(lockPath).then(() => true).catch(() => false)
    expect(exists).toBe(false)
  })

  it('should not release lock when holder does not match', async () => {
    // 获取锁
    await LockWatchdog.acquireStepLock(testTaskId, testStepId, testAgentId, 60)
    const lockPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.step-${testStepId}.lock`)
    
    // 尝试用错误的持有者释放锁
    const result = await LockWatchdog.releaseStepLock(testTaskId, testStepId, 'wrong-agent')
    expect(result).toBe(false)
    
    // 检查锁是否仍然存在
    const exists = await fs.access(lockPath).then(() => true).catch(() => false)
    expect(exists).toBe(true)
  })

  it('should clean expired locks during scan', async () => {
    // 创建一个过期的锁
    const expiredLockPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.expired.lock`)
    const expiredLock = {
      holder_agent_id: 'agent-expired',
      lease_until: new Date(Date.now() - 10000).toISOString(),
      heartbeat_sec: 60,
      issued_at: new Date(Date.now() - 70000).toISOString()
    }
    await fs.writeFile(expiredLockPath, JSON.stringify(expiredLock), 'utf-8')
    
    // 创建一个未过期的锁
    const validLockPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.valid.lock`)
    const validLock = {
      holder_agent_id: 'agent-valid',
      lease_until: new Date(Date.now() + 10000).toISOString(),
      heartbeat_sec: 60,
      issued_at: new Date().toISOString()
    }
    await fs.writeFile(validLockPath, JSON.stringify(validLock), 'utf-8')
    
    // 扫描清理
    const result = await LockWatchdog.scanAndCleanExpiredLocks()
    expect(result.total).toBe(2)
    expect(result.cleaned).toBe(1)
    
    // 检查过期锁是否被删除
    const expiredExists = await fs.access(expiredLockPath).then(() => true).catch(() => false)
    expect(expiredExists).toBe(false)
    
    // 检查有效锁是否保留
    const validExists = await fs.access(validLockPath).then(() => true).catch(() => false)
    expect(validExists).toBe(true)
  })

  it('should delete corrupted lock files during scan', async () => {
    // 创建一个损坏的锁文件（无效JSON）
    const corruptedLockPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.corrupted.lock`)
    await fs.writeFile(corruptedLockPath, 'invalid json content', 'utf-8')
    
    // 扫描清理
    const result = await LockWatchdog.scanAndCleanExpiredLocks()
    expect(result.total).toBe(1)
    expect(result.cleaned).toBe(1)
    
    // 检查损坏的锁是否被删除
    const exists = await fs.access(corruptedLockPath).then(() => true).catch(() => false)
    expect(exists).toBe(false)
  })

  it('should start and stop watchdog correctly', async () => {
    const scanSpy = vi.spyOn(LockWatchdog, 'scanAndCleanExpiredLocks')

    // 启动watchdog，间隔1秒
    await LockWatchdog.start(1000)
    expect(scanSpy).toHaveBeenCalledTimes(1) // 启动时立即扫描一次

    // 等待2秒，应该再扫描两次
    vi.advanceTimersByTime(2000)
    expect(scanSpy).toHaveBeenCalledTimes(3)

    // 停止watchdog
    LockWatchdog.stop()

    // 再等待2秒，不应该再扫描
    vi.advanceTimersByTime(2000)
    expect(scanSpy).toHaveBeenCalledTimes(3)

    scanSpy.mockRestore()
  })
})

describe('/task unlock command', () => {
  const tmpDir = path.resolve(__dirname, '../tmp-test-workspace')
  const activeDir = path.join(tmpDir, 'tasks', 'active')

  beforeEach(async () => {
    await fs.rm(activeDir, { recursive: true, force: true })
    await fs.mkdir(activeDir, { recursive: true })
    // 初始化索引
    const indexPath = path.join(tmpDir, 'tasks', 'active_index.json')
    await fs.mkdir(path.join(tmpDir, 'tasks'), { recursive: true })
    await fs.writeFile(indexPath, JSON.stringify({ version: "1.0", task_count: 0, last_updated: "2026-04-01T00:00:00Z", tasks: [] }))
  })

  afterEach(() => {
    vi.clearAllTimers()
  })

  it('should unlock expired step lock without --force', async () => {
    const ctx = { workspaceRoot: tmpDir, creator: 'user:tester' }
    const im = new IndexManager(tmpDir)
    const task = Task.createNew({ taskId: 'unlock-test-1', title: 'Unlock Test', creator: 'user:tester' })
    await im.saveTask(task)

    // 创建一个过期的锁
    const lockPath = path.join(activeDir, 'unlock-test-1.step-s1.lock')
    const expiredLock = {
      holder_agent_id: 'agent:test',
      lease_until: new Date(Date.now() - 10000).toISOString(),
      heartbeat_sec: 60,
      issued_at: new Date(Date.now() - 70000).toISOString()
    }
    await fs.writeFile(lockPath, JSON.stringify(expiredLock), 'utf-8')

    const result = await executeTaskCommand('/task unlock unlock-test-1 s1', ctx)
    expect(result.text).toContain('已解锁')
    expect(result.text).toContain('1 个锁文件')

    const exists = await fs.access(lockPath).then(() => true).catch(() => false)
    expect(exists).toBe(false)
  })

  it('should reject unlocking non-expired lock without --force', async () => {
    const ctx = { workspaceRoot: tmpDir, creator: 'user:tester' }
    const im = new IndexManager(tmpDir)
    const task = Task.createNew({ taskId: 'unlock-test-2', title: 'Unlock Test 2', creator: 'user:tester' })
    await im.saveTask(task)

    // 创建一个未过期的锁
    const lockPath = path.join(activeDir, 'unlock-test-2.step-s1.lock')
    const validLock = {
      holder_agent_id: 'agent:test',
      lease_until: new Date(Date.now() + 60000).toISOString(),
      heartbeat_sec: 60,
      issued_at: new Date().toISOString()
    }
    await fs.writeFile(lockPath, JSON.stringify(validLock), 'utf-8')

    const result = await executeTaskCommand('/task unlock unlock-test-2 s1', ctx)
    expect(result.text).toContain('未过期')
    expect(result.text).toContain('--force')

    const exists = await fs.access(lockPath).then(() => true).catch(() => false)
    expect(exists).toBe(true)
  })

  it('should force unlock non-expired lock with --force', async () => {
    const ctx = { workspaceRoot: tmpDir, creator: 'user:tester' }
    const im = new IndexManager(tmpDir)
    const task = Task.createNew({ taskId: 'unlock-test-3', title: 'Unlock Test 3', creator: 'user:tester' })
    await im.saveTask(task)

    // 创建一个未过期的锁
    const lockPath = path.join(activeDir, 'unlock-test-3.step-s1.lock')
    const validLock = {
      holder_agent_id: 'agent:test',
      lease_until: new Date(Date.now() + 60000).toISOString(),
      heartbeat_sec: 60,
      issued_at: new Date().toISOString()
    }
    await fs.writeFile(lockPath, JSON.stringify(validLock), 'utf-8')

    const result = await executeTaskCommand('/task unlock unlock-test-3 s1 --force', ctx)
    expect(result.text).toContain('已解锁')
    expect(result.text).toContain('强制模式')

    const exists = await fs.access(lockPath).then(() => true).catch(() => false)
    expect(exists).toBe(false)
  })

  it('should unlock all expired locks for a task', async () => {
    const ctx = { workspaceRoot: tmpDir, creator: 'user:tester' }
    const im = new IndexManager(tmpDir)
    const task = Task.createNew({ taskId: 'unlock-test-4', title: 'Unlock Test 4', creator: 'user:tester' })
    await im.saveTask(task)

    // 创建两个过期锁和一个有效锁
    const lock1 = path.join(activeDir, 'unlock-test-4.step-s1.lock')
    const lock2 = path.join(activeDir, 'unlock-test-4.step-s2.lock')
    const lock3 = path.join(activeDir, 'unlock-test-4.step-s3.lock')

    await fs.writeFile(lock1, JSON.stringify({ holder_agent_id: 'a', lease_until: new Date(Date.now() - 10000).toISOString(), heartbeat_sec: 60, issued_at: new Date(Date.now() - 70000).toISOString() }), 'utf-8')
    await fs.writeFile(lock2, JSON.stringify({ holder_agent_id: 'a', lease_until: new Date(Date.now() - 5000).toISOString(), heartbeat_sec: 60, issued_at: new Date(Date.now() - 65000).toISOString() }), 'utf-8')
    await fs.writeFile(lock3, JSON.stringify({ holder_agent_id: 'a', lease_until: new Date(Date.now() + 60000).toISOString(), heartbeat_sec: 60, issued_at: new Date().toISOString() }), 'utf-8')

    const result = await executeTaskCommand('/task unlock unlock-test-4', ctx)
    expect(result.text).toContain('已解锁')
    expect(result.text).toContain('2 个锁文件')
    expect(result.text).toContain('跳过 1 个未过期锁')

    expect(await fs.access(lock1).then(() => true).catch(() => false)).toBe(false)
    expect(await fs.access(lock2).then(() => true).catch(() => false)).toBe(false)
    expect(await fs.access(lock3).then(() => true).catch(() => false)).toBe(true)
  })

  it('should deny unlock for non-editors', async () => {
    const ctx = { workspaceRoot: tmpDir, creator: 'user:intruder' }
    const im = new IndexManager(tmpDir)
    const task = Task.createNew({ taskId: 'unlock-test-5', title: 'Unlock Test 5', creator: 'user:owner' })
    await im.saveTask(task)

    const lockPath = path.join(activeDir, 'unlock-test-5.step-s1.lock')
    await fs.writeFile(lockPath, JSON.stringify({ holder_agent_id: 'a', lease_until: new Date(Date.now() - 10000).toISOString(), heartbeat_sec: 60, issued_at: new Date(Date.now() - 70000).toISOString() }), 'utf-8')

    const result = await executeTaskCommand('/task unlock unlock-test-5 s1', ctx)
    expect(result.text).toContain('权限不足')

    const exists = await fs.access(lockPath).then(() => true).catch(() => false)
    expect(exists).toBe(true)
  })
})
