import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, RefreshCw, X } from 'lucide-react'
import {
  NATIONWIDE_CITY,
  PlatformCityMultiSelect,
  normalizeCityNames,
  type CityChoice,
} from '@/components/config/PlatformCityMultiSelect'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { segmentedItem, segmentedTrack } from '@/components/ui/segmented'
import { cn } from '@/lib/utils'
import type { WorkbenchTask } from '@/hooks/useDashboard'
import {
  PLATFORM_LABELS,
  PLATFORM_META,
  PLATFORM_SHORT_LABELS,
  SUPPORTED_PLATFORMS,
  isReadonlyPlatform,
  isSupportedPlatform,
  type PlatformId,
} from '@/lib/platforms'

interface PlatformDraft {
  enabled: boolean
  keywords: string
  cities: string
  cityCodes: string
  maxPages: string
  sort: string
  /** Search filters from the settings page; the dialog itself only changes 求职类型, for all platforms at once. */
  filters?: Record<string, unknown>
}

const JOB_TYPES = ['全职', '兼职', '实习']

interface PlatformCityOption {
  name: string
  code: string
}

interface ResumableRun {
  id: string
  created_at: string
  can_resume: boolean
  options: {
    auto_score: boolean
    platforms: { boss: { keywords: string[]; cities: string[]; max_pages: number; filters?: { job_type?: string[] } } }
  }
}

interface CollectJobsDialogProps {
  open: boolean
  mode?: 'collect' | 'full'
  activeTask: WorkbenchTask | null
  onClose: () => void
  /** 返回启动结果：成功返回 ok:true（弹窗自动关闭），失败返回错误信息（弹窗保留并展示）。 */
  onStart: (options: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>
}

const initialDrafts: Record<PlatformId, PlatformDraft> = {
  boss: { enabled: true, keywords: '', cities: '', cityCodes: '', maxPages: '3', sort: 'default' },
  zhilian: { enabled: false, keywords: '', cities: '', cityCodes: '', maxPages: '1', sort: 'default' },
  '51job': { enabled: false, keywords: '', cities: '上海', cityCodes: '上海=020000', maxPages: '1', sort: 'default' },
  liepin: { enabled: false, keywords: '', cities: '', cityCodes: '', maxPages: '1', sort: 'default' },
  shixiseng: { enabled: false, keywords: '', cities: '', cityCodes: '', maxPages: '1', sort: 'default' },
}

function splitValues(value: string) {
  return value.split(/[,，\n]/).map(item => item.trim()).filter(Boolean)
}

function parseCityCodes(value: string) {
  const result: Record<string, string> = {}
  value.split(/[,，\n]/).forEach(item => {
    const [city, code] = item.split(/[=:：]/).map(part => part.trim())
    if (city && code) result[city] = code
  })
  return result
}

function normalizeCityName(value: string) {
  const city = value.trim()
  return city.replace(/市$/, '')
}

function findPlatformCity(city: string, options: CityChoice[]) {
  const target = normalizeCityName(city)
  return options.find(option => normalizeCityName(option.name) === target)
}

function draftFromConfig(config: Record<string, any> | null, platform: PlatformId): PlatformDraft {
  const legacy = platform === 'boss' && config?.search && typeof config.search === 'object' ? config.search : {}
  const specific = config?.platforms?.[platform]?.search && typeof config.platforms[platform].search === 'object'
    ? config.platforms[platform].search
    : {}
  const configured = {
    ...legacy,
    ...specific,
    keywords: specific.keywords?.length ? specific.keywords : legacy.keywords,
    cities: specific.cities?.length ? specific.cities : legacy.cities,
    city_codes: Object.keys(specific.city_codes || {}).length ? specific.city_codes : legacy.city_codes,
    max_pages: specific.max_pages || legacy.max_pages,
    sort: specific.sort || legacy.sort,
    filters: Object.keys(specific.filters || {}).length ? specific.filters : legacy.filters,
  }
  const cities = Array.isArray(configured.cities) && configured.cities.length
    ? normalizeCityNames(configured.cities)
    : platform === 'boss' ? normalizeCityNames(config?.profile?.target_cities || []) : []
  return {
    enabled: config?.platforms?.[platform]?.enabled ?? platform === 'boss',
    keywords: Array.isArray(configured.keywords) ? configured.keywords.join(', ') : '',
    cities: cities.join(', '),
    cityCodes: configured.city_codes && typeof configured.city_codes === 'object'
      ? Object.entries(configured.city_codes).map(([city, code]) => `${city}=${code}`).join(', ')
      : '',
    maxPages: String(configured.max_pages || (platform === 'boss' ? 3 : 1)),
    sort: configured.sort || (platform === 'boss' ? 'default' : 'default'),
    ...(platform === 'shixiseng' ? {} : { filters: configured.filters || {} }),
  }
}

function selectedJobType(draft: PlatformDraft) {
  const value = draft.filters?.job_type
  return (Array.isArray(value) ? value[0] : value) || ''
}

export function CollectJobsDialog({ open, mode = 'collect', activeTask, onClose, onStart }: CollectJobsDialogProps) {
  const [drafts, setDrafts] = useState(initialDrafts)
  const [order, setOrder] = useState<PlatformId[]>(['boss'])
  const [autoScore, setAutoScore] = useState(false)
  const [jobType, setJobType] = useState('')
  const [cityPolicy, setCityPolicy] = useState({ enabled: true, warmup_minutes: 10, window_minutes: 5, min_new_jobs: 5 })
  const [continuous, setContinuous] = useState(false)
  const [durationHours, setDurationHours] = useState(8)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)
  const [resumableRuns, setResumableRuns] = useState<ResumableRun[]>([])
  const [resumeRunId, setResumeRunId] = useState('')
  const [generalCities, setGeneralCities] = useState<PlatformCityOption[]>([])
  const [zhilianCities, setZhilianCities] = useState<PlatformCityOption[]>([])
  const [job51Cities, setJob51Cities] = useState<PlatformCityOption[]>([])
  const [liepinCities, setLiepinCities] = useState<PlatformCityOption[]>([])
  const [shixisengCities, setShixisengCities] = useState<CityChoice[]>([])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setResumableRuns([])
    setResumeRunId('')
    setContinuous(false)
    if (mode === 'collect') {
      fetch('/api/collection/runs?limit=100', { cache: 'no-store' })
        .then(response => {
          if (!response.ok) throw new Error('读取未完成任务失败')
          return response.json()
        })
        .then((runs: ResumableRun[]) => {
          if (cancelled) return
          const available = runs.filter(run => run.can_resume)
          setResumableRuns(available)
          setResumeRunId(available[0]?.id || '')
        })
        .catch(() => {
          if (!cancelled) setError('读取未完成任务失败，可关闭窗口后重试。')
        })
    }
    fetch('/api/config', { cache: 'no-store' })
      .then(response => response.json())
      .then(config => {
        if (cancelled) return
        const nextBoss = draftFromConfig(config, 'boss')
        const nextZhilian = draftFromConfig(config, 'zhilian')
        const nextJob51 = draftFromConfig(config, '51job')
        const nextLiepin = draftFromConfig(config, 'liepin')
        const nextShixiseng = draftFromConfig(config, 'shixiseng')
        if (mode === 'full') {
          nextZhilian.enabled = false
          nextJob51.enabled = false
          nextLiepin.enabled = false
        }
        const configuredOrder = Array.isArray(config?.collection?.default_order) ? config.collection.default_order : ['boss']
        const nextDrafts: Record<PlatformId, PlatformDraft> = {
          boss: nextBoss,
          zhilian: nextZhilian,
          '51job': nextJob51,
          liepin: nextLiepin,
          shixiseng: nextShixiseng,
        }
        // The queue holds exactly the checked platforms, so every checked one shows its fields.
        const nextOrder = [...configuredOrder, ...SUPPORTED_PLATFORMS].filter(
          (item: unknown, index, values): item is PlatformId =>
            isSupportedPlatform(item) && values.indexOf(item) === index && nextDrafts[item].enabled,
        )
        setDrafts(nextDrafts)
        setOrder(nextOrder)
        setJobType([...nextOrder, ...SUPPORTED_PLATFORMS].map(item => selectedJobType(nextDrafts[item])).find(Boolean) || '')
        setAutoScore(mode === 'full' || config?.collection?.auto_score_default === true)
        setCityPolicy({ enabled: true, warmup_minutes: 10, window_minutes: 5, min_new_jobs: 5, ...(config?.platforms?.boss?.search?.city_yield_policy || config?.search?.city_yield_policy || {}) })
      })
      .catch(() => {
        if (!cancelled) setError('读取采集默认配置失败，可直接填写后启动。')
      })
    fetch('/api/cities', { cache: 'no-store' })
      .then(response => (response.ok ? response.json() : null))
      .then(data => {
        if (cancelled) return
        if (data?.ok !== false && Array.isArray(data?.cities)) setGeneralCities(data.cities)
      })
      .catch(() => {
        // Optional fallback city list for platforms whose city catalog is unavailable.
      })
    fetch('/api/cities?platform=zhilian', { cache: 'no-store' })
      .then(response => response.json())
      .then(data => {
        if (cancelled) return
        if (Array.isArray(data.cities)) setZhilianCities(data.cities)
        if (!data.ok && !cancelled) setError(data.error || '读取内置智联城市目录失败。')
      })
      .catch(() => {
        if (!cancelled) setError('读取内置智联城市目录失败，可稍后重试。')
      })
    fetch('/api/cities?platform=51job', { cache: 'no-store' })
      .then(response => response.json())
      .then(data => {
        if (cancelled) return
        if (Array.isArray(data.cities)) setJob51Cities(data.cities)
        if (!data.ok) setError(data.error || '读取 51job 城市目录失败。')
      })
      .catch(() => {
        if (!cancelled) setError('读取 51job 城市目录失败，可稍后重试。')
      })
    fetch('/api/cities?platform=liepin', { cache: 'no-store' })
      .then(response => response.json())
      .then(data => {
        if (cancelled) return
        if (Array.isArray(data.cities)) setLiepinCities(data.cities)
        if (!data.ok) setError(data.error || '读取猎聘城市目录失败。')
      })
      .catch(() => {
        if (!cancelled) setError('读取猎聘城市目录失败，可稍后重试。')
      })
    fetch('/api/cities?platform=shixiseng', { cache: 'no-store' })
      .then(response => (response.ok ? response.json() : null))
      .then(data => {
        if (cancelled) return
        if (data?.ok !== false && Array.isArray(data?.cities)) {
          setShixisengCities(data.cities)
        } else {
          setShixisengCities([])
        }
      })
      .catch(() => {
        if (!cancelled) setShixisengCities([])
      })
    return () => { cancelled = true }
  }, [open, mode])

  // 实习僧只有实习岗位，选全职或兼职时不参加这次采集。
  const onlyInternships = (platform: PlatformId) => platform === 'shixiseng' && ['全职', '兼职'].includes(jobType)
  const enabledOrder = useMemo(
    () => order.filter(platform => drafts[platform].enabled
      && !(platform === 'shixiseng' && ['全职', '兼职'].includes(jobType))),
    [drafts, order, jobType],
  )

  if (!open) return null

  const updateDraft = (platform: PlatformId, key: keyof PlatformDraft, value: string | boolean) => {
    setDrafts(previous => ({ ...previous, [platform]: { ...previous[platform], [key]: value } }))
    setError('')
  }

  const filtersWithJobType = (draft: PlatformDraft) => {
    const { job_type: _previous, ...filters } = draft.filters || {}
    return jobType ? { ...filters, job_type: [jobType] } : filters
  }

  const togglePlatform = (platform: PlatformId, enabled: boolean) => {
    updateDraft(platform, 'enabled', enabled)
    setOrder(previous => enabled
      ? [...previous.filter(item => item !== platform), platform]
      : previous.filter(item => item !== platform))
  }

  const move = (platform: PlatformId, direction: -1 | 1) => {
    setOrder(previous => {
      const index = previous.indexOf(platform)
      const target = index + direction
      if (index < 0 || target < 0 || target >= previous.length) return previous
      const next = [...previous]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  const start = () => {
    if (starting) return
    if (!enabledOrder.length) {
      setError('至少勾选一个平台。')
      return
    }
    const platforms: Record<string, unknown> = {}
    for (const platform of enabledOrder) {
      const draft = drafts[platform]
      const keywords = splitValues(draft.keywords)
      const cities = normalizeCityNames(draft.cities)
      if (!keywords.length || !cities.length) {
        setError(`${PLATFORM_LABELS[platform]} 需要至少一个关键词和城市。`)
        return
      }
      if (cities.includes(NATIONWIDE_CITY) && cities.length > 1) {
        setError(`${PLATFORM_LABELS[platform]} 的「不限（全国）」不能与具体城市同时选择。`)
        return
      }
      const configuredCodes = platform === 'shixiseng' ? {} : parseCityCodes(draft.cityCodes)
      const platformCities: CityChoice[] =
        platform === 'zhilian'
          ? zhilianCities
          : platform === '51job'
            ? job51Cities
            : platform === 'liepin'
              ? liepinCities
              : []
      const requiresStrictCityCatalog =
        platform !== 'boss' && platform !== 'shixiseng'
      const cityCodes = requiresStrictCityCatalog
        ? Object.fromEntries(cities.map(city => [city, findPlatformCity(city, platformCities)?.code || configuredCodes[city] || '']).filter(([, code]) => code))
        : platform === 'boss'
          ? {
              ...configuredCodes,
              ...Object.fromEntries(
                cities
                  .map(city => [city, findPlatformCity(city, generalCities)?.code || configuredCodes[city] || (city === NATIONWIDE_CITY ? '100010000' : '')])
                  .filter(([, code]) => Boolean(code)),
              ),
            }
          : {}
      if (requiresStrictCityCatalog && cities.some(city => !cityCodes[city])) {
        const missing = cities.filter(city => !cityCodes[city]).join('、')
        setError(`${PLATFORM_SHORT_LABELS[platform]} 内置城市目录暂未收录：${missing}。请选择已验证城市。`)
        return
      }
      platforms[platform] = {
        keywords,
        cities,
        city_codes: cityCodes,
        max_pages: Number(draft.maxPages),
        sort: draft.sort,
        ...(platform === 'shixiseng' ? {} : { filters: filtersWithJobType(draft) }),
        ...(platform === 'boss' ? { city_yield_policy: cityPolicy } : {}),
      }
    }
    if (continuous && (mode !== 'collect' || enabledOrder.join(',') !== 'boss')) {
      setError('持续采集只支持单独 BOSS 采集。')
      return
    }
    void submit({ platform_order: enabledOrder, auto_score: mode === 'full' ? true : autoScore, platforms,
      ...(continuous ? { continuous_collection: { enabled: true, max_duration_hours: durationHours } } : {}) })
  }

  const submit = async (options: Record<string, unknown>) => {
    if (starting) return
    setStarting(true)
    setError('')
    try {
      const result = await onStart(options)
      if (result.ok) {
        onClose()
        return
      }
      setError(result.error || '启动失败，请稍后重试。')
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动失败，请稍后重试。')
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 !mt-0 flex items-center justify-center bg-black/30 p-4 backdrop-blur-sm motion-safe:animate-fade-in" role="dialog" aria-modal="true" aria-label="岗位采集">
      <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-3xl border border-card-border bg-popover p-6 md:p-7 shadow-sheet motion-safe:animate-sheet-in">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[22px] font-semibold leading-8 tracking-tight">{mode === 'full' ? '全流程采集设置' : '岗位采集'}</h2>
            <p className="mt-1 text-sm leading-6 text-muted">先选求职类型，再选平台。关键词、城市、页数和排序每个平台分别设置。</p>
          </div>
          <Button variant="ghost" size="icon" className="-mr-2 -mt-1" onClick={onClose} disabled={starting} aria-label="关闭"><X className="h-5 w-5" /></Button>
        </div>

        {mode === 'collect' && <div className="mt-5 rounded-2xl bg-surface p-5">
          <div className="text-[15px] font-semibold">继续未完成的 BOSS 采集</div>
          <p className="mt-1 text-xs leading-5 text-muted">沿用原任务的搜索条件，从中断页恢复；已完成的组合不再重复搜索。想查看最新岗位，请使用下方“重新采集”。</p>
          {resumableRuns.length > 0 ? <>
            <div className="mt-3 flex flex-wrap gap-2">
              <Select aria-label="未完成的 BOSS 采集任务" value={resumeRunId} onChange={event => setResumeRunId(event.target.value)}>
                {resumableRuns.map(run => <option key={run.id} value={run.id}>
                  {new Date(run.created_at.replace(' ', 'T') + 'Z').toLocaleString()} · {run.options.platforms.boss.cities.join('、')} · {run.options.platforms.boss.keywords.join('、')} · {run.options.platforms.boss.filters?.job_type?.join('、') || '类型不限'} · 每组 {run.options.platforms.boss.max_pages} 页
                </option>)}
              </Select>
              <Button variant="secondary" disabled={Boolean(activeTask) || !resumeRunId || starting} onClick={() => void submit({ resume_run_id: resumeRunId })}>继续采集</Button>
            </div>
            <p className="mt-2 text-xs text-muted">{resumableRuns.find(run => run.id === resumeRunId)?.options.auto_score ? '原任务已开启采集后自动评分，继续采集后也会执行评分。' : '原任务未开启自动评分，继续采集后结束。'}</p>
          </> : <p className="mt-2 text-xs text-muted">暂无可恢复任务。新版本开始的 BOSS 单平台采集会保存进度；旧版本记录需重新采集。</p>}
        </div>}

        {activeTask?.progress?.platforms && (
          <div className="mt-5 rounded-2xl bg-secondary p-5">
            <div className="text-[15px] font-semibold text-accent-foreground">采集进行中</div>
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              {Object.entries(activeTask.progress.platforms).map(([platform, state]) => (
                <div key={platform} className="rounded-xl bg-card p-4 text-sm">
                  <div className="flex items-center justify-between font-semibold"><span>{PLATFORM_LABELS[platform] || platform}</span><span>新增 {state.new}</span></div>
                  <div className="mt-1 text-xs text-muted">{state.status} · {state.city || '等待'} · {state.keyword || ''} · 第 {state.page || 0}/{state.max_pages || 0} 页</div>
                  <div className="mt-1 text-xs text-muted">扫描 {state.seen || 0} · 重复 {state.duplicate || 0} · 过滤 {state.filtered || 0} · 解析失败 {state.parse_failed || 0} · 保存失败 {state.save_failed || 0}</div>
                  {state.message && <div className="mt-1 text-xs text-primary">{state.message}</div>}
                </div>
              ))}
            </div>
          </div>
        )}

        <fieldset className="mt-5">
          <legend className="text-[15px] font-semibold">求职类型</legend>
          <div className={cn(segmentedTrack, 'mt-3 grid w-full max-w-md grid-cols-4')}>
            {['', ...JOB_TYPES].map(type => (
              <button
                key={type}
                type="button"
                aria-pressed={jobType === type}
                onClick={() => {
                  setJobType(type)
                  setError('')
                }}
                className={cn(segmentedItem(jobType === type), 'justify-center')}
              >
                {type || '不限'}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-5 text-muted">
            {!jobType
              ? '全职、兼职和实习都会采集。'
              : jobType === '全职'
                ? '对下面所有平台生效，写明是实习或兼职的岗位不会入库。'
                : `对下面所有平台生效，只收写明是${jobType}的岗位。前程无忧、智联和猎聘会自动在关键词后加上“${jobType}”搜索。`}
          </p>
        </fieldset>

        <section aria-label="选择采集平台" className="mt-5">
          <div className="text-[15px] font-semibold">选择平台</div>
          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
            {SUPPORTED_PLATFORMS.map(platform => {
              const isReadonly = isReadonlyPlatform(platform)
              const wrongType = onlyInternships(platform)
              const unavailable = (mode === 'full' && isReadonly) || wrongType
              const enabled = drafts[platform].enabled && !wrongType
              return (
                <label
                  key={platform}
                  className={`flex items-start gap-2.5 rounded-2xl border px-3.5 py-3 transition-colors ${
                    enabled ? 'border-primary-solid bg-secondary' : 'border-card-border'
                  } ${unavailable ? 'cursor-not-allowed opacity-60' : `cursor-pointer ${enabled ? '' : 'hover:bg-surface'}`}`}
                >
                  <input
                    type="checkbox"
                    aria-label={PLATFORM_LABELS[platform]}
                    aria-describedby={`collect-platform-${platform}`}
                    checked={enabled}
                    disabled={unavailable}
                    onChange={event => togglePlatform(platform, event.target.checked)}
                    className="mt-0.5 h-[18px] w-[18px] shrink-0"
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">{PLATFORM_LABELS[platform]}</span>
                    <span id={`collect-platform-${platform}`} className="mt-0.5 block text-xs text-muted">{wrongType ? '只有实习岗位' : isReadonly ? '只读采集' : '支持投递'}</span>
                  </span>
                </label>
              )
            })}
          </div>
          {mode === 'full' && <p className="mt-2 text-xs text-muted">只读采集的平台不进入发送全流程，请用“岗位采集”。</p>}
          {!enabledOrder.length && <p className="mt-2 text-xs text-muted">勾选平台后，在这里填写关键词和城市。</p>}
        </section>

        <div className={`mt-4 grid items-start gap-4 ${enabledOrder.length > 1 ? 'lg:grid-cols-2' : ''}`}>
          {enabledOrder.map((platform, index) => {
            const draft = drafts[platform]
            const label = PLATFORM_LABELS[platform]
            const isReadonly = isReadonlyPlatform(platform)
            const usingShixisengFallback = platform === 'shixiseng' && shixisengCities.length === 0
            const platformCities: CityChoice[] =
              platform === 'boss'
                ? generalCities
                : platform === 'zhilian'
                  ? zhilianCities
                  : platform === '51job'
                    ? job51Cities
                    : platform === 'liepin'
                      ? liepinCities
                      : platform === 'shixiseng'
                        ? (shixisengCities.length > 0 ? shixisengCities : generalCities)
                        : []
            const allowNationwide =
              platform === 'boss' ||
              platform === 'shixiseng' ||
              platformCities.some(city => city.name === NATIONWIDE_CITY)
            return (
              <section key={platform} aria-label={`${label}采集条件`} className="rounded-2xl border border-card-border bg-surface p-5">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-[15px] font-semibold">{label}</h3>
                  <div className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-accent-foreground">队列 {index + 1}</div>
                </div>
                <div className="mt-4 space-y-3">
                  <label className="block text-[13px] [&>input]:mt-1.5 [&>select]:mt-1.5 font-medium text-foreground">关键词（逗号或换行分隔）<Input value={draft.keywords} onChange={event => updateDraft(platform, 'keywords', event.target.value)} placeholder="AI 产品经理, 产品运营" /></label>
                  <div className="space-y-1.5">
                    <div className="text-[13px] font-medium text-foreground">搜索城市</div>
                    <PlatformCityMultiSelect
                      platformLabel={PLATFORM_SHORT_LABELS[platform]}
                      options={platformCities}
                      value={draft.cities}
                      onChange={names => updateDraft(platform, 'cities', names.join(', '))}
                      allowNationwide={allowNationwide}
                      showCode={platform === 'boss'}
                      strictCatalog={isReadonly && platform !== 'shixiseng'}
                    />
                    {platform === 'shixiseng' ? (
                      <p className="text-xs text-muted">
                        {usingShixisengFallback
                          ? '实习僧专属城市目录暂不可用，已回退使用通用城市列表。'
                          : '实习僧直接使用城市名称搜索，支持多选城市或单独选择「不限（全国）」。'}
                      </p>
                    ) : isReadonly ? (
                      <div className="text-xs leading-5 text-muted">
                        <div className="font-medium text-foreground">平台城市编码</div>
                        <p className="mt-1">
                          系统只使用已验证的{PLATFORM_SHORT_LABELS[platform]}城市编码，不会猜测。
                        </p>
                      </div>
                    ) : (
                      <p className="text-xs leading-5 text-muted">
                        BOSS 城市编码由系统内置匹配，无需填写；可多选多个具体城市，或点击 <span className="font-semibold text-foreground">不限（全国）</span> 搜索全国岗位。
                      </p>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[13px] [&>input]:mt-1.5 [&>select]:mt-1.5 font-medium text-foreground">最大页数<Input type="number" min={1} max={10} value={draft.maxPages} onChange={event => updateDraft(platform, 'maxPages', event.target.value)} /></label>
                    <label className="text-[13px] [&>input]:mt-1.5 [&>select]:mt-1.5 font-medium text-foreground">排序<Select value={draft.sort} onChange={event => updateDraft(platform, 'sort', event.target.value)}><option value="default">默认</option>{PLATFORM_META[platform].supportsNewestSort && <option value="newest">最新</option>}</Select></label>
                  </div>
                </div>
              </section>
            )
          })}
        </div>

        <div className="mt-5 rounded-2xl bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><div className="text-[15px] font-semibold">执行顺序</div><p className="mt-1 text-xs text-muted">平台串行采集；智联、前程无忧、猎聘仅支持只读采集，暂不执行发送或监听。</p></div><div className="flex flex-wrap gap-2">{enabledOrder.map((platform, index) => <div key={platform} className="flex items-center gap-1 rounded-full bg-secondary px-3 py-1 text-[13px] font-medium text-accent-foreground"><span>{index + 1}. {PLATFORM_SHORT_LABELS[platform]}</span><button type="button" onClick={() => move(platform, -1)} disabled={index === 0} aria-label="上移"><ArrowUp className="h-3 w-3" /></button><button type="button" onClick={() => move(platform, 1)} disabled={index === enabledOrder.length - 1} aria-label="下移"><ArrowDown className="h-3 w-3" /></button></div>)}</div></div>
        </div>

        {drafts.boss.enabled && <section className="mt-4 border-t border-card-border pt-4">
          <label className="flex items-center justify-between gap-3 text-[15px] font-medium">城市低产切换<Switch aria-label="城市低产切换" checked={cityPolicy.enabled} onChange={enabled => setCityPolicy(p => ({ ...p, enabled }))} /></label>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="text-[13px] [&>input]:mt-1.5 [&>select]:mt-1.5 text-muted">首次检查（分钟）<Input type="number" min={1} max={60} value={cityPolicy.warmup_minutes} onChange={e => setCityPolicy(p => ({ ...p, warmup_minutes: Number(e.target.value) }))} /></label>
            <label className="text-[13px] [&>input]:mt-1.5 [&>select]:mt-1.5 text-muted">检查间隔（分钟）<Input type="number" min={1} max={30} value={cityPolicy.window_minutes} onChange={e => setCityPolicy(p => ({ ...p, window_minutes: Number(e.target.value) }))} /></label>
            <label className="text-[13px] [&>input]:mt-1.5 [&>select]:mt-1.5 text-muted">窗口最低新增<Input type="number" min={1} max={1000} value={cityPolicy.min_new_jobs} onChange={e => setCityPolicy(p => ({ ...p, min_new_jobs: Number(e.target.value) }))} /></label>
          </div>
        </section>}
        {mode === 'collect' && <section className="mt-4 border-t border-card-border pt-4">
          <label className="flex items-center justify-between gap-3 text-[15px] font-medium">持续采集<Switch aria-label="持续采集" checked={continuous} onChange={setContinuous} disabled={enabledOrder.join(',') !== 'boss'} /></label>
          {continuous && <label className="mt-3 block text-[13px] [&>input]:mt-1.5 [&>select]:mt-1.5 text-muted">会话最长时长（小时）<Input type="number" min={1} max={24} value={durationHours} onChange={e => setDurationHours(Number(e.target.value))} /></label>}
        </section>}
        <label className="mt-4 flex items-center justify-between border-t border-card-border py-4"><span className="text-[15px] font-medium">{mode === 'full' ? '全流程自动评分' : continuous ? '会话结束后评分' : '采集后自动评分'}</span><Switch checked={mode === 'full' || autoScore} onChange={mode === 'full' ? () => undefined : setAutoScore} disabled={mode === 'full'} /></label>
        {error && <div className="mt-3 rounded-xl bg-danger-soft px-4 py-2.5 text-sm text-danger-strong">{error}</div>}
        <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={onClose} disabled={starting}>取消</Button><Button onClick={() => void start()} disabled={Boolean(activeTask) || starting}>{starting ? <span className="inline-flex items-center gap-2"><RefreshCw className="h-4 w-4 animate-spin" />启动中…</span> : mode === 'full' ? '开始全流程' : '重新采集'}</Button></div>
      </div>
    </div>
  )
}
