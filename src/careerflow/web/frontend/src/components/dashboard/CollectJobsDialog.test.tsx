import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { CollectJobsDialog } from './CollectJobsDialog'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const data = url === '/api/config' ? { search: { keywords: ['AI'], cities: ['北京', '上海'] } }
      : url.startsWith('/api/collection/runs') ? [] : { ok: true, cities: [] }
    return new Response(JSON.stringify(data), { status: 200 })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('submits the city policy and only enables an eight hour session when explicitly selected', async () => {
  const start = vi.fn(async (_options: Record<string, unknown>) => ({ ok: true }))
  const close = vi.fn()
  render(<CollectJobsDialog open activeTask={null} onClose={close} onStart={start} />)
  await screen.findByDisplayValue('AI')
  expect(screen.getByRole('switch', { name: '持续采集' }).getAttribute('aria-checked')).toBe('false')
  fireEvent.click(screen.getByRole('switch', { name: '持续采集' }))
  expect((screen.getByLabelText('会话最长时长（小时）') as HTMLInputElement).value).toBe('8')
  fireEvent.click(screen.getByRole('button', { name: '重新采集' }))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  expect(start.mock.calls[0][0]).toMatchObject({
    platform_order: ['boss'], continuous_collection: { enabled: true, max_duration_hours: 8 },
    platforms: { boss: { cities: ['北京', '上海'], city_yield_policy: { enabled: true, warmup_minutes: 10, window_minutes: 5, min_new_jobs: 5 } } },
  })
  expect(close).toHaveBeenCalled()
})

it('full workflow hides continuous collection and submits the existing scoring behavior', async () => {
  const start = vi.fn(async (_options: Record<string, unknown>) => ({ ok: true }))
  render(<CollectJobsDialog open mode="full" activeTask={null} onClose={vi.fn()} onStart={start} />)
  await screen.findByDisplayValue('AI')
  expect(screen.queryByRole('switch', { name: '持续采集' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '开始全流程' }))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  expect(start.mock.calls[0][0].auto_score).toBe(true)
  expect(start.mock.calls[0][0].continuous_collection).toBeUndefined()
  const shixisengCheckbox = screen.getByRole('checkbox', { name: /实习僧/ }) as HTMLInputElement
  expect(shixisengCheckbox.disabled).toBe(false)
  expect((screen.getByRole('checkbox', { name: /猎聘/ }) as HTMLInputElement).disabled).toBe(true)
})

it('supports selecting shixiseng readonly collection and gracefully falls back when shixiseng city catalog fails', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/config') {
      return new Response(
        JSON.stringify({
          platforms: {
            boss: { enabled: false, search: { keywords: [], cities: [] } },
            shixiseng: { enabled: true, search: { keywords: ['后端实习'], cities: ['北京'], max_pages: 2 } },
          },
          collection: { default_order: ['shixiseng'] },
        }),
        { status: 200 },
      )
    }
    if (url === '/api/cities?platform=shixiseng') {
      return new Response(JSON.stringify({ ok: false, error: 'unavailable' }), { status: 500 })
    }
    if (url === '/api/cities') {
      return new Response(
        JSON.stringify({
          ok: true,
          cities: [
            { name: '北京', code: '101010100' },
            { name: '杭州', code: '101210100' },
            { name: '上海', code: '101020100' },
          ],
        }),
        { status: 200 },
      )
    }
    if (url.startsWith('/api/collection/runs')) {
      return new Response(JSON.stringify([]), { status: 200 })
    }
    return new Response(JSON.stringify({ ok: true, cities: [] }), { status: 200 })
  }))

  const start = vi.fn(async (_options: Record<string, unknown>) => ({ ok: true }))
  const close = vi.fn()
  render(<CollectJobsDialog open activeTask={null} onClose={close} onStart={start} />)

  await screen.findByDisplayValue('后端实习')
  expect(screen.getByText(/实习僧专属城市目录暂不可用，已回退使用通用城市列表/)).toBeTruthy()
  expect(screen.getAllByText('只读采集').length).toBeGreaterThanOrEqual(1)

  const cityGroup = screen.getByRole('group', { name: '实习僧搜索城市' })
  expect(within(cityGroup).getByLabelText('移除北京')).toBeTruthy()
  // Multi-select specific cities, then switch to mutually exclusive nationwide
  fireEvent.click(within(cityGroup).getByLabelText('杭州'))
  expect(within(cityGroup).getByLabelText('移除杭州')).toBeTruthy()
  fireEvent.click(within(cityGroup).getByRole('button', { name: '不限（全国）' }))
  expect(within(cityGroup).queryByLabelText('移除北京')).toBeNull()
  expect(within(cityGroup).getByLabelText('移除全国')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '重新采集' }))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  expect(start.mock.calls[0][0]).toMatchObject({
    platform_order: ['shixiseng'],
    platforms: {
      shixiseng: {
        keywords: ['后端实习'],
        cities: ['全国'],
        city_codes: {},
        max_pages: 2,
        sort: 'default',
      },
    },
  })
  expect(close).toHaveBeenCalled()
})

it('submits multiple specific cities selected in CollectJobsDialog without nationwide conflict', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/config') {
      return new Response(
        JSON.stringify({
          platforms: {
            boss: { enabled: false },
            shixiseng: { enabled: true, search: { keywords: ['Agent开发'], cities: ['全国'], max_pages: 1 } },
          },
          collection: { default_order: ['shixiseng'] },
        }),
        { status: 200 },
      )
    }
    if (url === '/api/cities?platform=shixiseng') {
      return new Response(
        JSON.stringify({
          ok: true,
          source: 'names',
          cities: [{ name: '杭州' }, { name: '上海' }, { name: '北京' }],
        }),
        { status: 200 },
      )
    }
    if (url.startsWith('/api/collection/runs')) {
      return new Response(JSON.stringify([]), { status: 200 })
    }
    return new Response(JSON.stringify({ ok: true, cities: [] }), { status: 200 })
  }))

  const start = vi.fn(async (_options: Record<string, unknown>) => ({ ok: true }))
  render(<CollectJobsDialog open activeTask={null} onClose={vi.fn()} onStart={start} />)

  await screen.findByDisplayValue('Agent开发')
  const cityGroup = screen.getByRole('group', { name: '实习僧搜索城市' })
  expect(within(cityGroup).getByLabelText('移除全国')).toBeTruthy()
  fireEvent.click(within(cityGroup).getByLabelText('杭州'))
  expect(within(cityGroup).queryByLabelText('移除全国')).toBeNull()
  fireEvent.click(within(cityGroup).getByLabelText('上海'))

  fireEvent.click(screen.getByRole('button', { name: '重新采集' }))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  expect(start.mock.calls[0][0]).toMatchObject({
    platform_order: ['shixiseng'],
    platforms: {
      shixiseng: {
        keywords: ['Agent开发'],
        cities: ['杭州', '上海'],
        city_codes: {},
      },
    },
  })
})

it('shows search fields only for checked platforms, in queue order', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const data = url === '/api/config'
      ? {
          platforms: {
            boss: { enabled: true, search: { keywords: ['AI'], cities: ['武汉'] } },
            zhilian: { enabled: false, search: { keywords: ['数据'], cities: ['武汉'] } },
            shixiseng: { enabled: true, search: { keywords: ['实习'], cities: ['武汉'] } },
          },
          // 智联仍在旧队列里但没有启用，不能占位置。
          collection: { default_order: ['shixiseng', 'zhilian'] },
        }
      : url.startsWith('/api/collection/runs') ? [] : { ok: true, cities: [{ name: '武汉', code: '101200100' }] }
    return new Response(JSON.stringify(data), { status: 200 })
  }))
  const start = vi.fn(async (_options: Record<string, unknown>) => ({ ok: true }))
  render(<CollectJobsDialog open activeTask={null} onClose={vi.fn()} onStart={start} />)
  await screen.findByDisplayValue('AI')

  const fieldGroups = () => screen.getAllByRole('region', { name: /采集条件$/ }).map(item => item.getAttribute('aria-label'))
  expect(fieldGroups()).toEqual(['实习僧采集条件', 'BOSS 直聘采集条件'])
  expect(screen.queryByDisplayValue('数据')).toBeNull()

  // One step up is enough: no unchecked platform sits between the two.
  fireEvent.click(screen.getAllByRole('button', { name: '上移' })[1])
  expect(fieldGroups()).toEqual(['BOSS 直聘采集条件', '实习僧采集条件'])

  fireEvent.click(screen.getByRole('checkbox', { name: /智联招聘/ }))
  expect(fieldGroups()).toEqual(['BOSS 直聘采集条件', '实习僧采集条件', '智联招聘采集条件'])
  expect(screen.getByDisplayValue('数据')).toBeTruthy()

  for (const name of [/BOSS 直聘/, /实习僧/, /智联招聘/]) fireEvent.click(screen.getByRole('checkbox', { name }))
  expect(screen.queryAllByRole('region', { name: /采集条件$/ })).toHaveLength(0)
  expect(screen.getByText(/勾选平台后/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '重新采集' }))
  expect(screen.getByText('至少勾选一个平台。')).toBeTruthy()
  expect(start).not.toHaveBeenCalled()
})

function stubBossConfig(filters: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const data = url === '/api/config'
      ? { platforms: { boss: { enabled: true, search: { keywords: ['AI'], cities: ['武汉'], filters } } } }
      : url.startsWith('/api/collection/runs') ? [] : { ok: true, cities: [] }
    return new Response(JSON.stringify(data), { status: 200 })
  }))
}

it('collects only the chosen job type and keeps the other BOSS filters', async () => {
  stubBossConfig({ degree: ['本科', '硕士'] })
  const start = vi.fn(async (_options: Record<string, unknown>) => ({ ok: true }))
  render(<CollectJobsDialog open activeTask={null} onClose={vi.fn()} onStart={start} />)
  await screen.findByDisplayValue('AI')
  const types = within(screen.getByRole('group', { name: '求职类型' }))
  expect(types.getAllByRole('button').map(button => button.textContent)).toEqual(['不限', '全职', '兼职', '实习'])
  expect(types.getByRole('button', { name: '不限' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(types.getByRole('button', { name: '实习' }))
  expect(types.getByRole('button', { name: '实习' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '重新采集' }))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  expect(start.mock.calls[0][0]).toMatchObject({
    platforms: { boss: { filters: { degree: ['本科', '硕士'], job_type: ['实习'] } } },
  })
})

it('restores the last job type and can go back to 不限', async () => {
  stubBossConfig({ degree: ['本科'], job_type: ['实习'] })
  const start = vi.fn(async (_options: Record<string, any>) => ({ ok: true }))
  render(<CollectJobsDialog open activeTask={null} onClose={vi.fn()} onStart={start} />)
  await screen.findByDisplayValue('AI')
  const types = within(screen.getByRole('group', { name: '求职类型' }))
  expect(types.getByRole('button', { name: '实习' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(types.getByRole('button', { name: '不限' }))
  fireEvent.click(screen.getByRole('button', { name: '重新采集' }))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  expect(start.mock.calls[0][0].platforms.boss.filters).toEqual({ degree: ['本科'] })
})

it('applies one job type to every platform and leaves 实习僧 out of full-time runs', async () => {
  const search = { keywords: ['AI'], cities: ['上海'], city_codes: { 上海: '020000' } }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const data = url === '/api/config'
      ? {
          platforms: {
            boss: { enabled: true, search: { ...search, filters: { degree: ['本科'] } } },
            '51job': { enabled: true, search: { ...search, filters: { job_type: ['实习'] } } },
            shixiseng: { enabled: true, search },
          },
          collection: { default_order: ['boss', '51job', 'shixiseng'] },
        }
      : url.startsWith('/api/collection/runs')
        ? []
        : { ok: true, cities: [{ name: '上海', code: '020000' }] }
    return new Response(JSON.stringify(data), { status: 200 })
  }))
  const start = vi.fn(async (_options: Record<string, any>) => ({ ok: false, error: '演练' }))
  render(<CollectJobsDialog open activeTask={null} onClose={vi.fn()} onStart={start} />)
  await screen.findAllByDisplayValue('AI')

  // One choice for all, starting from what was saved for any platform
  const types = within(screen.getByRole('group', { name: '求职类型' }))
  expect(types.getByRole('button', { name: '实习' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '重新采集' }))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  expect(start.mock.calls[0][0].platform_order).toEqual(['boss', '51job', 'shixiseng'])
  expect(start.mock.calls[0][0].platforms.boss.filters).toEqual({ degree: ['本科'], job_type: ['实习'] })
  expect(start.mock.calls[0][0].platforms['51job'].filters).toEqual({ job_type: ['实习'] })
  expect(start.mock.calls[0][0].platforms.shixiseng.filters).toBeUndefined()

  fireEvent.click(types.getByRole('button', { name: '全职' }))
  expect((screen.getByRole('checkbox', { name: '实习僧' }) as HTMLInputElement).disabled).toBe(true)
  await waitFor(() => expect((screen.getByRole('button', { name: '重新采集' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: '重新采集' }))
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2))
  expect(start.mock.calls[1][0].platform_order).toEqual(['boss', '51job'])
  expect(start.mock.calls[1][0].platforms['51job'].filters).toEqual({ job_type: ['全职'] })
})
