import { toast } from '@/store/useAppStore'
import type { AiConfigDraft, FetchAiModelsResponse } from '@/types/careerflow'

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function extractApiErrorMessage(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined
  const record = data as Record<string, unknown>
  const readText = (key: 'error' | 'detail' | 'message') => {
    const value = record[key]
    return typeof value === 'string' && value.trim() ? value.trim() : ''
  }
  const errorText = readText('error')
  const detailText = readText('detail')
  const messageText = readText('message')

  const parts: string[] = []
  for (const candidate of [errorText, detailText, messageText]) {
    if (candidate && !parts.some(existing => existing.includes(candidate))) {
      parts.push(candidate)
    }
  }
  return parts.length > 0 ? parts.join('；') : undefined
}

export class ApiError extends Error {
  status: number
  code?: string
  data?: unknown

  constructor(message: string, status: number, code?: string, data?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.data = data
  }
}

export function getCsrfToken(): string | null {
  if (typeof document === 'undefined') return null
  const metaToken = document
    .querySelector('meta[name="careerflow-csrf-token"]')
    ?.getAttribute('content')
    ?.trim()
  if (metaToken) return metaToken

  // Fallback to same-origin non-HttpOnly cookie per contract 3.1
  if (typeof document.cookie === 'string' && document.cookie) {
    const match = document.cookie.match(/(?:^|;\s*)careerflow_csrf=([^;]+)/)
    if (match?.[1]) {
      try {
        return decodeURIComponent(match[1].trim()) || null
      } catch {
        return match[1].trim() || null
      }
    }
  }
  return null
}

export interface ApiRequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown
  /** Suppress automatic error toast for this call */
  silent?: boolean
  /** Fallback error message if backend omits error field */
  errorMessage?: string
  /** Optional request timeout in milliseconds */
  timeoutMs?: number
}

function buildHeaders(method: string, body: unknown, customHeaders?: HeadersInit): Headers {
  const headers = new Headers(customHeaders)
  if (WRITE_METHODS.has(method)) {
    const token = getCsrfToken()
    if (token && !headers.has('X-CareerFlow-Token')) {
      headers.set('X-CareerFlow-Token', token)
    }
  }
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData
  if (body !== undefined && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  return headers
}

async function parseErrorResponse(res: Response, fallbackMessage: string): Promise<ApiError> {
  const rawText = await res.text().catch(() => '')
  let data: Record<string, unknown> = {}
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText)
      if (parsed && typeof parsed === 'object') {
        data = parsed as Record<string, unknown>
      }
    } catch {
      // Non-JSON error body
    }
  }
  const code = typeof data.code === 'string' ? data.code : undefined
  const blockedDetails = Array.isArray(data.blocked)
    ? data.blocked
        .map((item: { job_id?: string; reasons?: string[] }) =>
          `${item.job_id || '岗位'}：${(item.reasons || []).join('、')}`,
        )
        .join('；')
    : ''
  const messagesDetails = Array.isArray(data.messages)
    ? data.messages.map(String).filter(Boolean).join('；')
    : ''
  const extractedError = extractApiErrorMessage(data)
  const plainTextFallback =
    !extractedError && rawText.trim() && !rawText.trim().startsWith('<')
      ? rawText.trim()
      : ''
  const primaryMessage = extractedError || plainTextFallback || fallbackMessage
  const fullMessage = [primaryMessage, blockedDetails, messagesDetails].filter(Boolean).join('；')
  return new ApiError(fullMessage, res.status, code, data)
}

export async function apiFetchRaw(url: string, options: ApiRequestOptions = {}): Promise<Response> {
  const { body, silent = false, errorMessage = '请求失败，请稍后重试', timeoutMs, headers: customHeaders, signal: externalSignal, ...rest } = options
  const method = (rest.method || 'GET').toUpperCase()
  const headers = buildHeaders(method, body, customHeaders)
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData
  const encodedBody: BodyInit | undefined =
    body === undefined
      ? undefined
      : isFormData || typeof body === 'string'
        ? (body as BodyInit)
        : JSON.stringify(body)

  let controller: AbortController | null = null
  let timeoutId: number | undefined
  let signal = externalSignal

  if (timeoutMs && timeoutMs > 0) {
    controller = new AbortController()
    const onExternalAbort = () => controller?.abort()
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
    timeoutId = window.setTimeout(() => controller?.abort(), timeoutMs)
    signal = controller.signal
  }

  try {
    const res = await fetch(url, {
      cache: 'no-store',
      ...rest,
      method,
      headers,
      body: encodedBody,
      signal,
    })
    if (!res.ok) {
      const apiError = await parseErrorResponse(res, errorMessage)
      if (!silent) {
        if (apiError.status === 403 && apiError.code === 'csrf_failed') {
          toast.error('安全令牌已失效', '请刷新页面获取最新安全令牌后重试。')
        } else {
          toast.error(apiError.message)
        }
      }
      throw apiError
    }
    return res
  } catch (err) {
    if (err instanceof ApiError) {
      throw err
    }
    const isAbort = err instanceof DOMException && err.name === 'AbortError'
    const message = isAbort ? '请求超时或已取消' : errorMessage
    if (!silent && !isAbort) {
      toast.error(message)
    }
    throw new ApiError(message, 0, isAbort ? 'aborted' : 'network_error', err)
  } finally {
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId)
    }
  }
}

export async function apiRequest<T = unknown>(url: string, options: ApiRequestOptions = {}): Promise<T> {
  const res = await apiFetchRaw(url, options)
  if (res.status === 204) {
    return undefined as T
  }
  const text = await res.text()
  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  } catch {
    return text as unknown as T
  }
}

export const apiClient = {
  get: <T = unknown>(url: string, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(url, { ...options, method: 'GET' }),
  post: <T = unknown>(url: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(url, { ...options, method: 'POST', body }),
  put: <T = unknown>(url: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(url, { ...options, method: 'PUT', body }),
  patch: <T = unknown>(url: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(url, { ...options, method: 'PATCH', body }),
  delete: <T = unknown>(url: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(url, { ...options, method: 'DELETE', body }),
  raw: apiFetchRaw,
}

const AI_TEXT_FIELDS = ['service', 'provider', 'base_url', 'api_key', 'auth_token'] as const

export function buildAiModelsPayload(ai?: AiConfigDraft | null): AiConfigDraft {
  const payload: AiConfigDraft = {
    ...(ai || {}),
    trust_env: Boolean(ai?.trust_env),
  }
  for (const field of AI_TEXT_FIELDS) {
    if (field in payload && payload[field] == null) {
      delete payload[field]
    }
  }
  return payload
}

export async function fetchConfigModels(
  ai?: AiConfigDraft | null,
  options?: Omit<ApiRequestOptions, 'method' | 'body'>,
): Promise<string[]> {
  const data = await apiClient.post<FetchAiModelsResponse>(
    '/api/config/models',
    { ai: buildAiModelsPayload(ai) },
    {
      silent: true,
      errorMessage: '获取模型列表失败',
      ...options,
    },
  )
  const responseError = extractApiErrorMessage(data)
  const hasValidModels =
    Array.isArray(data?.models) && data.models.every((item: unknown) => typeof item === 'string')

  if (responseError && (!hasValidModels || (data.models as string[]).length === 0)) {
    throw new ApiError(responseError, 200, undefined, data)
  }
  if (!hasValidModels) {
    throw new Error('模型列表格式不正确，可手动填写模型 ID')
  }
  return data.models as string[]
}
