import fs from 'fs/promises'
import path from 'path'
import { Task } from '../storage/task.js'
import { resolveWorkspaceRoot } from '../config.js'

// rootDir 动态获取，避免模块加载时缓存

const AUTO_GEN_BEGIN = '<!-- AUTO-GENERATED-BY-OPENCLAW-TASK:BEGIN -->'
const AUTO_GEN_END = '<!-- AUTO-GENERATED-BY-OPENCLAW-TASK:END -->'

export class ReadmeSync {
  static async syncTaskReadme(task: Task): Promise<string> {
    const rootDir = resolveWorkspaceRoot()
    const readmePath = task.frontMatter.readme_path || path.join('task-assets', task.frontMatter.task_id, 'README.md')
    const fullReadmePath = path.join(rootDir, readmePath)
    
    // 确保目录存在
    await fs.mkdir(path.dirname(fullReadmePath), { recursive: true })
    
    // 生成自动内容
    const autoContent = this.generateAutoContent(task)
    
    let existingContent = ''
    try {
      existingContent = await fs.readFile(fullReadmePath, 'utf-8')
    } catch (e) {
      // 文件不存在，创建新的
    }
    
    let newContent: string
    if (existingContent.includes(AUTO_GEN_BEGIN) && existingContent.includes(AUTO_GEN_END)) {
      // 替换自动生成区域
      newContent = existingContent.replace(
        new RegExp(`${AUTO_GEN_BEGIN}[\\s\\S]*?${AUTO_GEN_END}`),
        `${AUTO_GEN_BEGIN}\n${autoContent}\n${AUTO_GEN_END}`
      )
    } else {
      // 添加到开头
      newContent = `${AUTO_GEN_BEGIN}\n${autoContent}\n${AUTO_GEN_END}\n\n${existingContent}`
    }
    
    // 写入文件，原子操作
    const tempPath = `${fullReadmePath}.tmp.${Date.now()}`
    await fs.writeFile(tempPath, newContent, 'utf-8')
    await fs.rename(tempPath, fullReadmePath)
    
    return readmePath
  }

  static async syncAllTasksReadme(): Promise<{ total: number; updated: number }> {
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
        await this.syncTaskReadme(task)
        updated++
      } catch (e) {
        console.error(`同步任务 ${taskMeta.task_id} README 失败:`, e)
      }
    }
    
    // 更新全局tasks/README.md
    await this.syncGlobalReadme(activeIndex.tasks || [])
    
    return { total, updated }
  }

  private static generateAutoContent(task: Task): string {
    const fm = task.frontMatter
    const progress = fm.steps?.length ? `${fm.steps.filter((s: any) => s.status === 'done').length}/${fm.steps.length}` : '0/0'
    
    return `# ${fm.title}
## 任务状态摘要（自动生成）
- 任务ID: \`${task.frontMatter.task_id}\`
- 当前状态: ${fm.status}
- 优先级: ${fm.priority || 'normal'}
- 负责人: ${fm.assignees?.length ? fm.assignees.join(', ') : '未分配'}
- 截止时间: ${fm.deadline || '无'}
- 创建时间: ${fm.created_at}
- 更新时间: ${fm.updated_at}
- 进度: ${progress} 步骤完成
- 任务文件: [active/${task.frontMatter.task_id}.md]
- 日志目录: [task-logs/${task.frontMatter.task_id}/]
`
  }

  private static async syncGlobalReadme(tasks: any[]): Promise<void> {
    const rootDir = resolveWorkspaceRoot()
    const globalReadmePath = path.join(rootDir, 'tasks', 'README.md')
    // 确保tasks目录存在
    await fs.mkdir(path.dirname(globalReadmePath), { recursive: true })
    const now = new Date().toISOString()
    
    let content = `${AUTO_GEN_BEGIN}\n# 全局任务总览\n\n生成时间: ${now}\n\n## 活跃任务列表\n\n| ID | 标题 | 状态 | 优先级 | 截止时间 | 负责人 |\n|----|------|------|--------|----------|--------|\n`
    
    for (const task of tasks) {
      const shortId = task.task_id.slice(0, 8)
      const assignees = task.assignees?.join(', ') || '未分配'
      const deadline = task.deadline || '无'
      content += `| ${shortId} | ${task.title.replace(/\|/g, '\\|')} | ${task.status} | ${task.priority || 'normal'} | ${deadline} | ${assignees} |\n`
    }
    
    content += `\n${AUTO_GEN_END}\n\n## 说明\n本文件为自动生成，仅展示活跃任务，归档任务请使用 \`/task list --archive\` 查看。`
    
    const tempPath = `${globalReadmePath}.tmp.${Date.now()}`
    await fs.writeFile(tempPath, content, 'utf-8')
    await fs.rename(tempPath, globalReadmePath)
  }
}
