import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  CheckCircle2,
  ChevronDown,
  Circle,
  Loader2,
  Radio,
  RefreshCw,
  Terminal,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TaskScoringProgress } from '@/components/dashboard/ScoringProgress'
import { apiClient } from '@/lib/apiClient'
import { PLATFORM_LABELS } from '@/lib/platforms'
import { greetPauseReasonLabel } from '@/lib/greetTask'
import {
  TASK_STAGE_LABELS,
  TASK_STAGE_ORDER,
  getStructuredTaskProgress,
  taskErrorFeedback,
  taskStatusLabel,
  taskStopReasonLabel,
} from '@/lib/taskStage'
import { useAppStore, toast } from '@/store/useAppStore'
import type { StreamConnectionMode } from '@/hooks/useWorkbenchStream'
import type { CollectionProgress, TaskLogEntry, WorkbenchTask } from '@/types/careerflow'

const TASK_METRIC_ITEMS = [
  { key: 'collect_seen', label: '本轮扫描' },
  { key: 'collect_new', label: '本轮新增' },
  { key: 'collect_duplicate', label: '重复岗位' },
  { key: 'collect_filtered', label: '过滤' },
  { key: 'collect_parse_failed', label: '解析失败' },
  { key: 'collect_save_failed', label: '保存失败' },
  { key: 'ai_completed', label: 'AI 已完成' },
  { key: 'ai_total', label: 'AI 总数' },
  { key: 'ai_passed', label: 'AI 通过' },
  { key: 'ai_filtered', label: 'AI 过滤' },
  { key: 'ai_failed', label: 'AI 失败' },
  { key: 'send_success', label: '发送成功' },
  { key: 'send_deferred', label: '待下次发送' },
  { key: 'send_remaining_quota', label: '今日剩余额度' },
  { key: 'greet_generated', label: '新生成' },
  { key: 'greet_preserved', label: '保留现有' },
  { key: 'greet_failed', label: '生成失败' },
  { key: 'greet_paused', label: '提前暂停' },
]

interface TaskPipelineCardProps {
  activeTask: WorkbenchTask | null
  visibleTask: WorkbenchTask | null
  connectionMode: StreamConnectionMode
  liveLogs: TaskLogEntry[]
  onClearLogs: () => void
  onStopTask: (task: WorkbenchTask) => void
}

export function TaskPipelineCard({
  activeTask,
  visibleTask,
  connectionMode,
  liveLogs,
  onClearLogs,
  onStopTask,
}: TaskPipelineCardProps) {
  const navigate = useNavigate()
  const logDrawerOpen = useAppStore(state => state.logDrawerOpen)
  const toggleLogDrawer = useAppStore(state => state.toggleLogDrawer)

  const structured = useMemo(() => getStructuredTaskProgress(visibleTask), [visibleTask])
  const mergedLogs = useMemo(() => {
    const taskLogs = (visibleTask?.logs || []).map(line => ({ line, timestamp: '' }))
    const streamLogs = liveLogs
      .filter(entry => !visibleTask?.id || !entry.task_id || entry.task_id === visibleTask.id)
      .map(entry => ({ line: entry.line, timestamp: entry.timestamp }))
    const combined = [...taskLogs]
    const seenLines = new Set(taskLogs.map(item => item.line))
    for (const item of streamLogs) {
      if (!seenLines.has(item.line)) {
        combined.push(item)
        seenLines.add(item.line)
      }
    }
    return combined
  }, [visibleTask?.id, visibleTask?.logs, liveLogs])

  if (!visibleTask) return null

  const activeStageIndex = TASK_STAGE_ORDER.indexOf(structured.stage)
  const isRunning = visibleTask.status === 'running' || visibleTask.status === 'stopping'
  const visibleTaskError = visibleTask.error ? taskErrorFeedback(visibleTask.error) : null

  const detailMetrics = TASK_METRIC_ITEMS.filter(item => {
    const metrics = visibleTask.metrics || {}
    if (!(item.key in metrics)) return false
    if (item.key.startsWith('collect_') && visibleTask.progress?.platforms) return false
    return true
  })

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[15px] font-semibold text-foreground">{visibleTask.label}</span>
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              visibleTask.status === 'failed'
                ? 'bg-danger-soft text-danger-strong'
                : visibleTask.status === 'completed'
                  ? 'bg-success-soft text-success-strong'
                  : visibleTask.status === 'stopped'
                    ? 'bg-surface-muted text-muted'
                    : 'bg-surface-muted text-foreground'
            }`}
          >
            {taskStatusLabel(visibleTask.status)}
          </span>
          <span
            className="inline-flex items-center gap-1 text-xs text-muted"
            title={connectionMode === 'sse' ? 'SSE 实时事件流已连接' : '使用自动轮询同步状态'}
          >
            <Radio className={`h-3 w-3 ${connectionMode === 'sse' ? 'text-success' : 'text-muted'}`} />
            {connectionMode === 'sse' ? '实时流' : connectionMode === 'connecting' ? '连接中' : '轮询同步'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={logDrawerOpen}
            onClick={toggleLogDrawer}
          >
            <Terminal className="mr-1.5 h-3.5 w-3.5" />
            {logDrawerOpen ? '收起实时日志' : `查看实时日志 (${mergedLogs.length})`}
          </Button>
          {activeTask && (
            <Button
              size="sm"
              variant="secondary"
              disabled={activeTask.status !== 'running'}
              onClick={() => onStopTask(activeTask)}
            >
              {activeTask.status === 'stopping' ? '正在停止…' : '停止任务'}
            </Button>
          )}
        </div>
      </div>

      {/* Structured 6-stage pipeline */}
      <div
        className={`mt-3 rounded-2xl border bg-card p-5 shadow-card ${
          visibleTask.status === 'failed' ? 'border-danger-border' : 'border-card-border'
        }`}
      >
        <ol className="grid grid-cols-3 gap-x-2 gap-y-3 sm:grid-cols-6" aria-label="任务执行阶段">
          {TASK_STAGE_ORDER.map((stage, idx) => {
            const isCurrent = isRunning && structured.stage === stage
            const isDone =
              visibleTask.status === 'completed' ||
              (activeStageIndex > idx && isRunning)
            return (
              <li
                key={stage}
                aria-current={isCurrent ? 'step' : undefined}
                className={`flex items-center gap-1.5 border-t-[3px] pt-2.5 text-[13px] ${
                  isCurrent
                    ? 'border-primary font-medium text-foreground'
                    : isDone
                      ? 'border-primary/50 text-foreground'
                      : 'border-card-border text-muted'
                }`}
              >
                {isCurrent ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                ) : isDone ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                ) : (
                  <Circle className="h-3 w-3 shrink-0 opacity-50" />
                )}
                <span className="truncate">{TASK_STAGE_LABELS[stage]}</span>
              </li>
            )
          })}
        </ol>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <div className="min-w-0 flex-1 text-foreground">
            <span className="mr-2 font-semibold text-foreground">
              {structured.stageLabel}
            </span>
            {structured.label !== structured.stageLabel && <span>{structured.label}</span>}
          </div>
          {structured.total > 0 && (
            <span className="shrink-0 text-xs font-semibold tabular-nums text-muted">
              {structured.current} / {structured.total}
              {structured.percent !== null ? ` (${structured.percent}%)` : ''}
            </span>
          )}
        </div>

        {(structured.percent !== null || isRunning) && (
          <div
            role="progressbar"
            aria-label="当前阶段进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={structured.percent ?? undefined}
            className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-surface-muted"
          >
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                visibleTask.status === 'failed' ? 'bg-danger' : 'bg-primary'
              } ${structured.percent === null && isRunning ? 'animate-pulse' : ''}`}
              style={{ width: `${structured.percent ?? (isRunning ? 20 : 100)}%` }}
            />
          </div>
        )}

        {detailMetrics.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 border-t border-card-border pt-3.5 text-[13px]" aria-label="任务统计指标">
            {detailMetrics.map(item => (
              <span key={item.key} className="text-muted">
                {item.label}{' '}
                <strong
                  className={`font-semibold tabular-nums ${
                    item.key.endsWith('_failed') && Number(visibleTask.metrics?.[item.key]) > 0
                      ? 'text-danger'
                      : 'text-foreground'
                  }`}
                >
                  {visibleTask.metrics?.[item.key]}
                </strong>
              </span>
            ))}
          </div>
        )}

        <TaskScoringProgress task={visibleTask} />

        {Boolean(visibleTask.metrics?.greet_paused) && (
          <div className="mt-3 rounded-xl bg-warning-soft px-4 py-3 text-[13px] leading-5 text-warning-strong">
            提前暂停原因：{greetPauseReasonLabel(visibleTask.metrics?.greet_pause_reason) || 'AI 服务异常'}
            。已生成内容已保存，剩余岗位下次运行会继续处理。
          </div>
        )}
      </div>

      {/* Session continue bar */}
      {visibleTask.progress?.session && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl border border-card-border bg-card px-5 py-3 text-[13px] text-muted shadow-card">
          <span>会话截止 {new Date(visibleTask.progress.session.deadline_at).toLocaleString()}</span>
          {visibleTask.progress.session.manual_pending_reason && (
            <span className="font-medium text-warning">
              待处理：{visibleTask.progress.session.manual_pending_reason}
            </span>
          )}
          {activeTask && visibleTask.progress.session.phase === 'waiting_user' && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void apiClient
                  .post(
                    `/api/collection/sessions/${visibleTask.progress?.session_id}/continue`,
                    undefined,
                    { silent: true, errorMessage: '继续采集失败' },
                  )
                  .then(() => toast.success('已请求继续采集', '将重新检查登录态、风控与额度。'))
                  .catch(err => toast.error(err instanceof Error ? err.message : '继续失败'))
              }}
            >
              <RefreshCw className="mr-1 h-3.5 w-3.5" />
              处理后继续
            </Button>
          )}
        </div>
      )}

      {/* 采集结束后说清结果，特别是一个都没采到的时候 */}
      {!isRunning && visibleTask.progress?.summary && (
        <p role="status" className="mt-3 whitespace-pre-line rounded-2xl bg-foreground/[0.05] px-5 py-4 text-sm leading-6 text-foreground">
          {visibleTask.progress.summary}
        </p>
      )}

      {/* Platform collection progress */}
      {visibleTask.progress?.platforms && (
        <CollectionProgressPanel progress={visibleTask.progress} />
      )}

      {/* Error Box */}
      {visibleTask.error && visibleTaskError && (
        <div className="mt-3 rounded-2xl bg-danger-soft px-5 py-4 text-sm text-danger-strong">
          <div className="font-semibold">{visibleTaskError.title}</div>
          <p className="mt-1 text-xs leading-5">{visibleTaskError.detail}</p>
          <details className="mt-2 text-xs text-muted">
            <summary className="cursor-pointer font-semibold">查看原始错误</summary>
            <pre className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-card p-2 text-foreground">
              {visibleTask.error}
            </pre>
          </details>
        </div>
      )}

      {/* Stop Reason Box */}
      {visibleTask.stop_reason && (
        <div
          className={`mt-3 rounded-2xl px-5 py-4 text-sm ${
            visibleTask.stop_reason === 'daily_limit'
              ? 'bg-warning-soft text-warning-strong'
              : 'bg-foreground/[0.05] text-foreground'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-semibold">
                {visibleTask.stop_reason === 'daily_limit' ? '今日发送额度已达上限' : '任务结束说明'}
              </div>
              <div className="mt-0.5 text-xs">{taskStopReasonLabel(visibleTask.stop_reason)}</div>
            </div>
            {visibleTask.stop_reason === 'daily_limit' && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => navigate('/settings?tab=scoring_risk')}
              >
                去调整发送额度
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Collapsible Live Log Panel */}
      {logDrawerOpen && (
        <div
          role="region"
          aria-label="实时运行日志"
          className="mt-3 overflow-hidden rounded-2xl border border-card-border bg-card shadow-card"
        >
          <div className="flex items-center justify-between border-b border-card-border px-4 py-2.5 text-[13px]">
            <span className="font-semibold text-foreground">日志</span>
            <div className="flex items-center gap-2">
              {liveLogs.length > 0 && (
                <button
                  type="button"
                  onClick={onClearLogs}
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-muted transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                >
                  <Trash2 className="h-3 w-3" />
                  清空流缓存
                </button>
              )}
              <button
                type="button"
                onClick={toggleLogDrawer}
                className="rounded-full px-2.5 py-0.5 text-muted transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
              >
                收起
              </button>
            </div>
          </div>
          <div className="max-h-60 overflow-y-auto bg-surface p-4 font-mono text-xs leading-5 text-muted">
            {mergedLogs.length ? (
              mergedLogs.map((entry, idx) => (
                <div key={`${idx}-${entry.line.slice(0, 24)}`} className="break-words py-0.5">
                  {entry.timestamp && (
                    <span className="mr-2 text-[11px] opacity-60">
                      {new Date(entry.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}
                    </span>
                  )}
                  <span className="text-foreground">{entry.line}</span>
                </div>
              ))
            ) : (
              <div className="py-4 text-center text-muted">暂无日志输出</div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function collectionReasonLabel(reason = '') {
  if (reason.includes('daily_detail_page_limit')) return '今日详情页次数已用完'
  if (reason.includes('daily_platform_page_limit')) return '今日页面访问次数已用完'
  if (reason.includes('daily_search_page_limit')) return '今日搜索页次数已用完'
  return ''
}

function CollectionProgressPanel({ progress }: { progress: CollectionProgress }) {
  const outcome =
    (
      {
        running: '采集中',
        scoring: '正在评分',
        completed: '已完成',
        completed_with_shortage: '采集已结束，数量不足',
        completed_with_errors: '采集结束，有异常',
        failed: '采集失败',
        stopped: '已停止',
        cancelled: '已取消',
      } as Record<string, string>
    )[progress.outcome || ''] || '状态同步中'
  const platforms = Object.entries(progress.platforms || {})

  return (
    <details className="group mt-3 rounded-2xl border border-card-border bg-card shadow-card px-5 py-3.5 text-[13px]">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1.5 font-semibold text-foreground">
          <ChevronDown className="h-3.5 w-3.5 text-muted transition-transform group-open:rotate-180" />
          平台采集明细
        </span>
        <span className="text-muted">{outcome}</span>
        {platforms.map(([platform, state]) => (
          <span key={platform} className="text-muted">
            {PLATFORM_LABELS[platform] || platform} · 新增 {state.new || 0} 条
            {collectionReasonLabel(`${state.reason_code || ''} ${state.message || ''}`) && (
              <span className="ml-2 text-warning">
                {collectionReasonLabel(`${state.reason_code || ''} ${state.message || ''}`)}
              </span>
            )}
          </span>
        ))}
      </summary>
      <div className="mt-3 divide-y divide-card-border border-t border-card-border">
        {platforms.map(([platform, state]) => (
          <div key={platform} className="py-3 leading-5">
            <div className="flex flex-wrap justify-between gap-x-3">
              <span className="font-semibold text-foreground">{PLATFORM_LABELS[platform] || platform}</span>
              <span className="text-muted">
                {state.status === 'queued'
                  ? '等待前序平台完成'
                  : `${state.city || '城市未开始'} · ${state.keyword || '关键词未开始'} · 第 ${state.page || 0}/${state.max_pages || 0} 页`}
              </span>
            </div>
            <p className="text-muted">
              扫描 {state.seen || 0} · 新增 {state.new} · 重复 {state.duplicate || 0} · 过滤 {state.filtered || 0} · 解析失败 {state.parse_failed || 0} · 保存失败 {state.save_failed || 0}
            </p>
            {Number(state.filtered) > 0 && state.filter_records?.length ? (
              <details className="mt-2 rounded-xl bg-surface p-3">
                <summary className="cursor-pointer font-medium">过滤记录 · {state.filtered} 条</summary>
                <ol className="mt-2 max-h-48 space-y-1.5 overflow-y-auto pr-1">
                  {state.filter_records.map((record, index) => (
                    <li key={`${record.source_job_id}-${index}`} className="rounded-lg bg-card p-2">
                      <p className="font-medium text-foreground">
                        {record.title || '职位名称未提供'} · {record.company || '公司名称未提供'}
                      </p>
                      <p className="text-muted">{record.reason}</p>
                    </li>
                  ))}
                </ol>
              </details>
            ) : null}
            {Number(state.parse_failed || 0) + Number(state.save_failed || 0) > 0 && state.error_records?.length ? (
              <details className="mt-2 rounded-xl bg-danger-soft p-3">
                <summary className="cursor-pointer font-medium text-danger">
                  采集异常记录 · {(state.parse_failed || 0) + (state.save_failed || 0)} 次
                </summary>
                <ol className="mt-2 max-h-48 space-y-1.5 overflow-y-auto pr-1">
                  {state.error_records.map((record, index) => (
                    <li key={index} className="rounded-lg bg-card p-2">
                      <p className="font-medium text-danger">{record.kind === 'save' ? '保存失败' : '解析失败'}</p>
                      {record.title && (
                        <p className="text-foreground">
                          {record.title}
                          {record.company ? ` · ${record.company}` : ''}
                        </p>
                      )}
                      <p className="text-muted">{record.reason}</p>
                    </li>
                  ))}
                </ol>
              </details>
            ) : null}
          </div>
        ))}
      </div>
    </details>
  )
}
