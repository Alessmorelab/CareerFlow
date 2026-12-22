import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CollectJobsDialog } from '@/components/dashboard/CollectJobsDialog'
import { JobsTable } from '@/components/dashboard/JobsTable'
import { JobFilterBar } from '@/components/jobs/JobFilterBar'
import { EMPTY_JOB_FILTERS } from '@/lib/jobFilters'
import type { Job } from '@/types/careerflow'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('filters jobs by 实习僧 using the backend platform id', () => {
  const onChange = vi.fn()
  render(<JobFilterBar filters={EMPTY_JOB_FILTERS} onChange={onChange} onReset={vi.fn()}
    resultCount={1} totalCount={1} showSource />)
  fireEvent.click(screen.getByText('来源平台：全部'))
  fireEvent.click(screen.getByRole('checkbox', { name: '实习僧' }))
  expect(onChange).toHaveBeenCalledWith({ ...EMPTY_JOB_FILTERS, sourcePlatform: ['shixiseng'] })
})

it('shows an internship row as a deliverable source', () => {
  const job = { id: 'shixiseng:intern1', source_platform: 'shixiseng', title: '数据实习生',
    company: '示例公司', status: 'new', city: '上海', education: '本科' } as unknown as Job
  render(<JobsTable jobs={[job]} page={1} pageSize={10} total={1} onPageChange={vi.fn()}
    selectedIds={[]} onToggleSelected={vi.fn()} sortBy="created_at" sortOrder="desc" onSortChange={vi.fn()} />)
  expect(screen.getByText('实习僧')).toBeTruthy()
  expect(screen.queryByText(/只读/)).toBeNull()
})

it('submits only the checked internship platform with its own search settings', async () => {
  const search = { keywords: ['数据'], cities: ['上海'], city_codes: { 上海: '上海' }, max_pages: 1 }
  const config = { platforms: { boss: { enabled: false }, shixiseng: { enabled: false, search } } }
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    const data = path === '/api/config' ? config : { runs: [], cities: [{ name: '上海', code: '上海' }] }
    return new Response(JSON.stringify(data), { status: 200 })
  }))
  const start = vi.fn(async () => ({ ok: true }))
  render(<CollectJobsDialog open activeTask={null} onClose={vi.fn()} onStart={start} />)
  await waitFor(() => expect((screen.getByLabelText('BOSS 直聘') as HTMLInputElement).checked).toBe(false))
  const checkbox = screen.getByRole('checkbox', { name: '实习僧' }) as HTMLInputElement
  expect(checkbox.checked).toBe(false)
  fireEvent.click(checkbox)
  expect(checkbox.checked).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '重新采集' }))
  await waitFor(() => expect(start).toHaveBeenCalledWith(expect.objectContaining({
    platform_order: ['shixiseng'],
    platforms: { shixiseng: expect.objectContaining({ keywords: ['数据'], cities: ['上海'], max_pages: 1 }) },
  })))
})
