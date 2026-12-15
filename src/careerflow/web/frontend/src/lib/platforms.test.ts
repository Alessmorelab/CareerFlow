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
  platformSupportsManualSent,
  safePlatformUrl,
} from './platforms'

describe('platforms registry & shixiseng contract', () => {
  it('registers shixiseng as a supported readonly platform with manual_sent capability only', () => {
    expect(SUPPORTED_PLATFORMS).toContain('shixiseng')
    expect(isSupportedPlatform('shixiseng')).toBe(true)
    expect(PLATFORM_LABELS.shixiseng).toBe('实习僧')
    expect(PLATFORM_SHORT_LABELS.shixiseng).toBe('实习僧')
    expect(getPlatformLabel('shixiseng')).toBe('实习僧')
    expect(getPlatformShortLabel('shixiseng')).toBe('实习僧')
    expect(PLATFORM_META.shixiseng.readonly).toBe(true)
    expect(isReadonlyPlatform('shixiseng')).toBe(true)
    expect(platformSupportsManualSent('shixiseng')).toBe(true)
    expect(platformSupportsAutoDeliver('shixiseng')).toBe(false)
    expect(platformSupportsAutoResume('shixiseng')).toBe(false)
    expect(getPlatformBadgeClassName('shixiseng')).toContain('bg-info-soft')
    expect(PLATFORM_FILTER_OPTIONS).toContainEqual({ value: 'shixiseng', label: '实习僧' })
  })

  it('keeps boss full-featured and other external platforms readonly', () => {
    expect(isReadonlyPlatform('boss')).toBe(false)
    expect(platformSupportsAutoDeliver('boss')).toBe(true)
    expect(platformSupportsAutoResume('boss')).toBe(true)
    expect(platformSupportsManualSent('boss')).toBe(false)

    for (const id of ['zhilian', '51job', 'liepin', 'shixiseng'] as const) {
      expect(isReadonlyPlatform(id)).toBe(true)
      expect(platformSupportsManualSent(id)).toBe(true)
      expect(platformSupportsAutoDeliver(id)).toBe(false)
      expect(platformSupportsAutoResume(id)).toBe(false)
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
