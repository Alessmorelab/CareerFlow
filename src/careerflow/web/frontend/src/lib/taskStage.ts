import { reasonLabel } from '@/lib/reasons'
import type { TaskStage, WorkbenchTask } from '@/types/careerflow'

export const TASK_STAGE_ORDER: TaskStage[] = [
  'preflight',
  'collecting',
  'scoring',
  'greeting',
  'delivering',
  'monitoring',
]

export const TASK_STAGE_LABELS: Record<TaskStage, string> = {
  preflight: '环境预检',
  collecting: '岗位采集',
  scoring: 'AI 评分',
  greeting: '生成招呼语',
  delivering: '投递发送',
  monitoring: '回复监测',
  idle: '空闲',
}

export const SESSION_PHASE_LABELS: Record<string, string> = {
  collecting: '采集中',
  waiting_round: '轮间休息',
  waiting_quota: '等待每日额度',
  waiting_risk: '风控冷却',
  waiting_retry: '等待技术恢复',
  waiting_user: '等待人工处理',
  finished: '会话已结束',
}

const VALID_STAGES = new Set<TaskStage>([
  'preflight',
  'collecting',
  'scoring',
  'greeting',
  'delivering',
  'monitoring',
  'idle',
])

export function resolveTaskStage(task: WorkbenchTask | null | undefined): TaskStage {
  if (!task) return 'idle'
  if (task.stage && VALID_STAGES.has(task.stage)) {
    return task.stage
  }
  if (task.status === 'completed' || task.status === 'stopped' || task.status === 'failed') {
    return 'idle'
  }
  switch (task.mode) {
    case 'collect':
      return task.progress?.outcome === 'scoring' ? 'scoring' : 'collecting'
    case 'score':
    case 'rescore':
      return 'scoring'
    case 'greet':
      return 'greeting'
    case 'deliver':
      return 'delivering'
    case 'monitor':
      return 'monitoring'
    case 'full':
      return 'collecting'
    default:
      return 'idle'
  }
}

export function getTaskStageLabel(stage: TaskStage | string | undefined): string {
  if (!stage) return TASK_STAGE_LABELS.idle
  return TASK_STAGE_LABELS[stage as TaskStage] ?? stage
}

export function getStructuredTaskProgress(task: WorkbenchTask | null | undefined): {
  stage: TaskStage
  stageLabel: string
  current: number
  total: number
  percent: number | null
  label: string
} {
  const stage = resolveTaskStage(task)
  const stageLabel = getTaskStageLabel(stage)
  if (!task) {
    return { stage: 'idle', stageLabel: '空闲', current: 0, total: 0, percent: null, label: '当前无运行中任务' }
  }

  const progress = task.progress
  const current = typeof progress?.current === 'number' && Number.isFinite(progress.current)
    ? Math.max(0, progress.current)
    : 0
  const total = typeof progress?.total === 'number' && Number.isFinite(progress.total)
    ? Math.max(0, progress.total)
    : 0
  const percent = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : null

  if (progress?.label && progress.label.trim()) {
    return { stage, stageLabel, current, total, percent, label: progress.label.trim() }
  }

  if (progress?.session) {
    const phase = SESSION_PHASE_LABELS[progress.session.phase] || progress.session.phase
    const label = `第 ${progress.session.round} 轮 · ${phase}${progress.session.reason_code ? ` · ${reasonLabel(progress.session.reason_code)}` : ''}`
    return { stage, stageLabel, current, total, percent, label }
  }

  if (task.status === 'running') {
    const label = total > 0 ? `${stageLabel}中 (${current}/${total})` : `${stageLabel}进行中`
    return { stage, stageLabel, current, total, percent, label }
  }
  if (task.status === 'stopping') {
    return { stage, stageLabel, current, total, percent, label: `${task.label}正在停止` }
  }
  if (task.status === 'completed') {
    return { stage, stageLabel, current, total, percent: 100, label: `${task.label}已完成` }
  }
  if (task.status === 'stopped') {
    return { stage, stageLabel, current, total, percent, label: `${task.label}已停止` }
  }
  if (task.status === 'failed') {
    return { stage, stageLabel, current, total, percent, label: `${task.label}运行失败` }
  }
  return { stage, stageLabel, current, total, percent, label: `${task.label}` }
}

export function taskStatusLabel(status: string): string {
  switch (status) {
    case 'failed':
      return '运行失败'
    case 'completed':
      return '已完成'
    case 'stopped':
      return '已停止'
    case 'stopping':
      return '停止中'
    default:
      return '运行中'
  }
}

export function taskStopReasonLabel(reason?: string | null): string {
  if (!reason) return ''
  if (reason === 'daily_limit') return '今日发送额度已用完，没投出去的岗位仍保留在工作台；明日额度恢复后再重试。'
  if (reason === 'outside_window') return '当前不在发送时间窗口内，没投出去的岗位仍保留在工作台。'
  if (reason === 'day_off') return '今天抽中了随机休息日，全天不发送，没投出去的岗位仍保留在工作台。想今天继续发送，请把“随机休息概率”改为 0。'
  if (reason === 'stopped') return '任务已按要求停止，尚未处理的岗位仍保留在队列中。'
  if (reason === 'login_required') return '招聘平台没有登录，没投出去的岗位仍保留在工作台。请在 CareerFlow 专用的 Chrome 窗口里登录后再投递。'
  return reasonLabel(reason)
}

export function taskErrorFeedback(error: string) {
  const normalized = error.toLowerCase()
  if (
    normalized.includes('api key')
    || normalized.includes('authentication')
    || normalized.includes('unauthorized')
    || normalized.includes('401')
    || normalized.includes('403')
  ) {
    return {
      title: 'AI 接口认证失败',
      detail: '请前往“系统配置 → AI 服务与模型”检查 API Key、Base URL 与模型名称，保存后点击“测试连接”。',
    }
  }
  if (
    normalized.includes('chrome')
    || normalized.includes('cdp')
    || normalized.includes('websocket')
    || normalized.includes('browser runtime')
    || normalized.includes('not connected')
  ) {
    return {
      title: 'Chrome 远程调试连接中断',
      detail: '请点“打开专用浏览器”重新连接，再点“检查运行环境”。',
    }
  }
  if (normalized.includes('zhipin') || normalized.includes('登录') || normalized.includes('login')) {
    return {
      title: '招聘平台登录状态异常',
      detail: '请在已连接的 Chrome 窗口中打开目标招聘平台并确认账号处于登录状态。',
    }
  }
  return {
    title: '任务运行失败',
    detail: '请查看原始错误并修复配置或连接问题后重试。',
  }
}
