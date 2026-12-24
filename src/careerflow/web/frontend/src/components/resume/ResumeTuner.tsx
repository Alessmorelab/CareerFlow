import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Download, Eye, EyeOff, Loader2, Pencil, RotateCcw, Sparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { segmentedItem, segmentedTrack } from '@/components/ui/segmented'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { diffText } from '@/lib/textDiff'
import { cn } from '@/lib/utils'
import { toast } from '@/store/useAppStore'
import type { Job, ResumeSuggestion, ResumeTuning, ResumeTuningLine } from '@/types/careerflow'

interface ResumeTunerProps {
  jobId: string
  onClose: () => void
  onExported?: () => void
}

type View = 'all' | 'suggested' | 'changed'

const REVISE_CHIPS = ['更简洁', '更贴近岗位用词', '突出我做了什么', '突出结果']

const isChanged = (line: ResumeTuningLine) => line.hidden || line.text !== line.original

function startDownload(url: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  document.body.append(link)
  link.click()
  link.remove()
}

function Diff({ before, after }: { before: string; after: string }) {
  return (
    <p className="text-sm leading-6 text-foreground">
      {diffText(before, after).map((part, index) =>
        part.kind === 'same' ? (
          <span key={index}>{part.text}</span>
        ) : part.kind === 'added' ? (
          <ins key={index} className="rounded bg-success-soft px-0.5 text-success-strong no-underline">
            {part.text}
          </ins>
        ) : (
          <del key={index} className="px-0.5 text-muted decoration-danger-strong">
            {part.text}
          </del>
        ),
      )}
    </p>
  )
}

/** Adjust the uploaded resume for one job. AI only proposes; every change is the user's own decision. */
export function ResumeTuner({ jobId, onClose, onExported }: ResumeTunerProps) {
  const queryClient = useQueryClient()
  const base = `/api/jobs/${jobId}/resume/tuning`
  const jobQuery = useQuery<Job>({
    queryKey: queryKeys.jobDetail(jobId),
    queryFn: () => apiClient.get<Job>(`/api/jobs/${jobId}`, { silent: true }),
    staleTime: 5000,
  })
  const [tuning, setTuning] = useState<ResumeTuning | null>(null)
  const [error, setError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [busy, setBusy] = useState('')
  const [focus, setFocus] = useState('')
  const [view, setView] = useState<View>('all')
  const [editing, setEditing] = useState<{ id: string; text: string; suggestion?: string } | null>(null)
  const [asking, setAsking] = useState<{ id: string; text: string } | null>(null)
  const latest = useRef<ResumeTuning | null>(null)
  const saving = useRef<Promise<boolean>>(Promise.resolve(true))
  const dialog = useRef<HTMLDivElement>(null)

  const show = useCallback((next: ResumeTuning) => {
    latest.current = next
    setTuning(next)
  }, [])

  useEffect(() => {
    let cancelled = false
    apiClient
      .get<ResumeTuning>(base, { silent: true, errorMessage: '读取简历失败' })
      .then(data => !cancelled && show(data))
      .catch(cause => !cancelled && setError(cause instanceof Error ? cause.message : '读取简历失败'))
    return () => {
      cancelled = true
    }
  }, [base, show])

  useEffect(() => {
    dialog.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // The job details below this window also close on Escape.
      event.stopPropagation()
      if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) {
        setEditing(null)
        setAsking(null)
        dialog.current?.focus()
      } else {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  const save = useCallback(() => {
    saving.current = saving.current.then(async () => {
      const state = latest.current
      if (!state) return true
      try {
        await apiClient.put(
          base,
          {
            lines: state.lines.map(({ id, text, hidden }) => ({ id, text, hidden })),
            decisions: Object.fromEntries(state.suggestions.map(item => [item.id, item.status])),
          },
          { silent: true, errorMessage: '保存失败' },
        )
        setSaveError('')
        return true
      } catch (cause) {
        setSaveError(cause instanceof Error ? cause.message : '保存失败')
        return false
      }
    })
    return saving.current
  }, [base])

  const change = (
    lines: (lines: ResumeTuningLine[]) => ResumeTuningLine[],
    decision?: { id: string; status: ResumeSuggestion['status'] },
  ) => {
    const state = latest.current
    if (!state) return
    show({
      ...state,
      lines: lines(state.lines),
      suggestions: decision
        ? state.suggestions.map(item => (item.id === decision.id ? { ...item, status: decision.status } : item))
        : state.suggestions,
    })
    void save()
  }

  const setText = (id: string, text: string, suggestion?: string) =>
    change(
      lines => lines.map(line => (line.id === id ? { ...line, text: text.trim() || line.original, hidden: false } : line)),
      suggestion ? { id: suggestion, status: 'accepted' } : undefined,
    )

  const askAi = async (kind: string, path: string, body: Record<string, string>) => {
    setBusy(kind)
    try {
      if (!(await saving.current)) throw new Error('刚才的修改还没保存上，请先重试保存')
      const data = await apiClient.post<ResumeTuning>(`${base}/${path}`, body, {
        silent: true,
        errorMessage: 'AI 没有返回建议，请再试一次',
      })
      const state = latest.current
      // Words and order on the page are newer than the answer; only take the proposals.
      const status = new Map(state?.suggestions.map(item => [item.id, item.status]))
      show({
        ...data,
        lines: state?.lines ?? data.lines,
        suggestions: data.suggestions.map(item => ({ ...item, status: status.get(item.id) ?? item.status })),
      })
      return data
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'AI 没有返回建议')
      return null
    } finally {
      setBusy('')
    }
  }

  const suggest = async () => {
    const data = await askAi('suggest', 'suggest', { focus })
    if (!data) return
    if (data.added) {
      setView('suggested')
      toast.success(`有 ${data.added} 条建议`, '逐条看，合适再采纳。')
    } else {
      toast.info('这次没有合适的建议', data.dropped ? `${data.dropped} 条没通过事实检查，已去掉。` : '你的简历已经比较贴合这个岗位。')
    }
  }

  const revise = async (id: string, instruction: string) => {
    if (await askAi(id, 'revise', { line: id, instruction })) setAsking(null)
  }

  const exportPdf = async () => {
    setBusy('export')
    try {
      if (!(await saving.current)) throw new Error('刚才的修改还没保存上，请先重试保存')
      const result = await apiClient.post<{ pdf_ready?: boolean }>(`${base}/export`, {}, {
        silent: true,
        errorMessage: '导出 PDF 失败',
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.jobDetail(jobId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.jobOutreachResume(jobId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.workbench }),
      ])
      onExported?.()
      if (result?.pdf_ready) {
        startDownload(`/api/jobs/${jobId}/resume/download`)
        toast.success('PDF 已导出')
      } else {
        toast.warning('没能生成 PDF', '请确认专用 Chrome 已打开后再试。你的修改已经保存。')
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '导出 PDF 失败')
    } finally {
      setBusy('')
    }
  }

  const downloadWord = async () => {
    if (await saving.current) startDownload(`${base}/word`)
    else toast.error('刚才的修改还没保存上，请先重试保存')
  }

  const waiting = useMemo(
    () => new Map((tuning?.suggestions || []).filter(item => item.status === 'pending').map(item => [item.line, item])),
    [tuning?.suggestions],
  )
  const lines = tuning?.lines || []
  const changedCount = lines.filter(isChanged).length
  const visible = lines.filter(line =>
    view === 'all' ? true : view === 'suggested' ? waiting.has(line.id) : isChanged(line),
  )

  const neighbour = (id: string, step: -1 | 1) => {
    const index = lines.findIndex(line => line.id === id)
    const group = tuning?.groups.find(ids => ids.includes(id))
    const other = lines[index + step]
    return group && other && group.includes(other.id) ? index + step : -1
  }
  const move = (id: string, step: -1 | 1) => {
    const target = neighbour(id, step)
    if (target < 0) return
    change(items => {
      const next = [...items]
      const index = next.findIndex(line => line.id === id)
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  const job = jobQuery.data

  return (
    <div className="fixed inset-0 z-[60] !mt-0 flex items-center justify-center bg-black/30 p-4 backdrop-blur-sm motion-safe:animate-fade-in">
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="微调简历"
        className="flex h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-card-border bg-popover shadow-sheet !outline-none motion-safe:animate-sheet-in"
      >
        <header className="flex items-start justify-between gap-4 border-b border-card-border px-7 py-5">
          <div className="min-w-0">
            <h2 className="text-[22px] font-semibold leading-8 tracking-tight">微调简历</h2>
            <p className="mt-0.5 truncate text-sm text-muted">
              {job ? `${job.company}｜${job.title}` : ' '}
            </p>
          </div>
          <Button variant="ghost" size="icon" className="-mr-2 -mt-1" onClick={onClose} aria-label="关闭微调简历">
            <X className="h-5 w-5" />
          </Button>
        </header>

        {error ? (
          <p className="m-7 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-strong" role="alert">{error}</p>
        ) : !tuning ? (
          <p className="m-7 text-sm text-muted">正在读取你的简历…</p>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_20rem]">
            <div className="min-h-0 overflow-y-auto px-7 py-5">
              <div className={segmentedTrack} role="group" aria-label="显示范围">
                {([
                  ['all', '完整简历'],
                  ['suggested', `待你决定 ${waiting.size}`],
                  ['changed', `已改动 ${changedCount}`],
                ] as const).map(([key, label]) => (
                  <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)} className={segmentedItem(view === key)}>
                    {label}
                  </button>
                ))}
              </div>
              {tuning.resume_replaced && (
                <p className="mt-4 rounded-xl bg-warning-soft px-4 py-2.5 text-[13px] leading-5 text-warning-strong">
                  你换过简历，这里已经换成新的那份，之前针对旧简历的修改不再使用。
                </p>
              )}
              {!visible.length && (
                <p className="mt-6 text-sm text-muted">
                  {view === 'suggested' ? '没有等你决定的建议。可以在右侧让 AI 提建议，或直接修改简历。' : '还没有改动。'}
                </p>
              )}
              <ul className="mt-4 space-y-1">
                {visible.map(line => {
                  const suggestion = waiting.get(line.id)
                  const changed = isChanged(line)
                  const editable = line.kind !== 'heading'
                  const canAsk = line.kind === 'bullet' || line.kind === 'text' || line.kind === 'title'
                  const isEditing = editing?.id === line.id
                  return (
                    <li
                      key={line.id}
                      className={cn(
                        'group rounded-xl px-3 py-1.5 transition-colors focus-within:bg-surface hover:bg-surface',
                        line.kind === 'heading' && 'mt-4',
                        line.kind === 'title' && 'mt-2',
                      )}
                    >
                      {isEditing ? (
                        <div>
                          <textarea
                            autoFocus
                            aria-label="这一句的内容"
                            rows={Math.min(8, Math.max(2, Math.ceil(editing.text.length / 42)))}
                            maxLength={2000}
                            value={editing.text}
                            onChange={event => setEditing({ ...editing, text: event.target.value.replace(/\n/g, ' ') })}
                            className="w-full rounded-xl border border-input bg-card p-3 text-sm leading-6 text-foreground outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/25"
                          />
                          <div className="mt-2 flex gap-2">
                            <Button size="sm" onClick={() => { setText(line.id, editing.text, editing.suggestion); setEditing(null) }}>用这句</Button>
                            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>取消</Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            {suggestion ? (
                              <Diff before={line.text} after={suggestion.text} />
                            ) : (
                              <p
                                className={cn(
                                  'break-words text-sm leading-6 text-foreground',
                                  line.kind === 'heading' && 'text-base font-semibold',
                                  line.kind === 'title' && 'font-semibold',
                                  line.kind === 'contact' && 'text-muted',
                                  line.hidden && 'text-muted line-through',
                                )}
                              >
                                {line.text}
                              </p>
                            )}
                            {changed && !line.hidden && !suggestion && (
                              <p className="mt-0.5 text-xs leading-5 text-muted">
                                <span className="font-medium text-success-strong">已改</span>　原句：{line.original}
                              </p>
                            )}
                            {line.hidden && <p className="mt-0.5 text-xs text-muted">这次不写进简历</p>}
                            {changed && tuning.has_word && line.word_locked && (
                              <p className="mt-0.5 text-xs text-warning-strong">这句在 Word 原件的表格里，Word 版不会跟着改，请在 Word 里手动改。</p>
                            )}
                          </div>
                          {editable && !suggestion && (
                            <div className="flex shrink-0 gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                              {canAsk && !line.hidden && (
                                <IconButton label="让 AI 换个说法" disabled={Boolean(busy)} onClick={() => setAsking({ id: line.id, text: '' })}><Sparkles className="h-3.5 w-3.5" /></IconButton>
                              )}
                              <IconButton label="修改这一句" onClick={() => setEditing({ id: line.id, text: line.text })}><Pencil className="h-3.5 w-3.5" /></IconButton>
                              {line.kind === 'bullet' && view === 'all' && (
                                <>
                                  <IconButton label="上移" disabled={neighbour(line.id, -1) < 0} onClick={() => move(line.id, -1)}><ArrowUp className="h-3.5 w-3.5" /></IconButton>
                                  <IconButton label="下移" disabled={neighbour(line.id, 1) < 0} onClick={() => move(line.id, 1)}><ArrowDown className="h-3.5 w-3.5" /></IconButton>
                                </>
                              )}
                              <IconButton
                                label={line.hidden ? '重新写进简历' : '这次不写'}
                                onClick={() => change(items => items.map(item => (item.id === line.id ? { ...item, hidden: !item.hidden } : item)))}
                              >
                                {line.hidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                              </IconButton>
                              {line.text !== line.original && (
                                <IconButton label="恢复原句" onClick={() => setText(line.id, line.original)}><RotateCcw className="h-3.5 w-3.5" /></IconButton>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {suggestion && !isEditing && (
                        <div className="mt-2 rounded-xl bg-secondary px-4 py-3">
                          {suggestion.requirement && <p className="text-[13px] leading-5 text-foreground"><span className="text-muted">岗位要求：</span>{suggestion.requirement}</p>}
                          {suggestion.reason && <p className="text-[13px] leading-5 text-foreground"><span className="text-muted">为什么改：</span>{suggestion.reason}</p>}
                          {suggestion.notes.map(note => <p key={note} className="mt-1 text-[13px] leading-5 text-warning-strong">{note}</p>)}
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            <Button size="sm" onClick={() => setText(line.id, suggestion.text, suggestion.id)}>采纳</Button>
                            <Button size="sm" variant="secondary" onClick={() => setEditing({ id: line.id, text: suggestion.text, suggestion: suggestion.id })}>改一改再用</Button>
                            <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => setAsking({ id: line.id, text: '' })}>换个说法</Button>
                            <Button size="sm" variant="ghost" onClick={() => change(items => items, { id: suggestion.id, status: 'rejected' })}>不要</Button>
                          </div>
                        </div>
                      )}

                      {asking?.id === line.id && (
                        <form
                          className="mt-2 rounded-xl border border-card-border bg-card p-3"
                          onSubmit={event => { event.preventDefault(); void revise(line.id, asking.text) }}
                        >
                          <div className="flex gap-2">
                            <Input autoFocus aria-label="想怎么改" maxLength={300} value={asking.text} onChange={event => setAsking({ ...asking, text: event.target.value })} placeholder="想怎么改？比如：突出后端，去掉前端" />
                            <Button type="submit" className="shrink-0" disabled={Boolean(busy)}>{busy === line.id ? <Loader2 className="h-4 w-4 animate-spin" aria-label="正在改写" /> : '改写'}</Button>
                            <Button type="button" className="shrink-0" variant="ghost" onClick={() => setAsking(null)}>取消</Button>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {REVISE_CHIPS.map(chip => (
                              <Button key={chip} type="button" size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void revise(line.id, chip)}>{chip}</Button>
                            ))}
                          </div>
                        </form>
                      )}
                    </li>
                  )
                })}
              </ul>
            </div>

            <aside className="min-h-0 space-y-6 overflow-y-auto border-l border-card-border bg-surface px-5 py-5">
              <section aria-label="AI 建议">
                <h3 className="text-[15px] font-semibold">AI 建议</h3>
                <p className="mt-1 text-[13px] leading-5 text-muted">只对个别句子提建议，你采纳了才会改。姓名、电话和邮箱不会发出去。</p>
                <textarea
                  aria-label="想突出什么"
                  rows={2}
                  maxLength={300}
                  value={focus}
                  onChange={event => setFocus(event.target.value)}
                  placeholder="想突出什么？可以不填"
                  className="mt-3 w-full resize-none rounded-xl border border-input bg-card p-3 text-sm leading-5 text-foreground outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/25"
                />
                <Button className="mt-2 w-full" disabled={Boolean(busy)} onClick={() => void suggest()}>
                  {busy === 'suggest' ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" />正在对照岗位要求…</> : tuning.round ? '再提一轮建议' : '让 AI 提建议'}
                </Button>
              </section>
              {tuning.gaps.length > 0 && (
                <section aria-label="简历没写到的要求">
                  <h3 className="text-[15px] font-semibold">简历没写到的要求</h3>
                  <p className="mt-1 text-[13px] leading-5 text-muted">你确实做过的话，可以自己补进相关的句子里。</p>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-[13px] leading-5 text-foreground">
                    {tuning.gaps.map(gap => <li key={gap}>{gap}</li>)}
                  </ul>
                </section>
              )}
              <section aria-label="岗位要求">
                <h3 className="text-[15px] font-semibold">岗位描述</h3>
                <p className="mt-2 whitespace-pre-wrap break-words text-[13px] leading-6 text-foreground/85">{job?.jd || '暂无岗位描述'}</p>
              </section>
            </aside>
          </div>
        )}

        {tuning && (
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-card-border px-7 py-4">
            <p className="text-[13px] leading-5 text-muted" role="status">
              {saveError ? (
                <span className="text-danger-strong">没保存上：{saveError} <button type="button" className="underline" onClick={() => void save()}>重试</button></span>
              ) : tuning.has_word ? '修改会自动保存。Word 版保留你原来的排版。' : '修改会自动保存。想保留原来的排版，请在系统配置里重新上传 Word 简历。'}
            </p>
            <div className="flex gap-2">
              {tuning.has_word && (
                <Button onClick={() => void downloadWord()}><Download className="mr-1.5 h-4 w-4" />下载 Word</Button>
              )}
              <Button variant={tuning.has_word ? 'secondary' : 'default'} disabled={Boolean(busy)} onClick={() => void exportPdf()}>
                {busy === 'export' ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" />正在排版…</> : <><Download className="mr-1.5 h-4 w-4" />导出 PDF</>}
              </Button>
            </div>
          </footer>
        )}
      </div>
    </div>
  )
}

function IconButton({ label, ...props }: { label: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="flex h-7 w-7 items-center justify-center rounded-full text-muted transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"
      {...props}
    />
  )
}
