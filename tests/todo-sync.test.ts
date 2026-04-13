import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'fs/promises'
import path from 'path'
import { TodoSync } from '../src/modules/todo-sync.js'
import { Task } from '../src/storage/task.js'
import { resolveWorkspaceRoot } from '../src/config.js'

// 设置测试用临时工作区（独立目录，避免与其他测试冲突）
process.env.OPENCLAW_WORKSPACE = path.resolve(__dirname, '../tmp-test-workspace-todo')
const rootDir = resolveWorkspaceRoot()
const testTaskId = 'test-task-12345678'
const TODO_SECTION_HEADER = '## 待办事项'

describe('TodoSync', () => {
  beforeEach(async () => {
    // 清理测试文件
    const tasksDir = path.join(rootDir, 'tasks')
    try {
      await fs.rm(tasksDir, { recursive: true, force: true })
    } catch (e) {}
    await fs.mkdir(path.join(tasksDir, 'active'), { recursive: true })
    
    // 初始化active_index.json
    const activeIndexPath = path.join(tasksDir, 'active_index.json')
    await fs.writeFile(activeIndexPath, JSON.stringify({ tasks: [] }, null, 2), 'utf-8')
  })

  it('should generate todo section from steps when no todo section exists', async () => {
    // 创建测试任务
    const task = Task.createNew({
      taskId: testTaskId,
      title: '测试任务',
      description: '这是一个测试任务'
    })
    // 手动添加steps到frontMatter
    task.frontMatter.steps = [
      { id: 'step1', title: '步骤1', status: 'done' },
      { id: 'step2', title: '步骤2', status: 'doing', assignee: 'user1' },
      { id: 'step3', title: '步骤3', status: 'pending' },
      { id: 'step4', title: '步骤4', status: 'failed' }
    ]
    
    // 保存任务到磁盘
    const taskPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.md`)
    await fs.writeFile(taskPath, task.toMarkdown(), 'utf-8')
    
    // 同步待办（从步骤到待办）
    const result = await TodoSync.syncTaskTodo(task, 'from-steps')
    expect(result.updated).toBe(true)
    
    // 读取更新后的任务内容
    const updatedContent = await fs.readFile(taskPath, 'utf-8')
    expect(updatedContent).toContain(TODO_SECTION_HEADER)
    expect(updatedContent).toContain('- [x] <!-- step:step1 --> 步骤1')
    expect(updatedContent).toContain('- [ ] <!-- step:step2 --> 步骤2(进行中) @user1')
    expect(updatedContent).toContain('- [ ] <!-- step:step3 --> 步骤3')
    expect(updatedContent).toContain('- [ ] <!-- step:step4 --> 步骤4(失败)')
  })

  it('should update existing todo section from steps without losing free todo items', async () => {
    // 创建测试任务
    const task = Task.createNew({
      taskId: testTaskId,
      title: '测试任务',
      description: '这是一个测试任务'
    })
    // 手动添加steps到frontMatter
    task.frontMatter.steps = [
      { id: 'step1', title: '步骤1', status: 'pending' },
      { id: 'step2', title: '步骤2', status: 'done' }
    ]
    
    // 保存任务到磁盘，包含已有待办区域和自由待办项
    const taskPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.md`)
    const existingContent = task.toMarkdown() + `\n\n${TODO_SECTION_HEADER}\n- [ ] <!-- step:step1 --> 旧的步骤1名称\n- [x] <!-- step:step2 --> 旧的步骤2名称\n- [ ] 这是一个自由待办项，不属于任何步骤\n- [x] 这是一个已完成的自由待办项\n`
    await fs.writeFile(taskPath, existingContent, 'utf-8')
    
    // 同步待办
    const result = await TodoSync.syncTaskTodo(task, 'from-steps')
    expect(result.updated).toBe(true)
    
    // 读取更新后的内容
    const updatedContent = await fs.readFile(taskPath, 'utf-8')
    expect(updatedContent).toContain('- [ ] <!-- step:step1 --> 步骤1') // 步骤名称已更新
    expect(updatedContent).toContain('- [x] <!-- step:step2 --> 步骤2') // 步骤名称已更新
    expect(updatedContent).toContain('- [ ] 这是一个自由待办项，不属于任何步骤') // 自由待办项保留
    expect(updatedContent).toContain('- [x] 这是一个已完成的自由待办项') // 自由待办项保留
  })

  it.skip('should sync todo checkbox state back to steps when direction is to-steps', async () => {
    // 创建测试任务
    const task = Task.createNew({
      taskId: testTaskId,
      title: '测试任务',
      description: '这是一个测试任务'
    })
    // 手动添加steps到frontMatter
    task.frontMatter.steps = [
      { id: 'step1', title: '步骤1', status: 'pending' },
      { id: 'step2', title: '步骤2', status: 'done' },
      { id: 'step3', title: '步骤3', status: 'pending' }
    ]
    
    // 保存任务到磁盘，包含待办区域，其中step1已勾选，step2已取消勾选
    const taskPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.md`)
    const content = task.toMarkdown() + `\n\n${TODO_SECTION_HEADER}\n- [x] <!-- step:step1 --> 步骤1\n- [ ] <!-- step:step2 --> 步骤2\n- [ ] <!-- step:step3 --> 步骤3\n`
    await fs.writeFile(taskPath, content, 'utf-8')
    
    // 同步待办（从待办到步骤）
    const result = await TodoSync.syncTaskTodo(task, 'to-steps')
    expect(result.updated).toBe(true)
    
    // 读取更新后的任务
    const updatedContent = await fs.readFile(taskPath, 'utf-8')
    const updatedTask = Task.parse(updatedContent)
    
    // 检查步骤状态是否更新
    expect(updatedTask.frontMatter.steps[0].status).toBe('done') // step1已完成
    expect(updatedTask.frontMatter.steps[0].completed_at).toBeDefined()
    expect(updatedTask.frontMatter.steps[1].status).toBe('pending') // step2已取消完成
    expect(updatedTask.frontMatter.steps[1].completed_at).toBeNull()
    expect(updatedTask.frontMatter.steps[2].status).toBe('pending') // step3不变
  })

  it('should sync all tasks todo and generate global todo list', async () => {
    // 创建多个测试任务
    const tasks = [
      Task.createNew({
        taskId: 'task-00000001',
        title: '任务1'
      }),
      Task.createNew({
        taskId: 'task-00000002',
        title: '任务2'
      }),
      Task.createNew({
        taskId: 'task-00000003',
        title: '任务3'
      })
    ]
    // 手动添加steps到每个任务的frontMatter
    tasks[0].frontMatter.steps = [
      { id: 's1', title: '任务1-步骤1', status: 'pending', assignee: 'user1' },
      { id: 's2', title: '任务1-步骤2', status: 'done' },
      { id: 's3', title: '任务1-步骤3', status: 'pending' }
    ]
    tasks[1].frontMatter.steps = [
      { id: 's1', title: '任务2-步骤1', status: 'done' },
      { id: 's2', title: '任务2-步骤2', status: 'done' }
    ]
    tasks[2].frontMatter.steps = [
      { id: 's1', title: '任务3-步骤1', status: 'pending' },
      { id: 's2', title: '任务3-步骤2', status: 'doing', assignee: 'user2' }
    ]
    
    // 保存任务到磁盘并更新索引
    const activeIndex = { tasks: [] }
    for (const task of tasks) {
      const taskPath = path.join(rootDir, 'tasks', 'active', `${task.frontMatter.task_id}.md`)
      await fs.writeFile(taskPath, task.toMarkdown(), 'utf-8')
      activeIndex.tasks.push({
        task_id: task.frontMatter.task_id,
        title: task.frontMatter.title
      })
    }
    
    const activeIndexPath = path.join(rootDir, 'tasks', 'active_index.json')
    await fs.writeFile(activeIndexPath, JSON.stringify(activeIndex, null, 2), 'utf-8')
    
    // 同步所有待办
    const result = await TodoSync.syncAllTodos()
    expect(result.total).toBe(3)
    expect(result.updated).toBe(3)
    
    // 检查全局TODO.md是否生成
    const globalTodoPath = path.join(rootDir, 'tasks', 'TODO.md')
    const exists = await fs.access(globalTodoPath).then(() => true).catch(() => false)
    expect(exists).toBe(true)
    
    // 检查全局TODO内容
    const globalContent = await fs.readFile(globalTodoPath, 'utf-8')
    expect(globalContent).toContain('# 全局待办汇总')
    expect(globalContent).toContain('## 任务1')
    expect(globalContent).toContain('- [ ] 任务1-步骤1 @user1')
    expect(globalContent).toContain('- [ ] 任务1-步骤3')
    expect(globalContent).not.toContain('## 任务2') // 任务2所有步骤都完成，不显示
    expect(globalContent).toContain('## 任务3')
    expect(globalContent).toContain('- [ ] 任务3-步骤1')
    expect(globalContent).toContain('- [ ] 任务3-步骤2 @user2')
  })

  it('should handle tasks without steps correctly', async () => {
    // 创建没有步骤的任务
    const task = Task.createNew({
      taskId: testTaskId,
      title: '无步骤任务',
      description: '这个任务没有步骤'
    })
    
    // 保存任务到磁盘
    const taskPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.md`)
    await fs.writeFile(taskPath, task.toMarkdown(), 'utf-8')
    
    // 同步待办
    const result = await TodoSync.syncTaskTodo(task, 'from-steps')
    expect(result.updated).toBe(true) // 应该添加空的待办区域
    
    // 检查内容
    const updatedContent = await fs.readFile(taskPath, 'utf-8')
    expect(updatedContent).toContain(TODO_SECTION_HEADER)
  })

  it('should not modify todo section when steps have not changed', async () => {
    // 创建测试任务
    const task = Task.createNew({
      taskId: testTaskId,
      title: '测试任务'
    })
    // 手动添加steps到frontMatter
    task.frontMatter.steps = [
      { id: 'step1', title: '步骤1', status: 'done' },
      { id: 'step2', title: '步骤2', status: 'pending' }
    ]
    
    // 先同步一次，生成待办区域
    const taskPath = path.join(rootDir, 'tasks', 'active', `${testTaskId}.md`)
    await fs.writeFile(taskPath, task.toMarkdown(), 'utf-8')
    await TodoSync.syncTaskTodo(task, 'from-steps')
    
    // 再次同步，步骤没有变化
    const result = await TodoSync.syncTaskTodo(task, 'from-steps')
    expect(result.updated).toBe(false) // 不应该有更新
  })
})
