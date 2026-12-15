import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'
import { useAppStore, type ToastItem } from '@/store/useAppStore'

const ICON_MAP: Record<ToastItem['type'], typeof Info> = {
  success: CheckCircle2,
  error: AlertCircle,
  warning: AlertTriangle,
  info: Info,
}

const STYLE_MAP: Record<ToastItem['type'], string> = {
  success: 'border-card-border border-l-success bg-card text-foreground [&_.toast-icon]:text-success',
  error: 'border-card-border border-l-danger bg-card text-foreground [&_.toast-icon]:text-danger',
  warning: 'border-card-border border-l-warning bg-card text-foreground [&_.toast-icon]:text-warning',
  info: 'border-card-border bg-card text-foreground [&_.toast-icon]:text-muted',
}

export function ToastViewport() {
  const toasts = useAppStore(state => state.toasts)
  const removeToast = useAppStore(state => state.removeToast)

  if (!toasts.length) return null

  return (
    <div
      aria-label="通知列表"
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 right-4 z-[80] flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2"
    >
      {toasts.map(item => {
        const Icon = ICON_MAP[item.type]
        return (
          <div
            key={item.id}
            role={item.type === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto flex items-start gap-3 rounded-md border border-l-[3px] p-3.5 shadow-lg transition-all ${STYLE_MAP[item.type]}`}
          >
            <Icon className="toast-icon mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold leading-5 text-foreground">{item.title}</div>
              {item.description && (
                <p className="mt-1 text-xs leading-5 text-muted">{item.description}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => removeToast(item.id)}
              aria-label="关闭通知"
              className="rounded-md p-1 text-muted transition-colors hover:bg-surface hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
