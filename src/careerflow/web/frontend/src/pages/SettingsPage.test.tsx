import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  it('opens the matching panel for every tab', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => (
      new Response(JSON.stringify(String(input).includes('/api/about') ? { version: '9.9.9' } : {}), { status: 200 })
    )))
    renderSettings()

    const headings: Record<string, string> = {
      '平台采集': '多平台搜索与采集配置',
      'AI 服务与模型': 'AI 服务商与模型配置',
      '关于与备份': '数据与备份',
      '简历与档案': '简历与个人求职档案',
    }
    const tabs = within(await screen.findByRole('tablist')).getAllByRole('tab')
    for (const tab of tabs) {
      fireEvent.click(tab)
      await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'))
      const heading = headings[tab.textContent?.trim() || '']
      if (heading) expect(await screen.findByText(heading)).toBeTruthy()
    }
    expect(tabs).toHaveLength(6)
  })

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

  it('forwards draft ai with boolean trust_env to /api/config/models, surfaces backend errors, and allows manual model ID save on failure or empty list', async () => {
    let savedConfig: Record<string, any> = {
      profile: { education: '本科', ai_greeting_enabled: true },
      ai: {
        service: 'deepseek',
        provider: 'openai_compatible',
        base_url: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        api_key_masked: 'sk-****1234',
        trust_env: false,
      },
      scoring: {},
      throttle: {},
      follow_up: {},
      monitor: {},
    }
    let modelsAttempt = 0
    const postedModelsBodies: Array<Record<string, any>> = []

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
        return jsonResponse({ companies: [] })
      }
      if (url.startsWith('/api/cities')) {
        return jsonResponse({ ok: true, cities: [] })
      }
      if (url === '/api/resume') {
        return jsonResponse(null)
      }
      if (url === '/api/config/models') {
        postedModelsBodies.push(JSON.parse(String(init?.body)))
        modelsAttempt += 1
        if (modelsAttempt === 1) {
          return jsonResponse({ detail: '上游网关 502：代理拒绝连接' }, 502)
        }
        return jsonResponse({ models: [] }, 200)
      }
      return jsonResponse({})
    })

    vi.stubGlobal('fetch', fetchMock)
    renderSettings('/settings?tab=ai')

    expect(await screen.findByText('AI 服务商与模型配置')).toBeTruthy()

    // Toggle trust_env switch ON and fetch models -> backend fails with detail
    const trustEnvSwitch = screen.getByRole('switch', { name: '使用系统代理和证书环境变量' })
    expect(trustEnvSwitch.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(trustEnvSwitch)
    expect(trustEnvSwitch.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: '获取模型列表' }))
    expect(await screen.findByText('上游网关 502：代理拒绝连接')).toBeTruthy()
    expect(postedModelsBodies[0]).toMatchObject({
      ai: {
        service: 'deepseek',
        provider: 'openai_compatible',
        base_url: 'https://api.deepseek.com',
        trust_env: true,
      },
    })

    // Failure must NOT block manual model ID input or saving config
    const modelInput = screen.getByLabelText('模型名称') as HTMLInputElement
    expect(modelInput.disabled).toBe(false)
    fireEvent.change(modelInput, { target: { value: 'custom-deepseek-v3' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))

    await waitFor(() => {
      expect(savedConfig.ai.model).toBe('custom-deepseek-v3')
      expect(savedConfig.ai.trust_env).toBe(true)
    })

    // Toggle trust_env OFF and return empty models list -> still allows manual entry and save
    fireEvent.click(screen.getByRole('switch', { name: '使用系统代理和证书环境变量' }))
    fireEvent.click(screen.getByRole('button', { name: '获取模型列表' }))
    expect(await screen.findByText(/服务商未返回可用模型/)).toBeTruthy()
    expect(postedModelsBodies[1].ai.trust_env).toBe(false)

    fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'manual-fallback-model' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => {
      expect(savedConfig.ai.model).toBe('manual-fallback-model')
      expect(savedConfig.ai.trust_env).toBe(false)
    })
  })

  it('safely handles legacy config without shixiseng, falls back to general cities when shixiseng city API fails, and saves shixiseng search config', async () => {
    let savedConfig: Record<string, any> = {
      profile: { education: '本科', ai_greeting_enabled: true, target_cities: ['北京'] },
      platforms: {
        boss: { enabled: true, search: { keywords: ['前端'], cities: ['北京'], max_pages: 3 } },
      },
      collection: { default_order: ['boss'] },
      ai: { service: 'anthropic', provider: 'anthropic', model: 'claude-sonnet-5-6' },
      scoring: {},
      throttle: {},
      follow_up: {},
      monitor: {},
    }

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
        return jsonResponse({ companies: [] })
      }
      if (url === '/api/cities?platform=shixiseng') {
        return jsonResponse({ ok: false, error: '暂未同步实习僧城市' }, 500)
      }
      if (url === '/api/cities') {
        return jsonResponse({
          ok: true,
          cities: [
            { name: '北京', code: '101010100' },
            { name: '上海', code: '101020100' },
          ],
        })
      }
      if (url.startsWith('/api/cities?platform=')) {
        return jsonResponse({ ok: true, cities: [{ name: '北京', code: '530' }] })
      }
      if (url === '/api/resume') {
        return jsonResponse(null)
      }
      return jsonResponse({})
    })

    vi.stubGlobal('fetch', fetchMock)
    renderSettings('/settings?tab=platforms')

    expect(await screen.findByText('多平台搜索与采集配置')).toBeTruthy()
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/cities?platform=shixiseng')).toBe(true)

    // Enable shixiseng even though legacy config omitted config.platforms.shixiseng
    const shixisengCheckbox = screen.getByRole('checkbox', { name: /实习僧/ }) as HTMLInputElement
    expect(shixisengCheckbox.checked).toBe(false)
    fireEvent.click(shixisengCheckbox)
    expect(shixisengCheckbox.checked).toBe(true)

    // Fallback hint to general cities is shown gracefully
    expect(await screen.findByText(/实习僧专属城市目录暂未返回，已自动回退使用通用城市列表（2 个城市）/)).toBeTruthy()

    // Use multi-select & mutually exclusive nationwide button for shixiseng
    const shixisengGroup = screen.getByRole('group', { name: '实习僧搜索城市' })
    fireEvent.click(within(shixisengGroup).getByRole('button', { name: '不限（全国）' }))
    expect(within(shixisengGroup).getByLabelText('移除全国')).toBeTruthy()
    fireEvent.click(within(shixisengGroup).getByLabelText('北京'))
    expect(within(shixisengGroup).queryByLabelText('移除全国')).toBeNull()
    fireEvent.change(within(shixisengGroup).getByLabelText('搜索实习僧城市'), { target: { value: '上海' } })
    fireEvent.click(within(shixisengGroup).getByLabelText('上海'))
    fireEvent.click(within(shixisengGroup).getByLabelText('移除上海'))
    fireEvent.click(within(shixisengGroup).getByLabelText('上海'))
    fireEvent.change(screen.getByLabelText('实习僧筛选：每周到岗'), { target: { value: '3天' } })
    fireEvent.change(screen.getByLabelText('实习僧筛选：学历要求'), { target: { value: '本科' } })
    fireEvent.change(screen.getByLabelText('实习僧投递：到岗时间'), { target: { value: '1周内' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))

    await waitFor(() => {
      expect(savedConfig.platforms?.shixiseng?.enabled).toBe(true)
      expect(savedConfig.platforms?.shixiseng?.search?.cities).toEqual(['北京', '上海'])
      expect(savedConfig.platforms?.shixiseng?.search?.city_codes).toEqual({})
      expect(savedConfig.platforms?.shixiseng?.search?.filters).toEqual({ days: '3天', degree: '本科' })
      expect(savedConfig.platforms?.shixiseng?.apply).toEqual({ report_time: '1周内' })
      expect(savedConfig.collection?.default_order).toContain('shixiseng')
    })

    // Reload and verify roundtrip + switching to nationwide
    cleanup()
    renderSettings('/settings?tab=platforms')
    const reloadedGroup = await screen.findByRole('group', { name: '实习僧搜索城市' })
    expect(within(reloadedGroup).getByLabelText('移除上海')).toBeTruthy()
    expect(within(reloadedGroup).getByLabelText('移除北京')).toBeTruthy()
    expect((screen.getByLabelText('实习僧筛选：每周到岗') as HTMLSelectElement).value).toBe('3天')
    expect((screen.getByLabelText('实习僧投递：每周出勤') as HTMLSelectElement).value).toBe('')
    fireEvent.click(within(reloadedGroup).getByRole('button', { name: '不限（全国）' }))
    expect(within(reloadedGroup).queryByLabelText('移除北京')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(savedConfig.platforms?.shixiseng?.search?.cities).toEqual(['全国']))

    // BOSS CityMultiSelect also supports mutually exclusive nationwide toggle with 100010000
    const bossNationwideBtn = screen.getAllByRole('button', { name: '不限（全国）' })[0]
    fireEvent.click(bossNationwideBtn)
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => {
      expect(savedConfig.platforms?.boss?.search?.cities).toEqual(['全国'])
      expect(savedConfig.platforms?.boss?.search?.city_codes?.['全国']).toBe('100010000')
    })

    // Non-BOSS platforms (e.g., zhilian) also use multi-select without native <datalist>
    fireEvent.click(screen.getByRole('checkbox', { name: /智联招聘/ }))
    const zhilianGroup = await screen.findByRole('group', { name: '智联搜索城市' })
    expect(document.querySelector('datalist')).toBeNull()
    fireEvent.click(within(zhilianGroup).getByLabelText('北京'))
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => {
      expect(savedConfig.platforms?.zhilian?.search?.cities).toEqual(['北京'])
      expect(savedConfig.platforms?.zhilian?.search?.city_codes?.['北京']).toBe('530')
    })
  })
})
