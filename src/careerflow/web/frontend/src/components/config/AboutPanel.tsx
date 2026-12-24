import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { confirmAction, toast } from '@/store/useAppStore'
import type { AboutInfo } from '@/types/careerflow'

function Row({ title, detail, children }: { title: string; detail: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-surface px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-foreground">{title}</div>
        <p className="mt-0.5 text-xs leading-5 text-muted">{detail}</p>
      </div>
      {children}
    </div>
  )
}

export function AboutPanel() {
  const [busy, setBusy] = useState('')
  const [stopped, setStopped] = useState(false)
  const { data } = useQuery({
    queryKey: queryKeys.about,
    queryFn: () => apiClient.get<AboutInfo>('/api/about', { silent: true }),
  })

  const download = async (path: string, label: string) => {
    setBusy(path)
    try {
      const response = await fetch(path, { cache: 'no-store' })
      if (!response.ok) {
        const body = await response.json().catch(() => null)
        throw new Error(body?.error || '请稍后重试')
      }
      const name = /filename=([^;]+)/.exec(response.headers.get('Content-Disposition') || '')?.[1] || 'careerflow'
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      toast.success(`${label}已下载`, name)
    } catch (err) {
      toast.error(`${label}下载失败`, err instanceof Error ? err.message : undefined)
    } finally {
      setBusy('')
    }
  }

  const shutdown = async () => {
    const confirmed = await confirmAction({
      title: '退出 CareerFlow',
      description: '工作台会停止运行，数据都会保留。下次用启动程序或 careerflow start 重新打开。',
      confirmText: '退出',
      variant: 'danger',
    })
    if (!confirmed) return
    setBusy('shutdown')
    try {
      await apiClient.post('/api/shutdown', undefined, { silent: true, errorMessage: '退出失败' })
      setStopped(true)
    } catch (err) {
      toast.error('没有退出', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>数据与备份</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <Row
            title="备份"
            detail="岗位、投递记录、设置和简历打包成一个文件，不含 API Key。恢复时运行 careerflow restore 加上文件路径。"
          >
            <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void download('/api/backup', '备份')}>
              {busy === '/api/backup' ? '正在打包…' : '下载备份'}
            </Button>
          </Row>
          <Row
            title="诊断信息"
            detail="遇到问题时附在反馈里：版本、运行环境和最近的错误，不含简历、岗位、聊天内容和密钥。"
          >
            <Button
              size="sm"
              variant="secondary"
              disabled={Boolean(busy)}
              onClick={() => void download('/api/diagnostics/report', '诊断信息')}
            >
              下载诊断信息
            </Button>
          </Row>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>关于</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <dl className="grid gap-x-6 gap-y-2 px-1 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="text-muted">版本</dt>
            <dd className="text-foreground">{data?.version ?? '—'}</dd>
            <dt className="text-muted">数据位置</dt>
            <dd className="break-all text-foreground">{data?.data_dir ?? '—'}</dd>
            <dt className="text-muted">运行日志</dt>
            <dd className="break-all text-foreground">{data?.log_path ?? '—'}</dd>
          </dl>
          <Row title="退出 CareerFlow" detail="关闭网页不会停止工作台，后台任务会继续。不用时可以在这里完全退出。">
            <Button size="sm" variant="secondary" disabled={Boolean(busy) || stopped} onClick={() => void shutdown()}>
              {stopped ? '已退出' : busy === 'shutdown' ? '正在退出…' : '退出'}
            </Button>
          </Row>
          {stopped && (
            <p role="status" className="px-1 text-[13px] text-muted">工作台已经停止，可以关闭这个页面了。</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
