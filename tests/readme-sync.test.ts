import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'fs/promises'
import path from 'path'
import { ReadmeSync } from '../src/modules/readme-sync.js'
import { Task } from '../src/storage/task.js'
import { resolveWorkspaceRoot } from '../src/config.js'

// 设置测试用临时工作区（独立目录，避免与其他测试冲突）
process.env.OPENCLAW_WORKSPACE = path.resolve(__dirname, '../tmp-test-workspace-readme')
const rootDir = resolveWorkspaceRoot()
const testTaskId = 'test-task-12345678'
const AUTO_GEN_BEGIN = '<!-- AUTO-GENERATED-BY-OPENCLAW-TASK:BEGIN -->'
const AUTO_GEN_END = '<!-- AUTO-GENERATED-BY-OPENCLAW-TASK:END -->'

describe('ReadmeSync', () => {
  beforeEach(async () => {
    // 清理测试文件
    const dirsToClean = [
      path.join(rootDir, 'tasks'),
      path.join(rootDir, 'task-assets')
    ]
    
    for (const dir of dirsToClean) {
      try {
        await fs.rm(dir, { recursive: true, force: true })
      } catch (e) {}
      await fs.mkdir(dir, { recursive: true })
    }
    
    // 仅tasks目录需要active子目录
    await fs.mkdir(path.join(rootDir, 'tasks', 'active'), { recursive: true })
    
    // 初始化active_index.json
    const activeIndexPath = path.join(rootDir, 'tasks', 'active_index.json')
    await fs.writeFile(activeIndexPath, JSON.stringify({ tasks: [] }, null, 2), 'utf-8')
  })

  it('should generate task README correctly for new task', async () => {
    // 创建测试任务
    const task = Task.createNew({
      taskId: testTaskId,
      title: '测试任务',
      description: '这是一个测试任务',
      priority: 'high',
      assignees: ['agent-001', 'agent-002'],
      deadline: '2026-12-31'
    })
    // 手动添加steps到frontMatter
    task.frontMatter.steps = [
      { id: 'step1', title: '步骤1', status: 'done' },
      { id: 'step2', title: '步骤2', status: 'pending' },
      { id: 'step3', title: '步骤3', status: 'todo' }
    ]
    
    // 同步README
    const readmePath = await ReadmeSync.syncTaskReadme(task)
    expect(readmePath).toBe(`task-assets/${testTaskId}/README.md`)
    
    // 检查文件是否存在
    const fullReadmePath = path.join(rootDir, readmePath)
    const exists = await fs.access(fullReadmePath).then(() => true).catch(() => false)
    expect(exists).toBe(true)
    
    // 检查内容
    const content = await fs.readFile(fullReadmePath, 'utf-8')
    expect(content).toContain(AUTO_GEN_BEGIN)
    expect(content).toContain(AUTO_GEN_END)
    expect(content).toContain('# 测试任务')
    expect(content).toContain('任务ID: `' + testTaskId + '`')
    expect(content).toContain('当前状态: pending')
    expect(content).toContain('优先级: high')
    expect(content).toContain('负责人: agent-001, agent-002')
    expect(content).toContain('截止时间: 2026-12-31')
    expect(content).toContain('进度: 1/3 步骤完成')
  })

  it('should update existing README without overwriting user content', async () => {
    // 创建测试任务
    const task = Task.createNew({
      taskId: testTaskId,
      title: '测试任务',
      description: '这是一个测试任务'
    })
    
    // 先创建一个已有的README，包含用户自定义内容
    const readmePath = `task-assets/${testTaskId}/README.md`
    const fullReadmePath = path.join(rootDir, readmePath)
    await fs.mkdir(path.dirname(fullReadmePath), { recursive: true })
    const userContent = '# 自定义标题\n\n这是用户手动写的内容，不应该被覆盖。\n\n## 自定义章节\n这部分内容需要保留。'
    await fs.writeFile(fullReadmePath, userContent, 'utf-8')
    
    // 同步README
    await ReadmeSync.syncTaskReadme(task)
    
    // 检查内容
    const newContent = await fs.readFile(fullReadmePath, 'utf-8')
    expect(newContent).toContain(AUTO_GEN_BEGIN)
    expect(newContent).toContain(AUTO_GEN_END)
    expect(newContent).toContain('测试任务') // 自动生成的内容
    expect(newContent).toContain('# 自定义标题') // 用户内容保留
    expect(newContent).toContain('这是用户手动写的内容，不应该被覆盖。') // 用户内容保留
    expect(newContent).toContain('## 自定义章节') // 用户内容保留
  })

  it('should update only the auto-generated region in existing README', async () => {
    // 创建测试任务
    const task = Task.createNew({
      taskId: testTaskId,
      title: '测试任务',
      description: '这是一个测试任务'
    })
    
    // 先创建一个已有的README，包含自动生成区域和用户内容
    const readmePath = `task-assets/${testTaskId}/README.md`
    const fullReadmePath = path.join(rootDir, readmePath)
    await fs.mkdir(path.dirname(fullReadmePath), { recursive: true })
    const existingContent = `# 用户自定义标题\n\n${AUTO_GEN_BEGIN}\n旧的自动生成内容\n${AUTO_GEN_END}\n\n这是用户在后面写的内容，需要保留。`
    await fs.writeFile(fullReadmePath, existingContent, 'utf-8')
    
    // 同步README
    await ReadmeSync.syncTaskReadme(task)
    
    // 检查内容
    const newContent = await fs.readFile(fullReadmePath, 'utf-8')
    expect(newContent).toContain('# 用户自定义标题') // 开头用户内容保留
    expect(newContent).toContain('测试任务') // 新的自动生成内容
    expect(newContent).not.toContain('旧的自动生成内容') // 旧的自动内容被替换
    expect(newContent).toContain('这是用户在后面写的内容，需要保留。') // 后面用户内容保留
  })

  it('should sync all tasks README and generate global overview', async () => {
    // 创建多个测试任务
    const tasks = [
      Task.createNew({ taskId: 'task-00000001', title: '任务1', priority: 'high', status: 'in_progress', assignees: ['user1'] }),
      Task.createNew({ taskId: 'task-00000002', title: '任务2', priority: 'normal', status: 'pending', assignees: ['user2'] }),
      Task.createNew({ taskId: 'task-00000003', title: '任务3', priority: 'low', status: 'done', assignees: ['user3'] })
    ]
    
    // 保存任务到磁盘
    const activeIndex = { tasks: [] }
    for (const task of tasks) {
      const taskPath = path.join(rootDir, 'tasks', 'active', `${task.frontMatter.task_id}.md`)
      await fs.writeFile(taskPath, task.toMarkdown(), 'utf-8')
      activeIndex.tasks.push({
        task_id: task.frontMatter.task_id,
        title: task.frontMatter.title,
        status: task.frontMatter.status,
        priority: task.frontMatter.priority,
        assignees: task.frontMatter.assignees,
        deadline: task.frontMatter.deadline
      })
    }
    
    // 保存索引
    const activeIndexPath = path.join(rootDir, 'tasks', 'active_index.json')
    await fs.writeFile(activeIndexPath, JSON.stringify(activeIndex, null, 2), 'utf-8')
    
    // 同步所有任务的README
    const result = await ReadmeSync.syncAllTasksReadme()
    expect(result.total).toBe(3)
    expect(result.updated).toBe(3)
    
    // 检查每个任务的README是否生成
    for (const task of tasks) {
      const readmePath = path.join(rootDir, 'task-assets', task.frontMatter.task_id, 'README.md')
      const exists = await fs.access(readmePath).then(() => true).catch(() => false)
      expect(exists).toBe(true)
    }
    
    // 检查全局README是否生成
    const globalReadmePath = path.join(rootDir, 'tasks', 'README.md')
    const globalExists = await fs.access(globalReadmePath).then(() => true).catch(() => false)
    expect(globalExists).toBe(true)
    
    // 检查全局README内容
    const globalContent = await fs.readFile(globalReadmePath, 'utf-8')
    expect(globalContent).toContain('# 全局任务总览')
    expect(globalContent).toContain('生成时间:')
    expect(globalContent).toContain('任务1')
    expect(globalContent).toContain('任务2')
    expect(globalContent).toContain('任务3')
    expect(globalContent).toContain('in_progress')
    expect(globalContent).toContain('pending')
    expect(globalContent).toContain('done')
    expect(globalContent).toContain('user1')
    expect(globalContent).toContain('user2')
    expect(globalContent).toContain('user3')
  })

  it('should handle custom readme_path in task front matter', async () => {
    // 创建测试任务，指定自定义readme路径
    const customReadmePath = 'custom/path/to/my-task-readme.md'
    const task = Task.createNew({
      taskId: testTaskId,
      title: '自定义路径任务',
      description: '测试自定义README路径'
    })
    // 手动添加readme_path到frontMatter
    task.frontMatter.readme_path = customReadmePath
    
    // 同步README
    const returnedPath = await ReadmeSync.syncTaskReadme(task)
    expect(returnedPath).toBe(customReadmePath)
    
    // 检查文件是否在自定义路径生成
    const fullPath = path.join(rootDir, customReadmePath)
    const exists = await fs.access(fullPath).then(() => true).catch(() => false)
    expect(exists).toBe(true)
  })
})
