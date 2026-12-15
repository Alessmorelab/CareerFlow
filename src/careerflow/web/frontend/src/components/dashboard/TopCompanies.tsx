import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import type { TopCompany } from '@/hooks/useDashboard'

interface TopCompaniesProps {
  data: TopCompany[]
}

export function TopCompanies({ data }: TopCompaniesProps) {
  if (!data.length) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="font-semibold text-foreground">评分最高的公司</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted">采集并评分之后，这里会列出平均分最高的公司。</p>
        </CardContent>
      </Card>
    )
  }

  const maxScore = Math.max(...data.map(d => d.avg_score))

  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-semibold text-foreground">评分最高的公司</CardTitle>
      </CardHeader>
      <CardContent className="p-4 pt-0">
        <div className="space-y-3">
          {data.map((company, i) => (
            <div key={i} className="flex items-center gap-3">
              <span className="w-4 text-xs tabular-nums text-muted">{i + 1}</span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-sm font-semibold text-foreground truncate max-w-[140px]">{company.company}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted">{company.job_count} 岗</span>
                    <span className="text-sm font-semibold tabular-nums text-primary">{company.avg_score}</span>
                  </div>
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-surface-muted">
                  <div
                    className="h-full bg-primary"
                    style={{ width: `${(company.avg_score / maxScore) * 100}%` }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
