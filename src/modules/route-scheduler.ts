import type { TaskFrontMatter, TaskStatus, RunnableStepHint } from "../types.js";
import { stepIsActive } from "./status-tracker.js";

/**
 * 任务级依赖：依赖方须为 completed 或 archived（canceled 默认不解阻，与设计一致）。
 */
export function computeDependencyBlock(
  dependencies: string[],
  statusByTaskId: Map<string, TaskStatus | undefined>
): { blocked: boolean; block_reason: string | null } {
  if (!dependencies.length) {
    return { blocked: false, block_reason: null };
  }
  for (const dep of dependencies) {
    const st = statusByTaskId.get(dep);
    if (st === undefined) {
      return {
        blocked: true,
        block_reason: `依赖任务未在索引中找到: ${dep}`,
      };
    }
    if (st !== "completed" && st !== "archived") {
      return {
        blocked: true,
        block_reason: `等待依赖 ${dep} 完成或归档（当前 ${st}）`,
      };
    }
  }
  return { blocked: false, block_reason: null };
}

function mutexDoingConflict(
  steps: TaskFrontMatter["steps"],
  candidateId: string,
  mutexGroup: string | null
): boolean {
  if (!mutexGroup) return false;
  return steps.some(
    (s) =>
      s.id !== candidateId &&
      s.mutex_group === mutexGroup &&
      stepIsActive(s.status)
  );
}

function stepDepsSatisfied(
  step: TaskFrontMatter["steps"][number],
  stepById: Map<string, TaskFrontMatter["steps"][number]>
): boolean {
  for (const depId of step.depends_on) {
    const dep = stepById.get(depId);
    if (!dep || dep.status !== "done") return false;
  }
  return true;
}

/**
 * 返回当前任务内下一步可被调度为 doing 的步骤（pending、依赖已满足、互斥组无冲突）。
 * 不修改任务；调用方负责持锁与写回。
 */
export function listRunnableSteps(fm: TaskFrontMatter): RunnableStepHint[] {
  const stepById = new Map(fm.steps.map((s) => [s.id, s]));
  const out: RunnableStepHint[] = [];
  for (const s of fm.steps) {
    if (s.status !== "pending") continue;
    if (!stepDepsSatisfied(s, stepById)) continue;
    if (mutexDoingConflict(fm.steps, s.id, s.mutex_group)) continue;
    out.push({
      step_id: s.id,
      title: s.title,
      assignee: s.assignee,
      mutex_group: s.mutex_group,
    });
  }
  return out;
}

/**
 * 若全部步骤均为 done，任务应视为 completed（由调用方 bump revision 写回）。
 */
export function allStepsDone(fm: TaskFrontMatter): boolean {
  if (fm.steps.length === 0) return false;
  return fm.steps.every((s) => s.status === "done");
}

/**
 * 是否存在任一 doing 步骤
 */
export function anyStepDoing(fm: TaskFrontMatter): boolean {
  return fm.steps.some((s) => s.status === "doing");
}
