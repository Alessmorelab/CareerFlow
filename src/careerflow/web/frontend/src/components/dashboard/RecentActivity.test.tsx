import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { RecentActivity } from './RecentActivity'

afterEach(cleanup)

it('shows UTC activity timestamps in local time', () => {
  const item = { id: 1, job_id: 'a', action: 'sent', detail: '', created_at: '2026-12-05 02:05:00', title: '', company: '' }
  const { container } = render(<RecentActivity data={[item as never]} />)
  const local = new Date('2026-12-05T02:05:00Z')
  const pad = (part: number) => String(part).padStart(2, '0')
  expect(container.querySelector('time')?.textContent).toBe(
    `${pad(local.getMonth() + 1)}-${pad(local.getDate())} ${pad(local.getHours())}:${pad(local.getMinutes())}`,
  )
})
