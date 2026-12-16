import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import WorkbenchPage from './WorkbenchPage'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { ToastViewport } from '@/components/common/ToastViewport'
import { useAppStore } from '@/store/useAppStore'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderWorkbench() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/workbench']}>
        <WorkbenchPage />
        <ConfirmDialog />
        <ToastViewport />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  useAppStore.getState().setLogDrawerOpen(false)
  useAppStore.getState().clearToasts()
  useAppStore.getState().closeConfirm(false)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('WorkbenchPage', () => {
  it('renders KPIs, structured stage pipeline from active_task.stage/progress, collapsible log panel, and ConfirmDialog stop', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/health') {
        return jsonResponse({
          ok: true,
          status: 'ok',
          active_task: { id: 'task-99', mode: 'full', status: 'running', stage: 'scoring' },
          safety_lock: { locked: true, reason: '频控暂停', locked_until: null },
        })
      }
      if (url === '/api/workbench') {
        return jsonResponse({
          funnel: { 采集总数: 120, 初筛通过: 60, AI评分: 40, 发送: 15, 回复: 5 },
          funnel_today: { 采集总数: 12, 初筛通过: 8, AI评分: 6, 发送: 3, 回复: 1 },
          pending_confirmation: [
            {
              id: 'job-1',
              company: '星辰科技',
              title: '高级前端工程师',
              salary: '25-35K',
              city: '上海',
              score: 88,
              score_reason: '高度匹配 React 与 TypeScript',
              status: 'ready',
              hr_active: '今日活跃',
              url: 'https://www.zhipin.com/job_detail/1.html',
              created_at: '2026-12-05T08:00:00Z',
            },
          ],
          pending_greetings: [
            {
              id: 'job-2',
              company: '远景数据',
              title: '全栈工程师',
              salary: '22-30K',
              city: '北京',
              score: 84,
              status: 'approved',
              greeting: '您好，我对全栈岗位很感兴趣',
              greeting_original: '您好，我对全栈岗位很感兴趣',
              greeting_optimized: '您好，我有 5 年全栈工程经验，非常契合贵司需求。',
              greeting_selection: 'pending',
              created_at: '2026-12-05T08:10:00Z',
            },
          ],
          send_errors: [],
          needs_resume: [],
          send_quota: { daily_limit: 30, sent: 3, remaining: 27, exhausted: false },
          active_task: {
            id: 'task-99',
            mode: 'full',
            label: '运行全流程',
            status: 'running',
            stage: 'scoring',
            progress: { current: 12, total: 40, label: '正在进行 AI 评分 (12/40)' },
            logs: ['[09:00:01] 启动评分引擎'],
            stop_requested: false,
            metrics: { ai_completed: 12, ai_total: 40, ai_passed: 8 },
          },
          task: null,
          last_task: null,
        })
      }
      if (url === '/api/workbench/task/task-99/stop' && init?.method === 'POST') {
        return jsonResponse({ id: 'task-99', status: 'stopping' })
      }
      if (url.startsWith('/api/activity') || url.startsWith('/api/top-companies') || url.startsWith('/api/collection/sessions')) {
        return jsonResponse([])
      }
      if (url.startsWith('/api/history')) {
        return jsonResponse({ items: [], total: 0, limit: 5, offset: 0 })
      }
      return jsonResponse({})
    })

    vi.stubGlobal('fetch', fetchMock)
    renderWorkbench()

    // Structured stage progress & safety lock banner
    expect(await screen.findByText('正在进行 AI 评分 (12/40)')).toBeTruthy()
    expect(screen.getByText('12 / 40 (30%)')).toBeTruthy()
    expect(screen.getByText('平台风控冷却中，自动任务已暂停')).toBeTruthy()

    // Collapsible log drawer
    fireEvent.click(screen.getByRole('button', { name: /查看实时日志/ }))
    expect(screen.getByText('[09:00:01] 启动评分引擎')).toBeTruthy()

    // Toggle today vs cumulative KPIs
    expect(screen.getByText('今日新增岗位')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '累计数据' }))
    expect(screen.getByText('累计采集岗位')).toBeTruthy()

    // Stop task uses ConfirmDialog instead of window.confirm
    fireEvent.click(screen.getByRole('button', { name: '停止任务' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('停止运行全流程')
    fireEvent.click(screen.getByRole('button', { name: '确认停止' }))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => String(url) === '/api/workbench/task/task-99/stop' && init?.method === 'POST',
        ),
      ).toBe(true),
    )
  })

  it('enforces shixiseng readonly gates on workbench: allows manual_sent and hides auto-send greeting & auto-resume actions', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/health') {
        return jsonResponse({ ok: true, status: 'ok', active_task: null, safety_lock: null })
      }
      if (url === '/api/workbench') {
        return jsonResponse({
          funnel: { 采集总数: 10, 初筛通过: 5, AI评分: 4, 发送: 1, 回复: 0 },
          funnel_today: { 采集总数: 3, 初筛通过: 2, AI评分: 2, 发送: 0, 回复: 0 },
          pending_confirmation: [
            {
              id: 'sxs-ready-1',
              source_platform: 'shixiseng',
              company: '禾木互动',
              title: '前端实习生',
              salary: '250-350/天',
              city: '北京',
              score: 90,
              score_reason: '匹配前端实习要求',
              status: 'ready',
              hr_active: '今日活跃',
              url: 'https://www.shixiseng.com/intern/inn_111',
              created_at: '2026-12-05T08:00:00Z',
            },
          ],
          pending_greetings: [
            {
              id: 'sxs-greet-1',
              source_platform: 'shixiseng',
              company: '禾木互动',
              title: '产品实习生',
              salary: '200-300/天',
              city: '上海',
              score: 85,
              status: 'approved',
              greeting: '您好，我对产品实习生岗位很感兴趣',
              greeting_selection: 'original',
              url: 'https://www.shixiseng.com/intern/inn_222',
              created_at: '2026-12-05T08:10:00Z',
            },
          ],
          send_errors: [],
          needs_resume: [
            {
              id: 'sxs-resume-1',
              source_platform: 'shixiseng',
              company: '禾木互动',
              title: '设计实习生',
              salary: '200/天',
              city: '杭州',
              score: 82,
              status: 'needs_resume',
              url: 'https://www.shixiseng.com/intern/inn_333',
              created_at: '2026-12-05T08:20:00Z',
            },
          ],
          send_quota: { daily_limit: 30, sent: 0, remaining: 30, exhausted: false },
          active_task: null,
          task: null,
          last_task: null,
        })
      }
      if (url === '/api/jobs/manual-sent' && init?.method === 'POST') {
        return jsonResponse({ affected_count: 1 })
      }
      if (url.startsWith('/api/activity') || url.startsWith('/api/top-companies') || url.startsWith('/api/collection/sessions')) {
        return jsonResponse([])
      }
      if (url.startsWith('/api/history')) {
        return jsonResponse({ items: [], total: 0, limit: 5, offset: 0 })
      }
      return jsonResponse({})
    })

    vi.stubGlobal('fetch', fetchMock)
    renderWorkbench()

    expect(await screen.findByText('前端实习生')).toBeTruthy()
    expect(screen.getByText('实习僧（只读）')).toBeTruthy()

    // Selecting shixiseng job keeps auto-deliver button disabled
    fireEvent.click(screen.getByLabelText('选择 禾木互动 前端实习生'))
    const deliverSelectedBtn = screen.getByRole('button', { name: '投递已选 (0)' }) as HTMLButtonElement
    expect(deliverSelectedBtn.disabled).toBe(true)

    // Pending greetings card for shixiseng hides auto-send greeting button
    fireEvent.click(screen.getByRole('button', { name: /展开招呼语：禾木互动｜产品实习生/ }))
    expect(screen.queryByRole('button', { name: '发送招呼语' })).toBeNull()
    expect((screen.getByRole('button', { name: '发送已确认 0 条' }) as HTMLButtonElement).disabled).toBe(true)

    // Needs resume section hides resume send mark button for shixiseng
    expect(screen.queryByRole('button', { name: '标记已发送' })).toBeNull()

    // Manual sent button works and posts /api/jobs/manual-sent
    const manualButtons = screen.getAllByRole('button', { name: '标记已投' })
    fireEvent.click(manualButtons[manualButtons.length - 1])
    expect(screen.getByRole('alertdialog').textContent).toContain('标记为已投递（实习僧）')
    fireEvent.click(screen.getByRole('button', { name: '确认已投递' }))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => String(url) === '/api/jobs/manual-sent' && init?.method === 'POST',
        ),
      ).toBe(true)
    })
  })

  it('dynamically uses mode=collect with a gentle notice when only readonly platforms are enabled', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/config') {
        return jsonResponse({
          platforms: {
            boss: { enabled: false },
            shixiseng: { enabled: true, search: { keywords: ['前端实习'], cities: ['全国'] } },
          },
          collection: { default_order: ['shixiseng'] },
        })
      }
      if (url === '/api/workbench/preflight?mode=collect') {
        return jsonResponse({
          ok: true,
          checks: [{ id: 'browser_runtime', title: '浏览器运行组件', status: 'pass', message: '正常', detail: '' }],
        })
      }
      if (url === '/api/workbench') {
        return jsonResponse({
          funnel: {},
          funnel_today: {},
          pending_confirmation: [],
          pending_greetings: [],
          send_errors: [],
          needs_resume: [],
          send_quota: { daily_limit: 30, sent: 0, remaining: 30, exhausted: false },
          active_task: null,
          task: null,
          last_task: null,
        })
      }
      if (url.startsWith('/api/activity') || url.startsWith('/api/top-companies') || url.startsWith('/api/collection/sessions')) {
        return jsonResponse([])
      }
      if (url.startsWith('/api/history')) {
        return jsonResponse({ items: [], total: 0, limit: 5, offset: 0 })
      }
      return jsonResponse({ ok: true })
    })

    vi.stubGlobal('fetch', fetchMock)
    renderWorkbench()

    const intro = await screen.findByRole('region', { name: '快速上手' })
    fireEvent.click(within(intro).getByRole('button', { name: '检查运行环境' }))

    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain('/api/workbench/preflight?mode=collect'),
    )
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain('/api/workbench/preflight?mode=full')
    expect(await within(intro).findByText(/已自动按「单独采集」模式检查运行环境/)).toBeTruthy()
  })

  it('uses mode=full for standalone preflight when a deliverable platform like boss is enabled', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/config') {
        return jsonResponse({
          platforms: {
            boss: { enabled: true, search: { keywords: ['前端'], cities: ['北京'] } },
          },
          collection: { default_order: ['boss'] },
        })
      }
      if (url === '/api/workbench/preflight?mode=full') {
        return jsonResponse({ ok: true, checks: [] })
      }
      if (url === '/api/workbench') {
        return jsonResponse({
          funnel: {},
          funnel_today: {},
          pending_confirmation: [],
          pending_greetings: [],
          send_errors: [],
          needs_resume: [],
          send_quota: { daily_limit: 30, sent: 0, remaining: 30, exhausted: false },
          active_task: null,
          task: null,
          last_task: null,
        })
      }
      if (url.startsWith('/api/activity') || url.startsWith('/api/top-companies') || url.startsWith('/api/collection/sessions')) {
        return jsonResponse([])
      }
      if (url.startsWith('/api/history')) {
        return jsonResponse({ items: [], total: 0, limit: 5, offset: 0 })
      }
      return jsonResponse({ ok: true })
    })

    vi.stubGlobal('fetch', fetchMock)
    renderWorkbench()

    const intro = await screen.findByRole('region', { name: '快速上手' })
    fireEvent.click(within(intro).getByRole('button', { name: '检查运行环境' }))

    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain('/api/workbench/preflight?mode=full'),
    )
  })
})
