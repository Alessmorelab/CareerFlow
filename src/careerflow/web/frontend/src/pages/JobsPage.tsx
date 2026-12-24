import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, RefreshCw, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { segmentedItem, segmentedTrack } from '@/components/ui/segmented'
import { JobsTable } from '@/components/dashboard/JobsTable'
import { RecycleBinPanel } from '@/components/dashboard/RecycleBinPanel'
import { ScoreJobsDialog } from '@/components/dashboard/ScoreJobsDialog'
import { TaskScoringProgress } from '@/components/dashboard/ScoringProgress'
import { JobFilterBar } from '@/components/jobs/JobFilterBar'
import { JobDetailDrawer } from '@/components/jobs/JobDetailDrawer'
import { useJobSearch, type JobSortKey, type JobSortOrder } from '@/hooks/useJobSearch'
import { useBlockedCompanies, CONFIG_SAVED_EVENT } from '@/hooks/useBlockedCompanies'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { describeDelivery } from '@/lib/delivery'
import { explainSendBlock, sendBlockFromError } from '@/lib/sendBlock'
import {
  getPlatformLabel,
  isReadonlyPlatform,
  platformSupportsManualSent,
} from '@/lib/platforms'
import { getStatusLabel } from '@/lib/status'
import {
  EMPTY_JOB_FILTERS,
  applyFiltersToSearchParams,
  filtersFromSearchParams,
  hasInvalidSalaryRange,
  type JobFilters,
} from '@/lib/jobFilters'
import { confirmAction, toast, useAppStore } from '@/store/useAppStore'
import type { Job, SendBlock, WorkbenchData } from '@/types/careerflow'

const PAGE_SIZE = 15
const RECYCLE_PAGE_SIZE = 50

const VALID_SORT_KEYS = new Set<JobSortKey>([
  'salary',
  'salary_min_k',
  'salary_max_k',
  'education',
  'score',
  'status',
  'hr_active',
  'hr_active_days',
  'created_at',
  'updated_at',
])

export default function JobsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const activeTab: 'pool' | 'recycle' = searchParams.get('tab') === 'recycle' ? 'recycle' : 'pool'
  const filters = useMemo(() => filtersFromSearchParams(searchParams), [searchParams])
  const sortByParam = searchParams.get('sort_by') as JobSortKey | null
  const sortBy: JobSortKey = sortByParam && VALID_SORT_KEYS.has(sortByParam) ? sortByParam : 'created_at'
  const sortOrder: JobSortOrder = searchParams.get('sort_order') === 'asc' ? 'asc' : 'desc'
  const parsedPage = Number.parseInt(searchParams.get('page') || '1', 10)
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage - 1 : 0

  const selectedIds = useAppStore(state => state.selectedJobIds)
  const setSelectedIds = useAppStore(state => state.setSelectedJobIds)
  const toggleSelected = useAppStore(state => state.toggleSelectedJobId)

  const [detailJob, setDetailJob] = useState<Job | null>(null)
  const [showScoreDialog, setShowScoreDialog] = useState(false)
  const [quickScoring, setQuickScoring] = useState(false)
  const [blockingJobId, setBlockingJobId] = useState<string | null>(null)
  const blockingCompanyRef = useRef(false)
  const [recyclePage, setRecyclePage] = useState(0)
  const [recycleSelectedIds, setRecycleSelectedIds] = useState<string[]>([])
  const [permanentDeleteIds, setPermanentDeleteIds] = useState<string[]>([])
  const [permanentDeleteAcknowledged, setPermanentDeleteAcknowledged] = useState(false)

  const {
    companies: blockedCompanies,
    addCompany: addBlockedCompany,
    refetch: refetchBlockedCompanies,
  } = useBlockedCompanies()

  const {
    items,
    total,
    allTotal,
    cityOptions,
    loading,
    error,
    lastRefreshedAt: jobsRefreshedAt,
    refresh: refreshJobs,
  } = useJobSearch(filters, page, PAGE_SIZE, sortBy, sortOrder, activeTab === 'pool')

  // Lightweight cached read of workbench state (shared cache, no duplicate polling storm)
  const workbenchQuery = useQuery<WorkbenchData>({
    queryKey: queryKeys.workbench,
    queryFn: () => apiClient.get<WorkbenchData>('/api/workbench', { silent: true }),
    staleTime: 5000,
    refetchInterval: 10000,
  })
  const activeTask = workbenchQuery.data?.active_task ?? workbenchQuery.data?.task ?? null
  const lastTask = workbenchQuery.data?.last_task ?? null
  const deliveryTask =
    activeTask?.mode === 'deliver'
      ? activeTask
      : lastTask?.mode === 'deliver'
        ? lastTask
        : null

  // Lazy-loaded Recycle Bin: ZERO network calls until user explicitly selects the recycle tab!
  const recycleQuery = useQuery<{ items: Job[]; total: number }>({
    queryKey: queryKeys.recycleBin(recyclePage, RECYCLE_PAGE_SIZE),
    enabled: activeTab === 'recycle',
    queryFn: async () => {
      const res = await apiClient.raw(
        `/api/jobs?deleted=only&limit=${RECYCLE_PAGE_SIZE}&offset=${recyclePage * RECYCLE_PAGE_SIZE}`,
        { silent: true, errorMessage: '读取回收站失败' },
      )
      const data = await res.json()
      const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : []
      const headerTotal = Number(res.headers.get('X-Total-Count'))
      const resolvedTotal = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : list.length
      return { items: list as Job[], total: resolvedTotal }
    },
  })

  const recycleJobs = recycleQuery.data?.items ?? []

  useEffect(() => {
    const handleConfigSaved = () => {
      void refetchBlockedCompanies()
      setSelectedIds([])
      refreshJobs()
    }
    window.addEventListener(CONFIG_SAVED_EVENT, handleConfigSaved)
    return () => window.removeEventListener(CONFIG_SAVED_EVENT, handleConfigSaved)
  }, [refetchBlockedCompanies, refreshJobs, setSelectedIds])

  const syncUrl = useCallback(
    (
      nextFilters: JobFilters,
      overrides?: { sortBy?: JobSortKey; sortOrder?: JobSortOrder; page?: number; tab?: 'pool' | 'recycle' },
    ) => {
      const next = applyFiltersToSearchParams(nextFilters, {
        sortBy: overrides?.sortBy ?? sortBy,
        sortOrder: overrides?.sortOrder ?? sortOrder,
        page: overrides?.page ?? page,
        tab: overrides?.tab ?? activeTab,
      })
      setSearchParams(next, { replace: true })
    },
    [activeTab, page, setSearchParams, sortBy, sortOrder],
  )

  const handleFiltersChange = (nextFilters: JobFilters) => {
    syncUrl(nextFilters, { page: 0 })
  }

  const handleResetFilters = () => {
    syncUrl({ ...EMPTY_JOB_FILTERS }, { page: 0 })
  }

  const handleSortChange = (nextSortBy: JobSortKey) => {
    if (nextSortBy === sortBy) {
      syncUrl(filters, { sortOrder: sortOrder === 'asc' ? 'desc' : 'asc', page: 0 })
      return
    }
    const defaultOrder: JobSortOrder =
      nextSortBy === 'score' || nextSortBy === 'created_at' || nextSortBy === 'updated_at' ? 'desc' : 'asc'
    syncUrl(filters, { sortBy: nextSortBy, sortOrder: defaultOrder, page: 0 })
  }

  const handlePageChange = (nextPage: number) => {
    syncUrl(filters, { page: nextPage })
  }

  const handleTabChange = (nextTab: 'pool' | 'recycle') => {
    syncUrl(filters, { tab: nextTab })
  }

  const allPageSelected = items.length > 0 && items.every(job => selectedIds.includes(job.id))
  const toggleCurrentPage = () => {
    const pageIds = new Set(items.map(job => job.id))
    setSelectedIds(previous =>
      allPageSelected
        ? previous.filter(id => !pageIds.has(id))
        : [...new Set([...previous, ...pageIds])],
    )
  }

  const softDelete = async (jobIds: string[]) => {
    if (!jobIds.length) return
    const confirmed = await confirmAction({
      title: `移入回收站 (${jobIds.length} 条)`,
      description: `确认将选中的 ${jobIds.length} 个岗位移入回收站吗？岗位不会被永久删除，随时可恢复。`,
      confirmText: '移入回收站',
      variant: 'danger',
    })
    if (!confirmed) return
    try {
      const result = await apiClient.post<{ affected_count?: number; blocked?: unknown[] }>(
        '/api/jobs/soft-delete',
        { job_ids: jobIds, confirmed: true },
        { silent: true, errorMessage: '移入回收站失败' },
      )
      setSelectedIds(previous => previous.filter(id => !jobIds.includes(id)))
      refreshJobs()
      void queryClient.invalidateQueries({ queryKey: queryKeys.recycleBinRoot })
      const moved = result?.affected_count ?? jobIds.length
      const kept = result?.blocked?.length ?? 0
      const keptReason = '已投递或已有 HR 沟通记录的岗位需要保留，不能移入回收站。'
      if (moved === 0 && kept > 0) toast.info('岗位没有移入回收站', keptReason)
      else if (kept > 0) toast.info(`已移入回收站 ${moved} 条，保留 ${kept} 条`, keptReason)
      else toast.success(`已移入回收站 ${moved} 条岗位`)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '移入回收站失败')
    }
  }

  const blockCompany = async (job: Job) => {
    const company = (job.company || '').trim()
    if (!company || blockingCompanyRef.current) return
    const existing = blockedCompanies.find(
      rule => rule.trim() && company.toLowerCase().includes(rule.trim().toLowerCase()),
    )
    if (existing) {
      toast.info(`“${company}”已被规则“${existing}”屏蔽`, '可在系统配置 → 评分与风控中解除。')
      return
    }
    const confirmed = await confirmAction({
      title: `屏蔽公司：${company}`,
      description: `已有屏蔽规则：${blockedCompanies.join('、') || '无'}\n\n保存后，公司名包含“${company}”的岗位将从岗位池隐藏，并跳过后续采集与评分；历史投递记录会保留。可在“系统配置 → 评分与风控”中随时解除。`,
      confirmText: '确认屏蔽',
      variant: 'danger',
    })
    if (!confirmed) return

    blockingCompanyRef.current = true
    setBlockingJobId(job.id)
    try {
      await addBlockedCompany(company)
      setSelectedIds([])
      refreshJobs()
    } catch {
      // Error toast already handled inside useBlockedCompanies
    } finally {
      blockingCompanyRef.current = false
      setBlockingJobId(null)
    }
  }

  const markManuallySent = async (job: Job) => {
    if (!platformSupportsManualSent(job.source_platform)) {
      return
    }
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
      refreshJobs()
      void queryClient.invalidateQueries({ queryKey: queryKeys.jobDetail(job.id) })
      toast.success(
        result?.affected_count
          ? `已将 ${platformLabel} 岗位标记为“已发送”`
          : '该岗位此前已标记为“已发送”',
      )
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '标记失败')
    }
  }

  const changeJobStatus = async (job: Job, status: string) => {
    const confirmed = await confirmAction({
      title: '修改岗位状态',
      description: `确认将“${job.company} · ${job.title}”的状态修改为“${getStatusLabel(status)}”吗？`,
      confirmText: '确认修改',
    })
    if (!confirmed) return
    try {
      await apiClient.post(
        '/api/jobs/status',
        { job_ids: [job.id], status },
        { silent: true, errorMessage: '修改岗位状态失败' },
      )
      refreshJobs()
      void queryClient.invalidateQueries({ queryKey: queryKeys.workbench })
      toast.success('岗位状态已更新')
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '修改岗位状态失败')
    }
  }

  const selectedKnownReadonlyIds = useMemo(
    () =>
      new Set(
        items
          .filter(job => selectedIds.includes(job.id) && isReadonlyPlatform(job.source_platform))
          .map(job => job.id),
      ),
    [items, selectedIds],
  )
  const deliverableSelectedIds = useMemo(
    () => selectedIds.filter(id => !selectedKnownReadonlyIds.has(id)),
    [selectedIds, selectedKnownReadonlyIds],
  )

  const deliverSelectedJobs = async () => {
    if (!deliverableSelectedIds.length) {
      toast.warning('所选岗位均为只读平台', '请在原平台手动投递后点击“标记已投”。')
      return
    }
    const count = deliverableSelectedIds.length
    const confirmed = await confirmAction({
      title: `投递 ${count} 个岗位？`,
      description: describeDelivery(items.filter(job => deliverableSelectedIds.includes(job.id)), count),
      confirmText: '确认投递',
    })
    if (!confirmed) return
    try {
      const result = await apiClient.post<{
        already_queued_count?: number
        queued_count?: number
        send_block?: SendBlock | null
      }>(
        '/api/workbench/deliver',
        { job_ids: deliverableSelectedIds },
        { silent: true, errorMessage: '投递失败' },
      )
      setSelectedIds(previous => previous.filter(id => !deliverableSelectedIds.includes(id)))
      refreshJobs()
      void queryClient.invalidateQueries({ queryKey: queryKeys.workbench })
      toast.success(
        result?.already_queued_count === count
          ? `所选 ${count} 个岗位已在发送队列中`
          : result?.queued_count
            ? `已追加 ${result.queued_count} 个岗位到发送队列`
            : result?.send_block
              ? `正在为 ${count} 个岗位准备招呼语`
              : `开始投递 ${count} 个岗位`,
        result?.send_block ? result.send_block.message : '进度和结果在工作台查看。',
      )
    } catch (cause) {
      const refused = sendBlockFromError(cause)
      if (refused) await explainSendBlock(refused, navigate)
      else toast.error(cause instanceof Error ? cause.message : '投递失败')
    }
  }

  const restoreJobs = async (jobIds: string[]) => {
    if (!jobIds.length) return
    const confirmed = await confirmAction({
      title: `恢复 ${jobIds.length} 个岗位`,
      description: `确认从回收站恢复 ${jobIds.length} 个岗位吗？恢复后不会自动启动评分或投递。`,
      confirmText: '确认恢复',
    })
    if (!confirmed) return
    try {
      const result = await apiClient.post<{ affected_count?: number }>(
        '/api/jobs/restore',
        { job_ids: jobIds, confirmed: true },
        { silent: true, errorMessage: '恢复失败' },
      )
      setRecycleSelectedIds(previous => previous.filter(id => !jobIds.includes(id)))
      refreshJobs()
      await queryClient.invalidateQueries({ queryKey: queryKeys.recycleBinRoot })
      toast.success(`已恢复 ${result?.affected_count ?? jobIds.length} 条岗位`)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '恢复失败')
    }
  }

  const confirmPermanentDelete = async () => {
    if (!permanentDeleteIds.length || !permanentDeleteAcknowledged) return
    try {
      const result = await apiClient.post<{ affected_count?: number }>(
        '/api/jobs/permanent-delete',
        {
          job_ids: permanentDeleteIds,
          confirmed: true,
          confirmation: 'PERMANENT_DELETE',
        },
        { silent: true, errorMessage: '永久删除失败' },
      )
      setRecycleSelectedIds(previous => previous.filter(id => !permanentDeleteIds.includes(id)))
      setPermanentDeleteIds([])
      setPermanentDeleteAcknowledged(false)
      await queryClient.invalidateQueries({ queryKey: queryKeys.recycleBinRoot })
      toast.success(`已永久删除 ${result?.affected_count ?? 0} 条岗位`)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '永久删除失败')
    }
  }

  const exportJobs = async (format: 'xlsx' | 'csv', scope: 'all' | 'filtered' | 'selected') => {
    try {
      const res = await apiClient.raw('/api/jobs/export', {
        method: 'POST',
        silent: true,
        errorMessage: '导出失败',
        body: {
          format,
          scope,
          job_ids: scope === 'selected' ? selectedIds : [],
          filters:
            scope === 'filtered'
              ? {
                  q: filters.query.trim(),
                  min_score: filters.minScore,
                  salary_min: filters.salaryMin,
                  salary_max: filters.salaryMax,
                  status: filters.status,
                  created_within: filters.createdWithin,
                  source_platform: filters.sourcePlatform,
                  city: filters.city,
                  education: filters.education,
                  recruitment_type: filters.recruitmentType,
                }
              : {},
        },
      })
      const blob = await res.blob()
      const disposition = res.headers.get('Content-Disposition') || ''
      const filename = disposition.match(/filename="?([^";]+)"?/i)?.[1] || `careerflow-jobs.${format}`
      const url = window.URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      anchor.click()
      window.URL.revokeObjectURL(url)
      const exportedCount = Number(res.headers.get('X-Exported-Count'))
      toast.success(`已导出 ${Number.isFinite(exportedCount) ? exportedCount : 0} 条岗位`)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '导出失败')
    }
  }

  const startScoring = async (options: {
    scope: 'pending' | 'failed' | 'selected' | 'all_scored'
    limit: number | null
    job_ids: string[]
    force_rescore: boolean
    force?: boolean
  }): Promise<{ ok: boolean; error?: string }> => {
    try {
      const data = await apiClient.post<{ run?: { remaining_job_ids?: string[] } }>(
        '/api/scoring/start',
        { options, force: options.force ?? false },
        { silent: true, errorMessage: '启动评分失败' },
      )
      toast.success(`独立 AI 评分已启动`, `待处理 ${data?.run?.remaining_job_ids?.length || 0} 个岗位。`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.workbench })
      return { ok: true }
    } catch (err: any) {
      if (err?.status === 409 && err?.code === 'scoring_run_paused' && !options.force) {
        const confirmed = await confirmAction({
          title: '存在暂停中的评分任务',
          description: `已有等待恢复的评分任务：${err.message || ''}\n是否结束该任务并强制开始新评分任务？（已完成评分结果会保留）`,
          confirmText: '强制开始',
          variant: 'danger',
        })
        if (confirmed) {
          return startScoring({ ...options, force: true })
        }
      }
      return { ok: false, error: err instanceof Error ? err.message : '启动评分失败' }
    }
  }

  const startQuickScoring = async () => {
    const confirmed = await confirmAction({
      title: '给未评分的岗位打分',
      description: '将对岗位池中所有未评分或评分失败的岗位启动 AI 评分，可能产生模型调用费用，是否继续？',
      confirmText: '开始评分',
    })
    if (!confirmed) return
    setQuickScoring(true)
    try {
      const result = await startScoring({
        scope: 'pending',
        limit: null,
        job_ids: [],
        force_rescore: false,
      })
      if (!result.ok) toast.error(result.error || '启动 AI 评分失败')
    } finally {
      setQuickScoring(false)
    }
  }

  const detailCompanyBlocked = Boolean(
    detailJob?.company &&
      blockedCompanies.some(
        rule => rule.trim() && detailJob.company.toLowerCase().includes(rule.trim().toLowerCase()),
      ),
  )

  return (
    <div className="mx-auto max-w-7xl space-y-5 pb-10">
      {/* Tabs */}
      <div className="flex">
        <div className={segmentedTrack} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pool'}
            onClick={() => handleTabChange('pool')}
            className={segmentedItem(activeTab === 'pool')}
          >
            岗位
            {/* 直接打开回收站时岗位列表还没读取，不把“未知”显示成 0 */}
            {jobsRefreshedAt && <span className="ml-1.5 font-normal tabular-nums text-muted">{allTotal}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'recycle'}
            onClick={() => handleTabChange('recycle')}
            className={segmentedItem(activeTab === 'recycle')}
          >
            回收站{activeTab === 'recycle' && recycleQuery.data ? ` (${recycleQuery.data.total})` : ''}
          </button>
        </div>
      </div>

      {activeTab === 'recycle' ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <Button variant="ghost" size="sm" onClick={() => handleTabChange('pool')}>
              返回岗位列表
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void recycleQuery.refetch()}
              disabled={recycleQuery.isFetching}
            >
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${recycleQuery.isFetching ? 'animate-spin' : ''}`} />
              刷新回收站
            </Button>
          </div>
          <RecycleBinPanel
            jobs={recycleJobs}
            selectedIds={recycleSelectedIds}
            loading={recycleQuery.isLoading}
            onToggleSelected={id =>
              setRecycleSelectedIds(previous =>
                previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id],
              )
            }
            onSelectAll={setRecycleSelectedIds}
            onRestore={ids => void restoreJobs(ids)}
            onPermanentDelete={ids => {
              if (!ids.length) return
              setPermanentDeleteIds(ids)
              setPermanentDeleteAcknowledged(false)
            }}
          />
          {recycleQuery.data && recycleQuery.data.total > RECYCLE_PAGE_SIZE && (
            <div className="flex items-center justify-center gap-3 text-xs text-muted">
              <Button
                variant="secondary"
                size="sm"
                disabled={recyclePage === 0}
                onClick={() => setRecyclePage(p => Math.max(0, p - 1))}
              >
                上一页
              </Button>
              <span>
                第 {recyclePage + 1} / {Math.ceil(recycleQuery.data.total / RECYCLE_PAGE_SIZE)} 页
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={(recyclePage + 1) * RECYCLE_PAGE_SIZE >= recycleQuery.data.total}
                onClick={() => setRecyclePage(p => p + 1)}
              >
                下一页
              </Button>
            </div>
          )}

          {permanentDeleteIds.length > 0 && (
            <div
              className="fixed inset-0 z-50 !mt-0 flex items-center justify-center bg-black/30 p-4 backdrop-blur-sm motion-safe:animate-fade-in"
              role="dialog"
              aria-modal="true"
              aria-label="确认永久删除"
            >
              <div className="w-full max-w-lg rounded-3xl border border-card-border bg-popover p-6 shadow-sheet motion-safe:animate-sheet-in">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-danger" />
                  <div>
                    <h3 className="text-lg font-semibold text-foreground">确认永久删除</h3>
                    <p className="mt-1.5 text-sm leading-6 text-muted">
                      将永久删除 {permanentDeleteIds.length} 条岗位及其历史，无法恢复。存在发送或回复证据的受保护岗位会被后端拒绝。
                    </p>
                  </div>
                </div>
                <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl bg-danger-soft p-4 text-[13px] font-medium text-danger-strong">
                  <input
                    type="checkbox"
                    checked={permanentDeleteAcknowledged}
                    onChange={event => setPermanentDeleteAcknowledged(event.target.checked)}
                    className="mt-px h-[18px] w-[18px] accent-danger"
                  />
                  <span>我确认永久删除，并了解此操作无法撤销。</span>
                </label>
                <div className="mt-5 flex justify-end gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setPermanentDeleteIds([])}>
                    取消
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={!permanentDeleteAcknowledged}
                    onClick={() => void confirmPermanentDelete()}
                  >
                    永久删除
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div>
          <JobFilterBar
            filters={filters}
            onChange={handleFiltersChange}
            onReset={handleResetFilters}
            resultCount={total}
            totalCount={allTotal}
            invalidSalary={hasInvalidSalaryRange(filters)}
            showStatus
            showSource
            showAdvanced
            cityOptions={cityOptions}
          />

          <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
            <Button variant="secondary" size="sm" disabled={!items.length} onClick={toggleCurrentPage}>
              {allPageSelected ? '取消本页' : '选择本页'}
            </Button>
            <span className="px-1 text-sm tabular-nums text-muted">已选 {selectedIds.length} 条</span>
            {selectedIds.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
                清空
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              className="text-danger-strong"
              disabled={!selectedIds.length}
              onClick={() => void softDelete(selectedIds)}
            >
              移入回收站
            </Button>
            <Button
              size="sm"
              disabled={!deliverableSelectedIds.length}
              title={
                selectedIds.length > 0 && !deliverableSelectedIds.length
                  ? '所选岗位均为只读平台，不支持自动投递'
                  : undefined
              }
              onClick={() => void deliverSelectedJobs()}
            >
              <Send className="mr-1.5 h-3.5 w-3.5" />
              投递所选
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void startQuickScoring()} disabled={quickScoring || !total}>
              {quickScoring ? '启动中…' : '给未评分的岗位打分'}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setShowScoreDialog(true)}>
              评分选项
            </Button>
            <ExportMenu
              onExport={(fmt, scope) => void exportJobs(fmt, scope)}
              hasSelection={selectedIds.length > 0}
              hasFiltered={total > 0}
            />
          </div>

          <div className="mb-4">
            <TaskScoringProgress
              task={activeTask || lastTask}
              className="border border-card-border bg-card px-5 shadow-card"
            />
            {jobsRefreshedAt && (
              <p className="mt-1.5 text-xs text-muted">
                列表同步于 {jobsRefreshedAt.toLocaleTimeString('zh-CN', { hour12: false })}
              </p>
            )}
          </div>

          {deliveryTask && (
            <div className="mb-4 rounded-2xl border border-card-border bg-card px-5 py-4 text-[13px] shadow-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-foreground">BOSS 投递队列</span>
                <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-foreground">
                  {deliveryTask.status === 'running'
                    ? '处理中'
                    : deliveryTask.status === 'completed'
                      ? '已完成'
                      : deliveryTask.status === 'failed'
                        ? '失败'
                        : deliveryTask.status}
                </span>
              </div>
              <p className="mt-1.5 text-muted">
                {deliveryTask.progress?.label ||
                  deliveryTask.logs?.[deliveryTask.logs.length - 1] ||
                  '队列已创建，等待执行'}
              </p>
            </div>
          )}

          {error && (
            <div role="alert" className="mb-4 rounded-2xl bg-danger-soft px-5 py-3.5 text-sm text-danger-strong">
              {error}
            </div>
          )}

          <JobsTable
            jobs={items}
            page={page}
            pageSize={PAGE_SIZE}
            total={total}
            onPageChange={handlePageChange}
            selectedIds={selectedIds}
            onToggleSelected={toggleSelected}
            onSelectJob={job => setDetailJob(job)}
            onSoftDelete={job => void softDelete([job.id])}
            onMarkManuallySent={job => void markManuallySent(job)}
            onStatusChange={(job, status) => void changeJobStatus(job, status)}
            onBlockCompany={job => void blockCompany(job)}
            blockedCompanies={blockedCompanies}
            blockingJobId={blockingJobId}
            loading={loading}
            emptyText={allTotal ? undefined : '还没有岗位。先到「工作台」采集，采到的岗位会出现在这里。'}
            sortBy={sortBy}
            sortOrder={sortOrder}
            onSortChange={handleSortChange}
          />
        </div>
      )}

      <JobDetailDrawer
        job={detailJob}
        onClose={() => setDetailJob(null)}
        onChanged={refreshJobs}
        onMarkManuallySent={job => markManuallySent(job)}
        onBlockCompany={job => blockCompany(job)}
        isCompanyBlocked={detailCompanyBlocked}
      />

      <ScoreJobsDialog
        open={showScoreDialog}
        selectedJobIds={selectedIds}
        onClose={() => setShowScoreDialog(false)}
        onStart={startScoring}
      />
    </div>
  )
}

function ExportMenu({
  onExport,
  hasSelection,
  hasFiltered,
}: {
  onExport: (format: 'xlsx' | 'csv', scope: 'all' | 'filtered' | 'selected') => void
  hasSelection: boolean
  hasFiltered: boolean
}) {
  const [format, setFormat] = useState<'xlsx' | 'csv'>('xlsx')
  return (
    <div className="ml-auto flex flex-wrap items-center gap-1.5">
      <select
        aria-label="导出格式"
        value={format}
        onChange={event => setFormat(event.target.value as 'xlsx' | 'csv')}
        className="select-chevron h-8 appearance-none rounded-full border border-input bg-card px-3.5 text-[13px] text-foreground outline-none transition-shadow focus:border-ring focus:ring-[3px] focus:ring-ring/25"
      >
        <option value="xlsx">XLSX</option>
        <option value="csv">CSV</option>
      </select>
      <Button variant="secondary" size="sm" disabled={!hasFiltered} onClick={() => onExport(format, 'filtered')}>
        导出筛选
      </Button>
      <Button variant="secondary" size="sm" disabled={!hasSelection} onClick={() => onExport(format, 'selected')}>
        导出所选
      </Button>
      <Button variant="secondary" size="sm" onClick={() => onExport(format, 'all')}>
        导出全部
      </Button>
    </div>
  )
}
