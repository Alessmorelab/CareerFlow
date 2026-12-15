import { useState } from 'react'
import { Check, Copy, Download, FileText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Job } from '@/types/careerflow'
import { jobMarkdown, safeMarkdownFilename } from '@/lib/interviewHandoff'

export function InterviewPreparation({ job }: { job: Job }) {
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const [notice, setNotice] = useState('')

  let preview = ''
  let dataError = ''
  try {
    preview = jobMarkdown(job)
  } catch {
    dataError = '岗位字段格式异常，请重新读取详情。'
  }

  const copyMarkdown = async () => {
    if (dataError) return
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(preview)
      } else {
        const textarea = document.createElement('textarea')
        textarea.value = preview
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.select()
        document.execCommand('copy')
        document.body.removeChild(textarea)
      }
      setCopied(true)
      setNotice('标准 JD Markdown 已复制到剪贴板。')
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setNotice('复制失败，请尝试导出 Markdown 文件。')
    }
  }

  const download = () => {
    if (dataError) return
    try {
      const blob = new Blob([preview], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = safeMarkdownFilename(job)
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setNotice('标准 JD Markdown 文件已导出到本地。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '导出失败。')
    }
  }

  return (
    <section className="rounded-xl border border-card-border bg-surface p-4" aria-label="面试准备">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-primary" />
          <span className="text-sm font-semibold text-foreground">面试准备 · 本地 JD 导出</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={!!dataError} onClick={() => void copyMarkdown()}>
            {copied ? <Check className="mr-1.5 h-3.5 w-3.5 text-success" /> : <Copy className="mr-1.5 h-3.5 w-3.5" />}
            {copied ? '已复制' : '一键复制 JD'}
          </Button>
          <Button type="button" variant="secondary" size="sm" disabled={!!dataError} onClick={download}>
            <Download className="mr-1.5 h-3.5 w-3.5" />
            导出 Markdown
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded(value => !value)}
          >
            {expanded ? '收起预览' : '预览内容'}
          </Button>
        </div>
      </div>
      <p className="mt-2 text-xs leading-5 text-muted">
        纯本地生成标准 Markdown（仅含公司、岗位、城市、薪资、学历与 JD 原文，不含简历、密钥与聊天记录），可直接粘贴给任意本地 AI 工具准备面试。
      </p>
      {expanded && (
        <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-card-border bg-card p-3 font-mono text-xs leading-5 text-foreground">
          {dataError || preview}
        </pre>
      )}
      {notice && (
        <p className="mt-2 text-xs font-medium text-primary" role="status" aria-live="polite">
          {notice}
        </p>
      )}
    </section>
  )
}
