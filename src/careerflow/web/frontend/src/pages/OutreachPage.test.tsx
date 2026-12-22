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

  it('displays shixiseng readonly badge, opens shixiseng.com external link, and hides auto-reply & auto-resume actions', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const shixisengItem = {
      id: 301,
      job_id: 'job-sxs-301',
      platform: 'shixiseng',
      job_title: '后端实习生',
      title: '后端实习生',
      company: '澄明科技',
      action: 'reply_pending',
      category: 'pending_reply',
      sender: 'hr',
      detail: '你好，方便发一下简历吗？',
      url: 'https://www.shixiseng.com/intern/inn_301',
      created_at: '2026-12-05T10:00:00',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/history?')) {
        return jsonResponse({ items: [shixisengItem], total: 1, limit: 20, offset: 0 })
      }
      return jsonResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)

    renderOutreach()
    expect(await screen.findByText(/澄明科技 · 后端实习生/)).toBeTruthy()
    expect(screen.getByText('实习僧 · 只读')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '确认发送' })).toBeNull()
    expect(screen.queryByRole('button', { name: '我已手动回复' })).toBeNull()
    expect(screen.queryByRole('button', { name: '重试生成简历' })).toBeNull()

    const openPlatformBtn = screen.getByRole('button', { name: '打开原平台' }) as HTMLButtonElement
    expect(openPlatformBtn.disabled).toBe(false)
    fireEvent.click(openPlatformBtn)
    expect(openSpy).toHaveBeenCalledWith(
      'https://www.shixiseng.com/intern/inn_301',
      '_blank',
      'noopener,noreferrer',
    )
  })

  function stubPendingReply(reply: () => Response, resolved = false) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/history/401/reply' && init?.method === 'POST') return reply()
      if (url.startsWith('/api/history?')) {
        return jsonResponse({
          items: [
            {
              id: 401,
              job_id: 'job-401',
              platform: 'boss',
              job_title: '后端工程师',
              title: '后端工程师',
              company: '甲公司',
              hr_name: '张女士',
              action: 'reply_pending',
              category: 'pending_reply',
              sender: 'ai',
              detail: '',
              detail_payload: { schema: 'reply_pending.v1', hr_question: '方便聊聊吗', ai_reply: '可以的' },
              messages: [
                { sender: 'hr', text: '方便聊聊吗', timestamp: '2026-12-05 02:05:00' },
                { sender: 'ai', text: '可以的', timestamp: '2026-12-05 02:05:00' },
              ],
              resolved,
              created_at: '2026-12-05 02:05:00',
            },
          ],
          total: 1,
          limit: 20,
          offset: 0,
        })
      }
      return jsonResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)
    const replies = () =>
      fetchMock.mock.calls
        .filter(([url]) => String(url) === '/api/history/401/reply')
        .map(([, init]) => JSON.parse(String(init?.body)))
    return replies
  }

  it('sends a reply only after the text and recipient are confirmed', async () => {
    const replies = stubPendingReply(() => jsonResponse({ success: true, sent: true, message: '回复已发送。' }))
    renderOutreach()

    const draft = (await screen.findByLabelText(/建议回复/)) as HTMLTextAreaElement
    expect(draft.value).toBe('可以的')
    fireEvent.change(draft, { target: { value: '可以，明天下午方便' } })
    fireEvent.click(screen.getByRole('button', { name: '确认发送' }))

    const dialog = await screen.findByRole('alertdialog').catch(() => screen.findByRole('dialog'))
    expect(dialog.textContent).toContain('甲公司 · 张女士')
    expect(dialog.textContent).toContain('可以，明天下午方便')
    expect(replies()).toEqual([])

    fireEvent.click(Array.from(dialog.querySelectorAll('button')).find(button => button.textContent === '确认发送')!)
    expect(await screen.findByText('回复已发送。')).toBeTruthy()
    expect(replies()).toEqual([{ message: '可以，明天下午方便', send: true }])
  })

  it('labels a draft as unsent, shows UTC records in local time, and offers no send once settled', async () => {
    stubPendingReply(() => jsonResponse({}))
    renderOutreach()
    expect(await screen.findByText('AI 建议 · 未发送')).toBeTruthy()
    expect(screen.queryByText('AI 自动')).toBeNull()
    const local = new Date('2026-12-05T02:05:00Z')
    const clock = [local.getHours(), local.getMinutes()].map(part => String(part).padStart(2, '0')).join(':')
    expect(screen.getAllByText(new RegExp(`${clock}$`)).length).toBe(3)

    cleanup()
    stubPendingReply(() => jsonResponse({}), true)
    renderOutreach('/outreach?category=all')
    expect(await screen.findByText('AI 建议')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '确认发送' })).toBeNull()
  })

  it('records a reply made on BOSS without sending, and shows why a send was refused', async () => {
    let refused = false
    const replies = stubPendingReply(() =>
      refused
        ? jsonResponse({ error: '对话里最新的 HR 消息和这条建议对不上，没有发送。' }, 409)
        : jsonResponse({ success: true, sent: false, message: '已记录为手动回复，CareerFlow 没有发送消息。' }),
    )
    renderOutreach()

    fireEvent.click(await screen.findByRole('button', { name: '我已手动回复' }))
    expect(await screen.findByText('已记录为手动回复，CareerFlow 没有发送消息。')).toBeTruthy()
    expect(replies()).toEqual([{ message: '可以的', send: false }])

    refused = true
    fireEvent.click(screen.getByRole('button', { name: '确认发送' }))
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.findByRole('dialog'))
    fireEvent.click(Array.from(dialog.querySelectorAll('button')).find(button => button.textContent === '确认发送')!)
    expect(await screen.findByText(/没有发送。/)).toBeTruthy()
  })
})
