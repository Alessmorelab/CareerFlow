import { Link, useLocation } from 'react-router-dom'
import { Activity, Loader2, Menu, ShieldAlert, WifiOff } from 'lucide-react'
import { ThemeToggle } from './ThemeToggle'
import { useHealth } from '@/hooks/useHealth'
import { getTaskStageLabel } from '@/lib/taskStage'

const pageTitles: Record<string, { title: string; subtitle: string }> = {
  '/workbench': { title: '工作台', subtitle: '任务调度、转化漏斗与待确认队列' },
  '/jobs': { title: '岗位池', subtitle: '多维筛选、AI 评分溯源与批量管理' },
  '/outreach': { title: '沟通与监测', subtitle: 'HR 回复审阅、简历请求与自动跟进' },
  '/settings': { title: '系统配置', subtitle: '档案简历、采集策略、AI 模型与风控规则' },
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
  const pageMeta = pageTitles[location.pathname] || { title: 'CareerFlow', subtitle: '' }
  const { data: health, isLoading, isError } = useHealth()

  const isOnline = !isError && Boolean(health && (health.ok || health.status === 'ok'))
  const activeTask = isOnline ? health?.active_task ?? null : null
  const safetyLock = isOnline ? health?.safety_lock ?? null : null
  const isLocked = Boolean(safetyLock?.locked)

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b border-card-border bg-surface px-4 md:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onToggle}
          aria-controls="main-navigation"
          aria-expanded={mobileOpen}
          aria-label="打开导航"
          className="rounded-lg p-2 text-muted hover:bg-secondary md:hidden"
        >
          <Menu size={20} />
        </button>
        <div className="min-w-0">
          <h1 className="truncate text-base font-black tracking-tight text-foreground md:text-lg">
            {pageMeta.title}
          </h1>
          {pageMeta.subtitle && (
            <p className="hidden truncate text-[11px] text-muted lg:block">{pageMeta.subtitle}</p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 md:gap-3">
        {isLocked && (
          <div
            role="status"
            title={[
              safetyLock?.reason ? `触发原因：${safetyLock.reason}` : '风控安全锁生效中',
              safetyLock?.locked_until ? `预计解除：${formatLockedUntil(safetyLock.locked_until)}` : '',
            ]
              .filter(Boolean)
              .join(' · ')}
            className="flex items-center gap-1.5 rounded-full border border-warning-border bg-warning-soft px-2.5 py-1 text-xs font-semibold text-warning-strong"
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
            className="hidden items-center gap-1.5 rounded-full border border-primary/30 bg-secondary px-2.5 py-1 text-xs font-semibold text-primary transition-colors hover:bg-primary/15 sm:inline-flex"
            title="点击返回工作台查看任务详情"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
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
          className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
            isLoading
              ? 'border-card-border bg-card text-muted'
              : isOnline
                ? 'border-success-border bg-success-soft text-success-strong'
                : 'border-danger-border bg-danger-soft text-danger-strong'
          }`}
        >
          {isLoading ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : isOnline ? (
            <Activity className="h-3 w-3" aria-hidden="true" />
          ) : (
            <WifiOff className="h-3 w-3" aria-hidden="true" />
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
