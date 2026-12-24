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

  it('delivers shixiseng jobs directly after confirmation, retries failures without a greeting and shows progress news', async () => {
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
          pending_greetings: [],
          send_errors: [
            {
              id: 'sxs-error-1',
              source_platform: 'shixiseng',
              company: '禾木互动',
              title: '产品实习生',
              salary: '200-300/天',
              city: '上海',
              score: 85,
              status: 'error',
              url: 'https://www.shixiseng.com/intern/inn_222',
              created_at: '2026-12-05T08:10:00Z',
            },
          ],
          needs_resume: [],
          send_quota: { daily_limit: 30, sent: 0, remaining: 30, exhausted: false },
          active_task: null,
          task: null,
          last_task: null,
        })
      }
      if (url === '/api/jobs/manual-sent' && init?.method === 'POST') {
        return jsonResponse({ affected_count: 1 })
      }
      if (url === '/api/workbench/deliver' && init?.method === 'POST') {
        return jsonResponse({ queued_count: 1 })
      }
      if (url === '/api/applications') {
        return jsonResponse({
          items: [
            { source_job_id: 'inn_9', title: '算法实习生', company: '远山文化', status: 'written', status_label: '通知笔试', unseen: true },
          ],
          unseen_count: 1,
          new_messages: 0,
        })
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
    expect(screen.queryByText(/（只读）/)).toBeNull()
    expect(await screen.findByText('实习僧有 1 个投递有新进展')).toBeTruthy()
    expect(screen.getByText('远山文化｜算法实习生：通知笔试')).toBeTruthy()

    const deliverBodies = () =>
      fetchMock.mock.calls
        .filter(([url]) => String(url) === '/api/workbench/deliver')
        .map(([, init]) => JSON.parse(String(init?.body)))

    // No greeting is generated for shixiseng, only a confirmed delivery
    fireEvent.click(screen.getByLabelText('选择 禾木互动 前端实习生'))
    expect((screen.getByRole('button', { name: '生成招呼语 (0)' }) as HTMLButtonElement).disabled).toBe(true)

    // Retry of a failed delivery names the resume, not a greeting
    expect(screen.queryByText(/招呼语已生成/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新投递' }))
    expect((await screen.findByRole('alertdialog')).textContent).toContain('重新投递 1 个岗位')
    expect(screen.getByRole('alertdialog').textContent).toContain('存在实习僧上的简历')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '重新投递' }))
    await waitFor(() => expect(deliverBodies()).toHaveLength(1))
    expect(deliverBodies()[0]).toMatchObject({ job_ids: ['sxs-error-1'] })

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

  const greetingJob = {
    id: 'job-7',
    source_platform: 'boss',
    company: '星辰演示科技',
    title: 'Agent 实习生',
    salary: '200-300元/天',
    city: '北京',
    score: 86,
    status: 'approved',
    greeting: 'HR您好，这是我改过的招呼语。',
    greeting_original: '您好，这是初稿。',
    greeting_optimized: null,
    greeting_selection: 'edited',
    greeting_reviewed_at: '2026-12-24 13:09:32',
    greeting_style_issues: ['建议精简到40-90字'],
    url: 'https://www.zhipin.com/job_detail/7.html',
    created_at: '2026-12-24T08:00:00Z',
  }
  const nightBlock = {
    reason: 'outside_window',
    message: '现在是 21:31，不在你设置的发送时间（09:00-17:00）内。明天 09:00 起可以发送。',
    opens_at: '2026-12-25T09:00+08:00',
    setting: '修改发送时间',
  }

  function stubGreetingWorkbench(state: Record<string, unknown>, deliver: () => Response) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/workbench') {
        return jsonResponse({
          funnel: {}, funnel_today: {}, pending_confirmation: [], pending_greetings: [greetingJob], send_errors: [],
          needs_resume: [], send_quota: { daily_limit: 30, sent: 0, remaining: 30, exhausted: false },
          send_block: null, active_task: null, task: null, last_task: null, ...state,
        })
      }
      if (url === '/api/workbench/deliver' && init?.method === 'POST') return deliver()
      if (url.startsWith('/api/activity') || url.startsWith('/api/top-companies') || url.startsWith('/api/collection/sessions')) {
        return jsonResponse([])
      }
      if (url.startsWith('/api/history')) return jsonResponse({ items: [], total: 0, limit: 5, offset: 0 })
      return jsonResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)
    return () => fetchMock.mock.calls.filter(([url]) => String(url) === '/api/workbench/deliver')
  }

  it('says why a greeting cannot be sent at night instead of pretending to send it', async () => {
    const deliveries = stubGreetingWorkbench({ send_block: nightBlock }, () => jsonResponse({}))
    renderWorkbench()

    // Visible before anything is pressed, above the send buttons
    expect((await screen.findByText('现在还不能发送')).closest('section')?.textContent).toContain('明天 09:00 起可以发送')
    fireEvent.click(screen.getByRole('button', { name: '发送全部 1 条' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('现在是 21:31')
    expect(dialog.textContent).toContain('没有发出任何内容')
    expect(within(dialog).getByRole('button', { name: '修改发送时间' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '知道了' }))
    expect(deliveries()).toHaveLength(0)
    expect(screen.queryByText(/开始发送/)).toBeNull()

    // An edited greeting is final: no advice about the first draft, no talk of versions
    fireEvent.click(screen.getByRole('button', { name: /展开招呼语/ }))
    expect(screen.getByText('HR您好，这是我改过的招呼语。')).toBeTruthy()
    expect(screen.queryByText('建议精简到40-90字')).toBeNull()
    expect(screen.getByText('已确认，待发送')).toBeTruthy()
    expect(screen.queryByText(/润色版/)).toBeNull()
  })

  it('explains a refusal from the server when the page was out of date', async () => {
    const deliveries = stubGreetingWorkbench({}, () =>
      jsonResponse({ error: nightBlock.message, code: 'sending_blocked', send_block: nightBlock }, 409),
    )
    renderWorkbench()
    fireEvent.click(await screen.findByRole('button', { name: '发送全部 1 条' }))

    // What goes out, and to whom, is shown before it is sent
    const confirm = await screen.findByRole('alertdialog')
    expect(confirm.textContent).toContain('发送给 星辰演示科技｜Agent 实习生')
    expect(confirm.textContent).toContain('HR您好，这是我改过的招呼语。')
    fireEvent.click(within(confirm).getByRole('button', { name: '立即发送' }))
    expect(await screen.findByText('现在还不能发送')).toBeTruthy()
    expect(deliveries()).toHaveLength(1)
    expect(screen.queryByText(/开始发送/)).toBeNull()
  })

  it('reports how a delivery ended', async () => {
    const state: Record<string, unknown> = {}
    stubGreetingWorkbench(state, () => {
      state.last_task = {
        id: 'task-7', mode: 'deliver', label: '确认投递', status: 'failed', stage: 'idle', logs: [], stop_requested: false,
        stop_reason: 'login_required', metrics: { send_success: 0, send_failed: 0, send_deferred: 1 },
      }
      return jsonResponse({ id: 'task-7', status: 'running' })
    })
    renderWorkbench()
    fireEvent.click(await screen.findByRole('button', { name: '发送全部 1 条' }))
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '立即发送' }))
    expect(await screen.findByText('这次没有投出去')).toBeTruthy()
    expect(screen.getAllByText(/招聘平台没有登录/).length).toBeGreaterThan(0)
  })

  it('dynamically uses mode=collect with a gentle notice when only readonly platforms are enabled', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/config') {
        return jsonResponse({
          platforms: {
            boss: { enabled: false },
            liepin: { enabled: true, search: { keywords: ['前端'], cities: ['北京'] } },
          },
          collection: { default_order: ['liepin'] },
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

  it('moves a held-back job into the confirmation queue when the user accepts it', async () => {
    const job = {
      id: 'capped', company: '星辰科技', title: 'Agent 开发', salary: '15-25K', city: '武汉', score: 55, status: 'filtered',
      score_reason: '缺少 Linux 证据', source_platform: 'boss', url: 'https://www.zhipin.com/job_detail/1.html',
    }
    let accepted = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/workbench') {
        return jsonResponse({
          pending_confirmation: accepted ? [{ ...job, status: 'ready' }] : [],
          held_back: accepted
            ? []
            : [{ ...job, raw_score: 78, score_caps: ['technical_required'], hard_gaps: ['熟悉 Linux→未体现'] }],
        })
      }
      if (url === '/api/jobs/status' && init?.method === 'POST') {
        accepted = true
        return jsonResponse({ affected_count: 1 })
      }
      if (url.startsWith('/api/activity') || url.startsWith('/api/top-companies') || url.startsWith('/api/collection/sessions')) {
        return jsonResponse([])
      }
      if (url.startsWith('/api/history')) return jsonResponse({ items: [], total: 0, limit: 5, offset: 0 })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    renderWorkbench()

    const section = await screen.findByRole('region', { name: '高分但被压分' })
    fireEvent.click(within(section).getByRole('button', { name: '我符合，加入待确认' }))
    expect(await screen.findByRole('checkbox', { name: '选择 星辰科技 Agent 开发' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '高分但被压分' })).toBeNull()
    const [, request] = fetchMock.mock.calls.find(([url]) => String(url) === '/api/jobs/status')!
    expect(JSON.parse(String(request?.body))).toEqual({ job_ids: ['capped'], status: 'ready' })
  })
})
