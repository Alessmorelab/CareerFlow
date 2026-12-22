import { RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getStatusLabel } from '@/lib/status'
import type { Job } from '@/hooks/useDashboard'

interface RecycleBinPanelProps {
  jobs: Job[]
  selectedIds: string[]
  loading: boolean
  onToggleSelected: (id: string) => void
  onSelectAll: (ids: string[]) => void
  onRestore: (ids: string[]) => void
  onPermanentDelete: (ids: string[]) => void
}

/** 数据库里的时间是不带时区的世界时，转成本机时间再显示。 */
function formatDeletedAt(value: string | null | undefined): string {
  if (!value) return '-'
  const parsed = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value)
  if (Number.isNaN(parsed.getTime())) return value
  return parsed.toLocaleString('zh-CN', {
    hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

export function RecycleBinPanel({
  jobs,
  selectedIds,
  loading,
  onToggleSelected,
  onSelectAll,
  onRestore,
  onPermanentDelete,
}: RecycleBinPanelProps) {
  const allSelected = jobs.length > 0 && jobs.every(job => selectedIds.includes(job.id))
  return (
    <div className="rounded-2xl border border-card-border bg-card p-5 shadow-card md:p-6">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-[19px] font-semibold leading-7 tracking-tight">回收站</h2>
          <p className="mt-1 text-sm text-muted">保留岗位状态、评分、招呼语和历史；恢复后也不会自动启动评分或投递。</p>
        </div>
        <span className="rounded-full bg-surface-muted px-3 py-1 text-[13px] font-medium text-foreground">{jobs.length} 条</span>
      </div>
      {loading ? <div className="rounded-xl bg-surface p-8 text-center text-sm text-muted">正在读取回收站...</div> : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
            <Button variant="secondary" size="sm" disabled={!jobs.length} onClick={() => onSelectAll(allSelected ? [] : jobs.map(job => job.id))}>{allSelected ? '取消全选' : '全选回收站'}</Button>
            <span className="px-1 text-sm text-muted">已选择 {selectedIds.length} 条</span>
            <Button variant="secondary" size="sm" disabled={!selectedIds.length} onClick={() => onRestore(selectedIds)}><RotateCcw className="mr-1 h-3 w-3" />批量恢复</Button>
            <Button variant="destructive" size="sm" disabled={!selectedIds.length} onClick={() => onPermanentDelete(selectedIds)}><Trash2 className="mr-1 h-3 w-3" />永久删除</Button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-card-border">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-card-border bg-surface text-xs text-muted [&>th]:font-normal"><th className="w-10 px-3 py-3">选</th><th className="px-4 py-3 text-left">公司</th><th className="px-4 py-3 text-left">职位</th><th className="px-4 py-3 text-left">原状态</th><th className="px-4 py-3 text-left">删除时间</th><th className="px-4 py-3 text-right">操作</th></tr></thead>
              <tbody>
                {jobs.map(job => <tr key={job.id} className="border-b border-card-border last:border-b-0"><td className="px-3 py-3 text-center"><input type="checkbox" checked={selectedIds.includes(job.id)} onChange={() => onToggleSelected(job.id)} aria-label={`选择 ${job.company} ${job.title}`} className="h-[18px] w-[18px]" /></td><td className="px-4 py-3 font-medium">{job.company}</td><td className="px-4 py-3">{job.title}</td><td className="px-4 py-3 text-muted">{getStatusLabel(job.status)}</td><td className="px-4 py-3 text-xs tabular-nums text-muted">{formatDeletedAt(job.deleted_at)}</td><td className="px-4 py-3 text-right"><Button variant="secondary" size="sm" onClick={() => onRestore([job.id])}>恢复</Button><Button className="ml-1 text-danger-strong hover:bg-danger-soft hover:text-danger-strong" variant="ghost" size="sm" onClick={() => onPermanentDelete([job.id])}>永久删除</Button></td></tr>)}
                {!jobs.length && <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-muted">回收站为空</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
