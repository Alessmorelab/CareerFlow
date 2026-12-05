import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Sidebar } from './Sidebar'

afterEach(cleanup)

function renderSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Sidebar {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Sidebar', () => {
  it('renders CareerFlow brand, 4 routes, pending badge, and expands from logo when collapsed', () => {
    const onToggle = vi.fn()
    const onNavigate = vi.fn()
    renderSidebar({ collapsed: true, pendingReplies: 3, onToggle, onNavigate })

    fireEvent.click(screen.getByRole('button', { name: '展开导航' }))
    expect(onToggle).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('link', { name: '岗位池' }))
    expect(onNavigate).toHaveBeenCalledTimes(1)

    expect(screen.getByRole('link', { name: '工作台' }).getAttribute('href')).toBe('/workbench')
    expect(screen.getByRole('link', { name: '岗位池' }).getAttribute('href')).toBe('/jobs')
    expect(screen.getByRole('link', { name: '沟通与监测' }).getAttribute('href')).toBe('/outreach')
    expect(screen.getByRole('link', { name: '系统配置' }).getAttribute('href')).toBe('/settings')
    expect(screen.getByLabelText('有待处理事项')).not.toBeNull()
    expect(screen.queryByRole('link', { name: /GitHub/i })).toBeNull()
  })

  it('provides a collapse button in the expanded navigation', () => {
    const onToggle = vi.fn()
    renderSidebar({ pendingReplies: 0, onToggle })
    fireEvent.click(screen.getByRole('button', { name: '收起导航' }))
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: '收起导航' }).getAttribute('aria-expanded')).toBe('true')
  })
})
