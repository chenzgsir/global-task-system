import fs from 'fs/promises'
import path from 'path'
import { Task } from '../storage/task.js'
import { resolveWorkspaceRoot } from '../config.js'

const rootDir = resolveWorkspaceRoot()

const TODO_SECTION_HEADER = '## 待办事项'
const STEP_ANCHOR_REGEX = /<!--\s*step:([a-zA-Z0-9_-]+)\s*-->/

export type SyncDirection = 'from-steps' | 'to-steps'

export class TodoSync {
  static async syncTaskTodo(task: Task, direction: SyncDirection = 'from-steps', isArchived: boolean = false): Promise<{ updated: boolean }> {
    const taskPath = path.join(rootDir, 'tasks', isArchived ? 'archived' : 'active', `${task.frontMatter.task_id}.md`)
    const content = await fs.readFile(taskPath, 'utf-8')

    let lines = content.split('\n')
    const todoStartIndex = lines.findIndex(line => line.trim().startsWith(TODO_SECTION_HEADER))

    if (todoStartIndex === -1) {
      // 没有待办区域,添加一个
      lines.push('', TODO_SECTION_HEADER, '')
    }

    let updated = false

    if (direction === 'from-steps') {
      updated = await this.syncFromSteps(task, lines, todoStartIndex === -1 ? lines.length - 1 : todoStartIndex)
    } else {
      updated = await this.syncToSteps(task, lines, todoStartIndex)
    }

    if (updated) {
      // 写入文件
      const tempPath = `${taskPath}.tmp.${Date.now()}`
      await fs.writeFile(tempPath, lines.join('\n'), 'utf-8')
      await fs.rename(tempPath, taskPath)

      // 更新任务的revision
      const updatedTask = task.bumpRevision({})
    }

    return { updated }
  }

  static async syncAllTodos(): Promise<{ total: number; updated: number }> {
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
    const globalTodoPath = path.join(rootDir, 'tasks', 'TODO.md')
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
