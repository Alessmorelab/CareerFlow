import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiClient, ApiError, getCsrfToken } from './apiClient'
import { useAppStore } from '@/store/useAppStore'

function setMetaToken(token: string | null) {
  document.querySelectorAll('meta[name="careerflow-csrf-token"]').forEach(el => el.remove())
  if (token !== null) {
    const meta = document.createElement('meta')
    meta.name = 'careerflow-csrf-token'
    meta.content = token
    document.head.appendChild(meta)
  }
}

beforeEach(() => {
  setMetaToken(null)
  document.cookie = 'careerflow_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
  useAppStore.getState().clearToasts()
})

afterEach(() => {
  setMetaToken(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('apiClient & CSRF token handling', () => {
  it('automatically attaches X-CareerFlow-Token from meta tag on write requests only', async () => {
    setMetaToken('csrf-secret-hex-123')
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    expect(getCsrfToken()).toBe('csrf-secret-hex-123')

    await apiClient.get('/api/health')
    const getHeaders = fetchMock.mock.calls[0][1]?.headers as Headers
    expect(getHeaders.get('X-CareerFlow-Token')).toBeNull()

    await apiClient.post('/api/config/blocked-companies', { company: '外包公司' })
    const postHeaders = fetchMock.mock.calls[1][1]?.headers as Headers
    expect(postHeaders.get('X-CareerFlow-Token')).toBe('csrf-secret-hex-123')
    expect(postHeaders.get('Content-Type')).toBe('application/json')

    await apiClient.delete('/api/config/blocked-companies', { company: '外包公司' })
    const deleteHeaders = fetchMock.mock.calls[2][1]?.headers as Headers
    expect(deleteHeaders.get('X-CareerFlow-Token')).toBe('csrf-secret-hex-123')
  })

  it('works cleanly without meta token in local dev and test environments', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    expect(getCsrfToken()).toBeNull()
    await expect(apiClient.post('/api/workbench/task', { mode: 'collect' })).resolves.toEqual({ ok: true })
    const headers = fetchMock.mock.calls[0][1]?.headers as Headers
    expect(headers.get('X-CareerFlow-Token')).toBeNull()
  })

  it('surfaces csrf_failed 403 error and pushes a refresh prompt toast', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: '缺少或无效的安全令牌', code: 'csrf_failed' }), { status: 403 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(apiClient.post('/api/config', {})).rejects.toBeInstanceOf(ApiError)
    const toasts = useAppStore.getState().toasts
    expect(toasts.length).toBeGreaterThan(0)
    expect(toasts[0].title).toContain('安全令牌')
  })
})
