import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import type { TaskLogEntry, WorkbenchData, WorkbenchTask } from '@/types/careerflow'

export const EMPTY_WORKBENCH: WorkbenchData = {
  funnel: {},
  funnel_today: {},
  pending_confirmation: [],
  held_back: [],
  pending_greetings: [],
  send_errors: [],
  needs_resume: [],
  send_quota: { daily_limit: 30, sent: 0, remaining: 30, exhausted: false },
  task: null,
  active_task: null,
  last_task: null,
}

export type StreamConnectionMode = 'sse' | 'polling' | 'connecting'

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'stopped'])
const MAX_LIVE_LOGS = 500

export function normalizeWorkbench(data: Partial<WorkbenchData> | null | undefined): WorkbenchData {
  if (!data || typeof data !== 'object') return EMPTY_WORKBENCH
  const activeTask = data.active_task ?? data.task ?? null
  return {
    ...EMPTY_WORKBENCH,
    ...data,
    funnel: data.funnel ?? {},
    funnel_today: data.funnel_today ?? {},
    pending_confirmation: Array.isArray(data.pending_confirmation) ? data.pending_confirmation : [],
    held_back: Array.isArray(data.held_back) ? data.held_back : [],
    pending_greetings: Array.isArray(data.pending_greetings) ? data.pending_greetings : [],
    send_errors: Array.isArray(data.send_errors) ? data.send_errors : [],
    needs_resume: Array.isArray(data.needs_resume) ? data.needs_resume : [],
    send_quota: data.send_quota ?? EMPTY_WORKBENCH.send_quota,
    task: activeTask,
    active_task: activeTask,
    last_task: data.last_task ?? null,
  }
}

export function useWorkbenchStream(options?: { enableSse?: boolean }) {
  const enableSse = options?.enableSse ?? true
  const queryClient = useQueryClient()
  const [connectionMode, setConnectionMode] = useState<StreamConnectionMode>(() =>
    enableSse && typeof EventSource !== 'undefined' ? 'connecting' : 'polling',
  )
  const [liveLogs, setLiveLogs] = useState<TaskLogEntry[]>([])
  const [lastHeartbeatAt, setLastHeartbeatAt] = useState<string | null>(null)
  const eventSourceRef = useRef<EventSource | null>(null)
  const reconnectTimerRef = useRef<number | null>(null)

  const workbenchQuery = useQuery<WorkbenchData>({
    queryKey: queryKeys.workbench,
    queryFn: async () => {
      const data = await apiClient.get<WorkbenchData>('/api/workbench', {
        silent: true,
        timeoutMs: 15000,
        errorMessage: '无法读取本地控制台数据，将自动重试。',
      })
      return normalizeWorkbench(data)
    },
    refetchInterval: (query) => {
      const data = query.state.data
      const hasActiveTask = Boolean(data?.task || data?.active_task)
      // When SSE is healthy, poll much less frequently as a reconciliation backup.
      if (connectionMode === 'sse') {
        return hasActiveTask ? 15000 : 30000
      }
      // Polling fallback mode: responsive interval when active, gentle when idle.
      return hasActiveTask ? 4000 : 10000
    },
    staleTime: 2000,
  })

  const clearLiveLogs = useCallback(() => setLiveLogs([]), [])

  useEffect(() => {
    if (!enableSse || typeof EventSource === 'undefined') {
      setConnectionMode('polling')
      return
    }

    let disposed = false

    const closeStream = () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close()
        eventSourceRef.current = null
      }
    }

    const connect = () => {
      if (disposed || eventSourceRef.current) return
      setConnectionMode('connecting')
      let source: EventSource
      try {
        source = new EventSource('/api/workbench/stream')
      } catch {
        setConnectionMode('polling')
        return
      }
      eventSourceRef.current = source

      source.onopen = () => {
        if (!disposed) {
          setConnectionMode('sse')
        }
      }

      source.addEventListener('task_state', (event: MessageEvent) => {
        if (disposed) return
        setConnectionMode('sse')
        try {
          const payload = JSON.parse(String(event.data || '{}')) as
            | WorkbenchTask
            | { active_task: WorkbenchTask | null; stage?: string }
          const nextTask: WorkbenchTask | null =
            'active_task' in payload
              ? payload.active_task
              : 'id' in payload
                ? (payload as WorkbenchTask)
                : null

          queryClient.setQueryData<WorkbenchData>(queryKeys.workbench, prev => {
            const base = normalizeWorkbench(prev)
            const isTerminal = Boolean(nextTask && TERMINAL_STATUSES.has(nextTask.status))
            return {
              ...base,
              task: isTerminal ? null : nextTask,
              active_task: isTerminal ? null : nextTask,
              last_task: nextTask ?? base.last_task,
            }
          })

          if (!nextTask || TERMINAL_STATUSES.has(nextTask.status)) {
            void queryClient.invalidateQueries({ queryKey: queryKeys.workbench })
            void queryClient.invalidateQueries({ queryKey: queryKeys.health })
          }
        } catch {
          // Ignore malformed SSE frame without breaking connection.
        }
      })

      source.addEventListener('task_log', (event: MessageEvent) => {
        if (disposed) return
        setConnectionMode('sse')
        try {
          const entry = JSON.parse(String(event.data || '{}')) as Partial<TaskLogEntry>
          if (typeof entry.line !== 'string' || !entry.line.trim()) return
          const normalized: TaskLogEntry = {
            task_id: String(entry.task_id || ''),
            line: entry.line,
            timestamp: String(entry.timestamp || new Date().toISOString()),
          }
          setLiveLogs(prev => {
            const next = [...prev, normalized]
            return next.length > MAX_LIVE_LOGS ? next.slice(next.length - MAX_LIVE_LOGS) : next
          })
        } catch {
          // Ignore malformed log line.
        }
      })

      source.addEventListener('heartbeat', (event: MessageEvent) => {
        if (disposed) return
        setConnectionMode('sse')
        try {
          const data = JSON.parse(String(event.data || '{}')) as { ts?: string }
          setLastHeartbeatAt(data.ts || new Date().toISOString())
        } catch {
          setLastHeartbeatAt(new Date().toISOString())
        }
      })

      source.onerror = () => {
        closeStream()
        if (!disposed) {
          setConnectionMode('polling')
          if (reconnectTimerRef.current !== null) {
            window.clearTimeout(reconnectTimerRef.current)
          }
          reconnectTimerRef.current = window.setTimeout(() => {
            reconnectTimerRef.current = null
            if (!disposed) connect()
          }, 15000)
        }
      }
    }

    connect()

    return () => {
      disposed = true
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current)
        reconnectTimerRef.current = null
      }
      closeStream()
    }
  }, [enableSse, queryClient])

  const workbench = workbenchQuery.data ?? EMPTY_WORKBENCH
  const activeTask = workbench.active_task ?? workbench.task ?? null

  return {
    workbench,
    activeTask,
    lastTask: workbench.last_task,
    loading: workbenchQuery.isLoading,
    refreshing: workbenchQuery.isFetching,
    error: workbenchQuery.error instanceof Error ? workbenchQuery.error.message : '',
    lastRefreshedAt: workbenchQuery.dataUpdatedAt ? new Date(workbenchQuery.dataUpdatedAt) : null,
    connectionMode,
    liveLogs,
    lastHeartbeatAt,
    clearLiveLogs,
    refresh: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.workbench })
    },
  }
}
