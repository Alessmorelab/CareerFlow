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

  it('supports shixiseng filtering, confirmed direct delivery and manual_sent, without greeting or resume sending', async () => {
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
      if (url === '/api/workbench/deliver' && init?.method === 'POST') {
        return jsonResponse({ queued_count: 1 })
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
    expect(screen.getAllByText('实习僧', { selector: 'td span' }).length).toBeGreaterThanOrEqual(2)

    // Verify search request carried shixiseng platform filter
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/api/jobs/search') && String(url).includes('platform=shixiseng')),
    ).toBe(true)

    // Delivery needs a confirmation that says which resume goes out
    fireEvent.click(screen.getByLabelText('选择 青藤实验室 AI 工程实习生'))
    const deliverCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url) === '/api/workbench/deliver')
    fireEvent.click(screen.getByRole('button', { name: '投递所选' }))
    const deliverDialog = screen.getByRole('alertdialog')
    expect(deliverDialog.textContent).toContain('1 个实习僧岗位会直接投出你存在实习僧上的简历')
    expect(deliverDialog.textContent).not.toContain('招呼语')
    expect(deliverCalls()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: '确认投递' }))
    await waitFor(() => expect(deliverCalls()).toHaveLength(1))
    expect(JSON.parse(String(deliverCalls()[0][1]?.body))).toEqual({ job_ids: ['job-sxs-2'] })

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
    const externalLink = (await screen.findByRole('link', { name: '查看原岗位页' })) as HTMLAnchorElement
    expect(screen.queryByRole('region', { name: '招呼语' })).toBeNull()
    expect(screen.getByText(/投递用的是你存在实习僧上的简历/)).toBeTruthy()
    expect(externalLink.href).toBe('https://www.shixiseng.com/intern/inn_998877')
    expect(screen.queryByRole('button', { name: '标记已发送' })).toBeNull()
  })

  it('generates and edits tailored resume directly from JobDetailDrawer even for read-only platforms', async () => {
    let resumeState: {
      status: string
      markdown: string
      has_resume: boolean
      pdf_ready: boolean
      image_url: string | null
    } = {
      status: 'missing',
      markdown: '',
      has_resume: false,
      pdf_ready: false,
      image_url: null,
    }
    const zhilianJob = {
      id: 'job-zl-resume',
      source_platform: 'zhilian',
      company: '星海科技',
      title: 'Python 后端工程师',
      salary: '25-35K',
      city: '杭州',
      education: '本科',
      recruitment_type: 'experienced',
      score: 88,
      score_reason: '后端匹配',
      jd: '负责服务端开发',
      greeting: '您好',
      status: 'ready',
      hr_name: '陈女士',
      hr_title: 'HR',
      hr_active: '今日活跃',
      company_size: '100-499人',
      company_industry: '互联网',
      url: 'https://www.zhaopin.com/job/999',
      created_at: '2026-12-05T08:00:00Z',
    }

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/config/blocked-companies') return jsonResponse({ companies: [] })
      if (url.startsWith('/api/jobs/search')) {
        return jsonResponse({ items: [zhilianJob], total: 1, all_total: 1, city_options: ['杭州'] })
      }
      if (url === '/api/jobs/job-zl-resume') {
        return jsonResponse({
          ...zhilianJob,
          resume_path: resumeState.has_resume ? '星海科技_Python_job-zl-resume.pdf' : '',
        })
      }
      if (url === '/api/jobs/job-zl-resume/score-trace') {
        return jsonResponse({ job_id: 'job-zl-resume', state: 'unavailable' })
      }
      if (url === '/api/jobs/job-zl-resume/outreach-resume') {
        if (init?.method === 'PUT') {
          const payload = JSON.parse(String(init.body))
          resumeState = {
            ...resumeState,
            markdown: payload.markdown,
            has_resume: true,
            pdf_ready: true,
          }
          return jsonResponse({
            success: true,
            status: 'needs_review',
            resume_path: '星海科技_Python_job-zl-resume.pdf',
            pdf_ready: true,
          })
        }
        return jsonResponse(resumeState)
      }
      if (url === '/api/jobs/job-zl-resume/resume/generate' && init?.method === 'POST') {
        resumeState = {
          status: 'needs_review',
          markdown: '# 张三\n\n## 个人优势\nPython 后端开发',
          has_resume: true,
          pdf_ready: true,
          image_url: '/api/jobs/job-zl-resume/outreach-resume/image',
        }
        return jsonResponse({
          success: true,
          resume_path: '星海科技_Python_job-zl-resume.pdf',
          pdf_ready: true,
          status: 'needs_review',
          image_url: resumeState.image_url,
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
          task: null,
          last_task: null,
        })
      }
      return jsonResponse({})
    })

    vi.stubGlobal('fetch', fetchMock)

    renderJobs('/jobs?platform=zhilian')
    expect(await screen.findByText('星海科技')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '详情' }))

    // One-click generate tailored resume
    const generateBtn = await screen.findByRole('button', { name: '生成定制简历' })
    fireEvent.click(generateBtn)

    // After generation: Download PDF, Edit Content, and Regenerate are visible
    expect(await screen.findByRole('button', { name: '下载 PDF' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新生成' })).toBeTruthy()
    const editBtn = screen.getByRole('button', { name: '编辑内容' })
    fireEvent.click(editBtn)

    // Edit content and update PDF
    const editor = screen.getByLabelText('编辑定制简历内容') as HTMLTextAreaElement
    expect(editor.value).toContain('Python 后端开发')
    fireEvent.change(editor, { target: { value: '# 张三\n\n## 个人优势\n高并发 Python 后端开发' } })
    fireEvent.click(screen.getByRole('button', { name: '保存并更新 PDF' }))

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/jobs/job-zl-resume/outreach-resume' && init?.method === 'PUT',
      )
      expect(putCall).toBeTruthy()
      expect(JSON.parse(String(putCall?.[1]?.body))).toEqual({
        markdown: '# 张三\n\n## 个人优势\n高并发 Python 后端开发',
        source: 'human_edit',
      })
    })
  })

  it.each([
    [{ affected_count: 0, blocked: [{ job_id: 'job-1' }] }, '岗位没有移入回收站', true],
    [{ affected_count: 2, blocked: [{ job_id: 'job-1' }] }, '已移入回收站 2 条，保留 1 条', true],
    [{ affected_count: 1, blocked: [] }, '已移入回收站 1 条岗位', false],
  ])('reports what the recycle request really did: %j', async (deleteResult, message, explainsKept) => {
    const job = { id: 'job-1', source_platform: 'boss', company: '南风电商', title: '后端工程师', status: 'replied' }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/jobs/soft-delete')) return jsonResponse(deleteResult)
        if (url.includes('/api/jobs/search')) return jsonResponse({ items: [job], total: 1 })
        return jsonResponse({})
      }),
    )
    renderJobs()

    fireEvent.click(await screen.findByRole('button', { name: '将 南风电商 后端工程师 移入回收站' }))
    const confirmButtons = await waitFor(() => {
      const found = screen.getAllByRole('button', { name: '移入回收站' })
      expect(found.length).toBeGreaterThan(1)
      return found
    })
    fireEvent.click(confirmButtons[confirmButtons.length - 1])

    expect(await screen.findByText(message)).toBeTruthy()
    expect(Boolean(screen.queryByText(/需要保留，不能移入回收站/))).toBe(explainsKept)
  })

  it('shows readable status and local delete time when the recycle bin is opened directly', async () => {
    const job = {
      id: 'job-1', source_platform: 'boss', company: '云帆科技', title: '后端工程师',
      status: 'ready', deleted_at: '2026-12-22 07:37:11',
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('deleted=only') ? jsonResponse([job], 200, { 'X-Total-Count': '1' }) : jsonResponse({}),
      ),
    )
    renderJobs('/jobs?tab=recycle')

    const row = (await screen.findByText('云帆科技')).closest('tr')!
    const local = new Date('2026-12-22T07:37:11Z')
    const clock = [local.getHours(), local.getMinutes()].map(part => String(part).padStart(2, '0')).join(':')
    expect(row.textContent).toContain('待确认')
    expect(row.textContent).not.toContain('ready')
    expect(row.textContent).toContain(clock)
    expect(screen.getByRole('tab', { name: /^岗位/ }).textContent).toBe('岗位')
  })
})
