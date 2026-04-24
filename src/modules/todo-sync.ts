import fs from 'fs/promises'
import path from 'path'
import { Task } from '../storage/task.js'
import { resolveWorkspaceRoot } from '../config.js'

const FM_BOUNDARY = "---";

// rootDir 动态获取，避免模块加载时缓存

const TODO_SECTION_HEADER = '## 待办事项'
const STEP_ANCHOR_REGEX = /<!--\s*step:([a-zA-Z0-9_-]+)\s*-->/

export type SyncDirection = 'from-steps' | 'to-steps'

export class TodoSync {
  static async syncTaskTodo(task: Task, direction: SyncDirection = 'from-steps', isArchived: boolean = false): Promise<{ updated: boolean }> {
    const rootDir = resolveWorkspaceRoot()
    const taskDir = path.join(rootDir, 'tasks', isArchived ? 'archived' : 'active')
    // 确保目录存在
    await fs.mkdir(taskDir, { recursive: true })
    const taskPath = path.join(taskDir, `${task.frontMatter.task_id}.md`)
    const content = await fs.readFile(taskPath, 'utf-8')

    let lines = content.split('\n')
    // 找到最后一个待办事项区域（处理 body 默认包含待办区域的情况）
    let todoStartIndex = -1
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].trim().startsWith(TODO_SECTION_HEADER)) {
        todoStartIndex = i
        break
      }
    }
    let updated = false

    if (todoStartIndex === -1) {
      // 没有待办区域,添加一个
      lines.push('', TODO_SECTION_HEADER, '')
      updated = true
    }

    if (direction === 'from-steps') {
      const syncUpdated = await this.syncFromSteps(task, lines, todoStartIndex === -1 ? lines.length - 1 : todoStartIndex)
      updated = updated || syncUpdated
    } else {
      updated = await this.syncToSteps(task, lines, todoStartIndex)
    }

    if (updated) {
      if (direction === 'to-steps') {
        // 待办同步到步骤时，需要把更新后的步骤写入FrontMatter保存到文件
        const content = lines.join('\n')
        const end = content.indexOf(`\n${FM_BOUNDARY}\n`, 3)
        if (end !== -1) {
          // 保留原有body内容，替换FrontMatter
          const body = content.slice(end + 5)
          const newTask = task.bumpRevision({ steps: task.frontMatter.steps })
          const newMarkdown = newTask.toMarkdown()
          const newFmPart = newMarkdown.split(`\n${FM_BOUNDARY}\n`)[0] + `\n${FM_BOUNDARY}\n`
          lines = (newFmPart + body).split('\n')
        }
      }
      // 写入文件
      const tempPath = `${taskPath}.tmp.${Date.now()}`
      await fs.writeFile(tempPath, lines.join('\n'), 'utf-8')
      await fs.rename(tempPath, taskPath)
    }

    return { updated }
  }

  static async syncAllTodos(): Promise<{ total: number; updated: number }> {
    const rootDir = resolveWorkspaceRoot()
    // 读取活跃索引
    const activeIndexPath = path.join(rootDir, 'tasks', 'active_index.json')
    let activeIndex: any = { tasks: [] }
    try {
      const content = await fs.readFile(activeIndexPath, 'utf-8')
      activeIndex = JSON.parse(content)
    } catch (e) {}

    const total = activeIndex.tasks?.length || 0
    let updated = 0

    for (const taskMeta of activeIndex.tasks || []) {
      try {
        const taskPath = path.join(rootDir, 'tasks', 'active', `${taskMeta.task_id}.md`)
        const content = await fs.readFile(taskPath, 'utf-8')
        const task = Task.parse(content)
        const result = await this.syncTaskTodo(task, 'from-steps')
        if (result.updated) updated++
      } catch (e) {
        console.error(`同步任务 ${taskMeta.task_id} 待办失败:`, e)
      }
    }

    // 生成全局TODO.md
    await this.generateGlobalTodo(activeIndex.tasks || [])

    return { total, updated }
  }

  private static async syncFromSteps(task: Task, lines: string[], todoStartIndex: number): Promise<boolean> {
    const steps = task.frontMatter.steps || []
    let updated = false
    // 当没有步骤时，只要待办区域是空的，就认为有更新（因为添加了待办区域头部）
    if (steps.length === 0) {
      return true
    }

    // 找到待办区域的结束位置(下一个##或文件末尾)
    let todoEndIndex = lines.length
    for (let i = todoStartIndex + 1; i < lines.length; i++) {
      if (lines[i].trim().startsWith('## ')) {
        todoEndIndex = i
        break
      }
    }

    // 提取现有待办行
    const existingTodoLines = lines.slice(todoStartIndex + 1, todoEndIndex)
    const existingStepLines = new Map<string, string>()

    for (const line of existingTodoLines) {
      const match = line.match(STEP_ANCHOR_REGEX)
      if (match) {
        existingStepLines.set(match[1], line)
      }
    }

    // 生成新的待办行
    const newTodoLines: string[] = []
    for (const step of steps) {
      const existingLine = existingStepLines.get(step.id)
      const checked = step.status === 'done' ? '[x]' : '[ ]'
      const statusLabel = step.status === 'doing' ? '(进行中)' : step.status === 'failed' ? '(失败)' : ''
      const assignee = step.assignee ? ` @${step.assignee}` : ''

      const newLine = `- ${checked} <!-- step:${step.id} --> ${step.title}${statusLabel}${assignee}`

      if (existingLine !== newLine) {
        updated = true
      }
      newTodoLines.push(newLine)
    }

    // 添加没有对应step的自由待办行
    for (const line of existingTodoLines) {
      if (!line.match(STEP_ANCHOR_REGEX) && line.trim().startsWith('- [')) {
        newTodoLines.push(line)
      }
    }

    // 如果后面还有内容，保留一个空行分隔
    if (todoEndIndex < lines.length && newTodoLines.length > 0 && newTodoLines[newTodoLines.length - 1].trim() !== '') {
      newTodoLines.push('')
    }

    // 替换待办区域
    lines.splice(todoStartIndex + 1, todoEndIndex - todoStartIndex - 1, ...newTodoLines)

    return updated
  }

  private static async syncToSteps(task: Task, lines: string[], todoStartIndex: number): Promise<boolean> {
    if (todoStartIndex === -1) return false

    let updated = false
    const steps = task.frontMatter.steps || []
    const stepMap = new Map(steps.map((s: any) => [s.id, s]))

    // 遍历待办行
    for (let i = todoStartIndex + 1; i < lines.length; i++) {
      const line = lines[i].trim()
      if (line.startsWith('## ')) break
      if (!line.startsWith('- [')) continue

      const match = line.match(STEP_ANCHOR_REGEX)
      if (!match) continue

      const stepId = match[1]
      const step = stepMap.get(stepId)
      if (!step) continue

      const isChecked = line.startsWith('- [x]')
      if (isChecked && step.status !== 'done') {
        step.status = 'done'
        step.completed_at = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
        updated = true
      } else if (!isChecked && step.status === 'done') {
        step.status = 'pending'
        step.completed_at = null
        updated = true
      }
    }

    if (updated) {
      task.frontMatter.steps = steps
    }

    return updated
  }

  private static async generateGlobalTodo(tasks: any[]): Promise<void> {
    const rootDir = resolveWorkspaceRoot()
    const tasksDir = path.join(rootDir, 'tasks')
    // 确保tasks目录存在
    await fs.mkdir(tasksDir, { recursive: true })
    const globalTodoPath = path.join(tasksDir, 'TODO.md')
    const now = new Date().toISOString()

    let content = `# 全局待办汇总\n\n生成时间: ${now}\n\n`

    for (const taskMeta of tasks) {
      try {
        const taskPath = path.join(rootDir, 'tasks', 'active', `${taskMeta.task_id}.md`)
        const taskContent = await fs.readFile(taskPath, 'utf-8')
        const task = Task.parse(taskContent)
        const steps = task.frontMatter.steps || []
        const pendingSteps = steps.filter((s: any) => s.status !== 'done')

        if (pendingSteps.length === 0) continue

        content += `## ${task.frontMatter.title} (${task.frontMatter.task_id.slice(0, 8)})\n`
        for (const step of pendingSteps) {
          const assignee = step.assignee ? ` @${step.assignee}` : ''
          content += `- [ ] ${step.title}${assignee}\n`
        }
        content += '\n'
      } catch (e) {
        console.error(`生成任务 ${taskMeta.task_id} 待办失败:`, e)
      }
    }

    const tempPath = `${globalTodoPath}.tmp.${Date.now()}`
    await fs.writeFile(tempPath, content, 'utf-8')
    await fs.rename(tempPath, globalTodoPath)
  }
}
