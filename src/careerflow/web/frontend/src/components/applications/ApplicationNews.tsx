import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useApplications } from '@/hooks/useApplications'

/** 工作台顶部提醒：只有出现新状态或新消息时才显示。 */
export function ApplicationNews() {
  const navigate = useNavigate()
  const { data } = useApplications()
  if (!data || (!data.unseen_count && !data.new_messages)) return null

  const news = data.items.filter(item => item.unseen)
  const summary = news
    .slice(0, 3)
    .map(item => `${item.company}｜${item.title}：${item.status_label}`)
    .join('；')
  return (
    <section
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-secondary px-5 py-4 text-accent-foreground"
    >
      <div className="min-w-0">
        <h3 className="text-[15px] font-semibold">
          {'实习僧有' + [
            data.unseen_count ? ` ${data.unseen_count} 个投递有新进展` : '',
            data.new_messages ? ` ${data.new_messages} 条新消息` : '',
          ]
            .filter(Boolean)
            .join('、')}
        </h3>
        {summary && (
          <p className="mt-0.5 text-[13px] leading-5">
            {summary}
            {news.length > 3 ? ` 等 ${news.length} 个` : ''}
          </p>
        )}
      </div>
      <Button size="sm" onClick={() => navigate('/outreach?category=applications')}>
        查看进度
      </Button>
    </section>
  )
}
