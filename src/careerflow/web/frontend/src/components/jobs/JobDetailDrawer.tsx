import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Ban,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  Pencil,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { OutsourcingBadge } from '@/components/jobs/OutsourcingBadge'
import { InterviewPreparation } from '@/components/jobs/InterviewPreparation'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import {
  getPlatformBadgeClassName,
  getPlatformLabel,
  isReadonlyPlatform,
  platformSupportsAutoResume,
  platformSupportsManualSent,
  platformUsesGreetings,
  safePlatformUrl,
} from '@/lib/platforms'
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

function safeJobDetailUrl(job: Job): string | null {
  return safePlatformUrl(job.url, job.source_platform)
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
  const [generatingResume, setGeneratingResume] = useState(false)
  const [editingResume, setEditingResume] = useState(false)
  const [savingResume, setSavingResume] = useState(false)
  const [resumeDraft, setResumeDraft] = useState('')
  const [resumeError, setResumeError] = useState('')
  const [resumeRenderVersion, setResumeRenderVersion] = useState(0)

  useEffect(() => {
    setGreeting(currentJob?.greeting || '')
    setEditing(false)
  }, [currentJob?.id, currentJob?.greeting])

  useEffect(() => {
    setEditingResume(false)
    setResumeError('')
    setResumeDraft(resumeQuery.data?.markdown || '')
  }, [currentJob?.id])

  useEffect(() => {
    if (!editingResume && typeof resumeQuery.data?.markdown === 'string') {
      setResumeDraft(resumeQuery.data.markdown)
    }
  }, [editingResume, resumeQuery.data?.markdown])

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
  const isExternalPlatform = isReadonlyPlatform(platform)
  const canAutoResume = platformSupportsAutoResume(platform)
  const usesGreetings = platformUsesGreetings(platform)
  const alreadySent = ['sent', 'replied', 'resume_sent', 'needs_resume', 'follow_up_sent'].includes(
    currentJob.status,
  )
  const jobUrl = safeJobDetailUrl(currentJob)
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

  const hasTailoredResume = Boolean(
    currentJob.resume_path || resumeQuery.data?.has_resume || resumeQuery.data?.markdown,
  )
  const resumePdfReady = Boolean(
    resumeQuery.data?.pdf_ready ?? currentJob.resume_path?.toLowerCase().endsWith('.pdf'),
  )
  const resumeMarkdown = resumeQuery.data?.markdown || ''

  const handleGenerateResume = async () => {
    if (hasTailoredResume) {
      const confirmed = await confirmAction({
        title: '确认重新生成定制简历',
        description: `将按 ${currentJob.company}｜${currentJob.title} 的 JD 重新生成并覆盖当前定制简历草稿和 PDF，确定继续吗？`,
        confirmText: '重新生成',
      })
      if (!confirmed) return
    }
    setGeneratingResume(true)
    setResumeError('')
    try {
      const result = await apiClient.post<{
        success?: boolean
        resume_path?: string
        pdf_ready?: boolean
      }>(`/api/jobs/${currentJob.id}/resume/generate`, {}, {
        silent: true,
        errorMessage: '生成定制简历失败',
      })
      setEditingResume(false)
      setResumeRenderVersion(v => v + 1)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.jobDetail(currentJob.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.jobOutreachResume(currentJob.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.workbench }),
      ])
      onChanged?.()
      if (result?.pdf_ready) {
        toast.success('定制简历已生成', 'PDF 已就绪，可预览、在线微调或直接下载。')
      } else {
        toast.warning('已生成 Markdown 简历', '未检测到可用 Chrome 渲染环境，连接 Chrome 后可重新导出 PDF。')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '生成定制简历失败'
      setResumeError(message)
      toast.error('生成定制简历失败', message)
    } finally {
      setGeneratingResume(false)
    }
  }

  const handleSaveResumeDraft = async () => {
    const trimmed = resumeDraft.trim()
    if (!trimmed) {
      setResumeError('定制简历内容不能为空')
      toast.warning('定制简历内容不能为空')
      return
    }
    setSavingResume(true)
    setResumeError('')
    try {
      const result = await apiClient.put<{
        success?: boolean
        pdf_ready?: boolean
      }>(
        `/api/jobs/${currentJob.id}/outreach-resume`,
        { markdown: trimmed, source: 'human_edit' },
        { silent: true, errorMessage: '保存定制简历失败' },
      )
      setEditingResume(false)
      setResumeRenderVersion(v => v + 1)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.jobDetail(currentJob.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.jobOutreachResume(currentJob.id) }),
      ])
      onChanged?.()
      if (result?.pdf_ready) {
        toast.success('定制简历已保存并重新导出 PDF')
      } else {
        toast.warning('草稿已保存（仅 Markdown）', '未检测到可用 Chrome 渲染环境，暂未生成 PDF。')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存定制简历失败'
      setResumeError(message)
      toast.error('保存定制简历失败', message)
    } finally {
      setSavingResume(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 !mt-0 flex justify-end bg-black/30 backdrop-blur-sm motion-safe:animate-fade-in"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`岗位详情：${currentJob.company} ${currentJob.title}`}
        className="flex h-full w-full max-w-2xl flex-col overflow-hidden bg-card text-foreground shadow-sheet motion-safe:animate-drawer-in sm:my-2 sm:mr-2 sm:h-[calc(100%-1rem)] sm:rounded-3xl"
      >
        {/* Sticky Drawer Header */}
        <div className="flex items-start justify-between gap-4 border-b border-card-border px-6 py-5 md:px-7">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${getPlatformBadgeClassName(platform)}`}
              >
                {getPlatformLabel(platform)}
                {isExternalPlatform ? ' · 只读采集' : ''}
              </span>
              <Badge variant={currentJob.status as any}>{getStatusLabel(currentJob.status)}</Badge>
              <OutsourcingBadge job={currentJob} />
            </div>
            <h2 className="mt-2.5 truncate text-[22px] font-semibold leading-8 tracking-tight text-foreground">
              {currentJob.company} · {currentJob.title}
            </h2>
            <p className="mt-0.5 text-sm text-muted">
              {currentJob.salary || '薪资未填'} · {currentJob.city || '城市未填'} ·{' '}
              {currentJob.education || '学历不限'}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭详情抽屉">
            <X className="h-5 w-5" />
          </Button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-7 overflow-y-auto px-6 py-6 md:px-7">
          {/* Quick Action Strip */}
          <div className="flex flex-wrap items-center gap-2">
            {jobUrl && (
              <a
                href={jobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-foreground/[0.07] px-3.5 text-[13px] font-medium text-foreground transition-colors hover:bg-foreground/[0.12]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {isExternalPlatform ? '前往原平台投递' : '查看原岗位页'}
              </a>
            )}
            {platformSupportsManualSent(platform) && onMarkManuallySent && (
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
          <div className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-2xl bg-surface p-5 text-sm sm:grid-cols-3">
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
          <section className="border-t border-card-border pt-6" aria-label="AI 评分溯源">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[17px] font-semibold leading-6 text-foreground">为什么是这个分数</h3>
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
          {usesGreetings && <section className="border-t border-card-border pt-6" aria-label="招呼语">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[17px] font-semibold leading-6 text-foreground">招呼语</h3>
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
            {isExternalPlatform && (
              <p className="mt-2 text-xs text-muted">
                {getPlatformLabel(platform)}为只读平台，不支持自动发送招呼语或简历；可复制文案到原平台投递后点击上方“人工标记已投”。
              </p>
            )}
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
                className="mt-2 w-full rounded-xl border border-input bg-card p-3.5 text-sm leading-6 text-foreground outline-none transition-shadow focus:border-ring focus:ring-[3px] focus:ring-ring/25"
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
          </section>}

          {/* Tailored Resume Generate, Edit, Preview & Download */}
          <section className="border-t border-card-border pt-6" aria-label="定制简历">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-[17px] font-semibold leading-6 text-foreground">定制简历</h3>
                {hasTailoredResume ? (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      resumePdfReady
                        ? 'bg-success-soft text-success-strong'
                        : 'bg-warning-soft text-warning-strong'
                    }`}
                  >
                    {resumePdfReady ? 'PDF 已就绪' : '仅文本草稿'}
                  </span>
                ) : (
                  <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[11px] text-muted">
                    未生成
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {editingResume ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingResume}
                      onClick={() => void handleSaveResumeDraft()}
                    >
                      {savingResume ? (
                        <>
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          保存并生成 PDF…
                        </>
                      ) : (
                        '保存并更新 PDF'
                      )}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={savingResume}
                      onClick={() => {
                        setEditingResume(false)
                        setResumeDraft(resumeMarkdown)
                        setResumeError('')
                      }}
                    >
                      取消
                    </Button>
                  </>
                ) : (
                  <>
                    {hasTailoredResume && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={generatingResume || savingResume}
                        onClick={() => window.open(`/api/jobs/${currentJob.id}/resume/download`, '_blank')}
                      >
                        <Download className="mr-1.5 h-3.5 w-3.5" />
                        {resumePdfReady ? '下载 PDF' : '下载简历'}
                      </Button>
                    )}
                    {resumeMarkdown && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={generatingResume}
                        onClick={() => {
                          setResumeDraft(resumeMarkdown)
                          setResumeError('')
                          setEditingResume(true)
                        }}
                      >
                        <Pencil className="mr-1.5 h-3.5 w-3.5" />
                        编辑内容
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant={hasTailoredResume ? 'secondary' : 'default'}
                      size="sm"
                      disabled={generatingResume || savingResume}
                      onClick={() => void handleGenerateResume()}
                    >
                      {generatingResume ? (
                        <>
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          生成中…
                        </>
                      ) : hasTailoredResume ? (
                        <>
                          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                          重新生成
                        </>
                      ) : (
                        <>
                          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                          生成定制简历
                        </>
                      )}
                    </Button>
                    {canAutoResume && currentJob.status === 'needs_resume' && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={markingResume || generatingResume}
                        onClick={() => void handleMarkResumeSent()}
                      >
                        {markingResume ? '提交中…' : '标记已发送'}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
            {isExternalPlatform && (
              <p className="mt-2 text-xs text-muted">
                {getPlatformLabel(platform)}支持本地一键生成与编辑定制简历；下载 PDF 后前往原平台上传投递即可。
              </p>
            )}
            {!usesGreetings && (
              <p className="mt-2 text-xs text-muted">
                {getPlatformLabel(platform)}投递用的是你存在{getPlatformLabel(platform)}上的简历。想用这份定制简历，请先下载 PDF，在
                {getPlatformLabel(platform)}上传并选中它。
              </p>
            )}
            {generatingResume && (
              <div className="mt-3 flex items-center gap-2 rounded-xl bg-secondary px-4 py-3 text-[13px] text-accent-foreground" role="status">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span>正在结合岗位 JD 与你的简历生成定制版本并排版导出 PDF，大约需要 15–40 秒…</span>
              </div>
            )}
            {resumeError && (
              <p className="mt-2 rounded-xl bg-danger-soft px-4 py-2.5 text-xs leading-5 text-danger-strong" role="alert">
                {resumeError}
              </p>
            )}
            {editingResume ? (
              <div className="mt-3 space-y-2">
                <textarea
                  aria-label="编辑定制简历内容"
                  className="w-full rounded-xl border border-input bg-card p-3.5 font-sans text-xs leading-6 text-foreground outline-none transition-shadow focus:border-ring focus:ring-[3px] focus:ring-ring/25"
                  rows={14}
                  maxLength={30000}
                  value={resumeDraft}
                  onChange={e => setResumeDraft(e.target.value)}
                />
                <p className="text-xs leading-5 text-muted">
                  直接修改文字即可，点击“保存并更新 PDF”会重新排版生成 PDF（不会自动发给 HR）；请保留原有项目经历且不要留待填占位符。
                </p>
              </div>
            ) : resumeQuery.isLoading ? (
              <p className="mt-2 text-xs text-muted">正在读取定制简历状态…</p>
            ) : hasTailoredResume ? (
              <div className="mt-3 space-y-3">
                {!resumePdfReady && (
                  <p className="rounded-xl bg-warning-soft px-4 py-2.5 text-xs leading-5 text-warning-strong">
                    当前仅保存了文本草稿，暂未生成 PDF。确认专用 Chrome 已打开后，点击“编辑内容 → 保存并更新 PDF”或“重新生成”即可导出 PDF。
                  </p>
                )}
                {resumeQuery.data?.image_url && (
                  <div className="overflow-hidden rounded-2xl bg-surface p-3">
                    <div className="mb-1.5 flex items-center justify-between px-1">
                      <span className="text-xs font-medium text-muted">排版预览</span>
                      <a
                        href={`${resumeQuery.data.image_url}${resumeRenderVersion ? `?v=${resumeRenderVersion}` : ''}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" />
                        查看大图
                      </a>
                    </div>
                    <img
                      src={`${resumeQuery.data.image_url}${resumeRenderVersion ? `?v=${resumeRenderVersion}` : ''}`}
                      alt="定制简历预览"
                      className="max-h-96 w-full rounded-lg border border-card-border bg-white object-contain"
                    />
                  </div>
                )}
                {resumeMarkdown && (
                  <details className="rounded-xl bg-surface px-4 py-3">
                    <summary className="cursor-pointer text-[13px] font-medium text-foreground">
                      查看简历正文
                    </summary>
                    <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-5 text-muted">
                      {resumeMarkdown}
                    </pre>
                  </details>
                )}
              </div>
            ) : (
              <p className="mt-2 text-xs leading-5 text-muted">
                {resumeQuery.data?.failure_reason
                  ? `上次生成失败：${resumeQuery.data.failure_reason}`
                  : '还没有为这个岗位定制简历。点击右上角“生成定制简历”，系统会按岗位要求重排你的真实经历并导出 PDF。'}
              </p>
            )}
          </section>

          {/* Local Interview Prep (Markdown Copy / Download only) */}
          <InterviewPreparation key={currentJob.id} job={currentJob} />

          {/* Full JD */}
          <section className="border-t border-card-border pt-6" aria-label="完整 JD">
            <h3 className="text-[17px] font-semibold leading-6 text-foreground">完整 JD</h3>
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
      <div className={`mt-1 truncate text-[15px] ${highlight ? 'font-semibold tabular-nums text-primary' : 'text-foreground'}`}>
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
      <dl className="mt-4 space-y-1.5 rounded-2xl bg-surface p-5 text-xs">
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
    <div className="mt-4 space-y-4 rounded-2xl bg-surface p-5 text-sm">
      <ul className="space-y-4">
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
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-muted">
                <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
              </div>
              {typeof item.evidence === 'string' && item.evidence && (
                <p className="mt-1 text-xs leading-5 text-muted">{item.evidence}</p>
              )}
            </li>
          )
        })}
      </ul>
      {(caps.length > 0 || gaps.length > 0 || missing) && (
        <div className="space-y-1 rounded-xl bg-warning-soft px-4 py-2.5 text-xs leading-5 text-warning-strong">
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
