import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { normalizeApplications, useApplications } from '@/hooks/useApplications'
import { apiClient } from '@/lib/apiClient'
import { parseCreatedAt } from '@/lib/jobFilters'
import { queryKeys } from '@/lib/queryKeys'
import { toast } from '@/store/useAppStore'
import type { ApplicationProgress, ApplicationStatus } from '@/types/careerflow'

const RECORD_URL = 'https://resume.shixiseng.com/my/delivered'
const MESSAGE_URL = 'https://www.shixiseng.com/interns'

// 橙色 = 等你处理（笔试、面试）；其余沿用岗位状态的配色。
const STATUS_TONE: Record<ApplicationStatus, NonNullable<BadgeProps['variant']>> = {
  delivered: 'pending',
  checked: 'scored',
  undeter: 'scored',
  written: 'needs_resume',
  notify: 'needs_resume',
  employed: 'replied',
  reject: 'rejected',
}

function formatTime(value: string | null | undefined) {
  const parsed = value ? parseCreatedAt(value) : null
  return parsed
    ? parsed.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    : ''
}

export function ApplicationProgressPanel() {
  const queryClient = useQueryClient()
  const { data, isLoading, error } = useApplications()
  const [checking, setChecking] = useState(false)

  const save = (next: ApplicationProgress) => {
    queryClient.setQueryData(queryKeys.applications, normalizeApplications(next))
    void queryClient.invalidateQueries({ queryKey: queryKeys.unresolvedRepliesCount })
    void queryClient.invalidateQueries({ queryKey: queryKeys.workbench })
    void queryClient.invalidateQueries({ queryKey: queryKeys.jobsRoot })
  }

  const check = async () => {
    setChecking(true)
    try {
      const result = await apiClient.post<ApplicationProgress & { news_count?: number }>(
        '/api/applications/check',
        {},
        { silent: true, timeoutMs: 180000, errorMessage: '检查投递进度失败' },
      )
      save(result)
      toast.success(result.news_count ? `有 ${result.news_count} 个投递有新进展` : '已检查，没有新进展')
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '检查投递进度失败')
      void queryClient.invalidateQueries({ queryKey: queryKeys.applications })
    } finally {
      setChecking(false)
    }
  }

  const markSeen = async () => {
    try {
      save(await apiClient.post<ApplicationProgress>('/api/applications/seen', {}, { silent: true, errorMessage: '标记失败' }))
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '标记失败')
    }
  }

  const items = data?.items ?? []
  const hasNews = Boolean(data && (data.unseen_count || data.new_messages))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="px-1 text-xs text-muted">
          {data?.checked_at ? `上次检查 ${formatTime(data.checked_at)}` : '还没有检查过'}
          {'。监测运行时大约每半小时检查一次，只读取，不会发送消息。'}
        </p>
        <div className="flex items-center gap-2">
          {hasNews && (
            <Button variant="ghost" size="sm" onClick={() => void markSeen()}>
              全部标为已读
            </Button>
          )}
          <Button size="sm" disabled={checking} onClick={() => void check()}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
            {checking ? '检查中…' : '立即检查'}
          </Button>
        </div>
      </div>

      {(data?.error || error) && (
        <div role="alert" className="rounded-2xl bg-danger-soft px-5 py-3.5 text-sm text-danger-strong">
          {data?.error ? `上次检查没有成功：${data.error}` : error instanceof Error ? error.message : '读取投递进度失败'}
        </div>
      )}

      {Boolean(data?.unread_messages) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-secondary px-5 py-3.5 text-sm text-accent-foreground">
          <span>
            实习僧上有 {data!.unread_messages! >= 100 ? '99+' : data!.unread_messages} 条未读消息。网页版只能看，回复要用实习僧
            App。
          </span>
          <Button variant="secondary" size="sm" onClick={() => window.open(MESSAGE_URL, '_blank', 'noopener,noreferrer')}>
            <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
            打开实习僧
          </Button>
        </div>
      )}

      {isLoading ? (
        <div className="py-10 text-center text-sm text-muted">正在读取投递进度…</div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-input p-14 text-center text-sm text-muted">
          {data?.checked_at
            ? '实习僧最近 6 个月没有投递记录。'
            : '点“立即检查”，从实习僧读取你的投递记录。请先在 CareerFlow 连接的 Chrome 里登录实习僧。'}
        </div>
      ) : (
        <ul className="divide-y divide-card-border rounded-2xl border border-card-border bg-card shadow-card">
          {items.map(item => (
            <li key={item.source_job_id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {item.unseen && (
                    <span className="h-2 w-2 shrink-0 rounded-full bg-primary-solid" role="img" aria-label="有新进展" />
                  )}
                  <span className="text-[15px] font-semibold text-foreground">{item.title}</span>
                  <Badge variant={STATUS_TONE[item.status]}>{item.status_label}</Badge>
                </div>
                <p className="mt-0.5 text-[13px] text-muted">
                  {[item.company, item.city, item.applied_at ? `${formatTime(item.applied_at)} 投递` : '']
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {item.detail && <p className="mt-1.5 text-sm leading-6 text-foreground">{item.detail}</p>}
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  window.open(`https://www.shixiseng.com/intern/${item.source_job_id}`, '_blank', 'noopener,noreferrer')
                }
              >
                <ExternalLink className="mr-1 h-3.5 w-3.5" />
                原帖
              </Button>
            </li>
          ))}
        </ul>
      )}

      <p className="px-1 text-xs text-muted">
        在 HR 查看之前，可以到
        <a className="mx-1 text-primary hover:underline" href={RECORD_URL} target="_blank" rel="noopener noreferrer">
          实习僧的投递记录
        </a>
        撤回投递。
      </p>
    </div>
  )
}
