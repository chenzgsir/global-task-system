import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs/promises'
import path from 'path'
import { LockWatchdog } from '../src/modules/lock-watchdog.js'
import { resolveWorkspaceRoot } from '../src/config.js'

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
