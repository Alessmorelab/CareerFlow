import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Circle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useOpenBrowser } from '@/hooks/useOpenBrowser'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { cn } from '@/lib/utils'
import type { SetupStatus, SetupStep } from '@/types/careerflow'

const ACTION_LABELS: Record<string, string> = {
  resume: '去上传', search: '去填写', ai: '去设置', browser: '打开专用浏览器', login: '打开登录页',
}

/** 第一次使用时的准备清单；做完一项自动打勾。 */
export function SetupChecklist({ onReady }: { onReady?: (ready: boolean) => void }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { opening, openBrowser } = useOpenBrowser()
  const { data, isError } = useQuery({
    queryKey: queryKeys.setup,
    queryFn: async () => {
      const status = await apiClient.get<SetupStatus>('/api/setup', { silent: true })
      onReady?.(Boolean(status.ready))
      return status
    },
    // 打开和登录浏览器发生在页面外面，要定时看一眼。
    refetchInterval: query => (query.state.data?.ready ? false : 5000),
    refetchOnWindowFocus: 'always',
  })

  if (isError) {
    return (
      <p role="alert" className="mt-4 text-sm text-danger-strong">
        读取准备进度失败，请确认 CareerFlow 还在运行，然后刷新页面。
      </p>
    )
  }
  const steps = data?.steps ?? []
  const next = steps.find(step => !step.done)

  const act = async (step: SetupStep) => {
    if (step.action === 'settings') navigate(`/settings?tab=${step.tab}`)
    else {
      await openBrowser()
      void queryClient.invalidateQueries({ queryKey: queryKeys.setup })
    }
  }

  return (
    <ol className="mt-4 divide-y divide-card-border">
      {steps.map(step => (
        <li key={step.id} className="flex min-h-[60px] items-center gap-3 py-3">
          {step.done ? (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-label="已完成" />
          ) : (
            <Circle className="h-5 w-5 shrink-0 text-muted" aria-label="未完成" />
          )}
          <div className="min-w-0 flex-1">
            <div className={cn('text-sm font-medium', step.done ? 'text-muted' : 'text-foreground')}>{step.title}</div>
            <p className="mt-0.5 break-words text-[13px] leading-5 text-muted">{step.detail}</p>
          </div>
          {!step.done && step.action !== 'none' && (
            <Button
              size="sm"
              variant={step === next ? 'default' : 'secondary'}
              className="shrink-0"
              disabled={opening}
              onClick={() => void act(step)}
            >
              {opening && step.action === 'browser' ? '正在打开…' : ACTION_LABELS[step.id]}
            </Button>
          )}
        </li>
      ))}
    </ol>
  )
}
