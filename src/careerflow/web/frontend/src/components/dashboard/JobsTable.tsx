import { useEffect, useState } from 'react'
import { OutsourcingBadge } from '@/components/jobs/OutsourcingBadge'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Ban, CheckCircle2, ExternalLink, Eye, Trash2 } from 'lucide-react'
import { getStatusLabel } from '@/lib/status'
import { PLATFORM_SHORT_LABELS } from '@/lib/platforms'
import type { Job } from '@/types/careerflow'
import type { JobSortKey, JobSortOrder } from '@/hooks/useJobSearch'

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
    if (score >= 80) return 'text-success'
    if (score >= 70) return 'text-primary'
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
      className="inline-flex items-center gap-1 font-bold hover:text-primary"
      title={`按${label}排序`}
    >
      {label}
      <span className="text-[10px]">
        {sortBy === key ? (sortOrder === 'asc' ? '↑' : '↓') : '↕'}
      </span>
    </button>
  )

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between py-4">
        <CardTitle className="font-bold text-foreground">岗位列表</CardTitle>
        <span className="text-xs text-muted">共 {total} 条记录</span>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-y border-card-border bg-surface text-xs text-muted">
                <th className="w-10 px-3 py-3 text-center font-bold">选</th>
                <th className="px-4 py-3 text-left font-bold">公司 / 平台</th>
                <th className="px-4 py-3 text-left font-bold">职位</th>
                <th className="px-4 py-3 text-left font-bold">城市</th>
                <th className="px-4 py-3 text-left">{sortableHeader('薪资', 'salary_min_k')}</th>
                <th className="px-4 py-3 text-left">{sortableHeader('学历 / 类型', 'education')}</th>
                <th className="px-4 py-3 text-left">{sortableHeader('AI 分', 'score')}</th>
                <th className="px-4 py-3 text-left">{sortableHeader('状态', 'status')}</th>
                <th className="px-4 py-3 text-left">{sortableHeader('HR 活跃', 'hr_active_days')}</th>
                <th className="px-4 py-3 text-left">{sortableHeader('采集时间', 'created_at')}</th>
                {hasActions && <th className="min-w-[230px] px-3 py-3 text-center font-bold">操作</th>}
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
                    className="cursor-pointer border-b border-card-border bg-card transition-colors hover:bg-surface"
                    onClick={() => onSelectJob?.(job)}
                  >
                    <td className="px-3 py-3 text-center" onClick={event => event.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(job.id)}
                        onChange={() => onToggleSelected(job.id)}
                        aria-label={`选择 ${job.company} ${job.title}`}
                        className="h-4 w-4 accent-primary"
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="max-w-[160px] truncate font-bold text-foreground">
                          {job.company}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            isExternalPlatform
                              ? 'bg-info-soft text-info'
                              : 'bg-secondary text-primary'
                          }`}
                        >
                          {PLATFORM_SHORT_LABELS[job.source_platform || 'boss'] || 'BOSS'}
                          {isExternalPlatform ? ' · 只读' : ''}
                        </span>
                        <OutsourcingBadge job={job} />
                      </div>
                      {job.company_size && (
                        <div className="mt-0.5 text-[11px] text-muted">{job.company_size}</div>
                      )}
                    </td>
                    <td className="max-w-[220px] truncate px-4 py-3 font-semibold text-foreground">
                      {job.title}
                    </td>
                    <td className="px-4 py-3 text-xs text-muted">{job.city || '未识别'}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs font-medium text-foreground">
                      {job.salary || '-'}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-medium text-foreground">{job.education || '不限'}</div>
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
                    <td className="px-4 py-3">
                      <span className={`font-mono text-sm font-black ${getScoreColor(job.score)}`}>
                        {job.score || '-'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant={statusVariant(job.status) as any}>{getStatusLabel(job.status)}</Badge>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted">{job.hr_active || '未知'}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-muted">
                      {timeAgo(job.created_at) || '-'}
                    </td>
                    {hasActions && (
                      <td className="px-3 py-3" onClick={event => event.stopPropagation()}>
                        <div className="flex flex-wrap items-center justify-center gap-1.5">
                          {onSelectJob && (
                            <button
                              type="button"
                              onClick={() => onSelectJob(job)}
                              className="inline-flex items-center gap-1 rounded-lg border border-card-border bg-surface px-2 py-1 text-[11px] font-semibold text-foreground hover:border-primary/50 hover:text-primary"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              详情
                            </button>
                          )}
                          {jobUrl && (
                            <a
                              href={jobUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-card-border px-2 py-1 text-[11px] font-semibold text-primary hover:bg-secondary"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              {isExternalPlatform ? '原平台' : '打开'}
                            </a>
                          )}
                          {isExternalPlatform && onMarkManuallySent && (
                            <button
                              type="button"
                              disabled={alreadySent}
                              onClick={() => onMarkManuallySent(job)}
                              className="inline-flex items-center gap-1 rounded-lg bg-primary px-2 py-1 text-[11px] font-semibold text-primary-foreground hover:opacity-90 disabled:bg-success-soft disabled:text-success disabled:opacity-100"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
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
                              className="inline-flex items-center gap-1 rounded-lg border border-card-border px-2 py-1 text-[11px] font-semibold text-muted hover:bg-danger-soft hover:text-danger disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <Ban className="h-3.5 w-3.5" />
                              {blockingJobId === job.id ? '处理中…' : blockedRule ? '已屏蔽' : '屏蔽公司'}
                            </button>
                          )}
                          {onSoftDelete && (
                            <button
                              type="button"
                              onClick={() => onSoftDelete(job)}
                              className="rounded-lg p-1.5 text-muted hover:bg-danger-soft hover:text-danger"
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
                              className="rounded-lg border border-card-border bg-card px-2 py-1 text-[11px] font-semibold text-foreground"
                            >
                              <option value="">改状态</option>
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
                  <td colSpan={hasActions ? 11 : 10} className="px-4 py-12 text-center text-sm text-muted">
                    {loading ? '正在读取岗位列表…' : '没有符合当前筛选条件的岗位'}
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
                className="w-14 rounded-md border border-card-border bg-surface px-2 py-1 text-center text-foreground outline-none focus:border-primary"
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
