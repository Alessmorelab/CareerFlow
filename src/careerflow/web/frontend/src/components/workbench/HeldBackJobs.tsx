import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { getPlatformBadgeClassName, getPlatformShortLabel } from '@/lib/platforms'
import { scoreCapLabel } from '@/lib/scoreTrace'
import type { HeldBackJob } from '@/types/careerflow'

const COLLAPSED_COUNT = 5

interface HeldBackJobsProps {
  jobs: HeldBackJob[]
  busyIds: Set<string>
  onDecide: (job: HeldBackJob, accept: boolean) => void
  onDetail: (job: HeldBackJob) => void
}

/** Jobs that only missed the threshold because the resume does not mention a hard requirement. */
export function HeldBackJobs({ jobs, busyIds, onDecide, onDetail }: HeldBackJobsProps) {
  const [expanded, setExpanded] = useState(false)
  if (!jobs.length) return null
  const visible = expanded ? jobs : jobs.slice(0, COLLAPSED_COUNT)

  return (
    <section aria-label="高分但被压分">
      <div className="mb-4">
        <h2 className="flex items-baseline gap-2 text-[19px] font-semibold leading-7 tracking-tight text-foreground">
          高分但被压分
          <span className="text-sm font-normal tabular-nums text-muted">{jobs.length}</span>
        </h2>
        <p className="mt-0.5 text-sm text-muted">
          原始分达标，但简历里没找到岗位要求的某些条件，分数被压低了。你其实符合就加入待确认，不合适就跳过。
        </p>
      </div>
      <ul className="divide-y divide-card-border rounded-2xl border border-card-border bg-card shadow-card">
        {visible.map(job => {
          const busy = busyIds.has(job.id)
          return (
            <li
              key={job.id}
              className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-4 gap-y-3 px-5 py-5 md:grid-cols-[4.5rem_minmax(0,1fr)_auto]"
            >
              <div className="text-right tabular-nums" title={`原始分 ${job.raw_score}，压分后 ${job.score}`}>
                <div className="text-[26px] font-semibold leading-8 tracking-tight text-foreground">{job.raw_score}</div>
                <div className="text-xs text-muted">压到 {job.score}</div>
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-[15px] font-semibold text-foreground">{job.title}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${getPlatformBadgeClassName(job.source_platform)}`}
                  >
                    {getPlatformShortLabel(job.source_platform)}
                  </span>
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 text-[13px] text-muted">
                  <span className="text-foreground">{job.company}</span>
                  {[job.city, job.salary].filter(Boolean).map(item => (
                    <span key={item}>{item}</span>
                  ))}
                </div>
                <p className="mt-2 text-[13px] font-medium text-warning-strong">
                  {job.score_caps.map(scoreCapLabel).join('；')}
                </p>
                {job.hard_gaps.length > 0 && (
                  <ul className="mt-1 max-w-[72ch] list-disc space-y-0.5 pl-4 text-[13px] leading-5 text-muted">
                    {job.hard_gaps.map(gap => (
                      <li key={gap}>{gap}</li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="col-start-2 flex flex-wrap items-start gap-1.5 md:col-start-auto md:justify-end">
                <Button size="sm" disabled={busy} onClick={() => onDecide(job, true)}>
                  我符合，加入待确认
                </Button>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => onDecide(job, false)}>
                  跳过
                </Button>
                <Button variant="ghost" size="sm" onClick={() => onDetail(job)}>
                  详情
                </Button>
              </div>
            </li>
          )
        })}
      </ul>
      {jobs.length > COLLAPSED_COUNT && (
        <Button className="mt-3" variant="ghost" size="sm" onClick={() => setExpanded(value => !value)}>
          {expanded ? '收起' : `显示全部 ${jobs.length} 个`}
        </Button>
      )}
    </section>
  )
}
