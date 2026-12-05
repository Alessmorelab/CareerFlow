import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Header } from './Header'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function renderHeader(initialPath = '/workbench') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Header />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Header real health status', () => {
  it('shows online status, active task stage and safety lock alert from /api/health', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            ok: true,
            status: 'ok',
            app: 'CareerFlow',
            version: '0.1.0',
            active_task: { id: 't-1', mode: 'score', status: 'running', stage: 'scoring' },
            safety_lock: {
              locked: true,
              reason: '触发验证码',
              locked_until: '2026-12-05T10:30:00Z',
            },
          }),
          { status: 200 },
        ),
      ),
    )

    renderHeader('/workbench')
    expect(await screen.findByText('服务在线')).toBeTruthy()
    expect(screen.getByText('任务阶段：AI 评分')).toBeTruthy()
    expect(screen.getByText(/风控冷却 · 触发验证码/)).toBeTruthy()
  })

  it('shows offline status when /api/health fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'down' }), { status: 503 })),
    )

    renderHeader('/jobs')
    expect(await screen.findByText('服务离线')).toBeTruthy()
    expect(screen.queryByText('服务在线')).toBeNull()
  })
})
