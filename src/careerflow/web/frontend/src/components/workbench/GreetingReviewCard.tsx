import { useEffect, useState } from 'react'
import { ChevronDown, Eye, Pencil, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { OutsourcingBadge } from '@/components/jobs/OutsourcingBadge'
import type { Job } from '@/types/careerflow'

interface GreetingReviewCardProps {
  job: Job
  busy?: boolean
  onBusyChange?: (id: string, busy: boolean) => void
  onSelect: (selection: 'original' | 'optimized' | 'edited', greeting?: string) => Promise<void>
  onSend: () => void
  onReject: () => void
  onDetail: () => void
}

export function GreetingReviewCard({
  job,
  busy = false,
  onBusyChange,
  onSelect,
  onSend,
  onReject,
  onDetail,
}: GreetingReviewCardProps) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(job.greeting || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    onBusyChange?.(job.id, editing || saving)
    return () => onBusyChange?.(job.id, false)
  }, [job.id, editing, saving, onBusyChange])

  const original = job.greeting_original || job.greeting || ''
  const optimized = job.greeting_optimized || ''
  const hasPreview = Boolean(optimized && optimized !== original)
  const needsSelection = job.greeting_selection === 'pending'
  const issues = Array.isArray(job.greeting_style_issues) ? job.greeting_style_issues : []
  const selectionLabel = needsSelection
    ? '待选择版本'
    : job.greeting_selection === 'auto_optimized'
      ? '已自动采用，可调整'
      : job.greeting_reviewed_at
        ? '已人工确认'
        : '待发送'

  const saveSelection = async (selection: 'original' | 'optimized' | 'edited', greeting = '') => {
    setSaving(true)
    setError('')
    try {
      await onSelect(selection, greeting)
      setEditing(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="py-3">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={`greeting-review-${job.id}`}
        aria-label={`${expanded ? '收起' : '展开'}招呼语：${job.company}｜${job.title}`}
        disabled={editing || saving}
        onClick={() => setExpanded(value => !value)}
        className="w-full rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-default"
      >
        <span className="flex items-center gap-2">
          <span className={`min-w-0 flex-1 text-sm font-semibold text-foreground ${expanded ? 'break-words' : 'truncate'}`}>
            {job.company}｜{job.title}
          </span>
          <OutsourcingBadge job={job} />
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              needsSelection ? 'bg-warning-soft text-warning-strong' : 'bg-surface text-muted'
            }`}
          >
            {selectionLabel}
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-muted transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </span>
        {!expanded && (
          <span className="mt-1 block truncate text-xs leading-5 text-muted">
            {job.greeting || original || '展开查看招呼语'}
          </span>
        )}
      </button>

      {job.greeting_activity && (
        <p className="mt-1 text-xs text-muted" role="status">
          {job.greeting_activity === 'sending'
            ? '这条正在发送，暂不可修改。'
            : job.greeting_activity === 'generating'
              ? '这条正在生成，完成后即可选择。'
              : '这条正在保存，请稍候。'}
        </p>
      )}

      {expanded && (
        <div id={`greeting-review-${job.id}`} className="mt-3 space-y-3">
          {issues.length > 0 && (
            <div className="flex flex-wrap gap-2 text-xs text-muted" aria-label="招呼语优化原因">
              {issues.map(issue => (
                <span key={issue} className="rounded-md bg-surface px-2 py-0.5">
                  {issue}
                </span>
              ))}
            </div>
          )}

          {hasPreview ? (
            <div className="grid gap-3 md:grid-cols-2">
              <div
                className={`rounded-xl border p-3 ${
                  job.greeting_selection === 'original' || needsSelection
                    ? 'border-card-border bg-surface'
                    : 'border-card-border/70 bg-card'
                }`}
              >
                <div className="text-[11px] font-semibold text-muted">原始版本</div>
                <p className="mt-1.5 whitespace-pre-wrap text-sm leading-6 text-foreground">{original}</p>
                <Button
                  className="mt-3"
                  variant="secondary"
                  size="sm"
                  disabled={saving || busy}
                  onClick={() => void saveSelection('original')}
                >
                  保留原文
                </Button>
              </div>
              <div
                className={`rounded-xl border p-3 ${
                  job.greeting_selection === 'optimized' || job.greeting_selection === 'auto_optimized'
                    ? 'border-primary/40 bg-secondary/40'
                    : 'border-primary/20 bg-card'
                }`}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-primary">
                  <Sparkles className="h-3.5 w-3.5" />
                  优化预览
                </div>
                <p className="mt-1.5 whitespace-pre-wrap text-sm leading-6 text-foreground">{optimized}</p>
                <Button
                  className="mt-3"
                  size="sm"
                  disabled={saving || busy}
                  onClick={() => void saveSelection('optimized')}
                >
                  采用优化版
                </Button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-card-border bg-surface p-3">
              <div className="text-[11px] font-semibold text-muted">当前版本</div>
              <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-foreground">
                {job.greeting || '招呼语已生成，等待发送。'}
              </p>
            </div>
          )}

          {hasPreview && !needsSelection && (
            <div className="rounded-xl border border-primary/30 bg-secondary/30 p-3" aria-label="最终发送版本">
              <div className="text-[11px] font-semibold text-primary">最终发送版本</div>
              <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-foreground">{job.greeting}</p>
            </div>
          )}

          {editing && (
            <div className="rounded-xl border border-card-border bg-surface p-3">
              <label className="text-xs font-bold text-foreground" htmlFor={`greeting-edit-${job.id}`}>
                手动编辑最终版本
              </label>
              <textarea
                id={`greeting-edit-${job.id}`}
                value={draft}
                maxLength={300}
                onChange={event => setDraft(event.target.value)}
                className="mt-2 min-h-24 w-full resize-y rounded-xl border border-card-border bg-card p-3 text-sm leading-6 text-foreground outline-none focus:border-primary"
              />
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="text-xs text-muted">{draft.length}/300</span>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" disabled={saving} onClick={() => setEditing(false)}>
                    取消
                  </Button>
                  <Button
                    size="sm"
                    disabled={saving || busy || !draft.trim()}
                    onClick={() => void saveSelection('edited', draft)}
                  >
                    保存编辑版
                  </Button>
                </div>
              </div>
            </div>
          )}

          {error && (
            <p className="rounded-lg bg-danger-soft px-3 py-2 text-xs font-semibold text-danger">{error}</p>
          )}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={needsSelection || editing || saving || busy} onClick={onSend}>
              发送招呼语
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={saving || busy}
              onClick={() => {
                setDraft(job.greeting || original)
                setEditing(true)
              }}
            >
              <Pencil className="mr-1.5 h-3.5 w-3.5" />
              手动编辑
            </Button>
            <Button variant="ghost" size="sm" onClick={onDetail}>
              <Eye className="mr-1.5 h-3.5 w-3.5" />
              查看详情
            </Button>
            <Button variant="ghost" size="sm" disabled={saving || busy} onClick={onReject}>
              放弃
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
