import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useWorkbenchStream } from './useWorkbenchStream'

class MockEventSource {
  static instances: MockEventSource[] = []
  url: string
  onopen: ((ev: Event) => void) | null = null
  onerror: ((ev: Event) => void) | null = null
  closed = false
  private listeners = new Map<string, Array<(ev: MessageEvent) => void>>()

  constructor(url: string) {
    this.url = url
    MockEventSource.instances.push(this)
  }

  addEventListener(type: string, cb: (ev: MessageEvent) => void) {
    const list = this.listeners.get(type) ?? []
    list.push(cb)
    this.listeners.set(type, list)
  }

  emit(type: string, payload: unknown) {
    const event = new MessageEvent(type, { data: JSON.stringify(payload) })
    ;(this.listeners.get(type) ?? []).forEach(cb => cb(event))
  }

  close() {
    this.closed = true
  }
}

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  MockEventSource.instances = []
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useWorkbenchStream SSE & polling fallback', () => {
  it('consumes SSE task_state and task_log events and closes cleanly on unmount', async () => {
    vi.stubGlobal('EventSource', MockEventSource)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            funnel: {},
            funnel_today: {},
            pending_confirmation: [],
            pending_greetings: [],
            send_errors: [],
            needs_resume: [],
            send_quota: { daily_limit: 30, sent: 0, remaining: 30, exhausted: false },
            task: null,
            last_task: null,
          }),
          { status: 200 },
        ),
      ),
    )

    const { result, unmount } = renderHook(() => useWorkbenchStream(), { wrapper: createWrapper() })

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1))
    const es = MockEventSource.instances[0]
    expect(es.url).toBe('/api/workbench/stream')

    act(() => {
      es.onopen?.(new Event('open'))
      es.emit('task_state', {
        id: 'task-1',
        mode: 'full',
        label: '运行全流程',
        status: 'running',
        stage: 'scoring',
        progress: { current: 5, total: 20, label: '正在进行 AI 评分 (5/20)' },
        logs: [],
        stop_requested: false,
      })
      es.emit('task_log', {
        task_id: 'task-1',
        line: '已评分 5/20 个岗位',
        timestamp: '2026-12-05T09:10:00Z',
      })
    })

    expect(result.current.connectionMode).toBe('sse')
    expect(result.current.activeTask?.stage).toBe('scoring')
    expect(result.current.activeTask?.progress?.label).toBe('正在进行 AI 评分 (5/20)')
    expect(result.current.liveLogs).toHaveLength(1)
    expect(result.current.liveLogs[0].line).toBe('已评分 5/20 个岗位')

    unmount()
    expect(es.closed).toBe(true)
  })

  it('gracefully closes EventSource and falls back to polling when SSE errors', async () => {
    vi.stubGlobal('EventSource', MockEventSource)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            funnel: {},
            funnel_today: {},
            pending_confirmation: [],
            pending_greetings: [],
            send_errors: [],
            needs_resume: [],
            send_quota: { daily_limit: 30, sent: 0, remaining: 30, exhausted: false },
            task: null,
            last_task: null,
          }),
          { status: 200 },
        ),
      ),
    )

    const { result, unmount } = renderHook(() => useWorkbenchStream(), { wrapper: createWrapper() })
    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1))
    const es = MockEventSource.instances[0]

    act(() => {
      es.onerror?.(new Event('error'))
    })

    expect(es.closed).toBe(true)
    expect(result.current.connectionMode).toBe('polling')
    unmount()
  })
})
