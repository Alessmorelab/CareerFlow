import { useCallback, useEffect, useRef, useState } from 'react'
import { apiClient } from '@/lib/apiClient'
import { EMPTY_WORKBENCH, normalizeWorkbench } from '@/hooks/useWorkbenchStream'
import type {
  ActivityData,
  CollectionPlatformProgress,
  CollectionProgress,
  FunnelData,
  HistoryDetailPayload,
  HistoryItem,
  Job,
  TopCompany,
  WorkbenchData,
  WorkbenchTask,
} from '@/types/careerflow'

type DashboardDataScope = 'workbench' | 'jobs' | 'monitor' | 'all'

export function useDashboard(scope: DashboardDataScope = 'all') {
  const [workbench, setWorkbench] = useState<WorkbenchData>(EMPTY_WORKBENCH)
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date | null>(null)
  const refreshControllerRef = useRef<AbortController | null>(null)
  const greetingRevisionRef = useRef(0)

  const updateGreetingJob = useCallback((updated: Job) => {
    greetingRevisionRef.current += 1
    setWorkbench(previous => ({
      ...previous,
      pending_confirmation: previous.pending_confirmation.map(job => (job.id === updated.id ? updated : job)),
      pending_greetings: previous.pending_greetings.map(job => (job.id === updated.id ? updated : job)),
      send_errors: previous.send_errors.map(job => (job.id === updated.id ? updated : job)),
    }))
  }, [])

  const fetchAll = useCallback(async () => {
    if (refreshControllerRef.current) return
    const controller = new AbortController()
    refreshControllerRef.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    const greetingRevision = greetingRevisionRef.current
    setRefreshing(true)
    try {
      const needsWorkbench = scope === 'all' || scope === 'workbench'
      const needsHistory = scope === 'all' || scope === 'monitor'
      const [workbenchData, historyData] = await Promise.all([
        needsWorkbench
          ? apiClient.get<WorkbenchData>('/api/workbench', { signal: controller.signal, silent: true })
          : Promise.resolve(undefined),
        needsHistory
          ? apiClient.get<HistoryItem[] | { items: HistoryItem[] }>(
              '/api/history?limit=50&offset=0',
              { signal: controller.signal, silent: true },
            )
          : Promise.resolve(undefined),
      ])

      if (controller.signal.aborted || refreshControllerRef.current !== controller) return

      if (workbenchData !== undefined && greetingRevision === greetingRevisionRef.current) {
        setWorkbench(normalizeWorkbench(workbenchData))
      }
      if (historyData !== undefined) {
        setHistory(Array.isArray(historyData) ? historyData : Array.isArray(historyData.items) ? historyData.items : [])
      }
      setLastRefreshedAt(new Date())
      setError('')
    } catch {
      if (refreshControllerRef.current !== controller) return
      setError(controller.signal.aborted ? '进度刷新超时，将自动重试。' : '无法读取本地控制台数据，将自动重试。')
    } finally {
      window.clearTimeout(timeout)
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null
        setRefreshing(false)
        setLoading(false)
      }
    }
  }, [scope])

  const updateJobStatus = useCallback(
    async (jobId: string, status: string) => {
      await apiClient.post('/api/jobs/status', { job_ids: [jobId], status }, { errorMessage: '修改岗位状态失败' })
      await fetchAll()
    },
    [fetchAll],
  )

  const startTask = async (
    mode: 'full' | 'collect' | 'score' | 'rescore' | 'greet' | 'monitor' | 'deliver',
    options?: Record<string, unknown>,
  ) => {
    const task = await apiClient.post<WorkbenchTask>(
      '/api/workbench/task',
      { mode, ...(options ? { options } : {}) },
      { errorMessage: '启动失败' },
    )
    setWorkbench(prev => ({ ...prev, task, active_task: task, last_task: task }))
    void fetchAll()
    return task
  }

  const stopTask = async (taskId: string) => {
    const task = await apiClient.post<WorkbenchTask>(
      `/api/workbench/task/${taskId}/stop`,
      undefined,
      { errorMessage: '停止失败' },
    )
    setWorkbench(prev => ({ ...prev, task, active_task: task, last_task: task }))
    void fetchAll()
    return task
  }

  useEffect(() => {
    void fetchAll()
    const pollIntervalMs = scope === 'monitor' ? 4000 : 5000
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void fetchAll()
    }
    const interval = window.setInterval(() => void fetchAll(), pollIntervalMs)
    window.addEventListener('focus', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      window.clearInterval(interval)
      refreshControllerRef.current?.abort()
      refreshControllerRef.current = null
      window.removeEventListener('focus', refreshWhenVisible)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [fetchAll, scope])

  return {
    workbench,
    history,
    loading,
    error,
    refreshing,
    lastRefreshedAt,
    refresh: fetchAll,
    updateGreetingJob,
    updateJobStatus,
    startTask,
    stopTask,
  }
}

export type {
  FunnelData,
  ActivityData,
  Job,
  TopCompany,
  WorkbenchData,
  WorkbenchTask,
  CollectionProgress,
  CollectionPlatformProgress,
  HistoryDetailPayload,
  HistoryItem,
}
