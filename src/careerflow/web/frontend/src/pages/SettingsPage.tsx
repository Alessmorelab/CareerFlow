import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  AlertTriangle,
  Bot,
  Download,
  Globe,
  Info,
  Loader2,
  Plus,
  Radar,
  RotateCcw,
  Save,
  Shield,
  UserRound,
  X,
} from 'lucide-react'
import { normalizeBaseUrl, useConfig } from '@/hooks/useConfig'
import { useBlockedCompanies } from '@/hooks/useBlockedCompanies'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { segmentedItem, segmentedTrack } from '@/components/ui/segmented'
import { Slider } from '@/components/ui/slider'
import { TagsInput } from '@/components/ui/tags-input'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { AboutPanel } from '@/components/config/AboutPanel'
import { CityMultiSelect, type CityOption } from '@/components/config/CityMultiSelect'
import { NATIONWIDE_CITY, PlatformCityMultiSelect, type CityChoice } from '@/components/config/PlatformCityMultiSelect'
import { ResumeUploadSection } from '@/components/config/ResumeUploadSection'
import { SendWindowsInput, sendWindowsError } from '@/components/config/SendWindowsInput'
import { apiClient, fetchConfigModels } from '@/lib/apiClient'
import {
  PLATFORM_LABELS,
  PLATFORM_META,
  PLATFORM_SHORT_LABELS,
  SUPPORTED_PLATFORMS,
  isReadonlyPlatform,
  isSupportedPlatform,
  type PlatformId,
} from '@/lib/platforms'
import { SHIXISENG_APPLY_FIELDS, SHIXISENG_FILTERS } from '@/lib/shixiseng'
import { confirmAction, toast } from '@/store/useAppStore'

const AI_SERVICES = {
  anthropic: {
    label: 'Claude / Anthropic',
    provider: 'anthropic',
    baseUrl: '',
    defaultModel: 'claude-sonnet-5-6',
    keyEnv: 'ANTHROPIC_API_KEY',
  },
  deepseek: {
    label: 'DeepSeek',
    provider: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: '',
    keyEnv: 'DEEPSEEK_API_KEY',
  },
  doubao: {
    label: '豆包 / 火山方舟',
    provider: 'openai_compatible',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: '',
    keyEnv: 'ARK_API_KEY',
  },
  custom: {
    label: '其他 OpenAI 兼容接口',
    provider: 'openai_compatible',
    baseUrl: '',
    defaultModel: '',
    keyEnv: 'OPENAI_API_KEY',
  },
} as const

type AiService = keyof typeof AI_SERVICES
export type SettingsTab = 'profile' | 'platforms' | 'ai' | 'scoring_risk' | 'monitor' | 'about'

const SETTINGS_TABS: Array<{ key: SettingsTab; label: string; icon: typeof UserRound; tour: string }> = [
  { key: 'profile', label: '简历与档案', icon: UserRound, tour: 'tab-profile' },
  { key: 'platforms', label: '平台采集', icon: Globe, tour: 'tab-platforms' },
  { key: 'ai', label: 'AI 服务与模型', icon: Bot, tour: 'tab-ai' },
  { key: 'scoring_risk', label: '评分与风控', icon: Shield, tour: 'tab-scoring-risk' },
  { key: 'monitor', label: '监测与跟进', icon: Radar, tour: 'tab-monitor' },
  { key: 'about', label: '关于与备份', icon: Info, tour: 'tab-about' },
]

const BOSS_FILTER_OPTIONS = {
  job_type: ['全职', '兼职', '实习'],
  experience: ['经验不限', '应届生', '1年以内', '1-3年', '3-5年', '5-10年', '10年以上', '在校生'],
  degree: ['学历不限', '大专', '本科', '硕士', '博士', '高中', '中专/中技', '初中及以下'],
  scale: ['0-20人', '20-99人', '100-499人', '500-999人', '1000-9999人', '10000人以上'],
  salary: ['3K以下', '3-5K', '5-10K', '10-20K', '20-50K', '50K以上'],
} as const

// Frozen Contract v1.0 Defaults
const DEFAULT_SCORING_THRESHOLD = 70
const DEFAULT_SEND_WINDOWS = ['09:00-17:00']
const DEFAULT_FOLLOW_UP_INTERVAL_HOURS = 48

function resolveInitialTab(params: URLSearchParams): SettingsTab {
  const tab = params.get('tab') || params.get('section') || ''
  if (tab === 'profile') return 'profile'
  if (tab === 'platforms' || tab === 'search') return 'platforms'
  if (tab === 'ai') return 'ai'
  if (tab === 'scoring_risk' || tab === 'scoring' || tab === 'throttle' || tab === 'collection') {
    return 'scoring_risk'
  }
  if (tab === 'monitor' || tab === 'follow_up') return 'monitor'
  if (tab === 'about') return 'about'
  return 'profile'
}

export default function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = resolveInitialTab(searchParams)

  const {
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
  } = useConfig()

  const {
    companies: blockedCompanies,
    addCompany: addBlockedCompany,
    removeCompany: removeBlockedCompany,
    adding: addingBlocked,
    removing: removingBlocked,
  } = useBlockedCompanies()

  const [newBlockedCompany, setNewBlockedCompany] = useState('')
  const [aiTest, setAiTest] = useState<{ testing: boolean; ok?: boolean; message?: string }>({
    testing: false,
  })
  const [modelList, setModelList] = useState<{
    loading: boolean
    models: string[]
    message?: string
    error?: boolean
  }>({ loading: false, models: [] })
  const modelRequest = useRef<AbortController | null>(null)
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null)

  const [cityOptions, setCityOptions] = useState<CityOption[]>([])
  const [zhilianCityOptions, setZhilianCityOptions] = useState<CityOption[]>([])
  const [job51CityOptions, setJob51CityOptions] = useState<CityOption[]>([])
  const [liepinCityOptions, setLiepinCityOptions] = useState<CityOption[]>([])
  const [shixisengCityOptions, setShixisengCityOptions] = useState<CityChoice[]>([])
  const [shixisengCityNote, setShixisengCityNote] = useState('')
  const [cityRefreshing, setCityRefreshing] = useState(false)
  const [cityMessage, setCityMessage] = useState('')

  const setActiveTab = (tab: SettingsTab) => {
    const next = new URLSearchParams(searchParams)
    next.delete('section')
    if (tab === 'profile') next.delete('tab')
    else next.set('tab', tab)
    setSearchParams(next, { replace: true })
  }

  useEffect(() => {
    setModelList({ loading: false, models: [] })
    return () => modelRequest.current?.abort()
  }, [
    config?.ai?.service,
    config?.ai?.provider,
    config?.ai?.base_url,
    config?.ai?.api_key,
    config?.ai?.api_key_masked,
    config?.ai?.auth_token_masked,
    config?.ai?.clear_credentials,
    config?.ai?.trust_env,
  ])

  useEffect(() => {
    let disposed = false
    const loadCities = async (
      url: string,
      setter: (cities: CityOption[]) => void,
      reportError = false,
      noteSetter?: (note: string) => void,
    ) => {
      try {
        const data = await apiClient.get<{ ok?: boolean; cities?: CityOption[]; note?: string; error?: string }>(url, {
          silent: true,
        })
        if (disposed) return
        if (data?.ok !== false && Array.isArray(data?.cities)) {
          setter(data.cities)
          if (noteSetter && typeof data.note === 'string') noteSetter(data.note)
        }
        if (reportError && data && data.ok === false) {
          setCityMessage(data.error || '本地城市列表读取失败')
        }
      } catch {
        if (!disposed && reportError) setCityMessage('本地城市列表读取失败')
      }
    }
    void loadCities('/api/cities', setCityOptions, true)
    void loadCities('/api/cities?platform=zhilian', setZhilianCityOptions)
    void loadCities('/api/cities?platform=51job', setJob51CityOptions)
    void loadCities('/api/cities?platform=liepin', setLiepinCityOptions)
    void loadCities('/api/cities?platform=shixiseng', setShixisengCityOptions as (cities: CityOption[]) => void, false, setShixisengCityNote)
    return () => {
      disposed = true
    }
  }, [])

  const currentAiService = (config?.ai?.service ||
    (config?.ai?.provider === 'openai_compatible' ? 'custom' : 'anthropic')) as AiService
  const savedAiService = (savedConfig?.ai?.service ||
    (savedConfig?.ai?.provider === 'openai_compatible' ? 'custom' : 'anthropic')) as AiService
  const draftNormalizedBaseUrl = normalizeBaseUrl(config?.ai?.base_url)
  const savedNormalizedBaseUrl = normalizeBaseUrl(savedConfig?.ai?.base_url)

  // Contract 3.6 Security Rule: if base_url or service changed from saved config, require a new API Key
  const endpointChanged = useMemo(() => {
    if (!savedConfig) return false
    return (
      currentAiService !== savedAiService || draftNormalizedBaseUrl !== savedNormalizedBaseUrl
    )
  }, [savedConfig, currentAiService, savedAiService, draftNormalizedBaseUrl, savedNormalizedBaseUrl])

  const needsNewApiKeyForModels = endpointChanged && !String(config?.ai?.api_key || '').trim()

  const windowError = config
    ? sendWindowsError(config.throttle?.send_windows ?? DEFAULT_SEND_WINDOWS)
    : null

  const handleFetchModels = async () => {
    if (needsNewApiKeyForModels) {
      setModelList({
        loading: false,
        models: [],
        error: true,
        message: '修改服务地址或服务商后，出于凭据安全隔离策略，请先输入新的 API Key 再拉取模型列表。',
      })
      apiKeyInputRef.current?.focus()
      return
    }
    modelRequest.current?.abort()
    const controller = new AbortController()
    modelRequest.current = controller
    setModelList({ loading: true, models: [] })
    try {
      const models = await fetchConfigModels(
        {
          ...(config?.ai || {}),
          service: currentAiService,
          provider: AI_SERVICES[currentAiService].provider,
          base_url: typeof config?.ai?.base_url === 'string' ? config.ai.base_url : '',
          trust_env: Boolean(config?.ai?.trust_env),
        },
        { signal: controller.signal },
      )
      if (!controller.signal.aborted) {
        setModelList({
          loading: false,
          models,
          message: models.length
            ? `已获取 ${models.length} 个可用模型，请选择或手动填写。`
            : '服务商未返回可用模型，请直接手动填写自定义模型 ID，不影响保存配置。',
        })
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const reason = err instanceof Error && err.message.trim() ? err.message.trim() : '获取模型列表失败，请重试'
        setModelList({
          loading: false,
          models: [],
          error: true,
          message: reason,
        })
      }
    }
  }

  const handleAiTest = async () => {
    if (dirty) {
      setAiTest({ testing: false, ok: false, message: '请先保存当前配置，再测试 AI 连接。' })
      return
    }
    setAiTest({ testing: true })
    try {
      const data = await apiClient.get<{
        ok?: boolean
        checks?: Array<{ message: string; detail: string }>
        messages?: string[]
      }>('/api/diagnostics/ai', { silent: true })
      const check = Array.isArray(data?.checks) ? data.checks[0] : null
      setAiTest({
        testing: false,
        ok: Boolean(data?.ok),
        message: check
          ? `${check.message}：${check.detail}`
          : data?.messages?.[0] || 'AI 接口未返回检测结果',
      })
    } catch {
      setAiTest({
        testing: false,
        ok: false,
        message: '无法连接本地检测接口，请确认 CareerFlow 服务正在运行。',
      })
    }
  }

  const handleAiServiceChange = async (service: AiService) => {
    if (service === currentAiService) return
    if (config?.ai?.api_key || config?.ai?.api_key_masked || config?.ai?.auth_token_masked) {
      const confirmed = await confirmAction({
        title: '切换 AI 服务商',
        description: '切换 AI 服务商会清除当前保存的 AI 凭据与自定义地址，是否继续？',
        confirmText: '确认切换',
        variant: 'danger',
      })
      if (!confirmed) return
    }
    const preset = AI_SERVICES[service]
    batchUpdateConfig([
      ['ai.service', service],
      ['ai.provider', preset.provider],
      ['ai.base_url', preset.baseUrl],
      ['ai.model', preset.defaultModel],
      ['ai.api_key', ''],
      ['ai.api_key_masked', ''],
      ['ai.auth_token_masked', ''],
      ['ai.clear_credentials', true],
    ])
    setAiTest({ testing: false })
  }

  const handleCityRefresh = async () => {
    setCityRefreshing(true)
    setCityMessage('')
    try {
      const data = await apiClient.post<{ ok?: boolean; cities?: CityOption[]; count?: number; error?: string }>(
        '/api/cities/refresh',
        undefined,
        { silent: true, errorMessage: '刷新失败，继续使用本地城市列表' },
      )
      if (Array.isArray(data?.cities)) setCityOptions(data.cities)
      if (data?.ok === false) throw new Error(data.error || '刷新失败，继续使用本地城市列表')
      setCityMessage(`已刷新 ${data?.count ?? data?.cities?.length ?? 0} 个城市。`)
      toast.success('城市列表已刷新')
    } catch (err) {
      setCityMessage(err instanceof Error ? err.message : '刷新失败，继续使用本地城市列表')
    } finally {
      setCityRefreshing(false)
    }
  }

  const handleAddBlockedCompany = async () => {
    const trimmed = newBlockedCompany.trim()
    if (!trimmed) return
    try {
      await addBlockedCompany(trimmed)
      setNewBlockedCompany('')
    } catch {
      // Toast handled by hook
    }
  }

  const handleRemoveBlockedCompany = async (company: string) => {
    const confirmed = await confirmAction({
      title: '解除屏蔽公司',
      description: `确认解除对“${company}”的屏蔽吗？解除后相关岗位将重新在岗位池中显示。`,
      confirmText: '解除屏蔽',
    })
    if (!confirmed) return
    await removeBlockedCompany(company)
  }

  const platformSearch = (platform: PlatformId) => {
    const legacy = platform === 'boss' && config?.search && typeof config.search === 'object' ? config.search : {}
    const specific =
      config?.platforms?.[platform]?.search && typeof config.platforms[platform].search === 'object'
        ? config.platforms[platform].search
        : {}
    return {
      ...legacy,
      ...specific,
      filters: { ...(legacy.filters || {}), ...(specific.filters || {}) },
      keywords: specific.keywords?.length ? specific.keywords : legacy.keywords,
      cities: specific.cities?.length ? specific.cities : legacy.cities,
      city_codes: Object.keys(specific.city_codes || {}).length ? specific.city_codes : legacy.city_codes,
      max_pages: specific.max_pages || legacy.max_pages || (platform === 'boss' ? 3 : 1),
      sort: specific.sort || legacy.sort || 'default',
    }
  }

  const updatePlatformSearch = (platform: PlatformId, key: string, value: unknown) => {
    const updates: Array<[string, unknown]> = [[`platforms.${platform}.search.${key}`, value]]
    if (platform === 'boss') updates.push([`search.${key}`, value])
    batchUpdateConfig(updates)
  }

  const updateBossFilter = (
    search: any,
    key: keyof typeof BOSS_FILTER_OPTIONS | 'industry',
    value: string,
    multiple = true,
  ) => {
    const current = Array.isArray(search.filters?.[key]) ? search.filters[key] : []
    const next = multiple
      ? current.includes(value)
        ? current.filter((item: string) => item !== value)
        : [...current, value]
      : value
        ? [value]
        : []
    updatePlatformSearch('boss', `filters.${key}`, next)
  }

  const cityOptionsForPlatform = (platform: PlatformId): CityChoice[] => {
    if (platform === 'zhilian') return zhilianCityOptions
    if (platform === '51job') return job51CityOptions
    if (platform === 'liepin') return liepinCityOptions
    if (platform === 'shixiseng') return shixisengCityOptions.length > 0 ? shixisengCityOptions : cityOptions
    return cityOptions
  }

  const updatePlatformCities = (platform: PlatformId, cities: string[]) => {
    let cityCodes: Record<string, string> = {}
    if (platform === 'boss') {
      cityCodes = Object.fromEntries(
        cityOptions.filter(city => cities.includes(city.name)).map(city => [city.name, city.code]),
      )
      if (cities.includes(NATIONWIDE_CITY) && !cityCodes[NATIONWIDE_CITY]) {
        cityCodes[NATIONWIDE_CITY] = '100010000'
      }
    } else if (platform !== 'shixiseng') {
      const platformCityOptions = cityOptionsForPlatform(platform)
      cityCodes = Object.fromEntries(
        cities
          .map(city => {
            const found = platformCityOptions.find(
              option => option.name.replace(/市$/, '') === city.replace(/市$/, ''),
            )
            return [city, found?.code || '']
          })
          .filter(([, code]) => Boolean(code)),
      )
    }
    const updates: Array<[string, unknown]> = [
      [`platforms.${platform}.search.cities`, cities],
      [`platforms.${platform}.search.city_codes`, cityCodes],
    ]
    if (platform === 'boss') {
      updates.push(['search.cities', cities], ['search.city_codes', cityCodes], ['profile.target_cities', cities])
    }
    batchUpdateConfig(updates)
  }

  const setPlatformEnabled = (platform: PlatformId, enabled: boolean) => {
    const currentOrder: PlatformId[] = Array.isArray(config?.collection?.default_order)
      ? config.collection.default_order.filter(isSupportedPlatform)
      : (['boss'] as PlatformId[])
    const nextOrder = enabled
      ? [...currentOrder, ...(!currentOrder.includes(platform) ? [platform] : [])]
      : currentOrder.filter(item => item !== platform)
    batchUpdateConfig([
      [`platforms.${platform}.enabled`, enabled],
      ['collection.default_order', nextOrder.length ? nextOrder : ['boss']],
    ])
  }

  const setCollectionOrder = (value: string) => {
    const enabled = SUPPORTED_PLATFORMS.filter(
      platform => (config?.platforms?.[platform]?.enabled ?? platform === 'boss') !== false,
    )
    const requested = value.split(',').filter(isSupportedPlatform)
    const next = [...requested, ...enabled.filter(platform => !requested.includes(platform))]
    updateConfig('collection.default_order', next.length ? next : ['boss'])
  }

  if (loading) {
    return <div className="flex h-full items-center justify-center text-sm text-muted">正在加载系统配置…</div>
  }

  if (error || !config) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="max-w-md rounded-2xl border border-card-border bg-card shadow-card p-6 text-center">
          <div className="text-sm font-semibold text-foreground">配置加载失败</div>
          <p className="mt-2 text-xs leading-6 text-muted">
            请确认 CareerFlow 本地服务已启动（默认监听 127.0.0.1:8686），然后点击重试。
          </p>
          {error && <p className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">{error}</p>}
          <Button className="mt-4" size="sm" onClick={resetConfig}>
            重新加载
          </Button>
        </div>
      </div>
    )
  }

  const bossSearchEstimate = platformSearch('boss')
  const bossEstimateKeywords = Array.isArray(bossSearchEstimate.keywords) ? bossSearchEstimate.keywords : []
  const bossEstimateCities =
    Array.isArray(bossSearchEstimate.cities) && bossSearchEstimate.cities.length
      ? bossSearchEstimate.cities
      : config.profile?.target_cities || []
  const bossEstimateMaxPages = Math.max(Number(bossSearchEstimate.max_pages) || 1, 1)
  const bossTheoreticalPages = bossEstimateKeywords.length * bossEstimateCities.length * bossEstimateMaxPages
  const bossDailySearchLimit = Math.max(Number(config.collection?.daily_search_page_limit) || 60, 1)
  const bossTheoreticalExceedsLimit = bossTheoreticalPages > bossDailySearchLimit
  const guidePlatform = SUPPORTED_PLATFORMS.find(
    platform => config.platforms?.[platform]?.enabled ?? platform === 'boss',
  )
  const currentCollectionOrderValue: string = Array.isArray(config.collection?.default_order)
    ? config.collection.default_order.filter(isSupportedPlatform).join(',') || 'boss'
    : 'boss'
  const presetCollectionOrders = [
    { value: 'boss', label: 'BOSS 直聘' },
    { value: 'zhilian', label: '智联招聘' },
    { value: 'boss,zhilian', label: 'BOSS → 智联' },
    { value: 'zhilian,boss', label: '智联 → BOSS' },
    { value: '51job', label: '前程无忧' },
    { value: 'liepin', label: '猎聘' },
    { value: 'shixiseng', label: '实习僧' },
    { value: 'boss,shixiseng', label: 'BOSS → 实习僧' },
    { value: 'boss,zhilian,51job', label: 'BOSS → 智联 → 51job' },
    { value: 'boss,zhilian,51job,liepin', label: 'BOSS → 智联 → 51job → 猎聘' },
    { value: 'boss,zhilian,51job,liepin,shixiseng', label: 'BOSS → 智联 → 51job → 猎聘 → 实习僧' },
  ]
  const hasCustomCollectionOrder = !presetCollectionOrders.some(
    option => option.value === currentCollectionOrderValue,
  )

  return (
    <div className="mx-auto max-w-6xl space-y-5 pb-10">
      {/* Sticky Top Bar (sticks right below the app header; AppShell owns the only scroll container) */}
      <div className="sticky top-16 z-10 -mx-4 -mt-5 flex flex-wrap items-center justify-between gap-3 bg-background/80 px-4 py-3 backdrop-blur-xl backdrop-saturate-150 md:-mx-8 md:-mt-8 md:px-8 md:py-4">
        <div className={segmentedTrack} role="tablist" aria-label="系统配置分组">
          {SETTINGS_TABS.map(tab => {
            const active = activeTab === tab.key
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                data-tour={tab.tour}
                aria-selected={active}
                onClick={() => setActiveTab(tab.key)}
                className={segmentedItem(active)}
              >
                {tab.label}
              </button>
            )
          })}
        </div>

        <div className="ml-auto flex items-center gap-2">
          {dirty && <span className="text-xs text-warning-strong">有改动未保存</span>}
          {message && (
            <span className={`text-xs font-medium ${message.type === 'success' ? 'text-success' : 'text-danger'}`}>
              {message.text}
            </span>
          )}
          <Button variant="ghost" size="sm" onClick={resetConfig} disabled={saving}>
            <RotateCcw className="mr-1 h-3.5 w-3.5" />
            重置
          </Button>
          <Button
            data-tour="config-save"
            size="sm"
            onClick={() => void saveConfig()}
            disabled={saving || !dirty || !!windowError}
          >
            <Save className="mr-1 h-3.5 w-3.5" />
            {saving ? '保存中…' : '保存配置'}
          </Button>
        </div>
      </div>

      {windowError && (
        <div role="alert" className="rounded-2xl bg-danger-soft px-4 py-2.5 text-xs text-danger-strong">
          发送时间窗口配置有误，请前往「评分与风控」修正后再保存：{windowError}
        </div>
      )}

      {/* Tab 1: 简历与档案 */}
      {activeTab === 'profile' && (
        <Card>
          <CardHeader>
            <CardTitle>简历与个人求职档案</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <div data-tour="resume-upload">
              <ResumeUploadSection
                currentResumePath={config.profile?.resume_path || ''}
                updateConfig={updateConfig}
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="最高学历">
                <Select
                  value={config.profile?.education || ''}
                  onChange={e => updateConfig('profile.education', e.target.value)}
                >
                  <option value="">未设置</option>
                  <option value="博士">博士</option>
                  <option value="硕士">硕士</option>
                  <option value="本科">本科</option>
                  <option value="大专">大专</option>
                  <option value="其他">其他</option>
                </Select>
              </Field>
              <Field label="求职招聘类型">
                <Select
                  value={config.profile?.recruitment_type || ''}
                  onChange={e => updateConfig('profile.recruitment_type', e.target.value)}
                >
                  <option value="">未设置</option>
                  <option value="campus">校招</option>
                  <option value="experienced">社招</option>
                  <option value="both">校招、社招均可</option>
                </Select>
              </Field>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3">
              <div>
                <label className="text-sm font-medium text-foreground">AI 生成招呼语</label>
                <p className="mt-0.5 text-xs text-muted">关闭后使用下方固定招呼语文案，发送仍需人工确认。</p>
              </div>
              <Switch
                aria-label="AI 生成招呼语"
                checked={config.profile?.ai_greeting_enabled ?? true}
                onChange={value => updateConfig('profile.ai_greeting_enabled', value)}
              />
            </div>

            {(config.profile?.ai_greeting_enabled ?? true) === false ? (
              <Field label="固定招呼语">
                <textarea
                  aria-label="固定招呼语"
                  value={config.profile?.fixed_greeting || ''}
                  onChange={e => updateConfig('profile.fixed_greeting', e.target.value)}
                  placeholder="填写你希望使用的固定招呼语"
                  rows={3}
                  maxLength={300}
                  className="w-full resize-y rounded-xl border border-input bg-card px-3 py-2 text-sm text-foreground outline-none transition-shadow focus:border-ring focus:ring-[3px] focus:ring-ring/25"
                />
                <p className="mt-1 text-xs text-muted">保存后新生成招呼语时将原样使用，不调用 AI。</p>
              </Field>
            ) : (
              <Field label="招呼语风格偏好">
                <textarea
                  value={config.profile?.greeting_preference || ''}
                  onChange={e => updateConfig('profile.greeting_preference', e.target.value)}
                  placeholder="例如：语气简洁真诚；重点突出个人核心项目经验；不主动询问薪资"
                  rows={3}
                  maxLength={500}
                  className="w-full resize-y rounded-xl border border-input bg-card px-3 py-2 text-sm text-foreground outline-none transition-shadow placeholder:text-muted/80 focus:border-ring focus:ring-[3px] focus:ring-ring/25"
                />
              </Field>
            )}

            <NumberRangeField
              label="期望薪资范围（K）"
              minValue={config.profile?.salary_min ?? 0}
              maxValue={config.profile?.salary_max ?? 0}
              onMinChange={value => updateConfig('profile.salary_min', value)}
              onMaxChange={value => updateConfig('profile.salary_max', value)}
              min={0}
              max={200}
            />

            <Field label={`薪资上限放宽倍数：${config.profile?.salary_ceil_ratio ?? 1.5}`}>
              <Slider
                value={config.profile?.salary_ceil_ratio ?? 1.5}
                onChange={value => updateConfig('profile.salary_ceil_ratio', value)}
                min={1}
                max={5}
                step={0.1}
              />
              <p className="mt-1 text-xs text-muted">
                按岗位薪资区间下限判断；下限超过最高期望薪资 × 倍数时在 AI 评分前跳过。
              </p>
            </Field>

            <div className="flex items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3">
              <div>
                <label className="text-sm font-medium text-foreground">接受实习/管培岗位</label>
                <p className="mt-0.5 text-xs text-muted">开启后会自动放开日薪/面议薪资过滤。</p>
              </div>
              <Switch
                aria-label="接受实习/管培岗位"
                checked={config.profile?.allow_internship ?? false}
                onChange={v => {
                  if (v) {
                    batchUpdateConfig([
                      ['profile.allow_internship', true],
                      ['profile.filter_unparsed_salary', false],
                    ])
                  } else {
                    updateConfig('profile.allow_internship', false)
                  }
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3">
              <div>
                <label className="text-sm font-medium text-foreground">过滤面议/无法解析薪资</label>
                <p className="mt-0.5 text-xs text-muted">
                  {config.profile?.allow_internship
                    ? '已接受实习岗位，自动关闭此过滤避免误杀日薪岗位。'
                    : '关闭后此类岗位将交由 AI 综合评估。'}
                </p>
              </div>
              <Switch
                aria-label="过滤面议/无法解析薪资"
                checked={
                  config.profile?.allow_internship ? false : (config.profile?.filter_unparsed_salary ?? true)
                }
                disabled={config.profile?.allow_internship === true}
                onChange={v => updateConfig('profile.filter_unparsed_salary', v)}
              />
            </div>

            <Field label="标题/公司排除关键词">
              <TagsInput
                value={config.profile?.deal_breakers || []}
                onChange={v => updateConfig('profile.deal_breakers', v)}
                placeholder="如：外包、驻场、996"
              />
            </Field>

            <Field label="JD 内容排除关键词">
              <TagsInput
                value={config.profile?.jd_deal_breakers || []}
                onChange={v => updateConfig('profile.jd_deal_breakers', v)}
                placeholder="如：需频繁出差、纯电销"
              />
              <p className="mt-1 text-xs text-muted">完整 JD 命中这些词时会在 AI 评分前跳过。</p>
            </Field>
          </CardContent>
        </Card>
      )}

      {/* Tab 2: 平台采集 */}
      {activeTab === 'platforms' && (
        <Card>
          <CardHeader>
            <CardTitle>多平台搜索与采集配置</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-[13px] leading-6 text-muted">
              BOSS 直聘和实习僧支持采集、评分、你确认后逐个投递，以及查看进展：BOSS 发招呼语并监测回复，实习僧直接投你存在网站上的简历并读取投递进度。智联招聘、前程无忧（51job）、猎聘只支持采集、评分、生成招呼语和人工标记已投，不会自动发送。
            </p>

            {SUPPORTED_PLATFORMS.map(platform => {
              const search = platformSearch(platform)
              const label = PLATFORM_LABELS[platform]
              const platformCityOptions = cityOptionsForPlatform(platform)
              const usingShixisengFallback =
                platform === 'shixiseng' && shixisengCityOptions.length === 0 && cityOptions.length > 0
              const enabled = config.platforms?.[platform]?.enabled ?? platform === 'boss'
              const cities =
                Array.isArray(search.cities) && search.cities.length
                  ? search.cities
                  : platform === 'boss'
                    ? config.profile?.target_cities || []
                    : []
              const bossFilters = search.filters && typeof search.filters === 'object' ? search.filters : {}

              return (
                <div
                  key={platform}
                  data-tour={!guidePlatform && platform === 'boss' ? 'search-city' : undefined}
                  className={`rounded-2xl border p-4 transition-colors md:p-5 ${
                    enabled ? 'border-card-border bg-surface' : 'border-card-border bg-card'
                  }`}
                >
                  <div
                    data-tour={!guidePlatform && platform === 'boss' ? 'search-keywords' : undefined}
                    className="flex items-center justify-between gap-3"
                  >
                    <label className="flex cursor-pointer items-center gap-2.5 text-[15px] font-semibold text-foreground">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={event => setPlatformEnabled(platform, event.target.checked)}
                        className="h-[18px] w-[18px]"
                      />
                      {label}
                      {isReadonlyPlatform(platform) && (
                        <span className="rounded-full bg-info-soft px-2 py-0.5 text-[11px] font-medium text-info">
                          只读采集
                        </span>
                      )}
                    </label>
                    <span className="text-xs text-muted">{enabled ? '已启用' : '未启用'}</span>
                  </div>

                  {enabled && (
                    <div className="mt-4 space-y-3">
                      <Field
                        label="搜索关键词"
                        dataTour={platform === guidePlatform ? 'search-keywords' : undefined}
                        hint="输入岗位词后按回车键确认，可添加多个"
                      >
                        <TagsInput
                          value={Array.isArray(search.keywords) ? search.keywords : []}
                          onChange={value => updatePlatformSearch(platform, 'keywords', value)}
                          placeholder="如：前端工程师、AI 产品经理"
                        />
                      </Field>

                      <Field
                        label="搜索城市"
                        dataTour={platform === guidePlatform && platform !== 'boss' ? 'search-city' : undefined}
                      >
                        {platform === 'boss' ? (
                          <CityMultiSelect
                            tourTarget={platform === guidePlatform ? 'search-city' : undefined}
                            options={cityOptions}
                            value={cities}
                            onChange={value => updatePlatformCities(platform, value)}
                            onRefresh={() => void handleCityRefresh()}
                            refreshing={cityRefreshing}
                            message={cityMessage}
                          />
                        ) : (
                          <>
                            <PlatformCityMultiSelect
                              platformLabel={PLATFORM_SHORT_LABELS[platform]}
                              options={platformCityOptions}
                              value={cities}
                              onChange={value => updatePlatformCities(platform, value)}
                              allowNationwide={
                                platform === 'shixiseng' ||
                                platformCityOptions.some(option => option.name === NATIONWIDE_CITY)
                              }
                              strictCatalog={platform !== 'shixiseng'}
                            />
                            <p className="mt-1 text-xs text-muted">
                              {usingShixisengFallback
                                ? `实习僧专属城市目录暂未返回，已自动回退使用通用城市列表（${platformCityOptions.length} 个城市）。`
                                : platform === 'shixiseng'
                                  ? shixisengCityNote ||
                                    `实习僧直接使用城市名称搜索，支持同时多选多个城市或单独选择「不限（全国）」（内置 ${platformCityOptions.length} 个城市）。`
                                  : platform === 'zhilian'
                                    ? `智联招聘支持多选已验证城市或单独选择「不限（全国）」；内置 ${platformCityOptions.length} 个城市。`
                                    : `${PLATFORM_SHORT_LABELS[platform]}仅使用已验证城市编码，支持多选；内置 ${platformCityOptions.length} 个城市。`}
                            </p>
                          </>
                        )}
                      </Field>

                      <div className="grid gap-3 md:grid-cols-2">
                        <Field label="每组最大采集页数">
                          <Input
                            type="number"
                            value={search.max_pages || (platform === 'boss' ? 3 : 1)}
                            onChange={event =>
                              updatePlatformSearch(platform, 'max_pages', Number(event.target.value))
                            }
                            min={1}
                            max={10}
                          />
                          {platform === 'boss' && bossTheoreticalPages > 0 && (
                            <p
                              className={`mt-2 rounded-lg px-3 py-1.5 text-xs ${
                                bossTheoreticalExceedsLimit
                                  ? 'bg-warning-soft font-medium text-warning-strong'
                                  : 'bg-success-soft text-success-strong'
                              }`}
                            >
                              理论最多 {bossTheoreticalPages} 页（{bossEstimateKeywords.length} 词 ×{' '}
                              {bossEstimateCities.length} 城 × {bossEstimateMaxPages} 页）
                              {bossTheoreticalExceedsLimit
                                ? `，已超过每日 ${bossDailySearchLimit} 页上限`
                                : `，在每日 ${bossDailySearchLimit} 页安全额度内`}
                            </p>
                          )}
                        </Field>
                        <Field label="排序方式">
                          <Select
                            value={search.sort || 'default'}
                            onChange={event => updatePlatformSearch(platform, 'sort', event.target.value)}
                          >
                            <option value="default">默认排序</option>
                            {PLATFORM_META[platform].supportsNewestSort && (
                              <option value="newest">最新发布</option>
                            )}
                          </Select>
                        </Field>
                      </div>

                      {isReadonlyPlatform(platform) && (
                        <Field label="求职类型">
                          <Select
                            aria-label={`${PLATFORM_LABELS[platform]}求职类型`}
                            value={Array.isArray(search.filters?.job_type) ? search.filters.job_type[0] || '' : ''}
                            onChange={event =>
                              updatePlatformSearch(platform, 'filters.job_type', event.target.value ? [event.target.value] : [])
                            }
                          >
                            <option value="">不限</option>
                            {BOSS_FILTER_OPTIONS.job_type.map(option => (
                              <option key={option} value={option}>
                                {option}
                              </option>
                            ))}
                          </Select>
                        </Field>
                      )}

                      {platform === 'shixiseng' && (
                        <>
                          <div className="space-y-3 rounded-xl border border-card-border bg-card p-3.5">
                            <p className="text-sm font-medium text-foreground">实习僧搜索筛选（可选）</p>
                            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                              {SHIXISENG_FILTERS.map(filter => (
                                <Field key={filter.key} label={filter.label}>
                                  <Select
                                    aria-label={`实习僧筛选：${filter.label}`}
                                    value={search.filters?.[filter.key] || ''}
                                    onChange={event =>
                                      updatePlatformSearch('shixiseng', `filters.${filter.key}`, event.target.value)
                                    }
                                  >
                                    <option value="">不限</option>
                                    {filter.options.map(option => (
                                      <option key={option} value={option}>
                                        {option}
                                      </option>
                                    ))}
                                  </Select>
                                </Field>
                              ))}
                            </div>
                          </div>

                          <div className="space-y-3 rounded-xl border border-card-border bg-card p-3.5">
                            <div>
                              <p className="text-sm font-medium text-foreground">投递时填写的信息</p>
                              <p className="mt-0.5 text-xs text-muted">
                                实习僧投递窗口会问这三项。选“沿用网站”时，用你上次在实习僧填的内容。
                              </p>
                            </div>
                            <div className="grid gap-3 sm:grid-cols-3">
                              {SHIXISENG_APPLY_FIELDS.map(field => (
                                <Field key={field.key} label={field.label}>
                                  <Select
                                    aria-label={`实习僧投递：${field.label}`}
                                    value={config.platforms?.shixiseng?.apply?.[field.key] || ''}
                                    onChange={event =>
                                      updateConfig(`platforms.shixiseng.apply.${field.key}`, event.target.value)
                                    }
                                  >
                                    <option value="">沿用网站</option>
                                    {field.options.map(option => (
                                      <option key={option} value={option}>
                                        {option}
                                      </option>
                                    ))}
                                  </Select>
                                </Field>
                              ))}
                            </div>
                          </div>
                        </>
                      )}

                      {platform === 'boss' && (
                        <>
                          <div className="space-y-3 border-t border-card-border pt-3">
                            <label className="flex items-center justify-between text-sm font-medium text-foreground">
                              城市低产自动切换策略
                              <Switch
                                checked={search.city_yield_policy?.enabled ?? true}
                                onChange={val =>
                                  updatePlatformSearch('boss', 'city_yield_policy', {
                                    warmup_minutes: 10,
                                    window_minutes: 5,
                                    min_new_jobs: 5,
                                    ...search.city_yield_policy,
                                    enabled: val,
                                  })
                                }
                              />
                            </label>
                            <div className="grid gap-3 sm:grid-cols-3">
                              {(
                                [
                                  { key: 'warmup_minutes', label: '首次检查（分钟）', initial: 10, max: 60 },
                                  { key: 'window_minutes', label: '检查间隔（分钟）', initial: 5, max: 30 },
                                  { key: 'min_new_jobs', label: '窗口最低新增', initial: 5, max: 1000 },
                                ] as const
                              ).map(field => (
                                <Field key={field.key} label={field.label}>
                                  <Input
                                    type="number"
                                    min={1}
                                    max={field.max}
                                    value={search.city_yield_policy?.[field.key] ?? field.initial}
                                    onChange={event =>
                                      updatePlatformSearch('boss', 'city_yield_policy', {
                                        enabled: true,
                                        warmup_minutes: 10,
                                        window_minutes: 5,
                                        min_new_jobs: 5,
                                        ...search.city_yield_policy,
                                        [field.key]: Number(event.target.value),
                                      })
                                    }
                                  />
                                </Field>
                              ))}
                            </div>
                          </div>

                          <div className="space-y-3 rounded-xl border border-card-border bg-card p-3.5">
                            <p className="text-sm font-medium text-foreground">BOSS 高级搜索筛选（可选）</p>
                            <div className="grid gap-3 md:grid-cols-2">
                              <Field label="求职类型">
                                <Select
                                  value={Array.isArray(bossFilters.job_type) ? bossFilters.job_type[0] || '' : ''}
                                  onChange={event =>
                                    updateBossFilter(search, 'job_type', event.target.value, false)
                                  }
                                >
                                  <option value="">不限</option>
                                  {BOSS_FILTER_OPTIONS.job_type.map(option => (
                                    <option key={option} value={option}>
                                      {option}
                                    </option>
                                  ))}
                                </Select>
                              </Field>
                              <Field label="薪资区间">
                                <Select
                                  value={Array.isArray(bossFilters.salary) ? bossFilters.salary[0] || '' : ''}
                                  onChange={event =>
                                    updateBossFilter(search, 'salary', event.target.value, false)
                                  }
                                >
                                  <option value="">不限</option>
                                  {BOSS_FILTER_OPTIONS.salary.map(option => (
                                    <option key={option} value={option}>
                                      {option}
                                    </option>
                                  ))}
                                </Select>
                              </Field>
                            </div>

                            {(['experience', 'degree', 'scale'] as const).map(key => {
                              const labels = {
                                experience: '工作经验',
                                degree: '学历要求',
                                scale: '公司规模',
                              }
                              const selected: string[] = Array.isArray(bossFilters[key]) ? bossFilters[key] : []
                              return (
                                <Field key={key} label={labels[key]}>
                                  <div className="flex flex-wrap gap-1.5">
                                    {BOSS_FILTER_OPTIONS[key].map(option => (
                                      <button
                                        key={option}
                                        type="button"
                                        onClick={() => updateBossFilter(search, key, option)}
                                        className={`rounded-full border px-3 py-1 text-[13px] transition-colors ${
                                          selected.includes(option)
                                            ? 'border-primary-solid bg-primary-solid font-medium text-primary-foreground'
                                            : 'border-input bg-card text-muted hover:border-control hover:text-foreground'
                                        }`}
                                      >
                                        {option}
                                      </button>
                                    ))}
                                  </div>
                                </Field>
                              )
                            })}

                            <Field label="HR 活跃度过滤（本地）">
                              <Select
                                aria-label="HR 活跃度过滤"
                                value={String(config.profile?.hr_active_max_days ?? 0)}
                                onChange={event =>
                                  updateConfig('profile.hr_active_max_days', Number(event.target.value))
                                }
                              >
                                <option value="0">不限（保留所有活跃度）</option>
                                <option value="7">7 天内活跃</option>
                                <option value="14">14 天内活跃</option>
                                <option value="30">30 天内活跃</option>
                                <option value="60">60 天内活跃</option>
                                <option value="90">90 天内活跃</option>
                                <option value="180">180 天内活跃</option>
                              </Select>
                            </Field>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })}

            <div className="grid gap-3 md:grid-cols-2">
              <Field label="默认平台采集顺序">
                <Select
                  value={currentCollectionOrderValue}
                  onChange={event => setCollectionOrder(event.target.value)}
                >
                  {presetCollectionOrders.map(option => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                  {hasCustomCollectionOrder && (
                    <option value={currentCollectionOrderValue}>
                      {currentCollectionOrderValue
                        .split(',')
                        .map(id => PLATFORM_SHORT_LABELS[id] || id)
                        .join(' → ')}
                    </option>
                  )}
                </Select>
              </Field>
              <div className="flex items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3 text-sm font-medium text-foreground">
                采集完成后自动执行 AI 评分
                <Switch
                  checked={config.collection?.auto_score_default ?? false}
                  onChange={value => updateConfig('collection.auto_score_default', value)}
                />
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tab 3: AI 服务与模型 */}
      {activeTab === 'ai' && (
        <Card>
          <CardHeader>
            <CardTitle>AI 服务商与模型配置</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field label="AI 服务商" dataTour="ai-fields">
              <Select
                aria-label="AI 服务商"
                value={currentAiService}
                onChange={e => void handleAiServiceChange(e.target.value as AiService)}
              >
                {Object.entries(AI_SERVICES).map(([value, preset]) => (
                  <option key={value} value={value}>
                    {preset.label}
                  </option>
                ))}
              </Select>
              <p className="mt-1 text-xs text-muted">
                CareerFlow 将自动配置协议与默认地址；也可复用本地环境变量 {AI_SERVICES[currentAiService].keyEnv}（不在前端明文展示）。
              </p>
            </Field>

            <Field label="Base URL">
              <Input
                aria-label="Base URL"
                value={config.ai?.base_url || ''}
                onChange={e => {
                  updateConfig('ai.base_url', e.target.value)
                  setAiTest({ testing: false })
                }}
                placeholder="留空使用服务商默认地址"
              />
              <p className="mt-1 text-xs text-muted">仅允许 http/https 地址；留空使用环境变量或默认端点。</p>
            </Field>

            {needsNewApiKeyForModels && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-2xl bg-warning-soft px-3.5 py-2.5 text-xs leading-5 text-warning-strong"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <span className="font-semibold">检测到服务地址（Base URL）或服务商已变更：</span>
                  为防止已保存密钥泄露到新地址，拉取模型列表前请重新输入对应的 API Key。
                </div>
              </div>
            )}

            <Field label="API Key">
              <Input
                ref={apiKeyInputRef}
                aria-label="API Key"
                type="password"
                value={config.ai?.api_key || ''}
                onChange={e => {
                  updateConfig('ai.api_key', e.target.value)
                  setAiTest({ testing: false })
                }}
                placeholder={
                  endpointChanged
                    ? '请输入新服务地址对应的 API Key'
                    : config.ai?.api_key_masked || '留空则复用已保存密钥或环境变量'
                }
              />
            </Field>

            <Field label="模型名称">
              <div className="flex flex-wrap gap-2">
                <Input
                  aria-label="模型名称"
                  className="min-w-0 flex-1 basis-40"
                  value={config.ai?.model || ''}
                  onChange={e => {
                    updateConfig('ai.model', e.target.value)
                    setAiTest({ testing: false })
                  }}
                  placeholder="填写服务商支持的模型 ID"
                />
                <Button
                  type="button"
                  variant="secondary"
                  disabled={modelList.loading}
                  onClick={() => void handleFetchModels()}
                >
                  {modelList.loading && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />}
                  {modelList.loading ? '获取中…' : '获取模型列表'}
                </Button>
              </div>
              {modelList.models.length > 0 && (
                <Select
                  aria-label="可用模型"
                  className="mt-2"
                  value={modelList.models.includes(config.ai?.model) ? config.ai.model : ''}
                  onChange={e => {
                    updateConfig('ai.model', e.target.value)
                    setAiTest({ testing: false })
                  }}
                >
                  <option value="" disabled>
                    请选择模型
                  </option>
                  {modelList.models.map(model => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </Select>
              )}
              <p
                role="status"
                className={`mt-1 text-xs ${modelList.error ? 'font-medium text-danger' : 'text-muted'}`}
              >
                {modelList.message || '按当前 Base URL 与 API Key 拉取可用模型，无需先保存配置。'}
              </p>
              {modelList.error && (
                <p className="mt-1 text-xs text-muted">
                  仍可在上方输入框手动填写自定义模型 ID，不阻塞保存配置。
                </p>
              )}
            </Field>

            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Thinking 模式">
                <Select
                  value={config.ai?.thinking || 'auto'}
                  onChange={e => updateConfig('ai.thinking', e.target.value)}
                >
                  <option value="auto">自动兼容（推荐）</option>
                  <option value="disabled">强制关闭</option>
                  <option value="enabled">强制开启</option>
                  <option value="off">不发送参数</option>
                </Select>
              </Field>
              <Field label="Thinking 预算 Token">
                <Input
                  type="number"
                  value={config.ai?.thinking_budget || 2048}
                  onChange={e => updateConfig('ai.thinking_budget', Number(e.target.value))}
                  min={1024}
                  max={32768}
                  disabled={(config.ai?.thinking || 'auto') !== 'enabled'}
                />
              </Field>
              <Field label="AI 请求超时（秒）">
                <Input
                  type="number"
                  value={config.ai?.timeout_seconds || 180}
                  onChange={e => updateConfig('ai.timeout_seconds', Number(e.target.value))}
                  min={5}
                  max={600}
                />
              </Field>
              <Field label="AI 评分并发数">
                <Select
                  value={String(config.ai?.scoring_concurrency || 1)}
                  onChange={e => updateConfig('ai.scoring_concurrency', Number(e.target.value))}
                >
                  {[1, 2, 3].map(value => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3">
              <div>
                <label className="text-sm font-medium text-foreground">使用系统代理和证书环境变量</label>
                <p className="mt-0.5 text-xs text-muted">
                  默认关闭；开启后将读取 HTTP(S)_PROXY、SSL_CERT_FILE 等系统环境变量，用于拉取模型列表与 AI 请求。
                </p>
              </div>
              <Switch
                aria-label="使用系统代理和证书环境变量"
                checked={Boolean(config.ai?.trust_env)}
                onChange={v => {
                  updateConfig('ai.trust_env', v)
                  setAiTest({ testing: false })
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3">
              <div>
                <label className="text-sm font-medium text-foreground">临界评分二次复核</label>
                <p className="mt-0.5 text-xs text-muted">默认关闭；开启后会对边界分数岗位多调用一次 AI 复核。</p>
              </div>
              <Switch
                checked={config.ai?.scoring_second_review ?? false}
                onChange={v => updateConfig('ai.scoring_second_review', v)}
              />
            </div>

            {(config.profile?.ai_greeting_enabled ?? true) && (
              <div className="flex items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3">
                <div>
                  <label className="text-sm font-medium text-foreground">招呼语质量提醒</label>
                  <p className="mt-0.5 text-xs text-muted">仅提供优化建议与预览，不会未经同意自动覆盖文案。</p>
                </div>
                <Switch
                  aria-label="招呼语质量提醒"
                  checked={config.ai?.greeting_style_suggestions ?? false}
                  onChange={value => updateConfig('ai.greeting_style_suggestions', value)}
                />
              </div>
            )}

            <div className="rounded-xl bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-foreground">AI 连通性测试</div>
                  <p className="mt-0.5 text-xs text-muted">检测已保存的密钥、Base URL 与模型端点可用性。</p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => void handleAiTest()} disabled={aiTest.testing}>
                  {aiTest.testing ? '检测中…' : '测试连接'}
                </Button>
              </div>
              {aiTest.message && (
                <p
                  className={`mt-2.5 rounded-lg px-3 py-2 text-xs ${
                    aiTest.ok ? 'bg-success-soft text-success-strong' : 'bg-danger-soft text-danger'
                  }`}
                >
                  {aiTest.message}
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tab 4: 评分与风控 */}
      {activeTab === 'scoring_risk' && (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>AI 评分阈值</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Field label={`通过阈值：${config.scoring?.threshold ?? DEFAULT_SCORING_THRESHOLD} 分`}>
                <Slider
                  value={config.scoring?.threshold ?? DEFAULT_SCORING_THRESHOLD}
                  onChange={v => updateConfig('scoring.threshold', v)}
                  min={0}
                  max={100}
                />
              </Field>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>频控与安全策略</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="每日发送上限">
                  <Input
                    type="number"
                    value={config.throttle?.daily_limit ?? 30}
                    onChange={e => updateConfig('throttle.daily_limit', Number(e.target.value))}
                  />
                </Field>
                <NumberRangeField
                  label="发送间隔范围（秒）"
                  minValue={config.throttle?.interval_min ?? 60}
                  maxValue={config.throttle?.interval_max ?? 180}
                  onMinChange={value => updateConfig('throttle.interval_min', value)}
                  onMaxChange={value => updateConfig('throttle.interval_max', value)}
                  min={10}
                  max={600}
                />
                <Field label="BOSS 单日搜索页上限">
                  <Input
                    type="number"
                    value={config.collection?.daily_search_page_limit ?? 60}
                    onChange={e => updateConfig('collection.daily_search_page_limit', Number(e.target.value))}
                    min={1}
                    max={200}
                  />
                </Field>
                <Field label="BOSS 单日详情页尝试上限">
                  <Input
                    type="number"
                    value={config.collection?.daily_detail_page_limit ?? 900}
                    onChange={e => updateConfig('collection.daily_detail_page_limit', Number(e.target.value))}
                    min={1}
                    max={1000}
                  />
                </Field>
                <Field label="BOSS 单日页面访问总上限">
                  <Input
                    type="number"
                    value={config.safety?.daily_platform_page_limit ?? 1100}
                    onChange={e => updateConfig('safety.daily_platform_page_limit', Number(e.target.value))}
                    min={1}
                    max={2000}
                  />
                </Field>
                <Field label="BOSS 操作间隔倍率">
                  <Input
                    type="number"
                    value={config.collection?.collection_delay_multiplier ?? 1.5}
                    onChange={e => updateConfig('collection.collection_delay_multiplier', Number(e.target.value))}
                    min={1}
                    max={5}
                    step={0.1}
                  />
                </Field>
                <NumberRangeField
                  label="BOSS 风险暂停范围（分钟）"
                  minValue={config.collection?.risk_pause_min_minutes ?? 5}
                  maxValue={config.collection?.risk_pause_max_minutes ?? 10}
                  onMinChange={value => updateConfig('collection.risk_pause_min_minutes', value)}
                  onMaxChange={value => updateConfig('collection.risk_pause_max_minutes', value)}
                  min={1}
                  max={60}
                />
                <NumberRangeField
                  label="采集后投递冷却范围（分钟）"
                  minValue={config.collection?.delivery_cooldown_min_minutes ?? 5}
                  maxValue={config.collection?.delivery_cooldown_max_minutes ?? 15}
                  onMinChange={value => updateConfig('collection.delivery_cooldown_min_minutes', value)}
                  onMaxChange={value => updateConfig('collection.delivery_cooldown_max_minutes', value)}
                  min={0}
                  max={240}
                />
              </div>

              <div className="grid items-end gap-4 md:grid-cols-2">
                <div className="flex min-h-9 items-center justify-between rounded-xl bg-surface px-4 py-1.5">
                  <label className="text-sm font-medium text-foreground">发送前模拟浏览</label>
                  <Switch
                    checked={config.throttle?.browse_before_greet ?? true}
                    onChange={v => updateConfig('throttle.browse_before_greet', v)}
                  />
                </div>
                <NumberRangeField
                  label="模拟浏览时长范围（秒）"
                  minValue={config.throttle?.browse_duration_min ?? 15}
                  maxValue={config.throttle?.browse_duration_max ?? 30}
                  onMinChange={value => updateConfig('throttle.browse_duration_min', value)}
                  onMaxChange={value => updateConfig('throttle.browse_duration_max', value)}
                  min={5}
                  max={120}
                  disabled={!(config.throttle?.browse_before_greet ?? true)}
                />
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <Field label="发送时间窗口">
                  <SendWindowsInput
                    value={config.throttle?.send_windows ?? DEFAULT_SEND_WINDOWS}
                    onChange={v => updateConfig('throttle.send_windows', v)}
                  />
                </Field>
                <Field label="随机休息概率" hint="每天抽一次，抽中则全天不发送，也不采集智联、51job、猎聘；设为 0 立即恢复">
                  <Input
                    type="number"
                    value={config.throttle?.day_off_probability ?? 0.05}
                    onChange={e => updateConfig('throttle.day_off_probability', Number(e.target.value))}
                    step={0.01}
                    min={0}
                    max={1}
                  />
                </Field>
              </div>
            </CardContent>
          </Card>

          {/* Standard Blocked Companies Manager (GET/POST/DELETE /api/config/blocked-companies) */}
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <CardTitle>屏蔽公司黑名单</CardTitle>
              <a
                href="/api/config/download"
                download="careerflow-config.yaml"
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-foreground/[0.07] px-3.5 text-[13px] font-medium text-foreground transition-colors hover:bg-foreground/[0.12]"
              >
                <Download className="h-3.5 w-3.5" />
                导出配置 YAML
              </a>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-muted">
                实时对接标准屏蔽名单接口，新增或移除立即生效；命中规则的公司将被跳过采集并从岗位池隐藏。
              </p>
              <div className="flex gap-2">
                <Input
                  aria-label="新增屏蔽公司"
                  value={newBlockedCompany}
                  onChange={e => setNewBlockedCompany(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void handleAddBlockedCompany()
                    }
                  }}
                  placeholder="输入公司名称或关键词后添加"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={!newBlockedCompany.trim() || addingBlocked}
                  onClick={() => void handleAddBlockedCompany()}
                >
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  {addingBlocked ? '添加中…' : '添加屏蔽'}
                </Button>
              </div>
              {blockedCompanies.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {blockedCompanies.map(company => (
                    <span
                      key={company}
                      className="inline-flex items-center gap-1.5 rounded-full bg-foreground/[0.07] py-1 pl-3 pr-1.5 text-[13px] text-foreground"
                    >
                      {company}
                      <button
                        type="button"
                        disabled={removingBlocked}
                        aria-label={`移除屏蔽公司 ${company}`}
                        onClick={() => void handleRemoveBlockedCompany(company)}
                        className="rounded-full p-0.5 text-muted hover:bg-danger-soft hover:text-danger"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted">当前暂无已屏蔽公司。</p>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Tab 5: 监测与跟进 */}
      {activeTab === 'monitor' && (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>回复监测设置</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="监测检查间隔（分钟）">
                  <Input
                    type="number"
                    value={config.monitor?.interval || 30}
                    onChange={e => updateConfig('monitor.interval', Number(e.target.value))}
                    min={1}
                    max={120}
                  />
                </Field>
                <Field label="全流程首次监测冷却（分钟）">
                  <Input
                    type="number"
                    value={config.monitor?.initial_cooldown_minutes ?? 10}
                    onChange={e => updateConfig('monitor.initial_cooldown_minutes', Number(e.target.value))}
                    min={0}
                    max={120}
                  />
                </Field>
                <Field label="每轮最多处理对话数">
                  <Input
                    type="number"
                    value={config.monitor?.max_conversations_per_cycle ?? 5}
                    onChange={e => updateConfig('monitor.max_conversations_per_cycle', Number(e.target.value))}
                    min={1}
                    max={20}
                  />
                </Field>
              </div>
              <Field label="聊天页 URL">
                <Input
                  value={config.monitor?.chat_url || ''}
                  onChange={e => updateConfig('monitor.chat_url', e.target.value)}
                />
              </Field>
              <div className="flex items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3">
                <div>
                  <label className="text-sm font-medium text-foreground">检测到 HR 问题时自动回复</label>
                  <p className="mt-0.5 text-xs text-muted">
                    默认关闭：只生成回复建议，你在「沟通与监测」点「确认发送」后才会发出。开启后，AI 会在发送时间窗口内直接回复 HR，不再逐条确认。
                  </p>
                </div>
                <Switch
                  checked={config.monitor?.auto_reply_hr_questions ?? false}
                  onChange={v => updateConfig('monitor.auto_reply_hr_questions', v)}
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>自动跟进设置</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3">
                <div>
                  <label className="text-sm font-medium text-foreground">启用自动跟进</label>
                  <p className="mt-0.5 text-xs text-muted">
                    默认关闭。开启后，HR 超时没回复时会自动发一次跟进，不再逐条确认；计入每日发送上限，发送前会先核对对话里 HR 没有回复过。
                  </p>
                </div>
                <Switch
                  checked={config.follow_up?.enabled ?? false}
                  onChange={v => updateConfig('follow_up.enabled', v)}
                />
              </div>
              <Field label="跟进间隔（小时）">
                <Input
                  type="number"
                  value={config.follow_up?.interval_hours ?? DEFAULT_FOLLOW_UP_INTERVAL_HOURS}
                  onChange={e => updateConfig('follow_up.interval_hours', Number(e.target.value))}
                  min={12}
                  max={168}
                />
              </Field>
              <div className="flex items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3">
                <label className="text-sm font-medium text-foreground">跳过周末节假日</label>
                <Switch
                  checked={config.follow_up?.skip_weekends ?? true}
                  onChange={v => updateConfig('follow_up.skip_weekends', v)}
                />
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {activeTab === 'about' && <AboutPanel />}
    </div>
  )
}

function Field({
  label,
  children,
  hint,
  dataTour,
}: {
  label: string
  children: React.ReactNode
  hint?: string
  dataTour?: string
}) {
  return (
    <div data-tour={dataTour}>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <label className="block text-[13px] font-medium text-foreground">{label}</label>
        {hint && <span className="text-[11px] leading-4 text-muted">{hint}</span>}
      </div>
      {children}
    </div>
  )
}

function NumberRangeField({
  label,
  minValue,
  maxValue,
  onMinChange,
  onMaxChange,
  min,
  max,
  step,
  disabled = false,
}: {
  label: string
  minValue: number
  maxValue: number
  onMinChange: (value: number) => void
  onMaxChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  disabled?: boolean
}) {
  const inputClassName =
    'h-9 min-w-0 flex-1 bg-transparent px-2 text-center text-sm text-foreground outline-none disabled:cursor-not-allowed disabled:text-muted'

  return (
    <Field label={label}>
      <div className="flex h-9 items-center overflow-hidden rounded-md border border-input bg-card transition-shadow focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/25">
        <span className="shrink-0 pl-3 text-[11px] text-muted">最少</span>
        <input
          aria-label={`${label}最少`}
          className={inputClassName}
          type="number"
          value={minValue}
          onChange={event => onMinChange(Number(event.target.value))}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
        />
        <span className="shrink-0 px-1 text-[13px] text-muted">
          至
        </span>
        <span className="shrink-0 pl-3 text-[11px] text-muted">最多</span>
        <input
          aria-label={`${label}最多`}
          className={inputClassName}
          type="number"
          value={maxValue}
          onChange={event => onMaxChange(Number(event.target.value))}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
        />
      </div>
    </Field>
  )
}
