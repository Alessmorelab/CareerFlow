import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  Download,
  ExternalLink,
  Eye,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  XCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { START_ONBOARDING_EVENT } from '@/components/onboarding/OnboardingTour'
import { CollectJobsDialog } from '@/components/dashboard/CollectJobsDialog'
import { CollectionSessionsPanel } from '@/components/dashboard/CollectionSessionsPanel'
import { TrendChart } from '@/components/dashboard/TrendChart'
import { TopCompanies } from '@/components/dashboard/TopCompanies'
import { PipelineFlow } from '@/components/dashboard/PipelineFlow'
import { RecentActivity } from '@/components/dashboard/RecentActivity'
import { JobFilterBar } from '@/components/jobs/JobFilterBar'
import { OutsourcingBadge } from '@/components/jobs/OutsourcingBadge'
import { JobDetailDrawer } from '@/components/jobs/JobDetailDrawer'
import { TaskPipelineCard } from '@/components/workbench/TaskPipelineCard'
import { GreetingReviewCard } from '@/components/workbench/GreetingReviewCard'
import { PreflightPanel } from '@/components/workbench/PreflightPanel'
import { useHealth } from '@/hooks/useHealth'
import { useWorkbenchStream } from '@/hooks/useWorkbenchStream'
import { CONFIG_SAVED_EVENT } from '@/hooks/useBlockedCompanies'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { describeGreetTaskOutcome } from '@/lib/greetTask'
import {
  EMPTY_JOB_FILTERS,
  filterJobs,
  hasInvalidSalaryRange,
  jobCityBaseName,
  useDebouncedValue,
  type JobFilters,
} from '@/lib/jobFilters'
import { getStatusLabel } from '@/lib/status'
import { cn } from '@/lib/utils'
import { confirmAction, toast } from '@/store/useAppStore'
import type {
  ActivityData,
  HistoryItem,
  Job,
  PaginatedHistoryResponse,
  PreflightCheck,
  TopCompany,
  WorkbenchData,
  WorkbenchTask,
} from '@/types/careerflow'

type WorkbenchMode = 'full' | 'collect' | 'monitor'
type StatsScope = 'today' | 'total'

const MODES: Array<{ mode: WorkbenchMode; title: string; description: string }> = [
  { mode: 'full', title: '运行全流程', description: '采集、AI 评分与监测，投递前人工确认' },
  { mode: 'collect', title: '单独采集', description: '按平台与关键词搜索并入库岗位' },
  { mode: 'monitor', title: '单独监测', description: '持续检查已投递岗位的 HR 回复与简历请求' },
]

const KPI_ITEMS = [
  { key: '采集总数', todayLabel: '今日新增岗位', totalLabel: '累计采集岗位' },
  { key: '初筛通过', todayLabel: '今日初筛通过', totalLabel: '累计初筛通过', highlight: true },
  { key: 'AI评分', todayLabel: '今日 AI 评分', totalLabel: '累计 AI 评分' },
  { key: 'pending', todayLabel: '当前待确认', totalLabel: '当前待确认', highlight: true, current: true },
  { key: '发送', todayLabel: '今日已投递', totalLabel: '累计已投递', highlight: true },
]

const FUNNEL_STAGES = [
  { key: '采集总数', label: '采集入库' },
  { key: '初筛通过', label: '初筛通过' },
  { key: 'AI评分', label: 'AI 评分' },
  { key: '发送', label: '已投递' },
  { key: '回复', label: '收到回复' },
]

const TERMINAL_TASK_STATUSES = new Set(['completed', 'failed', 'stopped'])

function jobSubtitle(job: Job) {
  return [job.score ? `匹配 ${job.score} 分` : '', job.salary, job.hr_active || '活跃度未知', getStatusLabel(job.status)]
    .filter(Boolean)
    .join(' · ')
}

async function parsePreflightResponse(res: Response) {
  const rawText = await res.text()
  let data: { ok?: boolean; messages?: unknown; checks?: unknown; error?: string } = {}
  try {
    data = rawText ? JSON.parse(rawText) : {}
  } catch {
    const message = `无法解析预检响应（HTTP ${res.status}）`
    return {
      ok: false,
      messages: [message],
      checks: [
        { id: 'preflight_api', title: '启动检查', status: 'error', message, detail: '请确认 CareerFlow 服务运行正常后重试。' },
      ] as PreflightCheck[],
    }
  }
  const messages = Array.isArray(data.messages) ? [...new Set(data.messages.map(String).filter(Boolean))] : []
  const checks = Array.isArray(data.checks)
    ? data.checks.filter((item): item is PreflightCheck =>
        Boolean(item && typeof item === 'object' && 'id' in item && 'status' in item && 'message' in item),
      )
    : []
  if (data.error && !messages.includes(String(data.error))) messages.push(String(data.error))
  const hasActionable = checks.some(check => check.status !== 'pass')
  if (!res.ok && !hasActionable && messages.length === 0) messages.push(`预检接口返回 ${res.status}`)
  if (!data.ok && !hasActionable && messages.length === 0) messages.push('后端未返回具体原因')
  if ((!res.ok || !data.ok) && !hasActionable && messages.length > 0) {
    checks.push(
      ...messages.map((message, index) => ({
        id: `legacy-${index}`,
        title: '启动检查',
        status: 'error' as const,
        message,
        detail: !res.ok ? `接口状态：HTTP ${res.status}，请修复后重新检查。` : '',
      })),
    )
  }
  return { ok: Boolean(res.ok && data.ok), messages, checks }
}

export default function WorkbenchPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: health } = useHealth()
  const {
    workbench,
    activeTask,
    lastTask,
    loading,
    refreshing,
    error,
    lastRefreshedAt,
    connectionMode,
    liveLogs,
    clearLiveLogs,
    refresh,
  } = useWorkbenchStream()

  const activityQuery = useQuery<ActivityData[]>({
    queryKey: queryKeys.activity(7),
    queryFn: () => apiClient.get<ActivityData[]>('/api/activity?days=7', { silent: true }),
    refetchInterval: 60000,
    retry: false,
  })
  const topCompaniesQuery = useQuery<TopCompany[]>({
    queryKey: queryKeys.topCompanies(5),
    queryFn: () => apiClient.get<TopCompany[]>('/api/top-companies?limit=5', { silent: true }),
    refetchInterval: 60000,
    retry: false,
  })
  const recentActivityQuery = useQuery<HistoryItem[]>({
    queryKey: queryKeys.recentActivity(5),
    queryFn: async () => {
      const data = await apiClient.get<PaginatedHistoryResponse | HistoryItem[]>(
        '/api/history?limit=5&offset=0',
        { silent: true },
      )
      return Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : []
    },
    refetchInterval: 60000,
    retry: false,
  })

  const [selected, setSelected] = useState<string[]>([])
  const [preflightChecks, setPreflightChecks] = useState<PreflightCheck[]>([])
  const [preflightMode, setPreflightMode] = useState<WorkbenchMode>('full')
  const [selectedJob, setSelectedJob] = useState<Job | null>(null)
  const [modePending, setModePending] = useState<WorkbenchMode | null>(null)
  const [sendingGreetingIds, setSendingGreetingIds] = useState<Set<string>>(new Set())
  const [busyGreetingIds, setBusyGreetingIds] = useState<Set<string>>(new Set())
  const [confirmedDeliveryIds, setConfirmedDeliveryIds] = useState<Set<string>>(new Set())
  const [todayFilters, setTodayFilters] = useState<JobFilters>({ ...EMPTY_JOB_FILTERS })
  const [statsScope, setStatsScope] = useState<StatsScope>('today')
  const [collectDialogOpen, setCollectDialogOpen] = useState(false)
  const [collectDialogMode, setCollectDialogMode] = useState<'collect' | 'full'>('collect')
  const [preflightRunning, setPreflightRunning] = useState(false)
  const [generatingGreetings, setGeneratingGreetings] = useState(false)
  const startedGreetTaskIdRef = useRef<string | null>(null)

  const onGreetingBusyChange = useCallback((id: string, busy: boolean) => {
    setBusyGreetingIds(previous => {
      const next = new Set(previous)
      if (busy) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const todayJobs = useMemo(
    () => workbench.pending_confirmation.filter(job => !confirmedDeliveryIds.has(job.id)),
    [workbench.pending_confirmation, confirmedDeliveryIds],
  )
  const todayCityOptions = useMemo(
    () => [...new Set(todayJobs.map(job => jobCityBaseName(job.city)).filter(Boolean))].sort(),
    [todayJobs],
  )
  const debouncedTodayQuery = useDebouncedValue(todayFilters.query, 250)
  const activeTodayFilterCount = Object.values(todayFilters).filter(value =>
    Array.isArray(value) ? value.length > 0 : value !== '',
  ).length
  const effectiveTodayFilters = useMemo(
    () => ({ ...todayFilters, query: debouncedTodayQuery }),
    [todayFilters, debouncedTodayQuery],
  )
  const filteredTodayJobs = useMemo(
    () => filterJobs(todayJobs, effectiveTodayFilters),
    [todayJobs, effectiveTodayFilters],
  )
  const visibleJobIds = useMemo(() => new Set(filteredTodayJobs.map(job => job.id)), [filteredTodayJobs])
  const actionableSelected = useMemo(
    () => selected.filter(id => visibleJobIds.has(id)),
    [selected, visibleJobIds],
  )

  useEffect(() => {
    setSelected(previous => {
      const next = previous.filter(id => visibleJobIds.has(id))
      return next.length === previous.length ? previous : next
    })
  }, [visibleJobIds])

  useEffect(() => {
    const handleConfigSaved = () => {
      void refresh()
    }
    window.addEventListener(CONFIG_SAVED_EVENT, handleConfigSaved)
    return () => window.removeEventListener(CONFIG_SAVED_EVENT, handleConfigSaved)
  }, [refresh])

  useEffect(() => {
    const startedId = startedGreetTaskIdRef.current
    if (!startedId) return
    const greetTask =
      activeTask?.id === startedId ? activeTask : lastTask?.id === startedId ? lastTask : null
    if (!greetTask || !TERMINAL_TASK_STATUSES.has(greetTask.status)) return
    startedGreetTaskIdRef.current = null
    if (greetTask.status === 'completed') {
      toast.success(describeGreetTaskOutcome(greetTask))
    }
    void refresh()
  }, [activeTask, lastTask, refresh])

  const visibleTask = activeTask || lastTask
  const pendingGreetingJobs = workbench.pending_greetings
  const reviewedGreetingJobs = pendingGreetingJobs.filter(job => job.greeting_selection !== 'pending')
  const pendingGreetingReviewCount = pendingGreetingJobs.length - reviewedGreetingJobs.length
  const greetTaskRunning =
    activeTask != null &&
    activeTask.mode === 'greet' &&
    (activeTask.status === 'running' || activeTask.status === 'stopping')

  const startTask = async (mode: WorkbenchMode, options?: Record<string, unknown>) => {
    const task = await apiClient.post<WorkbenchTask>(
      '/api/workbench/task',
      { mode, ...(options ? { options } : {}) },
      { silent: true, errorMessage: '启动任务失败' },
    )
    queryClient.setQueryData<WorkbenchData>(queryKeys.workbench, prev =>
      prev ? { ...prev, task, active_task: task, last_task: task } : prev,
    )
    void queryClient.invalidateQueries({ queryKey: queryKeys.workbench })
    void queryClient.invalidateQueries({ queryKey: queryKeys.health })
    return task
  }

  const stopTask = async (task: WorkbenchTask) => {
    const confirmed = await confirmAction({
      title: `停止${task.label}`,
      description: `确认停止当前${task.label}任务吗？已入库的数据与进度会安全保留。`,
      confirmText: '确认停止',
      variant: 'danger',
    })
    if (!confirmed) return
    try {
      await apiClient.post(`/api/workbench/task/${task.id}/stop`, undefined, {
        silent: true,
        errorMessage: `${task.label}停止失败`,
      })
      toast.info(`${task.label}已请求停止`)
      void refresh()
      void queryClient.invalidateQueries({ queryKey: queryKeys.health })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '停止任务失败')
    }
  }

  const runPreflight = async (mode: WorkbenchMode, options?: Record<string, unknown>) => {
    setPreflightMode(mode)
    const res = options
      ? await apiClient.raw('/api/workbench/preflight', {
          method: 'POST',
          body: { mode, options },
          silent: true,
        })
      : await fetch(`/api/workbench/preflight?mode=${mode}`, { cache: 'no-store' })
    const data = await parsePreflightResponse(res)
    setPreflightChecks(data.checks)
    return data.ok
  }

  const handleModeClick = async (mode: WorkbenchMode) => {
    try {
      if (activeTask?.mode === mode) {
        await stopTask(activeTask)
        return
      }
      if (modePending) return
      if (activeTask) {
        toast.warning(
          activeTask.status === 'stopping'
            ? `当前${activeTask.label}正在停止，请等待完全结束。`
            : `当前正在运行${activeTask.label}，请先停止后再启动其他任务。`,
        )
        return
      }
      if (mode === 'full' || mode === 'collect') {
        setCollectDialogMode(mode)
        setCollectDialogOpen(true)
        return
      }
      const target = MODES.find(item => item.mode === mode)
      setModePending(mode)
      if (!(await runPreflight(mode))) {
        toast.warning('启动前预检未通过', '请根据预检提示修复后重试。')
        return
      }
      await startTask(mode)
      toast.success(`${target?.title || '任务'}已启动`, '进度与实时日志将在下方更新。')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败')
    } finally {
      setModePending(null)
    }
  }

  const retryPreflight = async () => {
    if (modePending) return
    setModePending(preflightMode)
    try {
      const ok = await runPreflight(preflightMode)
      if (ok) toast.success('环境预检通过')
    } catch {
      toast.error('重新检查失败', '请确认 CareerFlow 本地服务仍在运行。')
    } finally {
      setModePending(null)
    }
  }

  const runStandalonePreflight = async () => {
    if (modePending || preflightRunning) return
    setPreflightRunning(true)
    try {
      const ok = await runPreflight('full')
      if (ok) toast.success('全流程预检通过', '环境就绪，可以启动任务。')
    } catch {
      toast.error('预检失败', '请确认 CareerFlow 本地服务仍在运行。')
    } finally {
      setPreflightRunning(false)
    }
  }

  const startCollection = async (options: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> => {
    const mode = collectDialogMode
    setModePending(mode)
    try {
      if (!(await runPreflight(mode, options))) {
        return { ok: false, error: '启动前预检未通过：请关闭弹窗后按预检提示修复再试。' }
      }
      await startTask(mode, options)
      toast.success(mode === 'full' ? '全流程任务已启动' : '岗位采集任务已启动')
      return { ok: true }
    } catch (err) {
      const message = err instanceof Error ? err.message : '任务启动失败'
      toast.error(message)
      return { ok: false, error: message }
    } finally {
      setModePending(null)
    }
  }

  const confirmDeliver = async (ids: string[]) => {
    if (!ids.length) return
    const confirmed = await confirmAction({
      title: `确认投递 ${ids.length} 个岗位`,
      description: `确认将所选 ${ids.length} 个岗位加入投递/打招呼队列吗？发送受每日额度与发送时间窗口限制。`,
      confirmText: '确认投递',
    })
    if (!confirmed) return
    try {
      const data = await apiClient.post<{ already_queued_count?: number; queued_count?: number }>(
        '/api/workbench/deliver',
        { job_ids: ids },
        { silent: true, errorMessage: '投递失败' },
      )
      if (!ids.some(id => workbench.send_errors.some(job => job.id === id))) {
        setConfirmedDeliveryIds(prev => new Set([...prev, ...ids]))
      }
      setSelected(prev => prev.filter(id => !ids.includes(id)))
      await refresh()
      toast.success(
        data?.already_queued_count === ids.length
          ? `所选 ${ids.length} 个岗位已在发送队列中`
          : data?.queued_count
            ? `已追加 ${data.queued_count} 个岗位到发送队列`
            : `已确认投递 ${ids.length} 个岗位`,
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '投递失败')
    }
  }

  const rejectSelectedJobs = async (ids: string[]) => {
    if (!ids.length) return
    const confirmed = await confirmAction({
      title: `放弃 ${ids.length} 个岗位`,
      description: `确定放弃这 ${ids.length} 个岗位吗？放弃后不会进入投递，可在岗位池中查看已拒绝状态。`,
      confirmText: '确认放弃',
      variant: 'danger',
    })
    if (!confirmed) return
    try {
      await apiClient.post('/api/workbench/reject', { job_ids: ids }, { silent: true, errorMessage: '放弃失败' })
      setSelected(prev => prev.filter(id => !ids.includes(id)))
      setConfirmedDeliveryIds(prev => new Set([...prev, ...ids]))
      await refresh()
      toast.success(`已放弃 ${ids.length} 个岗位`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '放弃失败')
    }
  }

  const generateGreetings = async (ids: string[]) => {
    if (!ids.length) return
    setGeneratingGreetings(true)
    try {
      const data = await apiClient.post<{ task?: WorkbenchTask }>(
        '/api/workbench/greetings',
        { job_ids: ids },
        { silent: true, errorMessage: '生成招呼语失败' },
      )
      startedGreetTaskIdRef.current = data?.task?.id ?? null
      await refresh()
      toast.info(`已开始为 ${ids.length} 个岗位生成招呼语`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成招呼语失败')
    } finally {
      setGeneratingGreetings(false)
    }
  }

  const sendReadyGreetings = async (ids: string[]) => {
    if (
      !ids.length ||
      ids.some(
        id =>
          sendingGreetingIds.has(id) ||
          busyGreetingIds.has(id) ||
          pendingGreetingJobs.find(job => job.id === id)?.greeting_activity,
      )
    ) {
      return
    }
    const confirmed = await confirmAction({
      title: `确认发送 ${ids.length} 条招呼语`,
      description: `确认向所选 ${ids.length} 个岗位发送招呼语吗？发送将立即开始，并受每日额度与发送时间窗口限制。`,
      confirmText: '立即发送',
    })
    if (!confirmed) return
    setSendingGreetingIds(prev => new Set([...prev, ...ids]))
    try {
      const data = await apiClient.post<{ already_queued_count?: number; queued_count?: number }>(
        '/api/workbench/deliver',
        { job_ids: ids, direct_send: true },
        { silent: true, errorMessage: '发送失败' },
      )
      await refresh()
      toast.success(
        data?.already_queued_count === ids.length
          ? `所选 ${ids.length} 个岗位已在发送队列中`
          : data?.queued_count
            ? `已追加 ${data.queued_count} 个岗位到发送队列`
            : `已直接进入发送流程（${ids.length} 个）`,
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发送失败')
    } finally {
      setSendingGreetingIds(prev => new Set([...prev].filter(id => !ids.includes(id))))
    }
  }

  const selectGreeting = async (
    job: Job,
    selection: 'original' | 'optimized' | 'edited',
    greeting = '',
  ) => {
    const updated = await apiClient.post<Job>(
      `/api/jobs/${job.id}/greeting-selection`,
      { selection, greeting, confirmed: true },
      { silent: true, errorMessage: '保存招呼语选择失败' },
    )
    queryClient.setQueryData<WorkbenchData>(queryKeys.workbench, prev =>
      prev
        ? {
            ...prev,
            pending_confirmation: prev.pending_confirmation.map(item => (item.id === updated.id ? updated : item)),
            pending_greetings: prev.pending_greetings.map(item => (item.id === updated.id ? updated : item)),
            send_errors: prev.send_errors.map(item => (item.id === updated.id ? updated : item)),
          }
        : prev,
    )
    await refresh()
    toast.success(
      selection === 'original'
        ? '已保留原文版本'
        : selection === 'optimized'
          ? '已采用优化版本'
          : '已保存手动编辑版本',
    )
  }

  const markResumeSent = async (job: Job) => {
    const confirmed = await confirmAction({
      title: '确认标记定制简历已发送',
      description: `确认已在招聘平台将 ${job.company}｜${job.title} 的定制简历发送给 HR？`,
      confirmText: '标记已发送',
    })
    if (!confirmed) return
    try {
      await apiClient.post(`/api/jobs/${job.id}/mark-resume-sent`, undefined, {
        silent: true,
        errorMessage: '标记失败',
      })
      await refresh()
      toast.success(`已标记 ${job.company}｜${job.title} 定制简历已发送`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '标记失败')
    }
  }

  if (loading) {
    return <div className="flex h-full items-center justify-center text-sm text-muted">正在加载工作台数据…</div>
  }

  const showGettingStarted = !Object.values(workbench.funnel).some(count => count > 0)
  const selectedFunnel = statsScope === 'today' ? workbench.funnel_today : workbench.funnel
  const alternateFunnel = statsScope === 'today' ? workbench.funnel : workbench.funnel_today
  const maxFunnelVal = Math.max(1, ...FUNNEL_STAGES.map(stage => selectedFunnel[stage.key] || 0))
  const activityData = activityQuery.data ?? []
  const topCompanies = topCompaniesQuery.data ?? []
  const recentActivity = recentActivityQuery.data ?? []

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      {/* Safety Lock Banner */}
      {health?.safety_lock?.locked && (
        <section
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-warning-border bg-warning-soft px-4 py-3 text-warning-strong"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <div className="text-sm font-bold">平台风控冷却锁生效中</div>
              <p className="mt-0.5 text-xs leading-5">
                触发原因：{health.safety_lock.reason || '访问频控或验证码拦截'}
                {health.safety_lock.locked_until
                  ? ` · 预计自动解除时间：${new Date(health.safety_lock.locked_until).toLocaleString('zh-CN', { hour12: false })}`
                  : ''}
              </p>
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={() => navigate('/settings?tab=scoring_risk')}>
            查看风控策略
          </Button>
        </section>
      )}

      {/* Getting Started Card */}
      {showGettingStarted && (
        <section aria-label="快速上手" className="rounded-2xl border border-primary/25 bg-card p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="mb-1 flex items-center gap-2">
                <span className="rounded-md bg-secondary px-2 py-0.5 text-[11px] font-bold text-primary">
                  首次使用
                </span>
                <h2 className="text-base font-bold text-foreground">欢迎使用 CareerFlow 工作台</h2>
              </div>
              <p className="text-xs leading-5 text-muted">
                按步骤完成个人简历上传、多平台搜索配置与 AI 模型连通，再运行环境预检即可启动智能求职流。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => window.dispatchEvent(new Event(START_ONBOARDING_EVENT))}>
                开始交互引导
              </Button>
              <Button
                data-tour="check-preflight"
                variant="secondary"
                size="sm"
                onClick={() => void runStandalonePreflight()}
                disabled={preflightRunning || Boolean(modePending)}
              >
                <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                {preflightRunning ? '预检中…' : '检查运行环境'}
              </Button>
            </div>
          </div>
          {preflightChecks.some(check => check.status !== 'pass') && (
            <PreflightPanel
              checks={preflightChecks}
              checking={preflightRunning || Boolean(modePending)}
              onRetry={() => void retryPreflight()}
            />
          )}
        </section>
      )}

      {/* Primary Action & Structured Task Pipeline Card */}
      <section className="rounded-2xl border border-card-border bg-card p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold tracking-tight text-foreground">任务调度与运行态</h2>
            <p className="mt-0.5 text-xs text-muted">
              {activeTask ? `当前运行：${activeTask.label}` : '系统空闲，可随时按需启动任务'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              data-tour={showGettingStarted ? undefined : 'check-preflight'}
              variant="secondary"
              size="sm"
              onClick={() => void runStandalonePreflight()}
              disabled={refreshing || Boolean(modePending) || preflightRunning}
            >
              <ShieldCheck className={cn('mr-1.5 h-3.5 w-3.5', preflightRunning && 'animate-spin')} />
              {preflightRunning ? '预检中…' : '全流程预检'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void refresh()}
              disabled={refreshing}
              title={
                lastRefreshedAt
                  ? `最后刷新：${lastRefreshedAt.toLocaleTimeString('zh-CN', { hour12: false })}`
                  : undefined
              }
            >
              <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', refreshing && 'animate-spin')} />
              {refreshing ? '刷新中' : '刷新'}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {MODES.map(item => {
            const isActive = activeTask?.mode === item.mode
            const disabled = Boolean(activeTask && !isActive)
            return (
              <button
                key={item.mode}
                type="button"
                onClick={() => void handleModeClick(item.mode)}
                aria-disabled={disabled}
                className={cn(
                  'group flex flex-col justify-between rounded-xl border p-4 text-left transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                  isActive
                    ? 'border-primary bg-primary text-primary-foreground shadow-md'
                    : disabled
                      ? 'cursor-not-allowed border-card-border bg-surface text-muted opacity-50'
                      : 'border-card-border bg-surface text-foreground hover:border-primary/50 hover:shadow-sm',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-base font-bold tracking-tight">
                    {modePending === item.mode
                      ? isActive
                        ? '正在停止…'
                        : '正在启动…'
                      : isActive
                        ? `${item.title}中`
                        : item.title}
                  </span>
                  <span
                    className={cn(
                      'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                      isActive ? 'bg-primary-foreground/15' : 'bg-secondary text-primary',
                    )}
                  >
                    {isActive ? <Square className="h-3.5 w-3.5 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
                  </span>
                </div>
                <p
                  className={cn(
                    'mt-2 text-xs leading-5',
                    isActive ? 'text-primary-foreground/85' : 'text-muted',
                  )}
                >
                  {item.description}
                </p>
              </button>
            )
          })}
        </div>

        {!showGettingStarted && preflightChecks.some(check => check.status !== 'pass') && (
          <PreflightPanel
            checks={preflightChecks}
            checking={Boolean(modePending) || preflightRunning}
            onRetry={() => void retryPreflight()}
          />
        )}

        {error && (
          <div role="alert" className="mt-3 rounded-xl border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger">
            {error}
          </div>
        )}

        <TaskPipelineCard
          activeTask={activeTask}
          visibleTask={visibleTask}
          connectionMode={connectionMode}
          liveLogs={liveLogs}
          onClearLogs={clearLiveLogs}
          onStopTask={task => void stopTask(task)}
        />

        <CollectionSessionsPanel />
      </section>

      {/* Send Quota Exhausted */}
      {workbench.send_quota?.exhausted && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning-border bg-warning-soft px-4 py-3 text-warning-strong">
          <div>
            <h3 className="text-sm font-bold">今日发送额度已用完</h3>
            <p className="mt-0.5 text-xs leading-5">
              今日已发送 {workbench.send_quota.sent}/{workbench.send_quota.daily_limit} 条，剩余岗位已保留在“待发送招呼语”，明日额度恢复后可继续。
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => navigate('/settings?tab=scoring_risk')}>
            调整发送额度
          </Button>
        </section>
      )}

      {/* KPIs + Conversion Funnel */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-bold text-foreground">核心指标与转化漏斗</h3>
          <div className="inline-flex rounded-full border border-card-border bg-card p-1">
            {(
              [
                { value: 'today' as const, label: '今日数据' },
                { value: 'total' as const, label: '累计数据' },
              ] as const
            ).map(option => (
              <button
                key={option.value}
                type="button"
                onClick={() => setStatsScope(option.value)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  statsScope === option.value
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {KPI_ITEMS.map(item => {
            const value = item.current ? workbench.pending_confirmation.length : selectedFunnel[item.key] || 0
            const supportingText = item.current
              ? '实时待确认队列'
              : `${statsScope === 'today' ? '累计' : '今日'} ${alternateFunnel[item.key] || 0}`
            return (
              <div key={item.key} className="rounded-2xl border border-card-border bg-card p-4 shadow-sm">
                <div className="text-xs text-muted">
                  {statsScope === 'today' ? item.todayLabel : item.totalLabel}
                </div>
                <div
                  className={`mt-1.5 text-2xl font-black tabular-nums ${
                    item.highlight ? 'text-primary' : 'text-foreground'
                  }`}
                >
                  {value}
                </div>
                <div className="mt-1 text-[11px] text-muted">{supportingText}</div>
              </div>
            )
          })}
        </div>

        {/* Visual Conversion Funnel Bar */}
        <div className="rounded-2xl border border-card-border bg-card p-4 shadow-sm" aria-label="转化漏斗">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {FUNNEL_STAGES.map((stage, index) => {
              const count = selectedFunnel[stage.key] || 0
              const prevCount = index > 0 ? selectedFunnel[FUNNEL_STAGES[index - 1].key] || 0 : 0
              const rate = index > 0 && prevCount > 0 ? Math.min(100, Math.round((count / prevCount) * 100)) : null
              const widthPercent = Math.max(count > 0 ? 8 : 0, Math.round((count / maxFunnelVal) * 100))
              return (
                <div key={stage.key} className="space-y-1.5">
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="font-medium text-muted">{stage.label}</span>
                    <span className="font-mono font-bold text-foreground">{count}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-surface-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-[width] duration-300"
                      style={{ width: `${widthPercent}%` }}
                    />
                  </div>
                  <div className="text-[10px] text-muted">
                    {rate !== null ? `转化率 ${rate}%` : index === 0 ? '基准环节' : '—'}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* 7-day Trend, Top Companies, Recent Activity */}
      {activityData.length > 0 || topCompanies.length > 0 || recentActivity.length > 0 ? (
        <section className="space-y-3">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <TrendChart data={activityData} />
            </div>
            <TopCompanies data={topCompanies} />
          </div>
          <RecentActivity data={recentActivity} />
        </section>
      ) : (
        <PipelineFlow />
      )}

      {/* HR Resume Requests Queue */}
      <section className="rounded-2xl border border-card-border bg-card px-4 py-3 shadow-sm">
        <details className="group" open={workbench.needs_resume.length > 0}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-1 text-sm [&::-webkit-details-marker]:hidden">
            <span className="font-bold text-foreground">
              HR 简历请求待办
              <span className="ml-2 text-xs font-normal text-muted">
                {workbench.needs_resume.length ? `${workbench.needs_resume.length} 项待处理` : '暂无待办'}
              </span>
            </span>
            <ChevronDown className="h-4 w-4 shrink-0 text-muted transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-card-border pt-2.5">
            <p className="text-xs text-muted">下载定制简历后在原平台发送给 HR，再点击“标记已发送”。</p>
            <Button variant="ghost" size="sm" onClick={() => navigate('/outreach')}>
              前往沟通中心
            </Button>
          </div>
          {workbench.needs_resume.length > 0 && (
            <div className="mt-1 divide-y divide-card-border">
              {workbench.needs_resume.slice(0, 6).map(job => (
                <div key={job.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                    <span>
                      {job.company}｜{job.title}
                    </span>
                    <OutsourcingBadge job={job} />
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!job.url}
                      onClick={() => window.open(job.url, '_blank', 'noopener,noreferrer')}
                    >
                      <ExternalLink className="mr-1 h-3.5 w-3.5" />
                      打开岗位
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => window.open(`/api/jobs/${job.id}/resume/download`, '_blank')}
                    >
                      <Download className="mr-1 h-3.5 w-3.5" />
                      下载简历
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => void markResumeSent(job)}>
                      标记已发送
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </details>
      </section>

      {/* Send Errors Retry Queue */}
      {workbench.send_errors.length > 0 && (
        <section className="rounded-2xl border border-danger-border bg-danger-soft/60 p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-danger">发送失败重试区</h3>
              <p className="mt-0.5 text-xs text-muted">
                以下岗位已生成招呼语但未发送成功，可重新投递或放弃已失效岗位。
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={workbench.send_errors.some(job => sendingGreetingIds.has(job.id))}
                onClick={() => void sendReadyGreetings(workbench.send_errors.map(job => job.id))}
              >
                {workbench.send_errors.some(job => sendingGreetingIds.has(job.id))
                  ? '重新发送中…'
                  : `重试全部 ${workbench.send_errors.length} 个`}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void rejectSelectedJobs(workbench.send_errors.map(job => job.id))}
              >
                放弃全部
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {workbench.send_errors.map(job => (
              <div key={job.id} className="rounded-xl border border-danger-border bg-card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-foreground">
                      <span>
                        {job.company}｜{job.title}
                      </span>
                      <OutsourcingBadge job={job} />
                    </div>
                    <div className="mt-1 text-xs text-danger">
                      失败原因：{job.last_error || '发送失败，等待重试'}
                    </div>
                  </div>
                  <span className="shrink-0 rounded-full bg-danger-soft px-2 py-0.5 text-[11px] font-semibold text-danger">
                    发送失败
                  </span>
                </div>
                <p className="mt-2 line-clamp-2 text-xs leading-5 text-muted">
                  {job.greeting || '招呼语已生成，等待重新发送。'}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={sendingGreetingIds.has(job.id)}
                    onClick={() => void sendReadyGreetings([job.id])}
                  >
                    {sendingGreetingIds.has(job.id) ? '重试中…' : '重新发送'}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => void rejectSelectedJobs([job.id])}>
                    放弃
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedJob(job)}>
                    <Eye className="mr-1.5 h-3.5 w-3.5" />
                    查看详情
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Pending Greetings Review Queue */}
      {pendingGreetingJobs.length > 0 && (
        <section className="rounded-2xl border border-card-border bg-card p-5 shadow-sm">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-foreground">
                待发送招呼语审阅
                <span className="ml-2 text-xs font-normal text-muted">{pendingGreetingJobs.length} 条</span>
              </h3>
              <p className="mt-0.5 text-xs text-muted">支持原版/优化版对比切换与手动编辑；确认后可一键发送。</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {pendingGreetingReviewCount > 0 && (
                <span className="rounded-full bg-warning-soft px-2.5 py-1 text-xs font-semibold text-warning-strong">
                  {pendingGreetingReviewCount} 条待选择版本
                </span>
              )}
              <Button
                size="sm"
                disabled={
                  reviewedGreetingJobs.length === 0 ||
                  reviewedGreetingJobs.some(
                    job =>
                      sendingGreetingIds.has(job.id) ||
                      busyGreetingIds.has(job.id) ||
                      Boolean(job.greeting_activity),
                  )
                }
                onClick={() => void sendReadyGreetings(reviewedGreetingJobs.map(job => job.id))}
              >
                发送已确认 {reviewedGreetingJobs.length} 条
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void rejectSelectedJobs(pendingGreetingJobs.map(job => job.id))}
              >
                放弃全部
              </Button>
            </div>
          </div>
          <div className="divide-y divide-card-border border-t border-card-border">
            {pendingGreetingJobs.map(job => (
              <GreetingReviewCard
                key={job.id}
                job={job}
                busy={sendingGreetingIds.has(job.id) || Boolean(job.greeting_activity)}
                onBusyChange={onGreetingBusyChange}
                onSelect={(selection, greeting) => selectGreeting(job, selection, greeting)}
                onSend={() => void sendReadyGreetings([job.id])}
                onReject={() => void rejectSelectedJobs([job.id])}
                onDetail={() => setSelectedJob(job)}
              />
            ))}
          </div>
        </section>
      )}

      {/* Pending Confirmation Queue */}
      <section className="rounded-2xl border border-card-border bg-card p-5 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-foreground">待确认投递队列</h3>
            <p className="mt-0.5 text-xs text-muted">勾选高匹配岗位，生成招呼语或确认后加入安全投递队列。</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!filteredTodayJobs.length}
              onClick={() => setSelected(filteredTodayJobs.map(job => job.id))}
            >
              全选
            </Button>
            <Button variant="secondary" size="sm" disabled={!selected.length} onClick={() => setSelected([])}>
              清空
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={generatingGreetings || greetTaskRunning || !actionableSelected.length}
              onClick={() => void generateGreetings(actionableSelected)}
            >
              {generatingGreetings || greetTaskRunning
                ? '生成中…'
                : `生成招呼语 (${actionableSelected.length})`}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={!actionableSelected.length}
              onClick={() => void rejectSelectedJobs(actionableSelected)}
            >
              放弃已选 ({actionableSelected.length})
            </Button>
            <Button
              size="sm"
              disabled={!actionableSelected.length}
              onClick={() => void confirmDeliver(actionableSelected)}
            >
              一键投递已选 ({actionableSelected.length})
            </Button>
          </div>
        </div>

        <details className="group mb-3 rounded-xl border border-card-border bg-surface">
          <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs [&::-webkit-details-marker]:hidden">
            <span className="flex items-center gap-2 font-semibold text-foreground">
              <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
              队列筛选
              {activeTodayFilterCount > 0 && (
                <span className="font-normal text-primary">已启用 {activeTodayFilterCount} 项</span>
              )}
            </span>
            <span className={hasInvalidSalaryRange(todayFilters) ? 'text-danger' : 'text-muted'}>
              {hasInvalidSalaryRange(todayFilters)
                ? '薪资范围有误，请调整'
                : `${filteredTodayJobs.length} / ${todayJobs.length} 个岗位`}
            </span>
          </summary>
          <div className="px-2 pb-2">
            <JobFilterBar
              compact
              filters={todayFilters}
              onChange={setTodayFilters}
              onReset={() => setTodayFilters({ ...EMPTY_JOB_FILTERS })}
              resultCount={filteredTodayJobs.length}
              totalCount={todayJobs.length}
              invalidSalary={hasInvalidSalaryRange(todayFilters)}
              cityOptions={todayCityOptions}
            />
          </div>
        </details>

        {filteredTodayJobs.length ? (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {filteredTodayJobs.map(job => {
              const isSelected = selected.includes(job.id)
              return (
                <div
                  key={job.id}
                  className={cn(
                    'rounded-xl border p-4 transition-colors',
                    isSelected ? 'border-primary bg-secondary/35' : 'border-card-border bg-surface',
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-foreground">
                        <span className="truncate">
                          {job.company}｜{job.title}
                        </span>
                        <OutsourcingBadge job={job} />
                      </div>
                      <div className="mt-1 text-xs text-muted">{jobSubtitle(job)}</div>
                    </div>
                    <input
                      type="checkbox"
                      aria-label={`选择 ${job.company} ${job.title}`}
                      checked={isSelected}
                      onChange={() =>
                        setSelected(prev =>
                          prev.includes(job.id) ? prev.filter(id => id !== job.id) : [...prev, job.id],
                        )
                      }
                      className="mt-1 h-4 w-4 accent-primary"
                    />
                  </div>
                  <p className="mt-2.5 line-clamp-2 text-xs leading-5 text-muted">
                    {job.score_reason || job.greeting || '等待继续推进。'}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button variant="secondary" size="sm" onClick={() => setSelectedJob(job)}>
                      <Eye className="mr-1.5 h-3.5 w-3.5" />
                      查看详情
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!job.url}
                      onClick={() => window.open(job.url, '_blank', 'noopener,noreferrer')}
                    >
                      <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                      岗位链接
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => void rejectSelectedJobs([job.id])}>
                      <XCircle className="mr-1.5 h-3.5 w-3.5" />
                      放弃
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : todayJobs.length ? (
          <div className="rounded-xl border border-dashed border-card-border bg-surface p-6 text-center text-sm text-muted">
            <p>没有符合当前筛选条件的待确认岗位</p>
            <Button
              className="mt-3"
              variant="secondary"
              size="sm"
              onClick={() => setTodayFilters({ ...EMPTY_JOB_FILTERS })}
            >
              重置筛选
            </Button>
          </div>
        ) : (
          <p className="py-3 text-center text-xs text-muted">当前暂无待确认岗位。</p>
        )}
      </section>

      <JobDetailDrawer
        job={selectedJob}
        onClose={() => setSelectedJob(null)}
        onChanged={() => void refresh()}
      />

      <CollectJobsDialog
        open={collectDialogOpen}
        mode={collectDialogMode}
        activeTask={activeTask && (activeTask.mode === 'collect' || activeTask.mode === 'full') ? activeTask : null}
        onClose={() => setCollectDialogOpen(false)}
        onStart={startCollection}
      />
    </div>
  )
}
