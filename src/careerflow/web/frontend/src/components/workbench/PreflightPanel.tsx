import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertTriangle, ChevronDown, RefreshCw, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { PreflightCheck } from '@/types/careerflow'

interface PreflightPanelProps {
  checks: PreflightCheck[]
  checking: boolean
  onRetry: () => void
  notice?: string
}

export function PreflightPanel({ checks, checking, onRetry, notice }: PreflightPanelProps) {
  const [expanded, setExpanded] = useState(false)
  const navigate = useNavigate()
  const actionableChecks = checks.filter(check => check.status !== 'pass')
  if (actionableChecks.length === 0) return null

  const errors = actionableChecks.filter(check => check.status === 'error').length
  const needsConfig = actionableChecks.some(check => check.action === 'config')
  const heading = `${actionableChecks.length} 项${errors ? '待处理' : '提醒'}`
  const summary = `${heading} · ${actionableChecks[0].message}`

  return (
    <div
      role="region"
      aria-label="启动检查结果"
      className={cn(
        'mt-3 rounded-xl border px-3 py-1.5 text-xs',
        errors ? 'border-danger-border bg-danger-soft' : 'border-warning-border bg-warning-soft',
      )}
    >
      <div className="flex min-h-8 min-w-0 items-center gap-2">
        {errors ? (
          <XCircle className="h-3.5 w-3.5 shrink-0 text-danger" />
        ) : (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" />
        )}
        <span role="status" title={summary} className="min-w-0 flex-1 truncate font-medium text-foreground">
          {summary}
        </span>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="preflight-details"
          onClick={() => setExpanded(value => !value)}
          className="flex h-7 shrink-0 items-center gap-1 rounded px-1.5 text-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          {expanded ? '收起' : '详情'}
          <ChevronDown className={cn('h-3 w-3 transition-transform', expanded && 'rotate-180')} />
        </button>
        {needsConfig && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 px-2"
            onClick={() => navigate('/settings')}
          >
            去配置
          </Button>
        )}
        <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2" onClick={onRetry} disabled={checking}>
          <RefreshCw className={cn('mr-1 h-3 w-3', checking && 'animate-spin')} />
          {checking ? '检查中' : '重新检查'}
        </Button>
      </div>
      {notice && (
        <p className="border-t border-current/10 py-1.5 text-xs leading-5 text-muted">
          {notice}
        </p>
      )}
      <div id="preflight-details" hidden={!expanded} className="space-y-2 border-t border-current/10 py-2 text-xs leading-5">
        {actionableChecks.map(check => (
          <div key={`${check.id}-${check.title}`} className="break-words">
            <p className="text-foreground">
              <span className="font-semibold">{check.title}：</span>
              {check.message}
            </p>
            {check.detail && <p className="text-muted">{check.detail}</p>}
          </div>
        ))}
      </div>
    </div>
  )
}
