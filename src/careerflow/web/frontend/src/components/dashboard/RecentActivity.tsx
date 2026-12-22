import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { parseCreatedAt } from '@/lib/jobFilters'
import { getActionLabel } from '@/lib/status'
import type { HistoryItem } from '@/hooks/useDashboard'

interface RecentActivityProps {
  data: HistoryItem[]
}

const ACTION_LABELS: Record<string, string> = {
  scrape: '采集',
  scored: '评分',
  sent: '发送',
  manual_sent: '手动已发送',
  replied: '回复',
  hr_reply_detected: 'HR 消息',
  auto_replied: '自动回复',
  error: '错误',
  approved: '确认',
  filtered: '过滤',
  resume_sent: '简历',
}

export function RecentActivity({ data }: RecentActivityProps) {
  const formatTime = (dateStr: string) => {
    if (!dateStr) return ''
    const d = parseCreatedAt(dateStr)
    if (!d) return dateStr
    return `${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getDate().toString().padStart(2, '0')} ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
  }

  if (!data.length) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>最近活动</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted">还没有活动记录。</p>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>最近活动</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="divide-y divide-card-border">
          {data.slice(0, 3).map(item => (
            <div key={item.id} className="flex items-start gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <Badge variant={item.action as any}>
                    {ACTION_LABELS[item.action] || getActionLabel(item.action)}
                  </Badge>
                  <span className="truncate text-sm text-foreground">
                    {item.company} · {item.title}
                  </span>
                </div>
                <time className="shrink-0 text-xs tabular-nums text-muted" dateTime={item.created_at}>{formatTime(item.created_at)}</time>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
