import { describe, expect, it } from 'vitest'
import {
  PLATFORM_FILTER_OPTIONS,
  PLATFORM_LABELS,
  PLATFORM_META,
  PLATFORM_SHORT_LABELS,
  SUPPORTED_PLATFORMS,
  getPlatformBadgeClassName,
  getPlatformLabel,
  getPlatformShortLabel,
  isReadonlyPlatform,
  isSupportedPlatform,
  platformSupportsAutoDeliver,
  platformSupportsAutoResume,
  platformSupportsChat,
  platformSupportsManualSent,
  platformUsesGreetings,
  safePlatformUrl,
} from './platforms'

describe('platforms registry & shixiseng contract', () => {
  it('registers shixiseng as a platform that applies directly, without greetings or chat', () => {
    expect(SUPPORTED_PLATFORMS).toContain('shixiseng')
    expect(isSupportedPlatform('shixiseng')).toBe(true)
    expect(PLATFORM_LABELS.shixiseng).toBe('实习僧')
    expect(PLATFORM_SHORT_LABELS.shixiseng).toBe('实习僧')
    expect(getPlatformLabel('shixiseng')).toBe('实习僧')
    expect(getPlatformShortLabel('shixiseng')).toBe('实习僧')
    expect(PLATFORM_META.shixiseng.readonly).toBe(false)
    expect(isReadonlyPlatform('shixiseng')).toBe(false)
    expect(platformSupportsManualSent('shixiseng')).toBe(true)
    expect(platformSupportsAutoDeliver('shixiseng')).toBe(true)
    expect(platformUsesGreetings('shixiseng')).toBe(false)
    expect(platformSupportsChat('shixiseng')).toBe(false)
    expect(platformSupportsAutoResume('shixiseng')).toBe(false)
    expect(getPlatformBadgeClassName('shixiseng')).toContain('bg-info-soft')
    expect(PLATFORM_FILTER_OPTIONS).toContainEqual({ value: 'shixiseng', label: '实习僧' })
  })

  it('keeps boss full-featured and other external platforms readonly', () => {
    expect(isReadonlyPlatform('boss')).toBe(false)
    expect(platformSupportsAutoDeliver('boss')).toBe(true)
    expect(platformSupportsAutoResume('boss')).toBe(true)
    expect(platformSupportsManualSent('boss')).toBe(false)
    expect(platformUsesGreetings('boss')).toBe(true)
    expect(platformSupportsChat('boss')).toBe(true)

    for (const id of ['zhilian', '51job', 'liepin'] as const) {
      expect(isReadonlyPlatform(id)).toBe(true)
      expect(platformSupportsManualSent(id)).toBe(true)
      expect(platformSupportsAutoDeliver(id)).toBe(false)
      expect(platformSupportsAutoResume(id)).toBe(false)
      expect(platformUsesGreetings(id)).toBe(true)
      expect(platformSupportsChat(id)).toBe(false)
    }
  })

  it('validates safe https platform URLs including shixiseng.com and rejects unsafe URLs', () => {
    expect(safePlatformUrl('https://www.shixiseng.com/intern/inn_abc123', 'shixiseng')).toBe(
      'https://www.shixiseng.com/intern/inn_abc123',
    )
    expect(safePlatformUrl('https://shixiseng.com/intern/inn_abc123', 'shixiseng')).toBe(
      'https://shixiseng.com/intern/inn_abc123',
    )
    expect(safePlatformUrl('http://www.shixiseng.com/intern/inn_abc123', 'shixiseng')).toBeNull()
    expect(safePlatformUrl('https://evil-shixiseng.com/intern/inn_abc123', 'shixiseng')).toBeNull()
    expect(safePlatformUrl('javascript:alert(1)', 'shixiseng')).toBeNull()
    expect(safePlatformUrl('/job_detail/1.html', 'boss')).toBe('https://www.zhipin.com/job_detail/1.html')
  })
})
