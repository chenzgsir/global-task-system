import fs from 'fs/promises'
import path from 'path'
import { resolveWorkspaceRoot } from '../config.js'
import { nowUtcIso } from '../utils/time.js'

// rootDir 动态获取，避免模块加载时缓存

export interface LockFile {
  holder_agent_id: string
  holder_session_id?: string
  pid?: number
  lease_until: string
  heartbeat_sec: number
  issued_at: string
}

export class LockWatchdog {
  private static isRunning = false
  private static intervalId: NodeJS.Timeout | null = null

  static async start(intervalMs: number = 60 * 1000): Promise<void> {
    if (this.isRunning) return
    this.isRunning = true
    
    // 启动时先扫描一次
    await this.scanAndCleanExpiredLocks()
    
    // 定时扫描
    this.intervalId = setInterval(async () => {
      if (!this.isRunning) return
      await this.scanAndCleanExpiredLocks()
    }, intervalMs)
    
    console.log(`LockWatchdog 已启动，扫描间隔 ${intervalMs}ms`)
  }

  static stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId)
      this.intervalId = null
    }
    this.isRunning = false
    console.log('LockWatchdog 已停止')
  }

  static async scanAndCleanExpiredLocks(): Promise<{ cleaned: number; total: number }> {
    const rootDir = resolveWorkspaceRoot()
    const activeDir = path.join(rootDir, 'tasks', 'active')
    await fs.mkdir(activeDir, { recursive: true })
    
    let cleaned = 0
    let total = 0
    
    try {
      const files = await fs.readdir(activeDir)
      const lockFiles = files.filter(f => f.endsWith('.lock'))
      total = lockFiles.length
      
      for (const lockFile of lockFiles) {
        const lockPath = path.join(activeDir, lockFile)
        try {
          const content = await fs.readFile(lockPath, 'utf-8')
          const lock: LockFile = JSON.parse(content)
          
          // 检查是否过期
          const now = new Date(nowUtcIso())
          const leaseUntil = new Date(lock.lease_until)
          
          if (leaseUntil < now) {
            // 删除过期锁
            await fs.unlink(lockPath)
            cleaned++
            console.log(`已清理过期锁：${lockFile}，持有人：${lock.holder_agent_id}，过期时间：${lock.lease_until}`)
          }
        } catch (e) {
          console.error(`处理锁文件 ${lockFile} 失败:`, e)
          // 损坏的锁文件直接删除
          try {
            await fs.unlink(lockPath)
            cleaned++
          } catch {}
        }
      }
    } catch (e) {
      console.error('扫描锁文件失败:', e)
    }
    
    return { cleaned, total }
  }

  static async acquireStepLock(taskId: string, stepId: string, holderAgentId: string, leaseSec: number = 60, sessionId?: string, pid?: number): Promise<boolean> {
    const rootDir = resolveWorkspaceRoot()
    const activeDir = path.join(rootDir, 'tasks', 'active')
    await fs.mkdir(activeDir, { recursive: true })
    
    const lockPath = path.join(activeDir, `${taskId}.step-${stepId}.lock`)
    const now = nowUtcIso()
    const leaseUntil = new Date(new Date(now).getTime() + leaseSec * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
    
    const lock: LockFile = {
      holder_agent_id: holderAgentId,
      holder_session_id: sessionId,
      pid,
      lease_until: leaseUntil,
      heartbeat_sec: leaseSec,
      issued_at: now
    }
    
    try {
      // 检查锁是否存在
      await fs.access(lockPath)
      // 锁存在，读取内容
      const content = await fs.readFile(lockPath, 'utf-8')
      const existingLock: LockFile = JSON.parse(content)
      
      // 检查是否是同一个持有者，且未过期
      if (existingLock.holder_agent_id === holderAgentId && new Date(existingLock.lease_until) > new Date(now)) {
        // 续租
        existingLock.lease_until = leaseUntil
        await fs.writeFile(lockPath, JSON.stringify(existingLock, null, 2), 'utf-8')
        return true
      }
      
      // 检查是否过期
      if (new Date(existingLock.lease_until) < new Date(now)) {
        // 过期，覆盖
        await fs.writeFile(lockPath, JSON.stringify(lock, null, 2), 'utf-8')
        return true
      }
      
      // 锁被其他人持有且未过期
      return false
    } catch (e) {
      // 锁不存在，创建
      try {
        await fs.writeFile(lockPath, JSON.stringify(lock, null, 2), 'utf-8')
        return true
      } catch (writeErr) {
        console.error('写入锁文件失败:', writeErr)
        return false
      }
    }
  }

  static async releaseStepLock(taskId: string, stepId: string, holderAgentId?: string): Promise<boolean> {
    const rootDir = resolveWorkspaceRoot()
    const lockPath = path.join(rootDir, 'tasks', 'active', `${taskId}.step-${stepId}.lock`)
    try {
      if (holderAgentId) {
        // 验证持有者
        const content = await fs.readFile(lockPath, 'utf-8')
        const lock: LockFile = JSON.parse(content)
        if (lock.holder_agent_id !== holderAgentId) {
          return false
        }
      }
      await fs.unlink(lockPath)
      return true
    } catch (e) {
      return false
    }
  }
}
