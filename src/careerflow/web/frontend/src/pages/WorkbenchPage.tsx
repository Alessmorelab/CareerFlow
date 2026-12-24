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
  Pencil,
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
import { ResumeTuner } from '@/components/resume/ResumeTuner'
import { JobDetailDrawer } from '@/components/jobs/JobDetailDrawer'
import { TaskPipelineCard } from '@/components/workbench/TaskPipelineCard'
import { GreetingReviewCard } from '@/components/workbench/GreetingReviewCard'
import { HeldBackJobs } from '@/components/workbench/HeldBackJobs'
import { SendBlockNotice } from '@/components/workbench/SendBlockNotice'
import { PreflightPanel } from '@/components/workbench/PreflightPanel'
import { SetupChecklist } from '@/components/workbench/SetupChecklist'
import { ApplicationNews } from '@/components/applications/ApplicationNews'
import { useHealth } from '@/hooks/useHealth'
import { useWorkbenchStream } from '@/hooks/useWorkbenchStream'
import { CONFIG_SAVED_EVENT } from '@/hooks/useBlockedCompanies'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { describeDelivery, describeDeliveryOutcome } from '@/lib/delivery'
import { describeGreetTaskOutcome } from '@/lib/greetTask'
import { explainSendBlock, sendBlockFromError } from '@/lib/sendBlock'
import { resolveTaskStage } from '@/lib/taskStage'
import {
  EMPTY_JOB_FILTERS,
  filterJobs,
  hasInvalidSalaryRange,
  jobCityBaseName,
  useDebouncedValue,
  type JobFilters,
} from '@/lib/jobFilters'
import { reasonLabel } from '@/lib/reasons'
import { getStatusLabel } from '@/lib/status'
import {
  SUPPORTED_PLATFORMS,
  getPlatformBadgeClassName,
  getPlatformLabel,
  getPlatformShortLabel,
  isReadonlyPlatform,
  isSupportedPlatform,
  platformSupportsAutoDeliver,
  platformSupportsAutoResume,
  platformSupportsManualSent,
  platformUsesGreetings,
  safePlatformUrl,
  type PlatformId,
} from '@/lib/platforms'
import { segmentedItem, segmentedTrack } from '@/components/ui/segmented'
import { cn } from '@/lib/utils'
import { confirmAction, toast } from '@/store/useAppStore'
import type {
  ActivityData,
  HeldBackJob,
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
  { mode: 'monitor', title: '单独监测', description: '持续检查 HR 回复、简历请求和投递进度' },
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

function preflightProblems(checks: PreflightCheck[]) {
  return checks
    .filter(check => check.status === 'error')
    .map(check => [check.message, check.detail].filter(Boolean).join('：'))
    .join('；')
}

function scoreTone(score: number) {
  if (!score) return 'text-muted'
  if (score >= 80) return 'text-primary'
  if (score >= 60) return 'text-foreground'
  return 'text-muted'
}

function jobMeta(job: Job) {
  return [job.salary, job.city, job.hr_active || '活跃度未知', getStatusLabel(job.status)].filter(Boolean)
}

function resolveConfiguredPlatforms(config: Record<string, any> | null | undefined): PlatformId[] {
  if (!config || typeof config !== 'object') return ['boss']
  const configuredPlatforms =
    config.platforms && typeof config.platforms === 'object' ? config.platforms : {}
  const enabledPlatforms = SUPPORTED_PLATFORMS.filter(platform => {
    const entry = configuredPlatforms[platform]
    if (entry && typeof entry === 'object' && typeof entry.enabled === 'boolean') {
      return entry.enabled
    }
    return platform === 'boss'
  })
  const rawOrder: PlatformId[] = Array.isArray(config.collection?.default_order)
    ? config.collection.default_order.filter(isSupportedPlatform)
    : ['boss']
  const filteredOrder = rawOrder.filter((platform: PlatformId) => enabledPlatforms.includes(platform))
  if (filteredOrder.length > 0) return filteredOrder
  return enabledPlatforms.length > 0 ? enabledPlatforms : ['boss']
}

async function parsePreflightResponse(res: Response) {
  const rawText = await res.text()
  let data: { ok?: boolean; messages?: unknown; checks?: unknown; error?: string } = {}
  try {
    data = rawText ? JSON.parse(rawText) : {}
  } catch {
    const message = '没有拿到检查结果'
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
  if (!res.ok && !hasActionable && messages.length === 0) messages.push('检查没有完成')
  if (!data.ok && !hasActionable && messages.length === 0) messages.push('检查没有通过，但没有返回原因')
  if ((!res.ok || !data.ok) && !hasActionable && messages.length > 0) {
    checks.push(
      ...messages.map((message, index) => ({
        id: `legacy-${index}`,
        title: '启动检查',
        status: 'error' as const,
        message,
        detail: !res.ok ? '请确认 CareerFlow 还在运行，然后重新检查。' : '',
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
  const [preflightNotice, setPreflightNotice] = useState('')
  const [setupReady, setSetupReady] = useState(false)
  const [selectedJob, setSelectedJob] = useState<Job | null>(null)
  const [tuningJobId, setTuningJobId] = useState('')
  const [modePending, setModePending] = useState<WorkbenchMode | null>(null)
  const [sendingGreetingIds, setSendingGreetingIds] = useState<Set<string>>(new Set())
  const [busyGreetingIds, setBusyGreetingIds] = useState<Set<string>>(new Set())
  const [confirmedDeliveryIds, setConfirmedDeliveryIds] = useState<Set<string>>(new Set())
  const [todayFilters, setTodayFilters] = useState<JobFilters>({ ...EMPTY_JOB_FILTERS })
  const [statsScope, setStatsScope] = useState<StatsScope>('today')
  const [decidingIds, setDecidingIds] = useState<Set<string>>(new Set())
  const [collectDialogOpen, setCollectDialogOpen] = useState(false)
  const [collectDialogMode, setCollectDialogMode] = useState<'collect' | 'full'>('collect')
  const [preflightRunning, setPreflightRunning] = useState(false)
  const [generatingGreetings, setGeneratingGreetings] = useState(false)
  const startedGreetTaskIdRef = useRef<string | null>(null)
  const startedDeliveryIdRef = useRef<string | null>(null)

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
  const todayJobsById = useMemo(() => new Map(todayJobs.map(job => [job.id, job])), [todayJobs])
  const actionableSelected = useMemo(
    () => selected.filter(id => visibleJobIds.has(id)),
    [selected, visibleJobIds],
  )
  const deliverableSelected = useMemo(
    () =>
      actionableSelected.filter(id =>
        platformSupportsAutoDeliver(todayJobsById.get(id)?.source_platform),
      ),
    [actionableSelected, todayJobsById],
  )
  const greetableSelected = useMemo(
    () => actionableSelected.filter(id => platformUsesGreetings(todayJobsById.get(id)?.source_platform)),
    [actionableSelected, todayJobsById],
  )

  // 列表先隐藏刚确认的岗位；这一批处理完后以服务器为准，没投出去的会重新出现。
  const delivering = activeTask?.stage === 'greeting' || activeTask?.stage === 'delivering'
  const wasDeliveringRef = useRef(false)
  useEffect(() => {
    // 用户在这里点了发送：无论发没发出去，这一批结束时都要说清结果。
    const startedId = startedDeliveryIdRef.current
    const task = activeTask?.id === startedId ? activeTask : lastTask?.id === startedId ? lastTask : null
    if (task && ((wasDeliveringRef.current && !delivering) || TERMINAL_TASK_STATUSES.has(task.status))) {
      startedDeliveryIdRef.current = null
      const outcome = describeDeliveryOutcome(task)
      toast[outcome.kind](outcome.title, outcome.detail)
    }
    if (wasDeliveringRef.current && !delivering) {
      setConfirmedDeliveryIds(new Set())
      void refresh()
    }
    wasDeliveringRef.current = delivering
  }, [activeTask, lastTask, delivering, refresh])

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
  const reviewedGreetingJobs = pendingGreetingJobs.filter(
    job => job.greeting_selection !== 'pending' && platformSupportsAutoDeliver(job.source_platform),
  )
  const pendingGreetingReviewCount = pendingGreetingJobs.filter(
    job => job.greeting_selection === 'pending' && platformSupportsAutoDeliver(job.source_platform),
  ).length
  const retryableSendErrors = workbench.send_errors.filter(job =>
    platformSupportsAutoDeliver(job.source_platform),
  )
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
    return data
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
      setPreflightNotice('')
      const preflight = await runPreflight(mode)
      if (!preflight.ok) {
        toast.warning('还不能开始', preflightProblems(preflight.checks))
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
      const { ok } = await runPreflight(preflightMode)
      if (ok) toast.success('检查通过')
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
      let targetMode: WorkbenchMode = 'full'
      let notice = ''
      try {
        const configRes = await fetch('/api/config', { cache: 'no-store' })
        if (configRes.ok) {
          const config = await configRes.json()
          const configuredPlatforms = resolveConfiguredPlatforms(config)
          const hasDeliverable = configuredPlatforms.some(platform => platformSupportsAutoDeliver(platform))
          if (!hasDeliverable) {
            targetMode = 'collect'
            notice = '当前仅启用了只读采集平台，已自动按「单独采集」模式检查运行环境（全流程只支持 BOSS 直聘和实习僧）。'
          }
        }
      } catch {
        // Fall back to full mode when config cannot be read.
      }
      setPreflightNotice(notice)
      const { ok } = await runPreflight(targetMode)
      if (ok) {
        if (targetMode === 'collect') {
          toast.success('检查通过', '可以开始单独采集。全流程只支持 BOSS 直聘和实习僧。')
        } else {
          toast.success('检查通过', '可以开始任务了。')
        }
      }
    } catch {
      toast.error('检查失败', '请确认 CareerFlow 本地服务仍在运行。')
    } finally {
      setPreflightRunning(false)
    }
  }

  const startCollection = async (options: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> => {
    const mode = collectDialogMode
    setModePending(mode)
    setPreflightNotice('')
    try {
      const preflight = await runPreflight(mode, options)
      if (!preflight.ok) {
        return { ok: false, error: `还不能开始。${preflightProblems(preflight.checks)}` }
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

  /** 点发送时再确认一次：页面上的提示可能是半分钟前的。 */
  const currentSendBlock = async () => {
    if (!workbench.send_block) return null
    await refresh()
    return queryClient.getQueryData<WorkbenchData>(queryKeys.workbench)?.send_block ?? null
  }

  const confirmDeliver = async (ids: string[]) => {
    const deliverableIds = ids.filter(id => {
      const job = todayJobsById.get(id)
      return !job || platformSupportsAutoDeliver(job.source_platform)
    })
    if (!deliverableIds.length) {
      toast.warning('所选岗位均为只读平台', '请在原平台手动投递后点击“标记已投”。')
      return
    }
    // 全流程在等这次确认才能往下走，所以仍然受理：招呼语先写好，到时间再发。
    const confirmsFullRun =
      activeTask?.mode === 'full' &&
      activeTask.status === 'running' &&
      ['preflight', 'collecting', 'scoring'].includes(resolveTaskStage(activeTask))
    const block = await currentSendBlock()
    if (block && !confirmsFullRun) {
      await explainSendBlock(block, navigate)
      return
    }
    const confirmed = await confirmAction({
      title: block ? `先准备 ${deliverableIds.length} 个岗位` : `确认投递 ${deliverableIds.length} 个岗位`,
      description: block
        ? `${block.message}\n\n这次只生成招呼语，不会发送；全流程会继续运行。`
        : describeDelivery(deliverableIds.map(id => todayJobsById.get(id)), deliverableIds.length),
      confirmText: block ? '先准备' : '确认投递',
    })
    if (!confirmed) return
    try {
      const data = await apiClient.post<{ id?: string; already_queued_count?: number; queued_count?: number }>(
        '/api/workbench/deliver',
        { job_ids: deliverableIds },
        { silent: true, errorMessage: '投递失败' },
      )
      startedDeliveryIdRef.current = data?.id ?? null
      if (!deliverableIds.some(id => workbench.send_errors.some(job => job.id === id))) {
        setConfirmedDeliveryIds(prev => new Set([...prev, ...deliverableIds]))
      }
      setSelected(prev => prev.filter(id => !deliverableIds.includes(id)))
      await refresh()
      toast.success(
        data?.already_queued_count === deliverableIds.length
          ? `所选 ${deliverableIds.length} 个岗位已在发送队列中`
          : data?.queued_count
            ? `已追加 ${data.queued_count} 个岗位到发送队列`
            : block
              ? `正在为 ${deliverableIds.length} 个岗位准备招呼语`
              : `开始投递 ${deliverableIds.length} 个岗位`,
        block ? block.message : '岗位会逐个投递，结束后会告诉你结果。',
      )
    } catch (err) {
      const refused = sendBlockFromError(err)
      if (refused) await explainSendBlock(refused, navigate)
      else toast.error(err instanceof Error ? err.message : '投递失败')
    }
  }

  const markManuallySent = async (job: Job) => {
    if (!platformSupportsManualSent(job.source_platform)) return
    const platformLabel = getPlatformLabel(job.source_platform)
    const confirmed = await confirmAction({
      title: `标记为已投递（${platformLabel}）`,
      description: `请确认你已在 ${platformLabel} 手动完成该岗位的投递。此操作仅更新 CareerFlow 本地状态，不会向平台发送任何内容。`,
      confirmText: '确认已投递',
    })
    if (!confirmed) return
    try {
      const result = await apiClient.post<{ affected_count?: number }>(
        '/api/jobs/manual-sent',
        { job_ids: [job.id], confirmed: true },
        { silent: true, errorMessage: '标记已发送失败' },
      )
      setConfirmedDeliveryIds(prev => new Set([...prev, job.id]))
      setSelected(prev => prev.filter(id => id !== job.id))
      await refresh()
      void queryClient.invalidateQueries({ queryKey: queryKeys.jobDetail(job.id) })
      toast.success(
        result?.affected_count
          ? `已将 ${platformLabel} 岗位标记为“已发送”`
          : '该岗位此前已标记为“已发送”',
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '标记失败')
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

  const decideHeldBack = async (job: HeldBackJob, accept: boolean) => {
    setDecidingIds(prev => new Set([...prev, job.id]))
    try {
      await apiClient.post(
        '/api/jobs/status',
        { job_ids: [job.id], status: accept ? 'ready' : 'skipped' },
        { silent: true, errorMessage: '保存失败' },
      )
      await refresh()
      void queryClient.invalidateQueries({ queryKey: queryKeys.jobDetail(job.id) })
      toast.success(accept ? '已加入待确认投递' : '已跳过', `${job.company}｜${job.title}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败')
    } finally {
      setDecidingIds(prev => new Set([...prev].filter(id => id !== job.id)))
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
    const sendJobs = [...pendingGreetingJobs, ...workbench.send_errors].filter(job => ids.includes(job.id))
    const onlyGreetings = sendJobs.every(job => platformUsesGreetings(job.source_platform))
    const block = await currentSendBlock()
    if (block) {
      await explainSendBlock(block, navigate)
      return
    }
    const names = sendJobs.map(job => `${job.company}｜${job.title}`)
    const confirmed = await confirmAction({
      title: !onlyGreetings
        ? `重新投递 ${ids.length} 个岗位`
        : names.length === 1
          ? `发送给 ${names[0]}`
          : `发送 ${ids.length} 条招呼语`,
      description: !onlyGreetings
        ? describeDelivery(sendJobs, ids.length)
        : names.length === 1
          ? `将在 BOSS 直聘发送以下内容，发出后不能撤回：\n\n${sendJobs[0].greeting}`
          : `将在 BOSS 直聘逐个发送，发出后不能撤回：\n\n${names.join('\n')}`,
      confirmText: onlyGreetings ? '立即发送' : '重新投递',
    })
    if (!confirmed) return
    setSendingGreetingIds(prev => new Set([...prev, ...ids]))
    try {
      const data = await apiClient.post<{ id?: string; already_queued_count?: number; queued_count?: number }>(
        '/api/workbench/deliver',
        { job_ids: ids, direct_send: true },
        { silent: true, errorMessage: '发送失败' },
      )
      startedDeliveryIdRef.current = data?.id ?? null
      await refresh()
      toast.success(
        data?.already_queued_count === ids.length
          ? `所选 ${ids.length} 个岗位已在发送队列中`
          : data?.queued_count
            ? `已追加 ${data.queued_count} 个岗位到发送队列`
            : onlyGreetings
              ? `开始发送 ${ids.length} 条招呼语`
              : `开始投递 ${ids.length} 个岗位`,
        '会逐个进行，结束后会告诉你结果。',
      )
    } catch (err) {
      const refused = sendBlockFromError(err)
      if (refused) await explainSendBlock(refused, navigate)
      else toast.error(err instanceof Error ? err.message : '发送失败')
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
    <div className="mx-auto max-w-6xl space-y-12 pb-16">
      {/* Safety Lock Banner */}
      {health?.safety_lock?.locked && (
        <section
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-warning-soft px-5 py-4 text-warning-strong"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <div className="text-sm font-semibold">平台风控冷却中，自动任务已暂停</div>
              <p className="mt-0.5 text-xs leading-5">
                触发原因：{reasonLabel(health.safety_lock.reason) || '访问太频繁或需要验证码'}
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
        <section aria-label="快速上手" className="rounded-2xl border border-card-border bg-card shadow-card p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-[19px] font-semibold leading-7 tracking-tight text-foreground">{setupReady ? '都准备好了，可以开始了' : '第一次用？先做完这五步'}</h2>
              <p className="mt-1 text-sm leading-6 text-muted">
                {setupReady
                  ? '先用下面的“单独采集”试一小批岗位。采集和评分不会投递，发送前都会先问你。'
                  : '做完一步会自动打勾。所有数据都保存在这台电脑上。'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => window.dispatchEvent(new Event(START_ONBOARDING_EVENT))}
              >
                跟着引导走一遍
              </Button>
              <Button
                data-tour="check-preflight"
                variant="secondary"
                size="sm"
                onClick={() => void runStandalonePreflight()}
                disabled={preflightRunning || Boolean(modePending)}
              >
                <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                {preflightRunning ? '检查中…' : '检查运行环境'}
              </Button>
            </div>
          </div>
          <SetupChecklist onReady={setSetupReady} />
          {preflightChecks.some(check => check.status !== 'pass') ? (
            <PreflightPanel
              checks={preflightChecks}
              checking={preflightRunning || Boolean(modePending)}
              onRetry={() => void retryPreflight()}
              notice={preflightNotice}
            />
          ) : preflightNotice ? (
            <p role="status" className="mt-4 rounded-2xl bg-foreground/[0.05] px-4 py-3 text-[13px] leading-5 text-muted">
              {preflightNotice}
            </p>
          ) : null}
        </section>
      )}

      {/* Primary Action & Structured Task Pipeline Card */}
      <section>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[19px] font-semibold leading-7 tracking-tight text-foreground">任务</h2>
            <p className="mt-0.5 text-sm text-muted">
              {activeTask ? `正在运行：${activeTask.label}` : '当前没有任务在运行'}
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
              {preflightRunning ? '检查中…' : '检查运行环境'}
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

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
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
                  'group flex items-center justify-between gap-4 rounded-2xl border bg-card p-5 text-left shadow-card transition-[border-color,box-shadow,transform] duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  isActive
                    ? 'border-primary-solid text-foreground ring-1 ring-inset ring-primary-solid'
                    : disabled
                      ? 'cursor-not-allowed border-card-border text-muted opacity-55'
                      : 'border-card-border text-foreground hover:shadow-float motion-safe:active:scale-[0.985]',
                )}
              >
                <span className="min-w-0">
                  <span className="block text-[17px] font-semibold leading-6">
                    {modePending === item.mode
                      ? isActive
                        ? '正在停止…'
                        : '正在启动…'
                      : isActive
                        ? `${item.title}中`
                        : item.title}
                  </span>
                  <span className="mt-1 block text-[13px] leading-5 text-muted">{item.description}</span>
                </span>
                <span
                  className={cn(
                    'flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors',
                    isActive || item.mode === 'full'
                      ? 'bg-primary-solid text-primary-foreground'
                      : 'bg-secondary text-accent-foreground group-hover:bg-primary-solid group-hover:text-primary-foreground',
                  )}
                >
                  {isActive ? <Square className="h-3.5 w-3.5 fill-current" /> : <Play className="ml-0.5 h-4 w-4 fill-current" />}
                </span>
              </button>
            )
          })}
        </div>

        {!showGettingStarted && (
          preflightChecks.some(check => check.status !== 'pass') ? (
            <PreflightPanel
              checks={preflightChecks}
              checking={Boolean(modePending) || preflightRunning}
              onRetry={() => void retryPreflight()}
              notice={preflightNotice}
            />
          ) : preflightNotice ? (
            <p role="status" className="mt-4 rounded-2xl bg-foreground/[0.05] px-4 py-3 text-[13px] leading-5 text-muted">
              {preflightNotice}
            </p>
          ) : null
        )}

        {error && (
          <div role="alert" className="mt-4 rounded-2xl bg-danger-soft px-5 py-3.5 text-sm text-danger-strong">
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

      <ApplicationNews />

      {/* KPIs + Conversion Funnel */}
      {!showGettingStarted && <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[19px] font-semibold leading-7 tracking-tight text-foreground">进度</h2>
          <div className={segmentedTrack}>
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
                aria-pressed={statsScope === option.value}
                className={segmentedItem(statsScope === option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-hidden rounded-2xl border border-card-border bg-card shadow-card">
          <div className="grid grid-cols-2 divide-card-border sm:grid-cols-5 sm:divide-x">
            {KPI_ITEMS.map(item => {
              const value = item.current ? workbench.pending_confirmation.length : selectedFunnel[item.key] || 0
              const supportingText = item.current
                ? '实时待确认队列'
                : `${statsScope === 'today' ? '累计' : '今日'} ${alternateFunnel[item.key] || 0}`
              return (
                <div key={item.key} className="px-5 py-5">
                  <div className="text-[13px] text-muted">
                    {statsScope === 'today' ? item.todayLabel : item.totalLabel}
                  </div>
                  <div
                    className={`mt-1.5 text-[34px] font-semibold leading-10 tracking-tight tabular-nums ${
                      item.current && value > 0 ? 'text-warning-strong' : 'text-foreground'
                    }`}
                  >
                    {value}
                  </div>
                  <div className="mt-0.5 text-xs text-muted">{supportingText}</div>
                </div>
              )
            })}
          </div>

          {/* Visual Conversion Funnel Bar */}
          <div className="border-t border-card-border px-5 py-5" aria-label="转化漏斗">
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-5">
              {FUNNEL_STAGES.map((stage, index) => {
                const count = selectedFunnel[stage.key] || 0
                const prevCount = index > 0 ? selectedFunnel[FUNNEL_STAGES[index - 1].key] || 0 : 0
                const rate = index > 0 && prevCount > 0 ? Math.min(100, Math.round((count / prevCount) * 100)) : null
                const widthPercent = Math.max(count > 0 ? 8 : 0, Math.round((count / maxFunnelVal) * 100))
                return (
                  <div key={stage.key} className="space-y-1.5">
                    <div className="flex items-baseline justify-between text-xs">
                      <span className="font-medium text-muted">{stage.label}</span>
                      <span className="font-semibold tabular-nums text-foreground">{count}</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-surface-muted">
                      <div
                        className="h-full rounded-full bg-primary transition-[width] duration-500"
                        style={{ width: `${widthPercent}%` }}
                      />
                    </div>
                    <div className="text-xs tabular-nums text-muted">
                      {rate !== null ? `上一步的 ${rate}%` : index === 0 ? '起点' : '—'}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </section>}

      {/* HR Resume Requests Queue */}
      <section>
        <details className="group" open={workbench.needs_resume.length > 0}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
            <h2 className="flex items-baseline gap-2 text-[19px] font-semibold leading-7 tracking-tight text-foreground">
              HR 要简历
              <span className="text-sm font-normal tabular-nums text-muted">
                {workbench.needs_resume.length ? workbench.needs_resume.length : '无'}
              </span>
            </h2>
            <ChevronDown className="h-4 w-4 shrink-0 text-muted transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-1 flex items-center justify-between gap-2">
            <p className="text-sm text-muted">先微调简历并下载，到原平台发给 HR，再回来点“标记已发送”。</p>
            <Button variant="ghost" size="sm" onClick={() => navigate('/outreach')}>
              去沟通页
            </Button>
          </div>
          {workbench.needs_resume.length > 0 && (
            <div className="mt-4 divide-y divide-card-border rounded-2xl border border-card-border bg-card shadow-card px-5">
              {workbench.needs_resume.slice(0, 6).map(job => {
                const isReadonly = isReadonlyPlatform(job.source_platform)
                const canResumeSend = platformSupportsAutoResume(job.source_platform)
                const targetUrl = safePlatformUrl(job.url, job.source_platform)
                return (
                  <div key={job.id} className="flex flex-wrap items-center justify-between gap-2 py-3.5">
                    <span className="flex min-w-0 flex-wrap items-center gap-2 text-[15px] font-medium text-foreground">
                      <span>
                        {job.company}｜{job.title}
                      </span>
                      {isReadonly && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${getPlatformBadgeClassName(job.source_platform)}`}
                        >
                          {getPlatformShortLabel(job.source_platform)} · 只读
                        </span>
                      )}
                      <OutsourcingBadge job={job} />
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!targetUrl}
                        onClick={() => targetUrl && window.open(targetUrl, '_blank', 'noopener,noreferrer')}
                      >
                        <ExternalLink className="mr-1 h-3.5 w-3.5" />
                        打开岗位
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setTuningJobId(job.id)}>
                        <Pencil className="mr-1 h-3.5 w-3.5" />
                        微调简历
                      </Button>
                      {job.resume_path && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => window.open(`/api/jobs/${job.id}/resume/download`, '_blank')}
                        >
                          <Download className="mr-1 h-3.5 w-3.5" />
                          下载简历
                        </Button>
                      )}
                      {canResumeSend && (
                        <Button variant="secondary" size="sm" onClick={() => void markResumeSent(job)}>
                          标记已发送
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </details>
      </section>

      {workbench.send_errors.length + pendingGreetingJobs.length + todayJobs.length > 0 && (
        <SendBlockNotice block={workbench.send_block} quota={workbench.send_quota} />
      )}

      {/* Send Errors Retry Queue */}
      {workbench.send_errors.length > 0 && (
        <section>
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="flex items-baseline gap-2 text-[19px] font-semibold leading-7 tracking-tight text-danger-strong">
                发送失败
                <span className="text-sm font-normal tabular-nums">{workbench.send_errors.length}</span>
              </h2>
              <p className="mt-0.5 text-sm text-muted">这些岗位没有投出去，原因写在下面。可以重试，或者放弃已经失效的岗位。</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={
                  retryableSendErrors.length === 0 ||
                  retryableSendErrors.some(job => sendingGreetingIds.has(job.id))
                }
                onClick={() => void sendReadyGreetings(retryableSendErrors.map(job => job.id))}
              >
                {retryableSendErrors.some(job => sendingGreetingIds.has(job.id))
                  ? '重新发送中…'
                  : `重试全部 ${retryableSendErrors.length} 个`}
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
          <div className="divide-y divide-card-border rounded-2xl border border-card-border bg-card shadow-card">
            {workbench.send_errors.map(job => {
              const isReadonly = isReadonlyPlatform(job.source_platform)
              return (
              <div key={job.id} className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-foreground">
                      <span>
                        {job.company}｜{job.title}
                      </span>
                      {isReadonly && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${getPlatformBadgeClassName(job.source_platform)}`}
                        >
                          {getPlatformShortLabel(job.source_platform)} · 只读
                        </span>
                      )}
                      <OutsourcingBadge job={job} />
                    </div>
                    <div className="mt-1 text-sm text-danger-strong">
                      {job.last_error || '发送失败，原因未知'}
                    </div>
                  </div>
                </div>
                {platformUsesGreetings(job.source_platform) && (
                  <p className="mt-2 line-clamp-2 text-sm leading-6 text-muted">
                    {job.greeting || '招呼语已生成，等待重新发送。'}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  {!isReadonly && (
                    <Button
                      size="sm"
                      disabled={sendingGreetingIds.has(job.id)}
                      onClick={() => void sendReadyGreetings([job.id])}
                    >
                      {sendingGreetingIds.has(job.id) ? '重试中…' : platformUsesGreetings(job.source_platform) ? '重新发送' : '重新投递'}
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" onClick={() => void rejectSelectedJobs([job.id])}>
                    放弃
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedJob(job)}>
                    <Eye className="mr-1.5 h-3.5 w-3.5" />
                    查看详情
                  </Button>
                </div>
              </div>
              )
            })}
          </div>
        </section>
      )}

      {/* Pending Greetings Review Queue */}
      {pendingGreetingJobs.length > 0 && (
        <section>
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="flex items-baseline gap-2 text-[19px] font-semibold leading-7 tracking-tight text-foreground">
                待发送招呼语
                <span className="text-sm font-normal tabular-nums text-muted">{pendingGreetingJobs.length}</span>
              </h2>
              <p className="mt-0.5 text-sm text-muted">
                {pendingGreetingReviewCount > 0
                  ? '有润色版的先选一个版本，也可以自己改。点发送后才会发给 HR。'
                  : '发送前可以再改。点发送后才会发给 HR。'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {pendingGreetingReviewCount > 0 && (
                <span className="text-sm text-warning-strong">还有 {pendingGreetingReviewCount} 条没选版本</span>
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
                {pendingGreetingReviewCount > 0
                  ? `发送选好的 ${reviewedGreetingJobs.length} 条`
                  : `发送全部 ${reviewedGreetingJobs.length} 条`}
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
          <div className="divide-y divide-card-border rounded-2xl border border-card-border bg-card shadow-card px-5">
            {pendingGreetingJobs.map(job => (
              <GreetingReviewCard
                key={job.id}
                job={job}
                busy={sendingGreetingIds.has(job.id) || Boolean(job.greeting_activity)}
                onBusyChange={onGreetingBusyChange}
                onSelect={(selection, greeting) => selectGreeting(job, selection, greeting)}
                onSend={() => void sendReadyGreetings([job.id])}
                onMarkManuallySent={
                  platformSupportsManualSent(job.source_platform)
                    ? () => void markManuallySent(job)
                    : undefined
                }
                onReject={() => void rejectSelectedJobs([job.id])}
                onDetail={() => setSelectedJob(job)}
              />
            ))}
          </div>
        </section>
      )}

      <HeldBackJobs
        jobs={workbench.held_back}
        busyIds={decidingIds}
        onDecide={(job, accept) => void decideHeldBack(job, accept)}
        onDetail={setSelectedJob}
      />

      {/* Pending Confirmation Queue */}
      <section>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="flex items-baseline gap-2 text-[19px] font-semibold leading-7 tracking-tight text-foreground">
              待确认投递
              <span className="text-sm font-normal tabular-nums text-muted">{todayJobs.length}</span>
            </h2>
            <p className="mt-0.5 text-sm text-muted">勾选想投的岗位，确认后逐个慢慢投递。BOSS 会先发招呼语，实习僧直接投你存在平台上的简历。</p>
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
              disabled={generatingGreetings || greetTaskRunning || !greetableSelected.length}
              title={
                actionableSelected.length > 0 && !greetableSelected.length ? '实习僧直接投简历，不需要招呼语' : undefined
              }
              onClick={() => void generateGreetings(greetableSelected)}
            >
              {generatingGreetings || greetTaskRunning
                ? '生成中…'
                : `生成招呼语 (${greetableSelected.length})`}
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
              disabled={!deliverableSelected.length}
              title={
                actionableSelected.length > 0 && !deliverableSelected.length
                  ? '所选岗位均为只读平台，不支持自动投递'
                  : undefined
              }
              onClick={() => void confirmDeliver(deliverableSelected)}
            >
              投递已选 ({deliverableSelected.length})
            </Button>
          </div>
        </div>

        <details className="group mb-2">
          <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 py-1.5 text-sm [&::-webkit-details-marker]:hidden">
            <span className="flex items-center gap-1.5 text-foreground">
              <ChevronDown className="h-3.5 w-3.5 text-muted transition-transform group-open:rotate-180" />
              筛选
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
          <div className="pb-2 pt-1">
            <JobFilterBar
              compact
              showSource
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
          <ul className="divide-y divide-card-border rounded-2xl border border-card-border bg-card shadow-card">
            {filteredTodayJobs.map(job => {
              const isSelected = selected.includes(job.id)
              const isReadonly = isReadonlyPlatform(job.source_platform)
              const targetUrl = safePlatformUrl(job.url, job.source_platform)
              const alreadySent = ['sent', 'replied', 'resume_sent', 'needs_resume', 'follow_up_sent'].includes(
                job.status,
              )
              return (
                <li
                  key={job.id}
                  className={cn(
                    'grid grid-cols-[auto_3rem_minmax(0,1fr)] gap-x-4 gap-y-2 px-5 py-5 transition-colors first:rounded-t-2xl last:rounded-b-2xl md:grid-cols-[auto_3rem_minmax(0,1fr)_auto]',
                    isSelected && 'bg-secondary/60',
                  )}
                >
                  <input
                    type="checkbox"
                    aria-label={`选择 ${job.company} ${job.title}`}
                    checked={isSelected}
                    onChange={() =>
                      setSelected(prev =>
                        prev.includes(job.id) ? prev.filter(id => id !== job.id) : [...prev, job.id],
                      )
                    }
                    className="mt-2 h-[18px] w-[18px]"
                  />
                  <div className="text-right" title="匹配分">
                    <span className={cn('text-[26px] font-semibold leading-8 tracking-tight tabular-nums', scoreTone(job.score))}>
                      {job.score || '—'}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-[15px] font-semibold text-foreground">{job.title}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${getPlatformBadgeClassName(job.source_platform)}`}
                        title={isReadonly ? '只读平台：在原平台手动投递' : undefined}
                      >
                        {getPlatformShortLabel(job.source_platform)}
                        {isReadonly ? '（只读）' : ''}
                      </span>
                      <OutsourcingBadge job={job} />
                    </div>
                    <div className="mt-0.5 flex flex-wrap gap-x-3 text-[13px] text-muted">
                      <span className="text-foreground">{job.company}</span>
                      {jobMeta(job).map(item => (
                        <span key={item}>{item}</span>
                      ))}
                    </div>
                    <p className="mt-2 line-clamp-2 max-w-[72ch] text-sm leading-6 text-muted">
                      {job.score_reason || job.greeting || '还没有评分理由。'}
                    </p>
                  </div>
                  <div className="col-start-3 flex flex-wrap items-start gap-1.5 md:col-start-auto md:justify-end">
                    <Button variant="secondary" size="sm" onClick={() => setSelectedJob(job)}>
                      详情
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!targetUrl}
                      onClick={() => targetUrl && window.open(targetUrl, '_blank', 'noopener,noreferrer')}
                      title="在招聘平台打开"
                    >
                      <ExternalLink className="mr-1 h-3.5 w-3.5" />
                      原帖
                    </Button>
                    {platformSupportsManualSent(job.source_platform) && (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={alreadySent}
                        onClick={() => void markManuallySent(job)}
                      >
                        {alreadySent ? '已投' : '标记已投'}
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => void rejectSelectedJobs([job.id])}>
                      放弃
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        ) : todayJobs.length ? (
          <div className="rounded-2xl border border-dashed border-input p-10 text-center text-sm text-muted">
            <p>筛选条件下没有岗位，放宽条件试试。</p>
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
          <p className="rounded-2xl border border-dashed border-input px-6 py-10 text-center text-sm text-muted">
            没有待确认的岗位。跑一次全流程或单独采集，评分达标的岗位会出现在这里。
          </p>
        )}
      </section>

      {/* 7-day Trend, Top Companies, Recent Activity */}
      {activityData.length > 0 || topCompanies.length > 0 || recentActivity.length > 0 ? (
        <section className="space-y-4">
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


      {tuningJobId && <ResumeTuner jobId={tuningJobId} onClose={() => setTuningJobId('')} />}
      <JobDetailDrawer
        job={selectedJob}
        onClose={() => setSelectedJob(null)}
        onChanged={() => void refresh()}
        onMarkManuallySent={job => markManuallySent(job)}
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
