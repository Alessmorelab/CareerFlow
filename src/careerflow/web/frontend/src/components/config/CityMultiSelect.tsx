import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { NATIONWIDE_CITY, normalizeCityNames } from './PlatformCityMultiSelect'

export interface CityOption {
  name: string
  code: string
  first_char?: string
  hot?: boolean
}

export function CityMultiSelect({
  options,
  value,
  onChange,
  onRefresh,
  refreshing,
  message,
  tourTarget,
}: {
  options: CityOption[]
  value: string[]
  onChange: (cities: string[]) => void
  onRefresh: () => void
  refreshing: boolean
  message: string
  tourTarget?: string
}) {
  const [query, setQuery] = useState('')
  const normalizedValue = useMemo(() => normalizeCityNames(value), [value])
  const isNationwide = normalizedValue.includes(NATIONWIDE_CITY)

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return options
      .filter(city => city.name !== NATIONWIDE_CITY)
      .filter(city => !needle || city.name.toLowerCase().includes(needle) || city.code.includes(needle))
      .slice(0, 80)
  }, [options, query])

  const selectNationwide = () => {
    onChange([NATIONWIDE_CITY])
    setQuery('')
  }

  const toggle = (name: string) => {
    if (name === NATIONWIDE_CITY) {
      if (isNationwide) {
        onChange(normalizedValue.filter(item => item !== NATIONWIDE_CITY))
      } else {
        selectNationwide()
      }
      return
    }
    if (normalizedValue.includes(name)) {
      onChange(normalizedValue.filter(item => item !== name))
    } else {
      onChange([...normalizedValue.filter(item => item !== NATIONWIDE_CITY), name])
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          aria-pressed={isNationwide}
          onClick={selectNationwide}
          className={`rounded-lg border px-3 py-1.5 font-medium transition-colors ${
            isNationwide
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-card-border bg-card text-foreground hover:border-primary/60 hover:text-primary'
          }`}
        >
          不限（全国）
        </button>
        <span className="text-muted">可同时多选多个具体城市；选择具体城市会自动取消不限</span>
      </div>
      <div data-tour={tourTarget} className="flex gap-2">
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索城市名或 BOSS 编码" className="min-w-0 flex-1 rounded-xl border border-card-border bg-surface px-3 py-2 text-xs outline-none focus:border-primary" />
        <Button type="button" variant="secondary" size="sm" onClick={onRefresh} disabled={refreshing}>{refreshing ? '刷新中...' : '刷新城市列表'}</Button>
      </div>
      <div className="flex max-h-44 flex-wrap gap-2 overflow-y-auto rounded-xl border border-card-border bg-surface p-2">
        {visible.map(city => {
          const selected = normalizedValue.includes(city.name)
          return <button key={city.code} type="button" onClick={() => toggle(city.name)} className={`rounded-lg border px-2 py-1 text-xs transition-colors ${selected ? 'border-primary/50 bg-primary/20 text-primary' : 'border-card-border bg-card text-muted hover:border-primary/40 hover:text-foreground'}`}>{city.name} · {city.code}</button>
        })}
        {!visible.length && <span className="p-2 text-xs text-muted">没有匹配的城市。</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <span>已选 {normalizedValue.length} 个</span>
        {normalizedValue.map(name => (
          <button key={name} type="button" aria-label={`移除${name}`} onClick={() => toggle(name)} className="rounded-[3px] bg-surface-muted px-2 py-1 text-foreground" title="点击移除">
            {name} ×
          </button>
        ))}
      </div>
      {message && <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning">{message}</p>}
    </div>
  )
}
