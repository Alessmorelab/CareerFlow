import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import OutreachPage from './OutreachPage'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { ToastViewport } from '@/components/common/ToastViewport'
import { useAppStore } from '@/store/useAppStore'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderOutreach(initialUrl = '/outreach') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <OutreachPage />
        <ConfirmDialog />
        <ToastViewport />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  useAppStore.getState().clearToasts()
  useAppStore.getState().closeConfirm(false)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('OutreachPage', () => {
  it('supports real /api/history pagination beyond 8 items, distinguishes all 4 sender identities, and isolates per-item loading locks', async () => {
    let finishRetryItem1!: () => void

    const page1Items = [
      {
        id: 101,
        job_id: 'job-1',
        platform: 'boss',
        job_title: '后端工程师',
        title: '后端工程师',
        company: '甲公司',
        hr_name: '张女士',
        action: 'resume_failed',
        category: 'pending_reply',
        sender: 'system',
        detail: 'PDF 渲染超时',
        messages: [
          { sender: 'me', text: '您好，我手动发送了招呼语', timestamp: '2026-12-05T09:00:00' },
          { sender: 'hr', text: '请问可以发一份简历吗？', timestamp: '2026-12-05T09:05:00' },
          { sender: 'ai', text: '好的，马上为您准备最新简历。', timestamp: '2026-12-05T09:06:00' },
          { sender: 'system', text: '定制简历生成超时，可点击重试。', timestamp: '2026-12-05T09:07:00' },
        ],
        created_at: '2026-12-05T09:07:00',
      },
      {
        id: 102,
        job_id: 'job-2',
        platform: 'boss',
        job_title: '前端工程师',
        title: '前端工程师',
        company: '乙公司',
        action: 'resume_failed',
        category: 'pending_reply',
        sender: 'system',
        detail: '生成失败',
        messages: [],
        created_at: '2026-12-05T09:08:00',
      },
    ]

    const page2Items = [
      {
        id: 201,
        job_id: 'job-21',
        platform: 'boss',
        job_title: '第二页架构师',
        title: '第二页架构师',
        company: '第二页科技',
        action: 'replied',
        category: 'replied',
        sender: 'me',
        detail: '',
        messages: [{ sender: 'me', text: '第二页我方手动回复内容', timestamp: '2026-12-05T08:00:00' }],
        created_at: '2026-12-05T08:00:00',
      },
    ]

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/history/101/resume-retry' && init?.method === 'POST') {
        await new Promise<void>(resolve => {
          finishRetryItem1 = resolve
        })
        return jsonResponse({ ok: true })
      }
      if (url.startsWith('/api/history?')) {
        const parsed = new URL(url, 'http://localhost')
        const offset = Number(parsed.searchParams.get('offset') || '0')
        if (offset >= 20) {
          return jsonResponse({ items: page2Items, total: 25, limit: 20, offset: 20 })
        }
        return jsonResponse({ items: page1Items, total: 25, limit: 20, offset: 0 })
      }
      return jsonResponse({})
    })

    vi.stubGlobal('fetch', fetchMock)
    renderOutreach()

    // Wait for first page to load
    expect(await screen.findByText(/甲公司 · 后端工程师/)).toBeTruthy()
    expect(screen.getByText('显示第 1-2 条，共 25 条')).toBeTruthy()

    // Verify all 4 sender identities are distinctly rendered (me is NOT rendered as AI!)
    expect(screen.getByText('我（手动）')).toBeTruthy()
    expect(screen.getByText('AI 自动')).toBeTruthy()
    expect(screen.getByLabelText('HR 发送')).toBeTruthy()
    expect(screen.getAllByText('系统').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('您好，我手动发送了招呼语')).toBeTruthy()

    // Independent button loading lock: clicking retry on item 101 must NOT disable item 102's button
    const retryButtons = screen.getAllByRole('button', { name: '重试生成简历' }) as HTMLButtonElement[]
    expect(retryButtons).toHaveLength(2)
    fireEvent.click(retryButtons[0])
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }))

    await waitFor(() => {
      const loadingBtn = screen.getByRole('button', { name: '生成中…' }) as HTMLButtonElement
      expect(loadingBtn.disabled).toBe(true)
      const secondRetryBtn = screen.getByRole('button', { name: '重试生成简历' }) as HTMLButtonElement
      expect(secondRetryBtn.disabled).toBe(false)
    })

    finishRetryItem1()
    await waitFor(() => expect(screen.queryByRole('button', { name: '生成中…' })).toBeNull())

    // Real pagination: click 下一页 -> fetches offset=20
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByText(/第二页科技 · 第二页架构师/)).toBeTruthy()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('offset=20'))).toBe(true)
  })
})
