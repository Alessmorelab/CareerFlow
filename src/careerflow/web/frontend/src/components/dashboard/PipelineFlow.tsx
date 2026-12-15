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
      <h2 className="text-[15px] font-semibold text-foreground">它是怎么工作的</h2>
      <ol className="mt-3 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
        {steps.map((step, i) => (
          <li key={step.label} className="border-t-2 border-card-border pt-2.5 first:border-primary">
            <div className="text-sm font-semibold text-foreground">
              <span className="mr-1.5 tabular-nums text-muted">{i + 1}</span>
              {step.label}
            </div>
            <p className="mt-0.5 text-[13px] leading-5 text-muted">{step.desc}</p>
          </li>
        ))}
      </ol>
    </section>
  )
}
