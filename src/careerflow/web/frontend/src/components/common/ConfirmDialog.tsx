import { useEffect, useId, useRef, useState } from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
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
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/30 p-4 backdrop-blur-sm motion-safe:animate-fade-in backdrop-blur-sm motion-safe:animate-fade-in"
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
        className="w-full max-w-[420px] rounded-3xl border border-card-border bg-popover p-6 text-foreground shadow-sheet motion-safe:animate-sheet-in"
      >
        <div>
          <div className="min-w-0">
            <h2 id={titleId} className="flex items-center gap-2 text-[17px] font-semibold leading-6 text-foreground">
              {isDanger && <AlertTriangle className="h-[18px] w-[18px] shrink-0 text-danger" aria-hidden="true" />}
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
            disabled={submitting}
            onClick={() => closeConfirm(false)}
          >
            {dialog.cancelText || '取消'}
          </Button>
          <Button
            ref={confirmBtnRef}
            type="button"
            variant={isDanger ? 'destructive' : 'default'}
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
