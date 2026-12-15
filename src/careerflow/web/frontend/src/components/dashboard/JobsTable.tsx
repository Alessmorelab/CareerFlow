import { useEffect, useState } from 'react'
import { OutsourcingBadge } from '@/components/jobs/OutsourcingBadge'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Ban, CheckCircle2, ExternalLink, Eye, Trash2 } from 'lucide-react'
import { getStatusLabel } from '@/lib/status'
import { PLATFORM_SHORT_LABELS } from '@/lib/platforms'
import type { Job } from '@/types/careerflow'
import type { JobSortKey, JobSortOrder } from '@/hooks/useJobSearch'

const ROW_ACTION =
  'inline-flex items-center rounded-md px-2 py-1 text-xs text-muted transition-colors hover:bg-surface-muted hover:text-foreground'

interface JobsTableProps {
  jobs: Job[]
  page: number
  pageSize: number
  total: number
  onPageChange: (page: number) => void
  selectedIds: string[]
  onToggleSelected: (id: string) => void
  onSelectJob?: (job: Job) => void
  onSoftDelete?: (job: Job) => void
  onMarkManuallySent?: (job: Job) => void
  onStatusChange?: (job: Job, status: string) => void
  onBlockCompany?: (job: Job) => void
  blockedCompanies?: string[]
  blockingJobId?: string | null
  loading?: boolean
  sortBy: JobSortKey
  sortOrder: JobSortOrder
  onSortChange: (sortBy: JobSortKey) => void
}

function safeJobUrl(job: Job): string | null {
  const platform = job.source_platform || 'boss'
  if (platform !== 'boss' && platform !== 'zhilian' && platform !== '51job' && platform !== 'liepin') return null
  try {
    const parsed =
      platform === 'boss' ? new URL(job.url || '', 'https://www.zhipin.com') : new URL(job.url || '')
    if (parsed.protocol !== 'https:') return null
    const rootDomain =
      platform === 'boss'
        ? 'zhipin.com'
        : platform === 'zhilian'
          ? 'zhaopin.com'
          : platform === '51job'
            ? '51job.com'
            : 'liepin.com'
    if (parsed.hostname !== rootDomain && !parsed.hostname.endsWith(`.${rootDomain}`)) return null
    return parsed.toString()
  } catch {
    return null
  }
}

function statusVariant(status: string) {
  const variants = new Set([
    'pending',
    'scored',
    'filtered',
    'ready',
    'approved',
    'skipped',
    'sent',
    'replied',
    'resume_sent',
    'needs_resume',
    'follow_up_sent',
    'rejected',
    'error',
  ])
  return variants.has(status) ? status : 'default'
}

export function JobsTable({
  jobs,
  page,
  pageSize,
  total,
  onPageChange,
  selectedIds,
  onToggleSelected,
  onSelectJob,
  onSoftDelete,
  onMarkManuallySent,
  onStatusChange,
  onBlockCompany,
  blockedCompanies = [],
  blockingJobId = null,
  loading = false,
  sortBy,
  sortOrder,
  onSortChange,
}: JobsTableProps) {
  const [pageInput, setPageInput] = useState(String(page + 1))
  const totalPages = Math.ceil(total / pageSize)
  const hasActions = Boolean(onSelectJob || onSoftDelete || onMarkManuallySent || onStatusChange || onBlockCompany)

  useEffect(() => {
    setPageInput(String(page + 1))
  }, [page])

  const jumpToPage = () => {
    const requested = Number.parseInt(pageInput, 10)
    if (!Number.isFinite(requested) || totalPages < 1) {
      setPageInput(String(page + 1))
      return
    }
    onPageChange(Math.min(totalPages - 1, Math.max(0, requested - 1)))
  }

  const getScoreColor = (score: number) => {
    if (score >= 80) return 'text-primary'
    if (score >= 60) return 'text-foreground'
    return 'text-muted'
  }

  const timeAgo = (dateStr: string) => {
    if (!dateStr) return ''
    const normalizedDate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(dateStr)
      ? `${dateStr.replace(' ', 'T')}Z`
      : dateStr
    const timestamp = new Date(normalizedDate).getTime()
    if (Number.isNaN(timestamp)) return ''
    const diff = Date.now() - timestamp
    const hours = Math.floor(diff / 3600000)
    if (hours < 1) return '刚刚'
    if (hours < 24) return `${hours}h 前`
    return `${Math.floor(hours / 24)}d 前`
  }

  const sortableHeader = (label: string, key: JobSortKey) => (
    <button
      type="button"
      onClick={() => onSortChange(key)}
      className="inline-flex items-center gap-1 font-semibold hover:text-primary"
      title={`按${label}排序`}
    >
      {label}
      <span className="text-[11px]">
        {sortBy === key ? (sortOrder === 'asc' ? '↑' : '↓') : '↕'}
      </span>
    </button>
  )

  return (
    <Card>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="whitespace-nowrap border-b border-card-border text-xs text-muted [&>th]:font-normal">
                <th className="w-10 px-3 py-2.5 text-center">
                  <span className="sr-only">选择</span>
                </th>
                <th className="w-14 px-2 py-2.5 text-right">{sortableHeader('匹配', 'score')}</th>
                <th className="px-4 py-2.5 text-left">职位 / 公司</th>
                <th className="px-4 py-2.5 text-left">{sortableHeader('薪资', 'salary_min_k')}</th>
                <th className="px-4 py-2.5 text-left">城市</th>
                <th className="px-4 py-2.5 text-left">{sortableHeader('学历', 'education')}</th>
                <th className="px-4 py-2.5 text-left">{sortableHeader('状态', 'status')}</th>
                <th className="px-4 py-2.5 text-left">{sortableHeader('HR 活跃', 'hr_active_days')}</th>
                <th className="px-4 py-2.5 text-left">{sortableHeader('采集', 'created_at')}</th>
                {hasActions && <th className="px-3 py-2.5 text-right">操作</th>}
              </tr>
            </thead>
            <tbody>
              {jobs.map(job => {
                const isExternalPlatform =
                  job.source_platform === 'zhilian' ||
                  job.source_platform === '51job' ||
                  job.source_platform === 'liepin'
                const jobUrl = safeJobUrl(job)
                const alreadySent = ['sent', 'replied', 'resume_sent', 'needs_resume', 'follow_up_sent'].includes(
                  job.status,
                )
                const company = (job.company || '').trim()
                const blockedRule = blockedCompanies.find(
                  rule => rule.trim() && company.toLowerCase().includes(rule.trim().toLowerCase()),
                )

                return (
                  <tr
                    key={job.id}
                    className="cursor-pointer border-b border-card-border align-top transition-colors last:border-b-0 hover:bg-surface"
                    onClick={() => onSelectJob?.(job)}
                  >
                    <td className="px-3 py-3.5 text-center" onClick={event => event.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(job.id)}
                        onChange={() => onToggleSelected(job.id)}
                        aria-label={`选择 ${job.company} ${job.title}`}
                        className="h-4 w-4 accent-primary"
                      />
                    </td>
                    <td className="px-2 py-3 text-right">
                      <span className={`text-xl leading-6 tabular-nums ${getScoreColor(job.score)}`}>
                        {job.score || '—'}
                      </span>
                    </td>
                    <td className="min-w-[260px] max-w-[360px] px-4 py-3.5">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-semibold text-foreground">{job.title}</span>
                        <OutsourcingBadge job={job} />
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                        <span className="truncate text-foreground/80">{job.company}</span>
                        <span className="shrink-0" title={isExternalPlatform ? '只读平台：在原平台手动投递' : undefined}>
                          {PLATFORM_SHORT_LABELS[job.source_platform || 'boss'] || 'BOSS'}
                          {isExternalPlatform ? '（只读）' : ''}
                        </span>
                        {job.company_size && <span className="hidden shrink-0 2xl:inline">{job.company_size}</span>}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 tabular-nums text-foreground">
                      {job.salary || '-'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-xs text-muted">{job.city || '未识别'}</td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-xs">
                      <div className="text-foreground">{job.education || '不限'}</div>
                      <div className="mt-0.5 text-muted">
                        {job.recruitment_type === 'campus'
                          ? '校招'
                          : job.recruitment_type === 'experienced'
                            ? '社招'
                            : '未识别'}
                      </div>
                      {job.employment_review && (
                        <div className="mt-0.5 text-warning">{job.employment_review}</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5">
                      <Badge variant={statusVariant(job.status) as any}>{getStatusLabel(job.status)}</Badge>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-xs text-muted">{job.hr_active || '未知'}</td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-xs tabular-nums text-muted">
                      {timeAgo(job.created_at) || '-'}
                    </td>
                    {hasActions && (
                      <td className="px-3 py-2.5" onClick={event => event.stopPropagation()}>
                        <div className="flex items-center justify-end gap-0.5 whitespace-nowrap">
                          {onSelectJob && (
                            <button
                              type="button"
                              onClick={() => onSelectJob(job)}
                              className={ROW_ACTION}
                            >
                              详情
                            </button>
                          )}
                          {jobUrl && (
                            <a
                              href={jobUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={ROW_ACTION}
                            >
                              原帖
                            </a>
                          )}
                          {isExternalPlatform && onMarkManuallySent && (
                            <button
                              type="button"
                              disabled={alreadySent}
                              onClick={() => onMarkManuallySent(job)}
                              className="ml-1 inline-flex items-center rounded-md border border-primary px-2 py-1 text-xs font-medium text-primary hover:bg-secondary disabled:border-transparent disabled:bg-transparent disabled:text-success"
                            >
                              {alreadySent ? '已投' : '标记已投'}
                            </button>
                          )}
                          {onBlockCompany && (
                            <button
                              type="button"
                              disabled={!company || Boolean(blockedRule) || Boolean(blockingJobId)}
                              onClick={() => onBlockCompany(job)}
                              aria-label={`屏蔽公司 ${company || '公司名缺失'}`}
                              title={
                                blockedRule
                                  ? `已被“${blockedRule}”屏蔽`
                                  : company
                                    ? '屏蔽该公司'
                                    : '缺少公司名称'
                              }
                              className={`${ROW_ACTION} hover:text-danger disabled:cursor-not-allowed disabled:opacity-50`}
                            >
                              {blockingJobId === job.id ? '处理中…' : blockedRule ? '已屏蔽' : '屏蔽'}
                            </button>
                          )}
                          {onSoftDelete && (
                            <button
                              type="button"
                              onClick={() => onSoftDelete(job)}
                              className="rounded-md p-1.5 text-muted hover:bg-danger-soft hover:text-danger"
                              aria-label={`将 ${job.company} ${job.title} 移入回收站`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                          {onStatusChange && !alreadySent && (
                            <select
                              defaultValue=""
                              aria-label={`修改 ${job.company} ${job.title} 状态`}
                              onChange={event => {
                                const status = event.target.value
                                if (status) onStatusChange(job, status)
                                event.currentTarget.value = ''
                              }}
                              className="ml-1 rounded-md border border-input bg-card px-1.5 py-1 text-xs text-foreground"
                            >
                              <option value="">状态…</option>
                              <option value="ready">待确认</option>
                              <option value="filtered">已过滤</option>
                              <option value="skipped">已跳过</option>
                              <option value="rejected">已拒绝</option>
                            </select>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                )
              })}
              {!jobs.length && (
                <tr>
                  <td colSpan={hasActions ? 10 : 9} className="px-4 py-12 text-center text-sm text-muted">
                    {loading ? '正在读取岗位…' : '没有符合筛选条件的岗位。'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 0 && (
          <div className="flex flex-wrap items-center justify-center gap-3 border-t border-card-border px-4 py-3 text-xs">
            <button
              type="button"
              onClick={() => onPageChange(0)}
              disabled={page === 0}
              className="font-semibold text-muted transition hover:text-foreground disabled:opacity-30"
            >
              首页
            </button>
            <button
              type="button"
              onClick={() => onPageChange(Math.max(0, page - 1))}
              disabled={page === 0}
              className="font-semibold text-muted transition hover:text-foreground disabled:opacity-30"
            >
              上一页
            </button>
            <label className="flex items-center gap-1 text-muted">
              第
              <input
                type="number"
                min={1}
                max={Math.max(1, totalPages)}
                value={pageInput}
                onChange={event => setPageInput(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') jumpToPage()
                }}
                onBlur={jumpToPage}
                aria-label="跳转页码"
                className="w-14 rounded-md border border-input bg-card px-2 py-1 text-center tabular-nums text-foreground outline-none focus:border-primary"
              />
              页 / {totalPages} 页
            </label>
            <button
              type="button"
              onClick={() => onPageChange(Math.min(totalPages - 1, page + 1))}
              disabled={page >= totalPages - 1}
              className="font-semibold text-muted transition hover:text-foreground disabled:opacity-30"
            >
              下一页
            </button>
            <button
              type="button"
              onClick={() => onPageChange(totalPages - 1)}
              disabled={page >= totalPages - 1}
              className="font-semibold text-muted transition hover:text-foreground disabled:opacity-30"
            >
              尾页
            </button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
