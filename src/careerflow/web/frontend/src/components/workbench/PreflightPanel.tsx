import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertTriangle, ChevronDown, RefreshCw, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useOpenBrowser } from '@/hooks/useOpenBrowser'
import { cn } from '@/lib/utils'
import type { PreflightCheck } from '@/types/careerflow'

interface PreflightPanelProps {
  checks: PreflightCheck[]
  checking: boolean
  onRetry: () => void
  notice?: string
}

export function PreflightPanel({ checks, checking, onRetry, notice }: PreflightPanelProps) {
  const [collapsed, setCollapsed] = useState(false)
  const { opening, openBrowser } = useOpenBrowser()
  const navigate = useNavigate()
  const actionableChecks = checks.filter(check => check.status !== 'pass')
  if (actionableChecks.length === 0) return null

  const errors = actionableChecks.filter(check => check.status === 'error').length
  const configTab = actionableChecks.find(check => check.action === 'config')?.tab
  const needsBrowser = actionableChecks.some(check => check.action === 'browser' && check.id !== 'browser_runtime')
  const expanded = !collapsed
  const heading = `${actionableChecks.length} 项${errors ? '待处理' : '提醒'}`
  const summary = `${heading} · ${actionableChecks[0].message}`

  return (
    <div
      role="region"
      aria-label="启动检查结果"
      className={cn(
        'mt-4 rounded-2xl px-5 py-2 text-[13px]',
        errors ? 'bg-danger-soft' : 'bg-warning-soft',
      )}
    >
      <div className="flex min-h-8 min-w-0 items-center gap-2">
        {errors ? (
          <XCircle className="h-4 w-4 shrink-0 text-danger" />
        ) : (
          <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
        )}
        <span role="status" title={summary} className="min-w-0 flex-1 truncate font-medium text-foreground">
          {summary}
        </span>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="preflight-details"
          onClick={() => setCollapsed(value => !value)}
          className="flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        >
          {expanded ? '收起' : '详情'}
          <ChevronDown className={cn('h-3 w-3 transition-transform', expanded && 'rotate-180')} />
        </button>
        {needsBrowser && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 px-2.5"
            disabled={opening}
            onClick={() => void openBrowser()}
          >
            {opening ? '正在打开…' : '打开专用浏览器'}
          </Button>
        )}
        {configTab && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 px-2.5"
            onClick={() => navigate(`/settings?tab=${configTab}`)}
          >
            去配置
          </Button>
        )}
        <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2.5" onClick={onRetry} disabled={checking}>
          <RefreshCw className={cn('mr-1 h-3 w-3', checking && 'animate-spin')} />
          {checking ? '检查中' : '重新检查'}
        </Button>
      </div>
      {notice && (
        <p className="border-t border-current/10 py-2 text-[13px] leading-5 text-muted">
          {notice}
        </p>
      )}
      <div id="preflight-details" hidden={!expanded} className="space-y-2 border-t border-current/10 py-3 text-[13px] leading-5">
        {actionableChecks.map(check => (
          <div key={`${check.id}-${check.title}`} className="break-words">
            <p className="text-foreground">
              <span className="font-medium">{check.title}：</span>
              {check.message}
            </p>
            {check.detail && <p className="text-muted">{check.detail}</p>}
          </div>
        ))}
      </div>
    </div>
  )
}
