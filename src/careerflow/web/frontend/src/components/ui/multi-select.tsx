import { useEffect, useRef } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

interface MultiSelectOption {
  value: string
  label: string
}

interface MultiSelectProps {
  value: string[]
  options: MultiSelectOption[]
  placeholder: string
  onChange: (value: string[]) => void
  className?: string
  compact?: boolean
}

export function MultiSelect({ value, options, placeholder, onChange, className, compact = false }: MultiSelectProps) {
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const triggerRef = useRef<HTMLElement>(null)
  const selectedLabels = options.filter(option => value.includes(option.value)).map(option => option.label)
  const summary = selectedLabels.length === 0
    ? placeholder
    : selectedLabels.join('、')
  const allSelected = options.length > 0 && options.every(option => value.includes(option.value))

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !detailsRef.current?.open) return
      event.preventDefault()
      detailsRef.current.open = false
      triggerRef.current?.focus()
    }
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (detailsRef.current?.open && event.target instanceof Node && !detailsRef.current.contains(event.target)) {
        detailsRef.current.open = false
      }
    }
    document.addEventListener('keydown', closeOnEscape)
    document.addEventListener('pointerdown', closeOnOutsideClick)
    return () => {
      document.removeEventListener('keydown', closeOnEscape)
      document.removeEventListener('pointerdown', closeOnOutsideClick)
    }
  }, [])

  return (
    <details ref={detailsRef} aria-label={`${placeholder}选项`} className={cn('relative min-w-0', className)}>
      <summary
        ref={triggerRef}
        className={cn(
          'flex h-9 w-full cursor-pointer list-none items-center justify-between rounded-md border border-input bg-card px-3 py-1 text-sm text-foreground transition-shadow focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/25 [&::-webkit-details-marker]:hidden',
          compact && 'h-8 px-2.5 text-[13px]',
        )}
        title={selectedLabels.length > 0 ? selectedLabels.join('、') : placeholder}
      >
        <span className="truncate">{summary}</span>
        <ChevronDown className="ml-2 h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
      </summary>
      <div className="absolute z-20 mt-1.5 max-h-64 w-full min-w-36 overflow-y-auto rounded-xl border border-card-border bg-popover p-1.5 shadow-float motion-safe:animate-fade-in">
        <div className="flex items-center gap-2 mb-1 border-b border-card-border px-2 pb-2 pt-1 text-xs font-medium text-foreground">
          <label className="flex cursor-pointer items-center gap-2 hover:text-primary">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => onChange(allSelected ? [] : options.map(option => option.value))}
              className="h-3.5 w-3.5"
            />
            <span>全选</span>
          </label>
          {selectedLabels.length > 0 && (
            <button type="button" className="ml-auto font-normal text-muted hover:text-primary" onClick={() => onChange([])}>清空</button>
          )}
        </div>
        {options.map(option => (
          <label key={option.value} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] text-foreground hover:bg-surface-muted">
            <input
              type="checkbox"
              aria-label={option.label}
              checked={value.includes(option.value)}
              onChange={() => onChange(value.includes(option.value) ? value.filter(item => item !== option.value) : [...value, option.value])}
              className="h-3.5 w-3.5"
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </details>
  )
}
