import { useMemo, useState } from 'react'

export const NATIONWIDE_CITY = '全国'
const NATIONWIDE_ALIASES = new Set(['不限', '不限（全国）', '不限(全国)', NATIONWIDE_CITY])

export interface CityChoice {
  name: string
  code?: string
  first_char?: string
  hot?: boolean
}

export function normalizeCityNames(value: string[] | string = []): string[] {
  const names = (Array.isArray(value) ? value : [value])
    .filter((item): item is string => typeof item === 'string')
    .flatMap(item => item.split(/[,，、\n]/))
    .map(item => item.trim())
    .filter(Boolean)
    .map(name => (NATIONWIDE_ALIASES.has(name) ? NATIONWIDE_CITY : name))
  return [...new Set(names)]
}

interface PlatformCityMultiSelectProps {
  platformLabel: string
  options: CityChoice[]
  value: string[] | string
  onChange: (cities: string[]) => void
  allowNationwide?: boolean
  showCode?: boolean
  strictCatalog?: boolean
  emptyHint?: string
}

export function PlatformCityMultiSelect({
  platformLabel,
  options,
  value,
  onChange,
  allowNationwide = false,
  showCode = false,
  strictCatalog = false,
  emptyHint,
}: PlatformCityMultiSelectProps) {
  const [query, setQuery] = useState('')

  const specificOptions = useMemo(() => {
    const seen = new Set<string>()
    const list: CityChoice[] = []
    for (const option of options) {
      const name = String(option.name || '').trim()
      if (!name || seen.has(name)) continue
      if (allowNationwide && NATIONWIDE_ALIASES.has(name)) continue
      seen.add(name)
      list.push({ ...option, name })
    }
    return list
  }, [options, allowNationwide])

  const optionNameSet = useMemo(() => new Set(specificOptions.map(option => option.name)), [specificOptions])

  const selected = useMemo(() => {
    const raw = normalizeCityNames(value)
    const normalized = raw.map(name => {
      if (name === NATIONWIDE_CITY) return name
      const stripped = name.replace(/市$/, '')
      return !optionNameSet.has(name) && optionNameSet.has(stripped) ? stripped : name
    })
    return [...new Set(normalized)]
  }, [value, optionNameSet])

  const isNationwide = selected.includes(NATIONWIDE_CITY)

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return specificOptions
    return specificOptions.filter(
      option =>
        option.name.toLowerCase().includes(needle) ||
        (showCode && option.code ? option.code.toLowerCase().includes(needle) : false),
    )
  }, [specificOptions, query, showCode])

  const remove = (name: string) => onChange(selected.filter(item => item !== name))

  const toggleCity = (name: string, checked: boolean) => {
    if (checked) {
      const next = selected.filter(item => item !== NATIONWIDE_CITY && item !== name)
      onChange([...next, name])
    } else {
      remove(name)
    }
  }

  const selectNationwide = () => {
    onChange([NATIONWIDE_CITY])
    setQuery('')
  }

  return (
    <div role="group" aria-label={`${platformLabel}搜索城市`} className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {allowNationwide && (
          <button
            type="button"
            aria-pressed={isNationwide}
            onClick={selectNationwide}
            className={`rounded-full border px-3 py-1 text-[13px] font-medium transition-colors ${
              isNationwide
                ? 'border-primary-solid bg-primary-solid text-primary-foreground'
                : 'border-input bg-card text-foreground hover:border-control'
            }`}
          >
            不限（全国）
          </button>
        )}
        <span className="text-muted">
          {allowNationwide
            ? '可同时多选多个具体城市；选择具体城市会自动取消不限'
            : '支持同时多选多个具体城市'}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5" aria-live="polite">
        <span className="text-muted">
          {selected.length ? `已选 ${selected.length} 个` : allowNationwide ? '请选择城市或不限' : '请选择城市'}
        </span>
        {selected.map(name => {
          const recognized =
            !strictCatalog ||
            specificOptions.length === 0 ||
            (allowNationwide && name === NATIONWIDE_CITY) ||
            optionNameSet.has(name)
          return (
            <button
              key={name}
              type="button"
              aria-label={`移除${name}`}
              onClick={() => remove(name)}
              className={`rounded-full px-2.5 py-1 transition-colors ${
                recognized
                  ? 'bg-secondary text-accent-foreground hover:opacity-80'
                  : 'bg-warning-soft text-warning hover:opacity-90'
              }`}
              title={recognized ? '点击移除' : '暂未收录在当前平台目录中，点击移除'}
            >
              {name}
              {!recognized ? ' · 暂未收录' : ''} ×
            </button>
          )
        })}
      </div>

      <input
        type="search"
        aria-label={`搜索${platformLabel}城市`}
        placeholder={showCode ? '搜索城市名或编码，如杭州、上海' : '搜索城市，如杭州、上海'}
        value={query}
        onChange={event => setQuery(event.target.value)}
        className="w-full rounded-md border border-input bg-card px-3 py-2 text-[13px] text-foreground outline-none transition-shadow placeholder:text-muted/80 focus:border-ring focus:ring-[3px] focus:ring-ring/25"
      />

      <div className="grid max-h-36 grid-cols-[repeat(auto-fill,minmax(86px,1fr))] gap-1 overflow-y-auto rounded-xl border border-card-border bg-card p-2">
        {filtered.map(option => {
          const checked = selected.includes(option.name)
          return (
            <label
              key={option.name}
              className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-1 transition-colors ${
                checked ? 'bg-secondary font-medium text-accent-foreground' : 'text-foreground hover:bg-surface-muted'
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                className="h-3.5 w-3.5"
                onChange={event => toggleCity(option.name, event.target.checked)}
              />
              <span className="truncate">{option.name}</span>
            </label>
          )
        })}
        {!filtered.length && (
          <p className="col-span-full py-1 text-muted">
            {specificOptions.length ? '没有匹配的城市' : emptyHint || '城市列表未加载，请刷新重试'}
          </p>
        )}
      </div>
    </div>
  )
}
