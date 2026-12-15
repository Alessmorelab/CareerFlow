import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Ban,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { OutsourcingBadge } from '@/components/jobs/OutsourcingBadge'
import { InterviewPreparation } from '@/components/jobs/InterviewPreparation'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { PLATFORM_LABELS } from '@/lib/platforms'
import { getStatusLabel } from '@/lib/status'
import { confirmAction, toast } from '@/store/useAppStore'
import type {
  Job,
  JobOutreachResumeResponse,
  JobScoreTraceResponse,
  WorkbenchData,
  WorkbenchTask,
} from '@/types/careerflow'

interface JobDetailDrawerProps {
  job: Job | null
  onClose: () => void
  onChanged?: () => void
  onMarkManuallySent?: (job: Job) => Promise<void> | void
  onBlockCompany?: (job: Job) => Promise<void> | void
  isCompanyBlocked?: boolean
}

const TERMINAL_TASK_STATUSES = new Set(['completed', 'failed', 'stopped'])

async function waitForGreetTask(taskId: string, timeoutMs = 120000): Promise<WorkbenchTask | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const data = await apiClient.get<WorkbenchData>('/api/workbench', { silent: true })
      const active = data.active_task ?? data.task
      const task = active?.id === taskId ? active : data.last_task?.id === taskId ? data.last_task : null
      if (task && TERMINAL_TASK_STATUSES.has(task.status)) return task
    } catch {
      // Keep polling briefly on transient failure.
    }
    await new Promise(resolve => setTimeout(resolve, 2000))
  }
  return null
}

function safePlatformUrl(job: Job): string | null {
  const platform = job.source_platform || 'boss'
  if (platform !== 'boss' && platform !== 'zhilian' && platform !== '51job' && platform !== 'liepin') {
    return null
  }
  try {
    const parsed =
      platform === 'boss' ? new URL(job.url || '', 'https://www.zhipin.com') : new URL(job.url || '')
    if (parsed.protocol !== 'https:') return null
    const rootDomain =
      platform === 'boss'
        ? 'zhipin.com'
        : platform === 'zhilian'
          ? 'zhaopin.com'
          : platform === '51job'
            ? '51job.com'
            : 'liepin.com'
    if (parsed.hostname !== rootDomain && !parsed.hostname.endsWith(`.${rootDomain}`)) return null
    return parsed.toString()
  } catch {
    return null
  }
}

export function JobDetailDrawer({
  job,
  onClose,
  onChanged,
  onMarkManuallySent,
  onBlockCompany,
  isCompanyBlocked = false,
}: JobDetailDrawerProps) {
  const queryClient = useQueryClient()
  const jobId = job?.id || ''

  const detailQuery = useQuery<Job>({
    queryKey: queryKeys.jobDetail(jobId),
    enabled: Boolean(jobId),
    initialData: job ?? undefined,
    queryFn: () => apiClient.get<Job>(`/api/jobs/${jobId}`, { silent: true }),
    staleTime: 5000,
  })

  const traceQuery = useQuery<JobScoreTraceResponse>({
    queryKey: queryKeys.jobScoreTrace(jobId),
    enabled: Boolean(jobId),
    queryFn: () => apiClient.get<JobScoreTraceResponse>(`/api/jobs/${jobId}/score-trace`, { silent: true }),
    retry: false,
    staleTime: 30000,
  })

  const resumeQuery = useQuery<JobOutreachResumeResponse>({
    queryKey: queryKeys.jobOutreachResume(jobId),
    enabled: Boolean(jobId),
    queryFn: () =>
      apiClient.get<JobOutreachResumeResponse>(`/api/jobs/${jobId}/outreach-resume`, { silent: true }),
    retry: false,
    staleTime: 30000,
  })

  const currentJob = detailQuery.data ?? job

  const [greeting, setGreeting] = useState(currentJob?.greeting || '')
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const [markingResume, setMarkingResume] = useState(false)

  useEffect(() => {
    setGreeting(currentJob?.greeting || '')
    setEditing(false)
  }, [currentJob?.id, currentJob?.greeting])

  useEffect(() => {
    if (!job) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [job, onClose])

  if (!currentJob) return null

  const platform = currentJob.source_platform || 'boss'
  const isExternalPlatform = platform === 'zhilian' || platform === '51job' || platform === 'liepin'
  const alreadySent = ['sent', 'replied', 'resume_sent', 'needs_resume', 'follow_up_sent'].includes(
    currentJob.status,
  )
  const jobUrl = safePlatformUrl(currentJob)
  const reviewed = Boolean(currentJob.greeting_reviewed_at)
  const selectionPending = currentJob.greeting_selection === 'pending'

  const saveGreeting = async () => {
    const text = greeting.trim()
    if (!text) {
      toast.warning('招呼语不能为空')
      return
    }
    setSaving(true)
    try {
      await apiClient.post(
        `/api/jobs/${currentJob.id}/greeting`,
        { greeting: text, confirmed: true },
        { silent: true, errorMessage: '保存招呼语失败' },
      )
      setEditing(false)
      toast.success('招呼语已保存', '最终发送版本已确认，后台生成不会覆盖。')
      await queryClient.invalidateQueries({ queryKey: queryKeys.jobDetail(currentJob.id) })
      onChanged?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const regenerateGreeting = async () => {
    setRegenerating(true)
    try {
      const data = await apiClient.post<{ task?: WorkbenchTask }>(
        '/api/workbench/greetings',
        { job_ids: [currentJob.id], regenerate: true },
        { silent: true, errorMessage: '重新生成招呼语失败' },
      )
      const taskId = data?.task?.id
      const finished = taskId ? await waitForGreetTask(taskId) : null
      await queryClient.invalidateQueries({ queryKey: queryKeys.jobDetail(currentJob.id) })
      onChanged?.()
      if (!finished) {
        toast.info('后台生成中', '生成时间较长，任务仍在后台运行，稍后刷新查看。')
        return
      }
      if (finished.status === 'stopped') {
        toast.warning('已停止重新生成，保留原有招呼语')
        return
      }
      if (finished.status === 'failed') {
        toast.error(finished.error ? `重新生成失败：${finished.error}` : '重新生成失败')
        return
      }
      toast.success('已重新生成招呼语')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重新生成失败')
    } finally {
      setRegenerating(false)
    }
  }

  const handleMarkResumeSent = async () => {
    const confirmed = await confirmAction({
      title: '确认标记定制简历已发送',
      description: `确认已将 ${currentJob.company}｜${currentJob.title} 的定制简历发送给 HR？`,
      confirmText: '确认标记',
    })
    if (!confirmed) return
    setMarkingResume(true)
    try {
      await apiClient.post(`/api/jobs/${currentJob.id}/mark-resume-sent`, undefined, {
        silent: true,
        errorMessage: '标记简历已发送失败',
      })
      toast.success('已标记定制简历已发送')
      await queryClient.invalidateQueries({ queryKey: queryKeys.jobDetail(currentJob.id) })
      await queryClient.invalidateQueries({ queryKey: queryKeys.workbench })
      onChanged?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '标记失败')
    } finally {
      setMarkingResume(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/35"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`岗位详情：${currentJob.company} ${currentJob.title}`}
        className="flex h-full w-full max-w-2xl flex-col border-l border-card-border bg-card text-foreground shadow-xl"
      >
        {/* Sticky Drawer Header */}
        <div className="flex items-start justify-between gap-4 border-b border-card-border px-6 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-[3px] bg-surface-muted px-2 py-0.5 text-[11px] font-semibold text-foreground">
                {PLATFORM_LABELS[platform] || 'BOSS 直聘'}
                {isExternalPlatform ? ' · 只读采集' : ''}
              </span>
              <Badge variant={currentJob.status as any}>{getStatusLabel(currentJob.status)}</Badge>
              <OutsourcingBadge job={currentJob} />
            </div>
            <h2 className="mt-2 truncate text-xl font-semibold text-foreground">
              {currentJob.company} · {currentJob.title}
            </h2>
            <p className="mt-1 text-xs text-muted">
              {currentJob.salary || '薪资未填'} · {currentJob.city || '城市未填'} ·{' '}
              {currentJob.education || '学历不限'}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭详情抽屉">
            <X className="h-5 w-5" />
          </Button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Quick Action Strip */}
          <div className="flex flex-wrap items-center gap-2">
            {jobUrl && (
              <a
                href={jobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-surface-muted"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {isExternalPlatform ? '前往原平台投递' : '查看原岗位页'}
              </a>
            )}
            {isExternalPlatform && onMarkManuallySent && (
              <Button
                type="button"
                size="sm"
                disabled={alreadySent}
                onClick={() => void onMarkManuallySent(currentJob)}
              >
                <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                {alreadySent ? '已标记已投递' : '人工标记已投'}
              </Button>
            )}
            {onBlockCompany && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={!currentJob.company?.trim() || isCompanyBlocked}
                onClick={() => void onBlockCompany(currentJob)}
              >
                <Ban className="mr-1.5 h-3.5 w-3.5" />
                {isCompanyBlocked ? '公司已屏蔽' : '屏蔽该公司'}
              </Button>
            )}
          </div>

          {/* Core Metadata Grid */}
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
            <InfoTile label="AI 匹配分" value={currentJob.score ? `${currentJob.score} 分` : '-'} highlight />
            <InfoTile
              label="招聘者"
              value={[currentJob.hr_name, currentJob.hr_title].filter(Boolean).join(' · ') || '-'}
            />
            <InfoTile label="HR 活跃度" value={currentJob.hr_active || '未知'} />
            <InfoTile
              label="公司规模与行业"
              value={[currentJob.company_size, currentJob.company_industry].filter(Boolean).join(' · ') || '-'}
            />
            <InfoTile label="经验要求" value={currentJob.experience || '-'} />
            <InfoTile
              label="招聘类型"
              value={
                currentJob.recruitment_type === 'campus'
                  ? '校招'
                  : currentJob.recruitment_type === 'experienced'
                    ? '社招'
                    : '未识别'
              }
            />
          </div>

          {/* AI Score Trace */}
          <section className="border-t border-card-border pt-5" aria-label="AI 评分溯源">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">为什么是这个分数</h3>
              {traceQuery.isLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted" />}
            </div>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-foreground">
              {currentJob.score_reason || '暂无评分摘要。'}
            </p>
            {traceQuery.data?.state === 'available' && traceQuery.data.trace && (
              <ScoreTraceDetails trace={traceQuery.data.trace} />
            )}
            {traceQuery.data && traceQuery.data.state !== 'available' && (
              <p className="mt-2 text-xs text-muted">
                当前岗位暂无结构化评分溯源明细（状态：{traceQuery.data.state}）。
              </p>
            )}
          </section>

          {/* Greeting Review & Edit */}
          <section className="border-t border-card-border pt-5" aria-label="招呼语">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">招呼语</h3>
              <div className="flex items-center gap-2">
                {editing ? (
                  <>
                    <Button size="sm" disabled={saving} onClick={() => void saveGreeting()}>
                      {saving ? '保存中…' : '保存'}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={saving}
                      onClick={() => {
                        setEditing(false)
                        setGreeting(currentJob.greeting || '')
                      }}
                    >
                      取消
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={regenerating}
                      onClick={() => setEditing(true)}
                    >
                      编辑
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={regenerating || reviewed}
                      onClick={() => void regenerateGreeting()}
                    >
                      {regenerating ? '生成中…' : 'AI 重新生成'}
                    </Button>
                  </>
                )}
              </div>
            </div>
            {reviewed && (
              <p className="mt-2 text-xs text-muted">最终发送版本已人工确认；如需调整，请手动编辑。</p>
            )}
            {selectionPending && (
              <p className="mt-2 text-xs text-warning">
                已有优化预览，可在工作台“待发送招呼语”中选择版本或在此手动编辑。
              </p>
            )}
            {editing ? (
              <textarea
                aria-label="编辑招呼语"
                className="mt-2 w-full rounded-md border border-input bg-card p-3 text-sm leading-6 text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                rows={4}
                maxLength={300}
                value={greeting}
                onChange={e => setGreeting(e.target.value)}
              />
            ) : (
              <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-muted">
                {greeting || '尚未生成招呼语'}
              </p>
            )}
          </section>

          {/* Tailored Resume Preview & Download */}
          <section className="border-t border-card-border pt-5" aria-label="定制简历">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">定制简历</h3>
              <div className="flex flex-wrap items-center gap-2">
                {currentJob.resume_path && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => window.open(`/api/jobs/${currentJob.id}/resume/download`, '_blank')}
                  >
                    <Download className="mr-1.5 h-3.5 w-3.5" />
                    下载简历
                  </Button>
                )}
                {!isExternalPlatform && currentJob.status === 'needs_resume' && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={markingResume}
                    onClick={() => void handleMarkResumeSent()}
                  >
                    {markingResume ? '提交中…' : '标记已发送'}
                  </Button>
                )}
              </div>
            </div>
            {resumeQuery.isLoading ? (
              <p className="mt-2 text-xs text-muted">正在读取定制简历状态…</p>
            ) : resumeQuery.data?.markdown ? (
              <details className="mt-3 rounded-lg border border-card-border bg-card p-3">
                <summary className="cursor-pointer text-xs font-semibold text-foreground">
                  展开定制简历 Markdown 预览（状态：{resumeQuery.data.status}）
                </summary>
                <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-5 text-muted">
                  {resumeQuery.data.markdown}
                </pre>
              </details>
            ) : resumeQuery.data?.image_url ? (
              <div className="mt-3 overflow-hidden rounded-lg border border-card-border bg-card p-2">
                <img
                  src={resumeQuery.data.image_url}
                  alt="定制简历预览"
                  className="max-h-72 w-full object-contain"
                />
              </div>
            ) : (
              <p className="mt-2 text-xs text-muted">
                {currentJob.resume_path
                  ? '已生成定制简历，可点击上方按钮下载。'
                  : resumeQuery.data?.failure_reason
                    ? `生成失败：${resumeQuery.data.failure_reason}`
                    : '尚未为该岗位生成定制简历。'}
              </p>
            )}
          </section>

          {/* Local Interview Prep (Markdown Copy / Download only) */}
          <InterviewPreparation key={currentJob.id} job={currentJob} />

          {/* Full JD */}
          <section className="border-t border-card-border pt-5" aria-label="完整 JD">
            <h3 className="text-sm font-semibold text-foreground">完整 JD</h3>
            <p className="mt-2 max-w-[70ch] whitespace-pre-wrap break-words text-sm leading-7 text-foreground/85">
              {currentJob.jd || '暂无 JD 内容'}
            </p>
          </section>
        </div>
      </div>
    </div>
  )
}

function InfoTile({
  label,
  value,
  highlight = false,
}: {
  label: string
  value: string
  highlight?: boolean
}) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className={`mt-0.5 truncate text-sm ${highlight ? 'font-semibold tabular-nums text-primary' : 'text-foreground'}`}>
        {value}
      </div>
    </div>
  )
}

const TRACE_COMPONENT_LABELS: Record<string, string> = {
  core_duties: '核心职责',
  transferable_evidence: '可迁移经验',
  hard_requirements: '硬性要求',
  tools_industry: '工具与行业',
  practical_fit: '城市、薪资等实际条件',
}

const TRACE_CAP_LABELS: Record<string, string> = {
  technical_required: '有硬技术缺口，分数封顶',
  sales_acquisition_core: '核心是销售获客，分数封顶',
  weak_core_transfer: '核心经验迁移弱，分数封顶',
}

type TraceComponent = { score?: unknown; max_score?: unknown; evidence?: unknown }

function ScoreTraceDetails({ trace }: { trace: Record<string, unknown> }) {
  const components =
    trace.components && typeof trace.components === 'object' && !Array.isArray(trace.components)
      ? (Object.entries(trace.components as Record<string, TraceComponent>).filter(
          ([, item]) => item && typeof item === 'object',
        ) as [string, TraceComponent][])
      : []
  const caps = Array.isArray(trace.caps) ? trace.caps.map(String) : []
  const gaps = Array.isArray(trace.hard_gaps) ? trace.hard_gaps.map(String).filter(Boolean) : []
  const missing = typeof trace.missing === 'string' ? trace.missing.trim() : ''
  const rawScore = typeof trace.raw_score === 'number' ? trace.raw_score : null
  const finalScore = typeof trace.final_score === 'number' ? trace.final_score : null

  // Unknown trace shapes (older or newer schema) fall back to a plain key/value listing.
  if (!components.length) {
    const entries = Object.entries(trace).filter(([, val]) => val !== null && val !== undefined && val !== '')
    if (!entries.length) return null
    return (
      <dl className="mt-3 space-y-1.5 border-t border-card-border pt-3 text-xs">
        {entries.map(([key, value]) => (
          <div key={key} className="flex flex-wrap gap-2">
            <dt className="text-muted">{key}</dt>
            <dd className="break-all text-foreground">
              {typeof value === 'object' ? JSON.stringify(value) : String(value)}
            </dd>
          </div>
        ))}
      </dl>
    )
  }

  return (
    <div className="mt-3 space-y-3 border-t border-card-border pt-3 text-sm">
      <ul className="space-y-2.5">
        {components.map(([key, item]) => {
          const score = Number(item.score) || 0
          const max = Number(item.max_score) || 0
          const pct = max > 0 ? Math.max(0, Math.min(100, (score / max) * 100)) : 0
          return (
            <li key={key}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-foreground">{TRACE_COMPONENT_LABELS[key] || key}</span>
                <span className="shrink-0 tabular-nums text-muted">
                  <span className="text-foreground">{score}</span> / {max}
                </span>
              </div>
              <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-muted">
                <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
              </div>
              {typeof item.evidence === 'string' && item.evidence && (
                <p className="mt-1 text-xs leading-5 text-muted">{item.evidence}</p>
              )}
            </li>
          )
        })}
      </ul>
      {(caps.length > 0 || gaps.length > 0 || missing) && (
        <div className="space-y-1 rounded-md bg-warning-soft px-3 py-2 text-xs leading-5 text-warning-strong">
          {caps.map(cap => (
            <p key={cap}>{TRACE_CAP_LABELS[cap] || cap}</p>
          ))}
          {gaps.length > 0 && <p>硬缺口：{gaps.join('；')}</p>}
          {missing && <p>简历里没体现：{missing}</p>}
        </div>
      )}
      {rawScore !== null && finalScore !== null && rawScore !== finalScore && (
        <p className="text-xs tabular-nums text-muted">
          各项合计 {rawScore} 分，封顶后为 {finalScore} 分
          {trace.review_status === 'reviewed' ? '（已复核）' : ''}
        </p>
      )}
    </div>
  )
}
