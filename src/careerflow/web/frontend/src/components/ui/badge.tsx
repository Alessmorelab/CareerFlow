import { cn } from '@/lib/utils'
import { cva, type VariantProps } from 'class-variance-authority'
import { HTMLAttributes } from 'react'

// 状态标签：胶囊形、无描边。只有三种颜色有含义：绿 = 已投递/已回复，橙 = 等你处理，红 = 失败或拒绝；其余一律中性。
const neutral = 'bg-surface-muted text-muted'
const strong = 'bg-surface-muted text-foreground'
const good = 'bg-success-soft text-success-strong'
const todo = 'bg-warning-soft text-warning-strong'
const bad = 'bg-danger-soft text-danger-strong'

const badgeVariants = cva(
  'inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium leading-4',
  {
    variants: {
      variant: {
        default: neutral,
        pending: neutral,
        scored: strong,
        ready: strong,
        approved: todo,
        skipped: neutral,
        sent: good,
        replied: good,
        resume_sent: good,
        needs_resume: todo,
        follow_up_sent: strong,
        reply_pending: todo,
        auto_replied: good,
        rejected: bad,
        error: bad,
        filtered: neutral,
        scrape: neutral,
        manual_sent: good,
        hr_reply_detected: todo,
        follow_up_skipped: neutral,
        resume_failed: bad,
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
)

export interface BadgeProps extends HTMLAttributes<HTMLDivElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />
}
