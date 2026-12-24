import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { HeldBackJobs } from './HeldBackJobs'
import type { HeldBackJob } from '@/types/careerflow'

afterEach(cleanup)

const job = (id: string, extra: Partial<HeldBackJob> = {}) =>
  ({
    id, title: `岗位${id}`, company: '星辰科技', city: '武汉', salary: '15-25K', source_platform: 'boss',
    score: 55, raw_score: 78, score_caps: ['technical_required'], hard_gaps: ['熟悉 Linux→未体现'], ...extra,
  }) as HeldBackJob

it('shows both scores and the missing requirement, and reports each decision', () => {
  const decide = vi.fn()
  const detail = vi.fn()
  const item = job('a')
  render(<HeldBackJobs jobs={[item]} busyIds={new Set()} onDecide={decide} onDetail={detail} />)
  expect(screen.getByText('78')).toBeTruthy()
  expect(screen.getByText('压到 55')).toBeTruthy()
  expect(screen.getByText('有硬技术缺口，分数封顶')).toBeTruthy()
  expect(screen.getByText('熟悉 Linux→未体现')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '我符合，加入待确认' }))
  fireEvent.click(screen.getByRole('button', { name: '跳过' }))
  fireEvent.click(screen.getByRole('button', { name: '详情' }))
  expect(decide.mock.calls).toEqual([[item, true], [item, false]])
  expect(detail).toHaveBeenCalledWith(item)
})

it('hides when empty, blocks a job being saved and folds a long list', () => {
  const { container, rerender } = render(
    <HeldBackJobs jobs={[]} busyIds={new Set()} onDecide={vi.fn()} onDetail={vi.fn()} />,
  )
  expect(container.innerHTML).toBe('')
  const jobs = ['1', '2', '3', '4', '5', '6'].map(id => job(id))
  rerender(<HeldBackJobs jobs={jobs} busyIds={new Set(['1'])} onDecide={vi.fn()} onDetail={vi.fn()} />)
  const accepts = screen.getAllByRole('button', { name: '我符合，加入待确认' }) as HTMLButtonElement[]
  expect(accepts.map(button => button.disabled)).toEqual([true, false, false, false, false])
  fireEvent.click(screen.getByRole('button', { name: '显示全部 6 个' }))
  expect(screen.getByText('岗位6')).toBeTruthy()
})
