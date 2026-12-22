import { useEffect, useState } from 'react'
import type { Job } from '@/types/careerflow'

export interface JobFilters {
  query: string
  minScore: string
  salaryMin: string
  salaryMax: string
  hrActiveMaxDays?: string
  outsourcing?: string
  status: string[]
  createdWithin: string
  sourcePlatform: string[]
  city: string[]
  education: string[]
  recruitmentType: string[]
}

export const EMPTY_JOB_FILTERS: JobFilters = {
  query: '',
  minScore: '',
  salaryMin: '',
  salaryMax: '',
  hrActiveMaxDays: '',
  outsourcing: '',
  status: [],
  createdWithin: '',
  sourcePlatform: [],
  city: [],
  education: [],
  recruitmentType: [],
}

export function useDebouncedValue<T>(value: T, delay: number) {
  const [debouncedValue, setDebouncedValue] = useState(value)

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedValue(value), delay)
    return () => window.clearTimeout(timeout)
  }, [value, delay])

  return debouncedValue
}

export function hasInvalidSalaryRange(filters: JobFilters) {
  if (filters.salaryMin === '' || filters.salaryMax === '') return false
  return Number(filters.salaryMin) > Number(filters.salaryMax)
}

export function hasActiveJobFilters(filters: JobFilters) {
  return Object.values(filters).some(value =>
    Array.isArray(value) ? value.length > 0 : Boolean(value),
  )
}

/** Mirrors the backend: platform city labels look like 上海·浦东新区. */
export function jobCityBaseName(city: string) {
  return (city || '').split('·')[0].trim()
}

export function filtersFromSearchParams(params: URLSearchParams): JobFilters {
  const getMulti = (key: string) =>
    params
      .getAll(key)
      .flatMap(v => v.split(','))
      .map(v => v.trim())
      .filter(Boolean)

  const platforms = getMulti('platform').length ? getMulti('platform') : getMulti('source_platform')

  return {
    query: params.get('q') || '',
    minScore: params.get('min_score') || '',
    salaryMin: params.get('salary_min') || '',
    salaryMax: params.get('salary_max') || '',
    hrActiveMaxDays: params.get('hr_active_max_days') || '',
    outsourcing: params.get('outsourcing') || '',
    status: getMulti('status'),
    createdWithin: params.get('created_within') || '',
    sourcePlatform: platforms,
    city: getMulti('city'),
    education: getMulti('education'),
    recruitmentType: getMulti('recruitment_type'),
  }
}

export function applyFiltersToSearchParams(
  filters: JobFilters,
  extras?: {
    sortBy?: string
    sortOrder?: string
    page?: number
    tab?: string
  },
): URLSearchParams {
  const params = new URLSearchParams()
  if (filters.query.trim()) params.set('q', filters.query.trim())
  if (filters.minScore) params.set('min_score', filters.minScore)
  if (filters.salaryMin) params.set('salary_min', filters.salaryMin)
  if (filters.salaryMax) params.set('salary_max', filters.salaryMax)
  if (filters.hrActiveMaxDays) params.set('hr_active_max_days', filters.hrActiveMaxDays)
  if (filters.outsourcing) params.set('outsourcing', filters.outsourcing)
  if (filters.createdWithin) params.set('created_within', filters.createdWithin)
  filters.status.forEach(v => params.append('status', v))
  filters.sourcePlatform.forEach(v => params.append('platform', v))
  filters.city.forEach(v => params.append('city', v))
  filters.education.forEach(v => params.append('education', v))
  filters.recruitmentType.forEach(v => params.append('recruitment_type', v))
  if (extras?.sortBy && extras.sortBy !== 'created_at') params.set('sort_by', extras.sortBy)
  if (extras?.sortOrder && extras.sortOrder !== 'desc') params.set('sort_order', extras.sortOrder)
  if (extras?.page && extras.page > 0) params.set('page', String(extras.page + 1))
  if (extras?.tab && extras.tab !== 'pool') params.set('tab', extras.tab)
  return params
}

function parseMonthlySalaryK(salary: string): [number, number] | null {
  const range = salary.match(/(\d+(?:\.\d+)?)\s*[kK]?\s*-\s*(\d+(?:\.\d+)?)\s*[kK]/)
  if (range) {
    const low = Number(range[1])
    const high = Number(range[2])
    return [Math.min(low, high), Math.max(low, high)]
  }
  const single = salary.match(/(\d+(?:\.\d+)?)\s*[kK](?!\w)/)
  if (single) {
    const value = Number(single[1])
    return [value, value]
  }
  return null
}

/** The API returns SQLite timestamps, which are UTC without a zone suffix. */
export function parseCreatedAt(createdAt: string) {
  const value = (createdAt || '').trim()
  if (!value) return null
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value
  const date = new Date(normalized)
  return Number.isNaN(date.getTime()) ? null : date
}

function matchesCreatedWithin(createdAt: string, createdWithin: string) {
  if (!createdWithin) return true
  const created = parseCreatedAt(createdAt)
  if (!created) return false
  const now = new Date()
  if (createdWithin === 'today') {
    return (
      created.getFullYear() === now.getFullYear() &&
      created.getMonth() === now.getMonth() &&
      created.getDate() === now.getDate()
    )
  }
  const days = createdWithin === '3d' ? 3 : 7
  return now.getTime() - created.getTime() <= days * 24 * 60 * 60 * 1000
}

export function filterJobs(jobs: Job[], filters: JobFilters) {
  if (hasInvalidSalaryRange(filters)) return []
  const keyword = filters.query.trim().toLocaleLowerCase()
  const minimumScore = filters.minScore === '' ? null : Number(filters.minScore)
  const salaryMin = filters.salaryMin === '' ? null : Number(filters.salaryMin)
  const salaryMax = filters.salaryMax === '' ? null : Number(filters.salaryMax)
  const salaryEnabled = salaryMin !== null || salaryMax !== null
  const hrActiveMaxDays =
    filters.hrActiveMaxDays && filters.hrActiveMaxDays !== '' ? Number(filters.hrActiveMaxDays) : null
  const outsourcing = filters.outsourcing || ''

  return jobs.filter(job => {
    if (!matchesCreatedWithin(job.created_at, filters.createdWithin)) return false
    if (keyword) {
      const searchable = [job.title, job.company, job.jd, job.score_reason]
        .join('\n')
        .toLocaleLowerCase()
      if (!searchable.includes(keyword)) return false
    }
    if (minimumScore !== null && Number(job.score || 0) < minimumScore) return false
    if (filters.status.length > 0 && !filters.status.includes(job.status)) return false
    if (filters.sourcePlatform.length > 0 && !filters.sourcePlatform.includes(job.source_platform || 'boss')) {
      return false
    }
    if (filters.city.length > 0 && !filters.city.includes(jobCityBaseName(job.city))) return false
    if (
      filters.recruitmentType.length > 0 &&
      !filters.recruitmentType.includes(job.recruitment_type || 'unknown')
    ) {
      return false
    }
    if (
      filters.education.length > 0 &&
      !filters.education.some(value =>
        value === 'unknown' ? !(job.education || '').trim() : (job.education || '').includes(value),
      )
    ) {
      return false
    }
    if (hrActiveMaxDays !== null && typeof job.hr_active_days === 'number' && job.hr_active_days > hrActiveMaxDays) {
      return false
    }
    if (outsourcing) {
      const level = job.outsourcing_level || 'clean'
      if (outsourcing === 'exclude' && (level === 'confirmed' || level === 'suspected')) return false
      if (outsourcing !== 'exclude' && level !== outsourcing) return false
    }
    if (salaryEnabled) {
      const hasNormalized =
        typeof job.salary_min_k === 'number' && typeof job.salary_max_k === 'number'
      const salaryRange = hasNormalized
        ? ([job.salary_min_k as number, job.salary_max_k as number] as [number, number])
        : parseMonthlySalaryK(job.salary || '')
      if (!salaryRange) return false
      const [jobMin, jobMax] = salaryRange
      if (salaryMin !== null && jobMax < salaryMin) return false
      if (salaryMax !== null && jobMin > salaryMax) return false
    }
    return true
  })
}
