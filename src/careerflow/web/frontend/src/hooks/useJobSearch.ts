import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiClient } from '@/lib/apiClient'
import type { Job } from '@/types/careerflow'
import { hasInvalidSalaryRange, useDebouncedValue, type JobFilters } from '@/lib/jobFilters'

interface JobSearchResponse {
  items: Job[]
  total: number
  all_total: number
  city_options?: string[]
  limit: number
  offset: number
}

export type JobSortKey =
  | 'salary'
  | 'salary_min_k'
  | 'salary_max_k'
  | 'education'
  | 'score'
  | 'status'
  | 'hr_active'
  | 'hr_active_days'
  | 'created_at'
  | 'updated_at'

export type JobSortOrder = 'asc' | 'desc'

export function useJobSearch(
  filters: JobFilters,
  page: number,
  pageSize: number,
  sortBy: JobSortKey = 'created_at',
  sortOrder: JobSortOrder = 'desc',
  enabled = true,
) {
  const debouncedQuery = useDebouncedValue(filters.query, 250)
  const [items, setItems] = useState<Job[]>([])
  const [total, setTotal] = useState(0)
  const [allTotal, setAllTotal] = useState(0)
  const [cityOptions, setCityOptions] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date | null>(null)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(value => value + 1), [])

  const statusKey = filters.status.join(',')
  const platformKey = filters.sourcePlatform.join(',')
  const cityKey = filters.city.join(',')
  const educationKey = filters.education.join(',')
  const recruitmentKey = filters.recruitmentType.join(',')

  useEffect(() => {
    if (!enabled) return
    if (hasInvalidSalaryRange(filters)) {
      setItems([])
      setTotal(0)
      setLoading(false)
      setError('')
      return
    }

    const params = new URLSearchParams({
      limit: String(pageSize),
      offset: String(page * pageSize),
    })
    if (debouncedQuery.trim()) {
      params.set('q', debouncedQuery.trim())
      params.set('keyword', debouncedQuery.trim())
    }
    if (filters.minScore) params.set('min_score', filters.minScore)
    if (filters.salaryMin) {
      params.set('salary_min', filters.salaryMin)
      params.set('salary_min_k', filters.salaryMin)
    }
    if (filters.salaryMax) {
      params.set('salary_max', filters.salaryMax)
      params.set('salary_max_k', filters.salaryMax)
    }
    if (filters.hrActiveMaxDays) params.set('hr_active_max_days', filters.hrActiveMaxDays)
    if (filters.outsourcing) params.set('outsourcing', filters.outsourcing)
    filters.status.forEach(value => params.append('status', value))
    if (filters.createdWithin) params.set('created_within', filters.createdWithin)
    filters.sourcePlatform.forEach(value => {
      params.append('source_platform', value)
      params.append('platform', value)
    })
    filters.city.forEach(value => params.append('city', value))
    filters.education.forEach(value => params.append('education', value))
    filters.recruitmentType.forEach(value => params.append('recruitment_type', value))
    params.set('sort_by', sortBy)
    params.set('sort_order', sortOrder)

    let disposed = false
    let activeController: AbortController | null = null
    const load = async (background = false) => {
      if (activeController) return
      const controller = new AbortController()
      activeController = controller
      if (!background) setLoading(true)
      try {
        const data = await apiClient.get<JobSearchResponse & { error?: string }>(
          `/api/jobs/search?${params.toString()}`,
          {
            silent: true,
            signal: controller.signal,
            timeoutMs: 15000,
            errorMessage: '岗位筛选失败',
          },
        )
        if (disposed || controller.signal.aborted) return
        setItems(Array.isArray(data?.items) ? data.items : [])
        setTotal(Number(data?.total) || 0)
        setAllTotal(Number(data?.all_total) || 0)
        setCityOptions(Array.isArray(data?.city_options) ? data.city_options : [])
        setLastRefreshedAt(new Date())
        setError('')
      } catch (cause) {
        if (!disposed) {
          const message = cause instanceof Error ? cause.message : '岗位筛选失败'
          setError(controller.signal.aborted ? '岗位刷新超时，将自动重试。' : message)
        }
      } finally {
        activeController = null
        if (!disposed) setLoading(false)
      }
    }

    void load()
    const timer = window.setInterval(() => void load(true), 5000)
    const refreshOnFocus = () => {
      void load(true)
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void load(true)
    }
    window.addEventListener('focus', refreshOnFocus)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      disposed = true
      window.clearInterval(timer)
      activeController?.abort()
      window.removeEventListener('focus', refreshOnFocus)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [
    enabled,
    debouncedQuery,
    filters.minScore,
    filters.salaryMin,
    filters.salaryMax,
    filters.hrActiveMaxDays,
    filters.outsourcing,
    filters.createdWithin,
    statusKey,
    platformKey,
    cityKey,
    educationKey,
    recruitmentKey,
    page,
    pageSize,
    sortBy,
    sortOrder,
    revision,
  ])

  // Client-side outsourcing filter safety net if backend ignores the outsourcing param.
  const filteredItems = useMemo(() => {
    const mode = filters.outsourcing || ''
    if (!mode) return items
    return items.filter(job => {
      const level = job.outsourcing_level || 'clean'
      if (mode === 'exclude') return level !== 'confirmed' && level !== 'suspected'
      return level === mode
    })
  }, [items, filters.outsourcing])

  return {
    items: filteredItems,
    total,
    allTotal,
    cityOptions,
    loading,
    error,
    lastRefreshedAt,
    refresh,
  }
}
