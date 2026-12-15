import type { Job } from '@/types/careerflow'

type Props = {
  job: Pick<Job, 'outsourcing_level' | 'outsourcing_matches'>
}

/** The same evidence hint is visible wherever the user reviews a job. */
export function OutsourcingBadge({ job }: Props) {
  const level = job.outsourcing_level
  if (level !== 'confirmed' && level !== 'suspected') return null
  const label = level === 'confirmed' ? '外包' : '疑似外包'
  const matches = Array.isArray(job.outsourcing_matches)
    ? job.outsourcing_matches.filter((match): match is string => typeof match === 'string')
    : []
  const evidence = matches.length ? `命中：${matches.join('、')}` : '请核对岗位说明及雇佣关系'
  return (
    <span
      className={`inline-flex shrink-0 rounded-[3px] border px-2 py-0.5 text-[11px] font-semibold ${
        level === 'confirmed'
          ? 'border-danger-border bg-danger-soft text-danger-strong'
          : 'border-warning-border bg-warning-soft text-warning-strong'
      }`}
      title={`${evidence}。规则提示，请人工核实。`}
      aria-label={`${label}；${evidence}`}
    >
      {label}
    </span>
  )
}
