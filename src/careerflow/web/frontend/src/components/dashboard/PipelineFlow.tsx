import { Search, Bot, MessageSquare, CheckCircle, Send, Eye } from 'lucide-react'

const steps = [
  { icon: Search, label: '采集', desc: '多平台聚合' },
  { icon: Bot, label: 'AI 评分', desc: '深度匹配' },
  { icon: MessageSquare, label: '招呼语', desc: '定制生成' },
  { icon: CheckCircle, label: '人工确认', desc: '审阅把关' },
  { icon: Send, label: '低频投递', desc: '风控安全' },
  { icon: Eye, label: '回复监测', desc: '跟进简历' },
]

export function PipelineFlow() {
  return (
    <div className="rounded-2xl border border-card-border bg-surface p-6">
      <h3 className="mb-4 text-sm font-bold text-foreground">CareerFlow 智能求职工作流</h3>
      <div className="grid grid-cols-3 gap-x-3 gap-y-5 lg:grid-cols-6">
        {steps.map((step, i) => (
          <div key={step.label} className="relative min-w-0">
            <div className="flex flex-col items-center">
              <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl border border-card-border bg-card shadow-sm transition-all hover:border-primary/50 hover:shadow-md">
                <step.icon className="h-5 w-5 text-primary" />
              </div>
              <span className="text-xs font-bold text-foreground">{step.label}</span>
              <span className="mt-0.5 text-[10px] text-muted">{step.desc}</span>
            </div>
            {i < steps.length - 1 && (
              <div className="absolute left-[calc(50%+28px)] right-[calc(-50%+16px)] top-6 hidden h-px bg-card-border lg:block" />
            )}
          </div>
        ))}
      </div>
      <p className="mt-4 text-xs text-muted">
        可在上方按需启动全流程、单独采集或单独监测；所有关键投递均需人工确认后执行。
      </p>
    </div>
  )
}
