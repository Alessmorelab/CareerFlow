import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { CONFIG_SAVED_EVENT } from '@/hooks/useBlockedCompanies'
import { toast } from '@/store/useAppStore'

function readConfigPath(config: Record<string, any>, path: string): unknown {
  const keys = path.split('.')
  let current: any = config
  for (const key of keys) {
    if (current == null || typeof current !== 'object') {
      return undefined
    }
    current = current[key]
  }
  return current
}

/** Structural-sharing immutable partial update: clones only objects along the modified path. */
export function setConfigPathImmutable(
  config: Record<string, any>,
  path: string,
  value: unknown,
): Record<string, any> {
  const keys = path.split('.')
  const updateAt = (node: Record<string, any>, depth: number): Record<string, any> => {
    const key = keys[depth]
    if (depth === keys.length - 1) {
      if (Object.is(node[key], value)) return node
      return { ...node, [key]: value }
    }
    const child =
      node[key] && typeof node[key] === 'object' && !Array.isArray(node[key])
        ? (node[key] as Record<string, any>)
        : {}
    const nextChild = updateAt(child, depth + 1)
    if (nextChild === node[key]) return node
    return { ...node, [key]: nextChild }
  }
  return updateAt(config, 0)
}

export function normalizeBaseUrl(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) return ''
  try {
    const parsed = new URL(value)
    const pathname = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}${parsed.search}`
  } catch {
    return value.replace(/\/+$/, '').toLowerCase()
  }
}

export function useConfig() {
  const queryClient = useQueryClient()
  const [config, setConfig] = useState<Record<string, any> | null>(null)
  const [savedConfig, setSavedConfig] = useState<Record<string, any> | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const configRef = useRef<Record<string, any> | null>(null)
  const messageTimerRef = useRef<number | null>(null)

  const clearMessageTimer = useCallback(() => {
    if (messageTimerRef.current !== null) {
      window.clearTimeout(messageTimerRef.current)
      messageTimerRef.current = null
    }
  }, [])

  const showTransientMessage = useCallback(
    (next: { type: 'success' | 'error'; text: string }) => {
      clearMessageTimer()
      setMessage(next)
      messageTimerRef.current = window.setTimeout(() => {
        messageTimerRef.current = null
        setMessage(null)
      }, 3000)
    },
    [clearMessageTimer],
  )

  const fetchConfig = useCallback(async () => {
    try {
      setError(null)
      const configData = await apiClient.get<Record<string, any>>('/api/config', {
        silent: true,
        errorMessage: '配置接口请求失败',
      })
      configRef.current = configData
      setConfig(configData)
      setSavedConfig(configData)
      setDirty(false)
      queryClient.setQueryData(queryKeys.config, configData)
    } catch (err) {
      configRef.current = null
      setConfig(null)
      setError(err instanceof Error ? err.message : '配置加载失败')
    } finally {
      setLoading(false)
    }
  }, [queryClient])

  useEffect(() => {
    void fetchConfig()
    return () => {
      clearMessageTimer()
    }
  }, [fetchConfig, clearMessageTimer])

  const updateConfig = useCallback(
    (path: string, value: unknown, options?: { markDirty?: boolean }) => {
      const prev = configRef.current
      if (!prev) return
      if (Object.is(readConfigPath(prev, path), value)) return
      const next = setConfigPathImmutable(prev, path, value)
      configRef.current = next
      setConfig(next)
      if (options?.markDirty !== false) {
        setDirty(true)
      }
    },
    [],
  )

  const batchUpdateConfig = useCallback(
    (entries: Array<[string, unknown]>, options?: { markDirty?: boolean }) => {
      const prev = configRef.current
      if (!prev || !entries.length) return
      let next = prev
      for (const [path, value] of entries) {
        next = setConfigPathImmutable(next, path, value)
      }
      if (next === prev) return
      configRef.current = next
      setConfig(next)
      if (options?.markDirty !== false) {
        setDirty(true)
      }
    },
    [],
  )

  const saveConfig = useCallback(async () => {
    const snapshot = configRef.current
    if (!snapshot) return
    setSaving(true)
    clearMessageTimer()
    setMessage(null)
    try {
      const data = await apiClient.post<{ success?: boolean; error?: string }>(
        '/api/config',
        snapshot,
        { silent: true, errorMessage: '保存配置失败' },
      )
      if (data?.success !== false) {
        await fetchConfig()
        window.dispatchEvent(new Event(CONFIG_SAVED_EVENT))
        showTransientMessage({ type: 'success', text: '配置已保存' })
        toast.success('系统配置已保存')
        setDirty(false)
      } else {
        const msg = data.error || '保存失败'
        showTransientMessage({ type: 'error', text: msg })
        toast.error(msg)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '网络错误'
      showTransientMessage({ type: 'error', text: msg })
      toast.error(msg)
    } finally {
      setSaving(false)
    }
  }, [clearMessageTimer, fetchConfig, showTransientMessage])

  const resetConfig = useCallback(() => {
    setLoading(true)
    void fetchConfig()
  }, [fetchConfig])

  return {
    config,
    savedConfig,
    loading,
    saving,
    dirty,
    error,
    message,
    updateConfig,
    batchUpdateConfig,
    saveConfig,
    resetConfig,
  }
}
