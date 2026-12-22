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
