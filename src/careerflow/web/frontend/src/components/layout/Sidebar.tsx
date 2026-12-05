import { NavLink } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  BriefcaseBusiness,
  LayoutDashboard,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react'
import { BrandLogo } from './BrandLogo'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'

const navItems = [
  { to: '/workbench', icon: LayoutDashboard, label: '工作台', tour: 'nav-workbench' },
  { to: '/jobs', icon: BriefcaseBusiness, label: '岗位池', tour: 'nav-jobs' },
  { to: '/outreach', icon: MessageSquareText, label: '沟通与监测', tour: 'nav-outreach' },
  { to: '/settings', icon: Settings, label: '系统配置', tour: 'nav-settings' },
]

interface SidebarProps {
  onToggle?: () => void
  collapsed?: boolean
  mobileOpen?: boolean
  onNavigate?: () => void
  pendingReplies?: number
}

export function Sidebar({
  collapsed = false,
  mobileOpen = false,
  onToggle,
  onNavigate,
  pendingReplies: pendingRepliesProp,
}: SidebarProps) {
  const unresolvedQuery = useQuery<number>({
    queryKey: queryKeys.unresolvedRepliesCount,
    enabled: pendingRepliesProp === undefined,
    queryFn: async () => {
      const data = await apiClient.get<{ count?: number }>('/api/history/unresolved-replies/count', {
        silent: true,
      })
      return Number(data?.count) || 0
    },
    refetchInterval: 30000,
    retry: false,
  })

  const pendingReplies = pendingRepliesProp ?? unresolvedQuery.data ?? 0

  return (
    <aside
      data-mobile-open={mobileOpen}
      data-collapsed={collapsed}
      id="main-navigation"
      aria-label="主导航"
      className={`sidebar fixed inset-y-0 left-0 z-40 flex w-60 shrink-0 flex-col border-r border-card-border bg-card md:static motion-safe:transition-[width,transform] motion-safe:duration-300 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)] ${
        mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'
      } ${collapsed ? 'md:w-16' : 'md:w-60'}`}
    >
      <div className="relative flex h-16 shrink-0 items-center overflow-hidden border-b border-card-border px-3">
        <button
          type="button"
          onClick={collapsed ? onToggle : undefined}
          disabled={!collapsed}
          aria-label={collapsed ? '展开导航' : 'CareerFlow'}
          aria-controls="main-navigation"
          aria-expanded={!collapsed}
          title={collapsed ? '展开导航' : undefined}
          className="sidebar-logo group relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          <span className="sidebar-logo-mark motion-safe:transition-opacity motion-safe:duration-150">
            <BrandLogo size={36} />
          </span>
          <span className="sidebar-expand absolute inset-0 flex items-center justify-center rounded-xl bg-secondary text-primary opacity-0 motion-safe:transition-opacity motion-safe:duration-150">
            <PanelLeftOpen className="h-5 w-5" />
          </span>
        </button>
        <div className="sidebar-label ml-3 whitespace-nowrap">
          <div className="text-sm font-black tracking-tight text-foreground">CareerFlow</div>
          <div className="text-[11px] text-muted">个人 AI 求职工作台</div>
        </div>
        <button
          type="button"
          onClick={onToggle}
          aria-label="收起导航"
          title="收起导航"
          aria-controls="main-navigation"
          aria-expanded={!collapsed}
          className="sidebar-collapse absolute right-2 hidden rounded-lg bg-card p-1.5 text-muted transition-colors hover:bg-secondary hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary md:block"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onToggle}
          aria-label="关闭导航"
          className="absolute right-2 rounded-lg bg-card p-2 text-muted hover:bg-secondary md:hidden"
        >
          <X size={18} />
        </button>
      </div>

      <nav className="flex-1 space-y-1 overflow-hidden px-2 py-4">
        {navItems.map(item => (
          <NavLink
            key={item.to}
            to={item.to}
            onClick={onNavigate}
            aria-label={item.label}
            title={collapsed ? item.label : undefined}
            data-tour={item.tour}
            className={({ isActive }) =>
              `relative flex items-center justify-between gap-3 rounded-xl px-[14px] py-2.5 text-sm transition-colors ${
                isActive
                  ? 'bg-secondary font-bold text-primary'
                  : 'font-medium text-muted hover:bg-surface hover:text-foreground'
              }`
            }
          >
            <span className="flex shrink-0 items-center gap-3">
              <item.icon className="h-4 w-4 shrink-0" />
              <span className="sidebar-label whitespace-nowrap">{item.label}</span>
            </span>
            {item.to === '/outreach' && pendingReplies > 0 && (
              <span
                className={`inline-flex items-center justify-center rounded-full bg-danger-solid text-[10px] font-bold text-danger-solid-foreground ${
                  collapsed
                    ? 'md:absolute md:right-1.5 md:top-1.5 md:h-2 md:w-2 md:px-0 md:text-[0px]'
                    : 'min-w-[18px] px-1.5 py-0.5'
                }`}
                aria-label="有待处理事项"
              >
                {pendingReplies > 99 ? '99+' : pendingReplies}
              </span>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="sidebar-footer overflow-hidden border-t border-card-border px-3 py-3.5">
        <div className="flex items-center gap-2.5 rounded-xl border border-card-border bg-surface px-2.5 py-2 text-xs text-muted">
          <ShieldCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <div className="sidebar-label min-w-0 truncate">
            <div className="truncate font-semibold text-foreground">本地优先运行</div>
            <div className="sidebar-footer-caption truncate text-[10px] text-muted">
              数据与凭据仅存于本机
            </div>
          </div>
        </div>
      </div>
    </aside>
  )
}
