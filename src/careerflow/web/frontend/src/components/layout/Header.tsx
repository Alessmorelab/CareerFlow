import { Link, useLocation } from 'react-router-dom'
import { Loader2, Menu, ShieldAlert, WifiOff } from 'lucide-react'
import { ThemeToggle } from './ThemeToggle'
import { useHealth } from '@/hooks/useHealth'
import { getTaskStageLabel } from '@/lib/taskStage'

const pageTitles: Record<string, string> = {
  '/workbench': '工作台',
  '/jobs': '岗位池',
  '/outreach': '沟通与监测',
  '/settings': '系统配置',
}

function formatLockedUntil(lockedUntil: string | null | undefined): string {
  if (!lockedUntil) return ''
  const parsed = new Date(lockedUntil)
  if (Number.isNaN(parsed.getTime())) return lockedUntil
  return parsed.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
}

export function Header({
  mobileOpen = false,
  onToggle,
}: {
  mobileOpen?: boolean
  onToggle?: () => void
}) {
  const location = useLocation()
  const pageTitle = pageTitles[location.pathname] || 'CareerFlow'
  const { data: health, isLoading, isError } = useHealth()

  const isOnline = !isError && Boolean(health && (health.ok || health.status === 'ok'))
  const activeTask = isOnline ? health?.active_task ?? null : null
  const safetyLock = isOnline ? health?.safety_lock ?? null : null
  const isLocked = Boolean(safetyLock?.locked)

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-card-border bg-background px-4 md:px-8">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onToggle}
          aria-controls="main-navigation"
          aria-expanded={mobileOpen}
          aria-label="打开导航"
          className="rounded-md p-2 text-muted hover:bg-surface-muted md:hidden"
        >
          <Menu size={20} />
        </button>
        <h1 className="min-w-0 truncate text-[17px] font-semibold text-foreground">{pageTitle}</h1>
      </div>

      <div className="flex shrink-0 items-center gap-3 text-xs md:gap-5">
        {isLocked && (
          <div
            role="status"
            title={[
              safetyLock?.reason ? `触发原因：${safetyLock.reason}` : '风控安全锁生效中',
              safetyLock?.locked_until ? `预计解除：${formatLockedUntil(safetyLock.locked_until)}` : '',
            ]
              .filter(Boolean)
              .join(' · ')}
            className="flex items-center gap-1.5 rounded-[3px] bg-warning-soft px-2 py-1 font-medium text-warning-strong"
          >
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="max-w-[140px] truncate sm:max-w-[220px]">
              风控冷却{safetyLock?.reason ? ` · ${safetyLock.reason}` : ''}
              {safetyLock?.locked_until ? ` (至 ${formatLockedUntil(safetyLock.locked_until)})` : ''}
            </span>
          </div>
        )}

        {activeTask && activeTask.status === 'running' && (
          <Link
            to="/workbench"
            className="hidden items-center gap-1.5 text-foreground underline-offset-4 hover:underline sm:inline-flex"
            title="点击返回工作台查看任务详情"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" aria-hidden="true" />
            <span>任务阶段：{getTaskStageLabel(activeTask.stage)}</span>
          </Link>
        )}

        <div
          role="status"
          aria-label="服务健康状态"
          title={
            isLoading
              ? '正在检测本地服务健康状态'
              : isOnline
                ? `CareerFlow 服务在线${health?.version ? ` (v${health.version})` : ''}`
                : '无法连接本地 CareerFlow 服务，请检查后端进程是否运行'
          }
          className={`flex items-center gap-1.5 ${
            isLoading ? 'text-muted' : isOnline ? 'text-muted' : 'font-medium text-danger'
          }`}
        >
          {isLoading ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : isOnline ? (
            <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
          ) : (
            <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">
            {isLoading ? '检测服务中' : isOnline ? '服务在线' : '服务离线'}
          </span>
        </div>

        <ThemeToggle />
      </div>
    </header>
  )
}
