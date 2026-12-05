import { RotateCcw, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { MultiSelect } from '@/components/ui/multi-select'
import { cn } from '@/lib/utils'
import { STATUS_LABELS } from '@/lib/status'
import { hasActiveJobFilters, type JobFilters } from '@/lib/jobFilters'

interface JobFilterBarProps {
  filters: JobFilters
  onChange: (filters: JobFilters) => void
  onReset: () => void
  resultCount: number
  totalCount: number
  invalidSalary?: boolean
  showStatus?: boolean
  showSource?: boolean
  showAdvanced?: boolean
  cityOptions?: string[]
  compact?: boolean
}

export function JobFilterBar({
  filters,
  onChange,
  onReset,
  resultCount,
  totalCount,
  invalidSalary = false,
  showStatus = false,
  showSource = false,
  showAdvanced = false,
  cityOptions = [],
  compact = false,
}: JobFilterBarProps) {
  const controlClass = cn('min-w-0', compact && 'h-7 px-2 text-xs')
  const update = (key: keyof JobFilters, value: string) => onChange({ ...filters, [key]: value })
  const updateMulti = (key: keyof JobFilters, value: string[]) => onChange({ ...filters, [key]: value })

  return (
    <div className={cn(!compact && 'mb-4 rounded-2xl border border-card-border bg-surface p-3.5')}>
      <div
        className={cn(
          'grid min-w-0',
          compact ? 'grid-cols-2 gap-1.5 xl:grid-cols-4' : 'grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4',
        )}
      >
        <label className={cn('relative min-w-0', compact ? 'col-span-2 xl:col-span-1' : 'md:col-span-2 2xl:col-span-1')}>
          <Search
            className={cn(
              'pointer-events-none absolute text-muted',
              compact ? 'left-2 top-2 h-3 w-3' : 'left-3 top-2.5 h-4 w-4',
            )}
          />
          <Input
            value={filters.query}
            onChange={event => update('query', event.target.value)}
            placeholder="搜索职位、公司、JD 或评分理由"
            className={cn(controlClass, compact ? 'pl-7' : 'pl-9')}
            aria-label="关键词"
          />
        </label>

        {showSource && (
          <MultiSelect
            className={controlClass}
            compact={compact}
            value={filters.sourcePlatform}
            onChange={value => updateMulti('sourcePlatform', value)}
            placeholder="来源平台：全部"
            options={[
              { value: 'boss', label: 'BOSS 直聘' },
              { value: 'zhilian', label: '智联招聘' },
              { value: '51job', label: '前程无忧 (51job)' },
              { value: 'liepin', label: '猎聘' },
            ]}
          />
        )}

        {showStatus && (
          <MultiSelect
            className={controlClass}
            compact={compact}
            value={filters.status}
            onChange={value => updateMulti('status', value)}
            placeholder="状态：全部"
            options={Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))}
          />
        )}

        <Select
          className={controlClass}
          value={filters.createdWithin}
          onChange={event => update('createdWithin', event.target.value)}
          aria-label="采集时间"
        >
          <option value="">采集时间：全部</option>
          <option value="today">今天</option>
          <option value="3d">近 3 天</option>
          <option value="7d">近 7 天</option>
        </Select>

        <Select
          className={controlClass}
          value={filters.minScore}
          onChange={event => update('minScore', event.target.value)}
          aria-label="最低评分"
        >
          <option value="">最低评分：不限</option>
          <option value="60">60+</option>
          <option value="70">70+</option>
          <option value="80">80+</option>
        </Select>

        <Input
          type="number"
          min="0"
          step="1"
          value={filters.salaryMin}
          onChange={event => update('salaryMin', event.target.value)}
          placeholder="最低薪资 (K)"
          className={cn(controlClass, compact && 'xl:order-1')}
          aria-label="最低薪资 K"
        />

        <Input
          type="number"
          min="0"
          step="1"
          value={filters.salaryMax}
          onChange={event => update('salaryMax', event.target.value)}
          placeholder="最高薪资 (K)"
          className={cn(controlClass, compact && 'xl:order-1')}
          aria-label="最高薪资 K"
        />

        {showAdvanced && (
          <Select
            className={controlClass}
            value={filters.hrActiveMaxDays || ''}
            onChange={event => update('hrActiveMaxDays', event.target.value)}
            aria-label="HR 活跃天数"
          >
            <option value="">HR 活跃：不限</option>
            <option value="0">今日活跃 / 刚刚活跃</option>
            <option value="3">3 日内活跃</option>
            <option value="7">7 日内活跃</option>
            <option value="30">30 日内活跃</option>
          </Select>
        )}

        {showAdvanced && (
          <Select
            className={controlClass}
            value={filters.outsourcing || ''}
            onChange={event => update('outsourcing', event.target.value)}
            aria-label="外包筛选"
          >
            <option value="">外包风险：全部</option>
            <option value="exclude">排除外包与疑似外包</option>
            <option value="clean">仅非外包</option>
            <option value="suspected">疑似外包</option>
            <option value="confirmed">明确外包</option>
          </Select>
        )}

        {cityOptions.length > 0 && (
          <MultiSelect
            className={cn(controlClass, compact && 'xl:order-1')}
            compact={compact}
            value={filters.city}
            onChange={value => updateMulti('city', value)}
            placeholder="城市：全部"
            options={cityOptions.map(city => ({ value: city, label: city }))}
          />
        )}

        <MultiSelect
          className={cn(controlClass, compact && 'xl:order-1')}
          compact={compact}
          value={filters.education}
          onChange={value => updateMulti('education', value)}
          placeholder="学历：全部"
          options={[
            { value: '博士', label: '博士' },
            { value: '硕士', label: '硕士' },
            { value: '本科', label: '本科' },
            { value: '大专', label: '大专' },
            { value: '不限', label: '学历不限' },
            { value: 'unknown', label: '未识别' },
          ]}
        />

        <MultiSelect
          className={cn(controlClass, compact && 'xl:order-1')}
          compact={compact}
          value={filters.recruitmentType}
          onChange={value => updateMulti('recruitmentType', value)}
          placeholder="校社招：全部"
          options={[
            { value: 'campus', label: '校招' },
            { value: 'experienced', label: '社招' },
            { value: 'unknown', label: '未识别' },
          ]}
        />

        <div
          className={cn(
            'flex min-w-0 items-center gap-2',
            compact
              ? 'col-span-2 justify-end xl:col-span-1'
              : 'min-h-9 flex-wrap justify-between rounded-md border border-card-border bg-card px-3 py-1',
          )}
        >
          {!compact && (
            <span className="whitespace-nowrap text-xs font-semibold text-muted">
              筛选结果 {resultCount} / 总数 {totalCount}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn('h-7 px-2', compact && 'text-xs')}
            disabled={!hasActiveJobFilters(filters)}
            onClick={onReset}
          >
            <RotateCcw className="mr-1 h-3 w-3" />
            重置筛选
          </Button>
        </div>
      </div>
      {invalidSalary && (
        <p className="mt-2 text-xs font-semibold text-danger">
          最低薪资不能高于最高薪资，请调整后再筛选。
        </p>
      )}
    </div>
  )
}
