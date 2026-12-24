import { platformUsesGreetings } from '@/lib/platforms'
import { taskErrorFeedback, taskStopReasonLabel } from '@/lib/taskStage'
import type { Job, WorkbenchTask } from '@/types/careerflow'

const DIRECT_NOTE = '会直接投出你存在实习僧上的简历（网站里选中的那份），不是定制简历。HR 查看前可以在实习僧撤回。'

/** 投递确认框的说明：两类平台投出去的东西不同，要让用户在确认前看清楚。 */
export function describeDelivery(jobs: Array<Job | undefined>, total: number): string {
  const known = jobs.filter((job): job is Job => Boolean(job))
  const direct = known.filter(job => !platformUsesGreetings(job.source_platform)).length
  const notes =
    known.length < total
      ? // 有些所选岗位不在当前页，无法按平台计数。
        ['BOSS 岗位会发送招呼语。', `实习僧岗位${DIRECT_NOTE}`]
      : [total > direct ? `${total - direct} 个岗位会发送招呼语。` : '', direct ? `${direct} 个实习僧岗位${DIRECT_NOTE}` : '']
  return [...notes, '岗位会逐个投递，受每日额度和发送时间窗口限制。'].filter(Boolean).join('\n')
}

/** 一批投递结束后告诉用户实际发出了多少；没有发出时一定要说原因。 */
export function describeDeliveryOutcome(task: WorkbenchTask): {
  kind: 'success' | 'warning' | 'error'
  title: string
  detail?: string
} {
  const metrics = task.metrics ?? {}
  const sent = Number(metrics.send_success) || 0
  const failed = Number(metrics.send_failed) || 0
  const left = failed + (Number(metrics.send_deferred) || 0)
  if (sent > 0 && !left) return { kind: 'success', title: `已投出 ${sent} 个岗位` }
  const reason =
    taskStopReasonLabel(task.stop_reason) ||
    (task.error ? taskErrorFeedback(task.error).detail : '') ||
    (failed ? '原因写在工作台的“发送失败”里。' : '没有投出的岗位仍保留在工作台。')
  return sent > 0
    ? { kind: 'warning', title: `投出 ${sent} 个，${left} 个没有投出`, detail: reason }
    : { kind: 'error', title: '这次没有投出去', detail: reason }
}
