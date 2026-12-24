import { useEffect, useState } from 'react'
import { Play, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { apiClient } from '@/lib/apiClient'
import { reasonLabel } from '@/lib/reasons'

interface SessionSummary {
  id: string
  status: string
  collected_job_ids: string[]
  city_totals: Record<string, number>
  state: {
    phase: string
    round: number
    reason_code?: string
    manual_pending_reason?: string
    started_at: string
    deadline_at: string
    next_wake_at?: string | null
    phase_seconds?: Record<string, number>
    stop_requested?: boolean
  }
}

const phaseLabels: Record<string, string> = {
  collecting: '采集中', waiting_round: '轮间休息', waiting_quota: '等待额度',
  waiting_risk: '风险冷却', waiting_retry: '等待恢复', waiting_user: '等待人工处理', finished: '已结束',
}

export function CollectionSessionsPanel() {
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [pending, setPending] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    const refresh = async () => {
      try {
        const response = await fetch('/api/collection/sessions', { signal: abort.signal, cache: 'no-store' })
        if (!response.ok) throw new Error('读取持续采集记录失败')
        const data = await response.json()
        if (!abort.signal.aborted) { setSessions(Array.isArray(data) ? data.slice(0, 5) : []); setError('') }
      } catch (cause) {
        if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : '读取持续采集记录失败')
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 15000)
    return () => { abort.abort(); window.clearInterval(timer) }
  }, [revision])
  const act = async (id: string, action: 'stop' | 'continue') => {
    setPending(id)
    try {
      await apiClient.post(`/api/collection/sessions/${encodeURIComponent(id)}/${action}`, undefined, {
        silent: true,
        errorMessage: '操作失败',
      })
      setError('')
      setRevision(value => value + 1)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败') }
    finally { setPending('') }
  }
  if (!sessions.length && !error) return null
  return <section className="mt-6" aria-label="持续采集记录">
    <h3 className="text-[15px] font-semibold">持续采集记录</h3>
    {error && <p role="status" className="mt-2 text-xs text-danger">{error}</p>}
    <div className="mt-3 divide-y divide-card-border rounded-2xl border border-card-border bg-card px-5 shadow-card">{sessions.map(session => {
      const state = session.state
      const activeMinutes = Math.round((state.phase_seconds?.collecting || 0) / 60)
      const waitingMinutes = Math.round(Object.entries(state.phase_seconds || {}).reduce((sum, [phase, seconds]) => sum + (phase === 'collecting' ? 0 : seconds), 0) / 60)
      return <div key={session.id} className="break-words py-4 text-[13px] leading-6">
        <div className="flex flex-wrap justify-between gap-x-4"><span className="font-semibold">{new Date(state.started_at).toLocaleString()} · {phaseLabels[state.phase] || state.phase}</span><span>新增 <strong className="tabular-nums">{session.collected_job_ids.length}</strong> · 第 {state.round} 轮</span></div>
        <p className="text-muted">采集 {activeMinutes} 分钟 · 等待 {waitingMinutes} 分钟 · 截止 {new Date(state.deadline_at).toLocaleString()}</p>
        <div className="flex flex-wrap gap-x-4 text-muted">{Object.entries(session.city_totals || {}).map(([city, count]) => <span key={city}>{city} {count}</span>)}</div>
        {(state.manual_pending_reason || state.reason_code) && <p className={state.manual_pending_reason ? 'text-warning' : 'text-muted'}>{state.manual_pending_reason ? '待处理：' : '原因：'}{reasonLabel(state.manual_pending_reason || state.reason_code)}</p>}
        {state.next_wake_at && <p className="text-muted">最早恢复 {new Date(state.next_wake_at).toLocaleString()}</p>}
        {session.status === 'running' && <div className="mt-1 flex gap-2">
          {state.phase === 'waiting_user' && <Button size="sm" variant="secondary" disabled={Boolean(pending) || state.stop_requested} onClick={() => void act(session.id, 'continue')}><Play className="mr-1.5 h-3 w-3 fill-current" />继续采集</Button>}
          <Button size="sm" variant="secondary" disabled={Boolean(pending) || state.stop_requested} onClick={() => void act(session.id, 'stop')}><Square className="mr-1.5 h-3 w-3 fill-current" />{state.stop_requested ? '停止中' : '停止全部'}</Button>
        </div>}
      </div>
    })}</div>
  </section>
}
