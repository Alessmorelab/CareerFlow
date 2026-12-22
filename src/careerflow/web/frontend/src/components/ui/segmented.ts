import { cn } from '@/lib/utils'

/** 分段控件的外框。窗口窄时折成两行，不把选项藏到屏幕外。 */
export const segmentedTrack =
  'inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-[18px] bg-foreground/[0.06] p-[3px]'

/** 分段控件里的一项；选中项是浮起的滑块。角色（tab / 按钮）由使用处决定。 */
export function segmentedItem(active: boolean) {
  return cn(
    'inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-3.5 py-1 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
    active
      ? 'bg-card font-medium text-foreground shadow-knob dark:bg-foreground/[0.16]'
      : 'text-muted hover:text-foreground',
  )
}
