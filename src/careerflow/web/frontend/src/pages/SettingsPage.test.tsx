import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import SettingsPage from './SettingsPage'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { ToastViewport } from '@/components/common/ToastViewport'
import { useAppStore } from '@/store/useAppStore'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderSettings(initialUrl = '/settings') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <SettingsPage />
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

describe('SettingsPage', () => {
  it('renders 5 tabs, omits /api/config/schema and dedup.history_file, enforces base_url API key guard, and manages blocked companies', async () => {
    let savedConfig: Record<string, any> = {
      profile: { education: '本科', ai_greeting_enabled: true },
      ai: {
        service: 'deepseek',
        provider: 'openai_compatible',
        base_url: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        api_key_masked: 'sk-****1234',
      },
      scoring: {},
      throttle: {},
      follow_up: {},
      monitor: {},
    }
    let blockedCompanies = ['旧外包公司']

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/config') {
        if (init?.method === 'POST') {
          savedConfig = JSON.parse(String(init.body))
          return jsonResponse({ success: true })
        }
        return jsonResponse(savedConfig)
      }
      if (url.startsWith('/api/config/blocked-companies')) {
        if (init?.method === 'POST') {
          const { company } = JSON.parse(String(init.body))
          blockedCompanies = [...blockedCompanies, company]
          return jsonResponse({ ok: true, companies: blockedCompanies })
        }
        if (init?.method === 'DELETE') {
          const parsed = new URL(url, 'http://localhost')
          const company = parsed.searchParams.get('company')
          blockedCompanies = blockedCompanies.filter(c => c !== company)
          return jsonResponse({ ok: true, companies: blockedCompanies })
        }
        return jsonResponse({ companies: blockedCompanies })
      }
      if (url.startsWith('/api/cities')) {
        return jsonResponse({ ok: true, cities: [] })
      }
      if (url === '/api/resume') {
        return jsonResponse(null)
      }
      if (url === '/api/config/models') {
        return jsonResponse({ models: ['model-a'] })
      }
      return jsonResponse({})
    })

    vi.stubGlobal('fetch', fetchMock)
    renderSettings()

    // Wait for config to load
    expect(await screen.findByText('简历与个人求职档案')).toBeTruthy()

    // Verify 5 tabs exist and /api/config/schema is NEVER fetched
    expect(screen.getByRole('tab', { name: '简历与档案' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '平台采集' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'AI 服务与模型' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '评分与风控' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '监测与跟进' })).toBeTruthy()
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/config/schema')).toBe(false)
    expect(screen.queryByText('历史记录文件路径')).toBeNull()

    // Switch to AI tab -> modify base_url -> must warn and block model fetch without new API key
    fireEvent.click(screen.getByRole('tab', { name: 'AI 服务与模型' }))
    const baseUrlInput = screen.getByLabelText('Base URL')
    fireEvent.change(baseUrlInput, { target: { value: 'https://custom-proxy.example/v1' } })

    expect(screen.getByRole('alert').textContent).toContain('重新输入对应的 API Key')
    fireEvent.click(screen.getByRole('button', { name: '获取模型列表' }))
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/config/models')).toBe(false)

    // Enter new API key -> now fetching models succeeds
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-new-key-999' } })
    fireEvent.click(screen.getByRole('button', { name: '获取模型列表' }))
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/config/models')).toBe(true),
    )

    // Switch to 评分与风控 tab -> verify frozen defaults (70, 09:00-17:00) & blocked companies CRUD
    fireEvent.click(screen.getByRole('tab', { name: '评分与风控' }))
    expect(screen.getByText('通过阈值：70 分')).toBeTruthy()
    expect((screen.getByLabelText('时间段 1 结束时间') as HTMLInputElement).value).toBe('17:00')

    // Add blocked company
    fireEvent.change(screen.getByLabelText('新增屏蔽公司'), { target: { value: '测试外包' } })
    fireEvent.click(screen.getByRole('button', { name: '添加屏蔽' }))
    expect(await screen.findByText('测试外包')).toBeTruthy()

    // Remove blocked company via ConfirmDialog
    fireEvent.click(screen.getByRole('button', { name: '移除屏蔽公司 旧外包公司' }))
    fireEvent.click(screen.getByRole('button', { name: '解除屏蔽' }))
    await waitFor(() => expect(screen.queryByText('旧外包公司')).toBeNull())

    // Switch to 监测与跟进 tab -> verify frozen default 48 hours
    fireEvent.click(screen.getByRole('tab', { name: '监测与跟进' }))
    const followUpInput = screen.getByDisplayValue('48') as HTMLInputElement
    expect(followUpInput).toBeTruthy()
  })
})
