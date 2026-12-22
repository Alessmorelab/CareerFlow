export const SUPPORTED_PLATFORMS = ['boss', 'zhilian', '51job', 'liepin', 'shixiseng'] as const
export type PlatformId = (typeof SUPPORTED_PLATFORMS)[number]

export interface PlatformMeta {
  id: PlatformId
  label: string
  shortLabel: string
  filterLabel: string
  readonly: boolean
  /** 投递时要发招呼语。实习僧直接投简历，没有这一步。 */
  usesGreetings: boolean
  supportsAutoDeliver: boolean
  supportsAutoResume: boolean
  supportsManualSent: boolean
  rootDomain: string
  /** 契合新版克制中性标签视觉，不引入花哨彩色/渐变 */
  badgeClassName: string
  supportsNewestSort: boolean
  cityPlaceholder: string
}

export const PLATFORM_META: Record<PlatformId, PlatformMeta> = {
  boss: {
    id: 'boss',
    label: 'BOSS 直聘',
    shortLabel: 'BOSS',
    filterLabel: 'BOSS 直聘',
    readonly: false,
    usesGreetings: true,
    supportsAutoDeliver: true,
    supportsAutoResume: true,
    supportsManualSent: false,
    rootDomain: 'zhipin.com',
    badgeClassName: 'bg-surface-muted text-foreground',
    supportsNewestSort: true,
    cityPlaceholder: '北京 或 全国',
  },
  zhilian: {
    id: 'zhilian',
    label: '智联招聘',
    shortLabel: '智联',
    filterLabel: '智联招聘',
    readonly: true,
    usesGreetings: true,
    supportsAutoDeliver: false,
    supportsAutoResume: false,
    supportsManualSent: true,
    rootDomain: 'zhaopin.com',
    badgeClassName: 'bg-info-soft text-info',
    supportsNewestSort: true,
    cityPlaceholder: '如：深圳',
  },
  '51job': {
    id: '51job',
    label: '前程无忧',
    shortLabel: '51job',
    filterLabel: '前程无忧 (51job)',
    readonly: true,
    usesGreetings: true,
    supportsAutoDeliver: false,
    supportsAutoResume: false,
    supportsManualSent: true,
    rootDomain: '51job.com',
    badgeClassName: 'bg-info-soft text-info',
    supportsNewestSort: false,
    cityPlaceholder: '如：上海',
  },
  liepin: {
    id: 'liepin',
    label: '猎聘',
    shortLabel: '猎聘',
    filterLabel: '猎聘',
    readonly: true,
    usesGreetings: true,
    supportsAutoDeliver: false,
    supportsAutoResume: false,
    supportsManualSent: true,
    rootDomain: 'liepin.com',
    badgeClassName: 'bg-info-soft text-info',
    supportsNewestSort: true,
    cityPlaceholder: '如：深圳',
  },
  shixiseng: {
    id: 'shixiseng',
    label: '实习僧',
    shortLabel: '实习僧',
    filterLabel: '实习僧',
    readonly: false,
    usesGreetings: false,
    supportsAutoDeliver: true,
    supportsAutoResume: false,
    supportsManualSent: true,
    rootDomain: 'shixiseng.com',
    badgeClassName: 'bg-info-soft text-info',
    supportsNewestSort: true,
    cityPlaceholder: '如：杭州、上海',
  },
}

export const READONLY_PLATFORMS: readonly PlatformId[] = SUPPORTED_PLATFORMS.filter(
  id => PLATFORM_META[id].readonly,
)

export const PLATFORM_LABELS: Record<string, string> = Object.fromEntries(
  SUPPORTED_PLATFORMS.map(id => [id, PLATFORM_META[id].label]),
)

export const PLATFORM_SHORT_LABELS: Record<string, string> = Object.fromEntries(
  SUPPORTED_PLATFORMS.map(id => [id, PLATFORM_META[id].shortLabel]),
)

export const PLATFORM_FILTER_OPTIONS = SUPPORTED_PLATFORMS.map(id => ({
  value: id,
  label: PLATFORM_META[id].filterLabel,
}))

export function isSupportedPlatform(value: unknown): value is PlatformId {
  return typeof value === 'string' && (SUPPORTED_PLATFORMS as readonly string[]).includes(value)
}

export function normalizePlatformId(platform?: string | null): string {
  return (platform || 'boss').trim().toLowerCase() || 'boss'
}

export function isReadonlyPlatform(platform?: string | null): boolean {
  const id = normalizePlatformId(platform)
  return isSupportedPlatform(id) ? PLATFORM_META[id].readonly : false
}

export function platformSupportsAutoDeliver(platform?: string | null): boolean {
  const id = normalizePlatformId(platform)
  return isSupportedPlatform(id) ? PLATFORM_META[id].supportsAutoDeliver : false
}

export function platformUsesGreetings(platform?: string | null): boolean {
  const id = normalizePlatformId(platform)
  return isSupportedPlatform(id) ? PLATFORM_META[id].usesGreetings : true
}

/** 能否在平台的聊天里收发消息（回复 HR、发简历）。 */
export function platformSupportsChat(platform?: string | null): boolean {
  return platformSupportsAutoDeliver(platform) && platformUsesGreetings(platform)
}

export function platformSupportsAutoResume(platform?: string | null): boolean {
  const id = normalizePlatformId(platform)
  return isSupportedPlatform(id) ? PLATFORM_META[id].supportsAutoResume : false
}

export function platformSupportsManualSent(platform?: string | null): boolean {
  const id = normalizePlatformId(platform)
  return isSupportedPlatform(id) ? PLATFORM_META[id].supportsManualSent : false
}

export function getPlatformLabel(platform?: string | null): string {
  const id = normalizePlatformId(platform)
  return PLATFORM_LABELS[id] || id
}

export function getPlatformShortLabel(platform?: string | null): string {
  const id = normalizePlatformId(platform)
  return PLATFORM_SHORT_LABELS[id] || id
}

export function getPlatformBadgeClassName(platform?: string | null): string {
  const id = normalizePlatformId(platform)
  return isSupportedPlatform(id) ? PLATFORM_META[id].badgeClassName : 'bg-surface-muted text-muted'
}

export function safePlatformUrl(rawUrl: string | undefined | null, platform?: string | null): string | null {
  const id = normalizePlatformId(platform)
  if (!isSupportedPlatform(id)) return null
  const value = (rawUrl || '').trim()
  if (!value) return null
  try {
    const parsed = id === 'boss' ? new URL(value, 'https://www.zhipin.com') : new URL(value)
    if (parsed.protocol !== 'https:') return null
    const rootDomain = PLATFORM_META[id].rootDomain
    if (parsed.hostname !== rootDomain && !parsed.hostname.endsWith(`.${rootDomain}`)) {
      return null
    }
    return parsed.toString()
  } catch {
    return null
  }
}
