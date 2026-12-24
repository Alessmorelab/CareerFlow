import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { useState } from 'react'
import { OnboardingTour, START_ONBOARDING_EVENT } from './OnboardingTour'

function SaveControl() {
  const [dirty, setDirty] = useState(true)
  return (
    <button data-tour="config-save" disabled={!dirty} onClick={() => setDirty(false)}>
      保存配置
    </button>
  )
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('walks from the highlighted settings entry across the CareerFlow tour steps', async () => {
  render(
    <MemoryRouter initialEntries={['/workbench']}>
      <Link to="/workbench" data-tour="nav-workbench">
        工作台
      </Link>
      <Link to="/settings" data-tour="nav-settings">
        系统配置
      </Link>
      <Routes>
        <Route
          path="/workbench"
          element={<button data-tour="check-preflight">检查运行环境</button>}
        />
        <Route
          path="/settings"
          element={
            <>
              <div data-tour="resume-upload">简历上传区域</div>
              <button data-tour="tab-platforms">平台采集</button>
              <div data-tour="search-keywords">搜索关键词</div>
              <button data-tour="tab-ai">AI 服务与模型</button>
              <div data-tour="ai-fields">模型与 API Key</div>
              <SaveControl />
            </>
          }
        />
      </Routes>
      <OnboardingTour />
    </MemoryRouter>,
  )

  act(() => window.dispatchEvent(new Event(START_ONBOARDING_EVENT)))
  expect((await screen.findByRole('dialog', { name: '交互引导' })).textContent).toContain('系统配置')
  fireEvent.click(screen.getByRole('link', { name: '系统配置' }))
  expect((await screen.findByRole('dialog', { name: '交互引导' })).textContent).toContain('上传个人简历')
  fireEvent.click(screen.getByRole('button', { name: '下一步' }))
  fireEvent.click(screen.getByRole('button', { name: '平台采集' }))
  expect((await screen.findByRole('dialog', { name: '交互引导' })).textContent).toContain('搜索关键词')
  fireEvent.click(screen.getByRole('button', { name: '下一步' }))
  fireEvent.click(screen.getByRole('button', { name: 'AI 服务与模型' }))
  expect((await screen.findByRole('dialog', { name: '交互引导' })).textContent).toContain('连接 AI 服务')
  fireEvent.click(screen.getByRole('button', { name: '下一步' }))
  expect((screen.getByRole('button', { name: '下一步' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
  await waitFor(() => expect((screen.getByRole('button', { name: '下一步' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: '下一步' }))
  fireEvent.click(screen.getByRole('link', { name: '工作台' }))
  expect((await screen.findByRole('dialog', { name: '交互引导' })).textContent).toContain('检查运行环境')
  fireEvent.click(screen.getByRole('button', { name: '检查运行环境' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '交互引导' })).toBeNull())
})
