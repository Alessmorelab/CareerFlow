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
      className={`sidebar fixed inset-y-0 left-0 z-40 flex w-56 shrink-0 flex-col border-r border-card-border bg-sidebar md:static motion-safe:transition-[width,transform] motion-safe:duration-300 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)] ${
        mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'
      } ${collapsed ? 'md:w-16' : 'md:w-56'}`}
    >
      <div className="relative flex h-16 shrink-0 items-center overflow-hidden px-3">
        <button
          type="button"
          onClick={collapsed ? onToggle : undefined}
          disabled={!collapsed}
          aria-label="CareerFlow"
          aria-controls="main-navigation"
          aria-expanded={!collapsed}
          title={collapsed ? '点击展开导航' : undefined}
          className="sidebar-logo group relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="sidebar-logo-mark">
            <BrandLogo size={28} />
          </span>
        </button>
        <div className="sidebar-label ml-2 whitespace-nowrap text-[16px] font-semibold tracking-tight text-foreground">
          CareerFlow
        </div>
        <button
          type="button"
          onClick={onToggle}
          aria-label="收起导航"
          title="收起导航"
          aria-controls="main-navigation"
          aria-expanded={!collapsed}
          className="sidebar-collapse absolute right-2 hidden rounded-lg p-1.5 text-muted transition-colors hover:bg-foreground/[0.07] hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring md:block"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onToggle}
          aria-label="关闭导航"
          className="absolute right-2 rounded-full p-2 text-muted hover:bg-foreground/[0.07] md:hidden"
        >
          <X size={18} />
        </button>
      </div>

      {collapsed && (
        <div className="hidden justify-center px-2 pb-1 md:flex">
          <button
            type="button"
            onClick={onToggle}
            aria-label="展开导航"
            title="展开导航"
            aria-controls="main-navigation"
            aria-expanded={false}
            className="flex h-8 w-full items-center justify-center rounded-lg text-muted transition-colors hover:bg-foreground/[0.07] hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>
        </div>
      )}

      <nav className="flex-1 space-y-1 overflow-hidden px-2 py-2">
        {navItems.map(item => (
          <NavLink
            key={item.to}
            to={item.to}
            onClick={onNavigate}
            aria-label={item.label}
            title={collapsed ? item.label : undefined}
            data-tour={item.tour}
            className={({ isActive }) =>
              `group relative flex items-center justify-between gap-3 rounded-md px-[14px] py-[9px] text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${
                isActive
                  ? 'bg-foreground/[0.08] font-medium text-foreground'
                  : 'text-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground'
              }`
            }
          >
            <span className="flex shrink-0 items-center gap-3">
              <item.icon className="h-[18px] w-[18px] shrink-0 text-muted transition-colors group-hover:text-foreground group-aria-[current=page]:text-primary" strokeWidth={1.75} />
              <span className="sidebar-label whitespace-nowrap">{item.label}</span>
            </span>
            {item.to === '/outreach' && pendingReplies > 0 && (
              <span
                className={`inline-flex items-center justify-center rounded-full bg-danger-solid text-[11px] font-semibold tabular-nums text-danger-solid-foreground ${
                  collapsed
                    ? 'md:absolute md:right-2 md:top-2 md:h-1.5 md:w-1.5 md:rounded-full md:px-0 md:text-[0px] md:leading-none'
                    : 'min-w-[20px] px-1.5 leading-5'
                }`}
                aria-label="有待处理事项"
              >
                {pendingReplies > 99 ? '99+' : pendingReplies}
              </span>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="sidebar-footer overflow-hidden px-[22px] py-4">
        <div className="flex items-start gap-2.5 text-xs text-muted">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <div className="sidebar-label min-w-0">
            <div className="truncate">仅在本机运行</div>
            <div
              className="sidebar-footer-caption truncate"
              title="使用 AI 时，简历、岗位和对话内容会发给你在系统配置里选择的 AI 服务"
            >
              数据和密钥保存在本机
            </div>
          </div>
        </div>
      </div>
    </aside>
  )
}
