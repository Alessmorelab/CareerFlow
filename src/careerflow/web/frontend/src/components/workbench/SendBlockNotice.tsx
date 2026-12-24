import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { SEND_SETTINGS_PATH } from '@/lib/sendBlock'
import type { SendBlock, WorkbenchData } from '@/types/careerflow'

/** 现在发不出去的原因，放在所有发送按钮的上方。 */
export function SendBlockNotice({ block, quota }: { block?: SendBlock | null; quota: WorkbenchData['send_quota'] }) {
  const navigate = useNavigate()
  const notice = block
    ? { title: '现在还不能发送', message: block.message, setting: block.setting }
    : quota?.exhausted
      ? {
          title: '今天的 BOSS 发送额度用完了',
          message: `今天已发送 ${quota.sent}/${quota.daily_limit} 条，明天可以继续。`,
          setting: '修改每日上限',
        }
      : null
  if (!notice) return null
  return (
    <section
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-warning-soft px-5 py-4 text-warning-strong"
    >
      <div>
        <h3 className="text-[15px] font-semibold">{notice.title}</h3>
        <p className="mt-0.5 text-[13px] leading-5">{notice.message}没发出的岗位和招呼语都会保留。</p>
      </div>
      {notice.setting && (
        <Button variant="secondary" size="sm" onClick={() => navigate(SEND_SETTINGS_PATH)}>
          {notice.setting}
        </Button>
      )}
    </section>
  )
}
