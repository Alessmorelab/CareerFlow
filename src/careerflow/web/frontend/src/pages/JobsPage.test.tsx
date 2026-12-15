import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import JobsPage from './JobsPage'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { ToastViewport } from '@/components/common/ToastViewport'
import { useAppStore } from '@/store/useAppStore'

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location-search">{location.search}</div>
}

function renderJobs(initialUrl = '/jobs') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <Routes>
          <Route
            path="/jobs"
            element={
              <>
                <JobsPage />
                <LocationProbe />
              </>
            }
          />
        </Routes>
        <ConfirmDialog />
        <ToastViewport />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  useAppStore.getState().clearSelectedJobIds()
  useAppStore.getState().clearToasts()
  useAppStore.getState().closeConfirm(false)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('JobsPage', () => {
  it('syncs URL search params, lazy-loads recycle bin only on tab switch, blocks company via standard API, and opens detail drawer', async () => {
    let blockedCompanies = ['已有屏蔽公司']
    const meta = document.createElement('meta')
    meta.name = 'careerflow-csrf-token'
    meta.content = 'jobs-csrf-token'
    document.head.appendChild(meta)

    const sampleJob = {
      id: 'job-zl-1',
      source_platform: 'zhilian',
      company: '云帆科技',
      title: '前端架构师',
      salary: '30-45K',
      salary_min_k: 30,
      salary_max_k: 45,
      city: '上海',
      education: '本科',
      recruitment_type: 'experienced',
      score: 91,
      score_reason: '架构经验匹配',
      jd: '负责前端架构建设与性能优化',
      greeting: '您好，我对贵司前端架构师职位很感兴趣',
      status: 'ready',
      hr_name: '李女士',
      hr_title: '招聘经理',
      hr_active: '今日活跃',
      company_size: '500-999人',
      company_industry: '互联网',
      url: 'https://www.zhaopin.com/job/123',
      created_at: '2026-12-05T08:00:00Z',
    }

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/config/blocked-companies') {
        if (init?.method === 'POST') {
          const payload = JSON.parse(String(init.body))
          blockedCompanies = [...blockedCompanies, payload.company]
          return jsonResponse({ ok: true, companies: blockedCompanies })
        }
        return jsonResponse({ companies: blockedCompanies })
      }
      if (url.startsWith('/api/jobs/search')) {
        const isBlocked = blockedCompanies.includes('云帆科技')
        const items = isBlocked ? [] : [sampleJob]
        return jsonResponse({ items, total: items.length, all_total: items.length, city_options: ['上海'] })
      }
      if (url === '/api/jobs/job-zl-1') {
        return jsonResponse(sampleJob)
      }
      if (url === '/api/jobs/job-zl-1/score-trace') {
        return jsonResponse({
          job_id: 'job-zl-1',
          state: 'available',
          trace: { 技能匹配: 'React/TypeScript 高度契合' },
        })
      }
      if (url === '/api/jobs/job-zl-1/outreach-resume') {
        return jsonResponse({ status: 'missing', markdown: '' })
      }
      if (url.startsWith('/api/jobs?deleted=only')) {
        return jsonResponse(
          [{ id: 'job-del-1', company: '已删公司', title: '测试岗位', status: 'filtered', deleted_at: '2026-12-05' }],
          200,
          { 'X-Total-Count': '1' },
        )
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
          task: null,
          last_task: null,
        })
      }
      return jsonResponse({})
    })

    vi.stubGlobal('fetch', fetchMock)

    // 1. Initial URL params hydrate filter inputs and query
    renderJobs('/jobs?platform=zhilian&salary_min=20&min_score=80')
    expect(await screen.findByText('云帆科技')).toBeTruthy()
    expect((screen.getByLabelText('最低薪资 K') as HTMLInputElement).value).toBe('20')

    // 2. Recycle bin must NOT be fetched on default pool view!
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('deleted=only'))).toBe(false)

    // 3. Updating filter syncs URL search params
    fireEvent.change(screen.getByLabelText('最低薪资 K'), { target: { value: '25' } })
    await waitFor(() =>
      expect(screen.getByTestId('location-search').textContent).toContain('salary_min=25'),
    )

    // 4. Open Right Slide-Over Job Detail Drawer and check score trace + local JD prep (no external promo)
    fireEvent.click(screen.getByRole('button', { name: '详情' }))
    expect(await screen.findByText('React/TypeScript 高度契合')).toBeTruthy()
    expect(screen.getByRole('button', { name: '一键复制 JD' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '导出 Markdown' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭详情抽屉' }))

    // 5. Block company uses standard POST /api/config/blocked-companies with CSRF token & ConfirmDialog (ZERO /api/agent/*)
    fireEvent.click(screen.getByRole('button', { name: '屏蔽公司 云帆科技' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('屏蔽公司：云帆科技')
    fireEvent.click(screen.getByRole('button', { name: '确认屏蔽' }))

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/config/blocked-companies' && init?.method === 'POST',
      )
      expect(postCall).toBeTruthy()
      const headers = postCall?.[1]?.headers as Headers
      expect(headers.get('X-CareerFlow-Token')).toBe('jobs-csrf-token')
      expect(JSON.parse(String(postCall?.[1]?.body))).toEqual({ company: '云帆科技' })
    })
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/agent/'))).toBe(false)

    // 6. Switch to Recycle Bin tab -> NOW lazily fetches /api/jobs?deleted=only
    fireEvent.click(screen.getByRole('tab', { name: /回收站/ }))
    expect(await screen.findByText('已删公司')).toBeTruthy()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('deleted=only'))).toHaveLength(1)

    meta.remove()
  })

  it('supports shixiseng filtering, badge display, manual_sent action, and blocks auto-delivery & auto-resume actions', async () => {
    const shixisengJob = {
      id: 'job-sxs-1',
      source_platform: 'shixiseng',
      company: '青藤实验室',
      title: '前端开发实习生',
      salary: '300-400/天',
      city: '北京',
      education: '本科',
      recruitment_type: 'campus',
      score: 89,
      score_reason: 'React 技术栈高度匹配',
      jd: '参与前端业务组件开发',
      greeting: '您好，我对前端开发实习生岗位非常感兴趣',
      status: 'needs_resume',
      hr_name: '王同学',
      hr_title: '招聘实习生',
      hr_active: '今日活跃',
      company_size: '100-499人',
      company_industry: '互联网',
      url: 'https://www.shixiseng.com/intern/inn_998877',
      created_at: '2026-12-05T08:00:00Z',
    }
    const readyShixisengJob = { ...shixisengJob, id: 'job-sxs-2', title: 'AI 工程实习生', status: 'ready' }

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/config/blocked-companies') {
        return jsonResponse({ companies: [] })
      }
      if (url.startsWith('/api/jobs/search')) {
        return jsonResponse({
          items: [readyShixisengJob, shixisengJob],
          total: 2,
          all_total: 2,
          city_options: ['北京'],
        })
      }
      if (url === '/api/jobs/job-sxs-1') {
        return jsonResponse(shixisengJob)
      }
      if (url === '/api/jobs/job-sxs-1/score-trace') {
        return jsonResponse({ job_id: 'job-sxs-1', state: 'unavailable' })
      }
      if (url === '/api/jobs/job-sxs-1/outreach-resume') {
        return jsonResponse({ status: 'missing', markdown: '' })
      }
      if (url === '/api/jobs/manual-sent' && init?.method === 'POST') {
        return jsonResponse({ affected_count: 1 })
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
          task: null,
          last_task: null,
        })
      }
      return jsonResponse({})
    })

    vi.stubGlobal('fetch', fetchMock)

    renderJobs('/jobs?platform=shixiseng')
    expect(await screen.findByText('AI 工程实习生')).toBeTruthy()
    expect(screen.getAllByText('实习僧（只读）').length).toBeGreaterThanOrEqual(2)

    // Verify search request carried shixiseng platform filter
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/api/jobs/search') && String(url).includes('platform=shixiseng')),
    ).toBe(true)

    // Selecting a shixiseng job disables auto-delivery button
    fireEvent.click(screen.getByLabelText('选择 青藤实验室 AI 工程实习生'))
    const deliverBtn = screen.getByRole('button', { name: '投递所选（BOSS）' }) as HTMLButtonElement
    expect(deliverBtn.disabled).toBe(true)

    // Row action allows manual_sent
    fireEvent.click(screen.getByRole('button', { name: '标记已投' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('标记为已投递（实习僧）')
    fireEvent.click(screen.getByRole('button', { name: '确认已投递' }))
    await waitFor(() => {
      const manualCall = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/jobs/manual-sent' && init?.method === 'POST',
      )
      expect(manualCall).toBeTruthy()
      expect(JSON.parse(String(manualCall?.[1]?.body))).toEqual({
        job_ids: ['job-sxs-2'],
        confirmed: true,
      })
    })

    // Detail drawer for shixiseng job shows safe shixiseng link and hides auto-resume send button
    const detailButtons = screen.getAllByRole('button', { name: '详情' })
    fireEvent.click(detailButtons[1])
    expect(await screen.findByText('实习僧 · 只读采集')).toBeTruthy()
    const externalLink = screen.getByRole('link', { name: '前往原平台投递' }) as HTMLAnchorElement
    expect(externalLink.href).toBe('https://www.shixiseng.com/intern/inn_998877')
    expect(screen.queryByRole('button', { name: '标记已发送' })).toBeNull()
  })
})
