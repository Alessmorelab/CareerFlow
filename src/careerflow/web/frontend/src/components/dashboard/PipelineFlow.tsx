const steps = [
  { label: '采集', desc: '从招聘平台搜岗位，存进本地' },
  { label: '评分', desc: '按你的简历和偏好打分' },
  { label: '写招呼语', desc: '按岗位生成，可以改' },
  { label: '你来确认', desc: '不确认就不会发' },
  { label: '慢速投递', desc: '按频控一条条发' },
  { label: '看回复', desc: 'HR 回消息或要简历时提醒你' },
]

/** 还没有任何数据时，用一行流程说明代替空图表。 */
export function PipelineFlow() {
  return (
    <section>
      <h2 className="text-[19px] font-semibold leading-7 tracking-tight text-foreground">它是怎么工作的</h2>
      <ol className="mt-4 grid grid-cols-2 gap-x-6 gap-y-6 rounded-2xl border border-card-border bg-card p-6 shadow-card sm:grid-cols-3 lg:grid-cols-6">
        {steps.map((step, i) => (
          <li key={step.label}>
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-secondary text-[13px] font-semibold tabular-nums text-accent-foreground">
              {i + 1}
            </span>
            <div className="mt-3 text-[15px] font-semibold text-foreground">{step.label}</div>
            <p className="mt-1 text-[13px] leading-5 text-muted">{step.desc}</p>
          </li>
        ))}
      </ol>
    </section>
  )
}
