import { useEffect, useId, useRef, useState } from 'react'
import { AlertTriangle, HelpCircle, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store/useAppStore'

export function ConfirmDialog() {
  const dialog = useAppStore(state => state.confirmDialog)
  const closeConfirm = useAppStore(state => state.closeConfirm)
  const [submitting, setSubmitting] = useState(false)
  const titleId = useId()
  const descId = useId()
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null)
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!dialog) {
      setSubmitting(false)
      previousFocusRef.current?.focus?.()
      previousFocusRef.current = null
      return
    }
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusTarget = dialog.variant === 'danger' ? cancelBtnRef.current : confirmBtnRef.current
    focusTarget?.focus()
  }, [dialog])

  useEffect(() => {
    if (!dialog) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        event.preventDefault()
        closeConfirm(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [dialog, submitting, closeConfirm])

  if (!dialog) return null

  const isDanger = dialog.variant === 'danger'

  const handleConfirm = async () => {
    if (submitting) return
    if (dialog.onConfirm) {
      setSubmitting(true)
      try {
        await dialog.onConfirm()
        closeConfirm(true)
      } catch {
        setSubmitting(false)
      }
      return
    }
    closeConfirm(true)
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !submitting) {
          closeConfirm(false)
        }
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="w-full max-w-md rounded-2xl border border-card-border bg-card p-6 text-foreground shadow-2xl"
      >
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              isDanger ? 'bg-danger-soft text-danger' : 'bg-secondary text-primary'
            }`}
          >
            {isDanger ? <AlertTriangle className="h-5 w-5" /> : <HelpCircle className="h-5 w-5" />}
          </div>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-base font-bold text-foreground">
              {dialog.title}
            </h2>
            <p id={descId} className="mt-2 whitespace-pre-line text-sm leading-6 text-muted">
              {dialog.description}
            </p>
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <Button
            ref={cancelBtnRef}
            type="button"
            variant="secondary"
            size="sm"
            disabled={submitting}
            onClick={() => closeConfirm(false)}
          >
            {dialog.cancelText || '取消'}
          </Button>
          <Button
            ref={confirmBtnRef}
            type="button"
            variant={isDanger ? 'destructive' : 'default'}
            size="sm"
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            {dialog.confirmText || '确认'}
          </Button>
        </div>
      </div>
    </div>
  )
}
