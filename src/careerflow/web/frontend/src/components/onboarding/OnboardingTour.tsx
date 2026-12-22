import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ArrowLeft, ArrowRight, X } from 'lucide-react'

export const START_ONBOARDING_EVENT = 'careerflow:start-onboarding'

type TourStep = {
  route: string
  target: string
  title: string
  body: string
  click: boolean
  waitForSave?: boolean
  placement?: 'above'
  scroll?: false
}

const steps: TourStep[] = [
  {
    route: '/workbench',
    target: 'nav-settings',
    title: '找到系统配置入口',
    body: '点击左侧“系统配置”，我们从简历、采集与 AI 模型设置开始。',
    click: true,
  },
  {
    route: '/settings',
    target: 'resume-upload',
    title: '上传个人简历',
    body: '在高亮区域点击或拖入简历（支持 .md / .docx / .pdf）。已有简历可直接进入下一步。',
    click: false,
  },
  {
    route: '/settings',
    target: 'tab-platforms',
    title: '进入平台采集设置',
    body: '点击“平台采集”标签页，配置搜索关键词与目标城市。',
    click: true,
  },
  {
    route: '/settings',
    target: 'search-keywords',
    title: '填写搜索关键词',
    body: '在已启用平台的搜索关键词中输入目标岗位并按回车确认。',
    click: false,
  },
  {
    route: '/settings',
    target: 'tab-ai',
    title: '打开 AI 服务与模型',
    body: '点击“AI 服务与模型”标签页，配置 AI 服务商、模型与 API Key。',
    click: true,
  },
  {
    route: '/settings',
    target: 'ai-fields',
    title: '连接 AI 服务',
    body: '选择服务商并填写模型与 API Key；如果已通过环境变量配置，可保留输入框为空。',
    click: false,
    placement: 'above',
  },
  {
    route: '/settings',
    target: 'config-save',
    title: '保存配置',
    body: '有未保存更改时点击高亮的“保存配置”按钮。按钮恢复禁用表示保存完成。',
    click: false,
    waitForSave: true,
    scroll: false,
  },
  {
    route: '/settings',
    target: 'nav-workbench',
    title: '返回工作台',
    body: '点击左侧“工作台”，继续运行启动前环境预检。',
    click: true,
  },
  {
    route: '/workbench',
    target: 'check-preflight',
    title: '运行全流程预检',
    body: '点击高亮按钮检查本地 Chrome 调试连接、登录态与 AI 服务连通性。',
    click: true,
  },
]

type Highlight = { x: number; y: number; width: number; height: number }

export function OnboardingTour() {
  const [index, setIndex] = useState<number | null>(null)
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const [savePending, setSavePending] = useState(false)
  const [viewport, setViewport] = useState({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  })
  const location = useLocation()
  const navigate = useNavigate()
  const step = index === null ? null : steps[index]

  useEffect(() => {
    const start = () => setIndex(0)
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIndex(null)
    }
    window.addEventListener(START_ONBOARDING_EVENT, start)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener(START_ONBOARDING_EVENT, start)
      window.removeEventListener('keydown', escape)
    }
  }, [])

  useEffect(() => {
    if (!step) return
    let target: HTMLElement | null = null
    let resizeObserver: ResizeObserver | undefined
    let lookupObserver: MutationObserver | undefined

    const measure = () => {
      if (!target) return
      const bounds = target.getBoundingClientRect()
      const x = Math.max(6, bounds.left - 6)
      const y = Math.max(6, bounds.top - 6)
      const width = Math.max(12, Math.min(bounds.right + 6, window.innerWidth - 6) - x)
      const height = Math.max(12, Math.min(bounds.bottom + 6, window.innerHeight - 6) - y)
      setHighlight(previous =>
        previous?.x === x && previous.y === y && previous.width === width && previous.height === height
          ? previous
          : { x, y, width, height },
      )
      setViewport({ width: window.innerWidth, height: window.innerHeight })
      if (step.waitForSave) {
        setSavePending(!(target as HTMLButtonElement).disabled || target.textContent?.includes('保存中') === true)
      }
    }

    const locate = () => {
      if (location.pathname !== step.route) return
      target = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`)
      if (!target) return
      lookupObserver?.disconnect()
      if (step.scroll !== false) target.scrollIntoView({ block: 'center', behavior: 'auto' })
      measure()
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(measure)
        resizeObserver.observe(target)
      }
      if (step.waitForSave) {
        lookupObserver = new MutationObserver(measure)
        lookupObserver.observe(target, { attributes: true, attributeFilter: ['disabled'], childList: true, subtree: true })
      }
    }

    setHighlight(null)
    locate()
    if (!target) {
      lookupObserver = new MutationObserver(locate)
      lookupObserver.observe(document.body, { childList: true, subtree: true })
    }
    window.addEventListener('scroll', measure, true)
    window.addEventListener('resize', measure)
    return () => {
      lookupObserver?.disconnect()
      resizeObserver?.disconnect()
      window.removeEventListener('scroll', measure, true)
      window.removeEventListener('resize', measure)
    }
  }, [index, location.pathname, step])

  useEffect(() => {
    if (!step?.click || !highlight) return
    const onClick = (event: MouseEvent) => {
      const target = document.querySelector(`[data-tour="${step.target}"]`)
      if (target?.contains(event.target as Node)) {
        setIndex(current => (current === null ? null : current + 1 < steps.length ? current + 1 : null))
      }
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [highlight, step])

  if (!step || index === null) return null
  const next = () => setIndex(index + 1 < steps.length ? index + 1 : null)
  const tooltipWidth = Math.min(340, viewport.width - 24)
  const tooltipLeft = highlight ? Math.max(12, Math.min(highlight.x, viewport.width - tooltipWidth - 12)) : 12
  const tooltipTop = highlight
    ? step.placement !== 'above' && highlight.y + highlight.height + 220 < viewport.height
      ? highlight.y + highlight.height + 12
      : Math.max(12, highlight.y - 212)
    : Math.max(12, viewport.height / 2 - 110)
  // 镂空的圆角要和下面描边框的 rounded-xl（14px）一致，否则四角会露出直角。
  const r = highlight ? Math.min(14, highlight.width / 2, highlight.height / 2) : 0
  const hole = highlight
    ? `M${highlight.x + r} ${highlight.y}h${highlight.width - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${highlight.height - 2 * r}a${r} ${r} 0 0 1 -${r} ${r}h-${highlight.width - 2 * r}a${r} ${r} 0 0 1 -${r} -${r}v-${highlight.height - 2 * r}a${r} ${r} 0 0 1 ${r} -${r}z`
    : ''

  return (
    <>
      <svg
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-50 h-full w-full"
        viewBox={`0 0 ${viewport.width} ${viewport.height}`}
        preserveAspectRatio="none"
      >
        <path
          d={`M0 0H${viewport.width}V${viewport.height}H0z ${hole}`}
          fill="rgba(0, 0, 0, 0.5)"
          fillRule="evenodd"
        />
      </svg>
      {highlight && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-[51] rounded-xl border-2 border-primary"
          style={{ left: highlight.x, top: highlight.y, width: highlight.width, height: highlight.height }}
        />
      )}
      <div
        role="dialog"
        aria-label="交互引导"
        className="fixed z-[52] rounded-2xl border border-card-border bg-popover p-5 text-foreground shadow-sheet"
        style={{ top: tooltipTop, left: tooltipLeft, width: tooltipWidth }}
      >
        <div className="flex items-start justify-between gap-3">
          <span className="text-xs tabular-nums text-muted">
            快速上手 · {index + 1}/{steps.length}
          </span>
          <button
            type="button"
            onClick={() => setIndex(null)}
            aria-label="退出引导"
            className="-mr-1.5 -mt-1.5 rounded-full p-1.5 text-muted transition-colors hover:bg-foreground/[0.07] hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <h2 className="mt-1 text-[17px] font-semibold">{step.title}</h2>
        <p className="mt-2 text-sm leading-6 text-muted">{step.body}</p>
        {!highlight && (
          <p className="mt-2 text-xs text-warning">
            当前步骤不在此页。
            <button type="button" className="ml-1 font-semibold underline" onClick={() => navigate(step.route)}>
              前往当前步骤
            </button>
          </p>
        )}
        <div className="mt-5 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setIndex(Math.max(0, index - 1))}
            disabled={index === 0}
            className="inline-flex items-center gap-1 text-[13px] text-muted transition-colors hover:text-foreground disabled:opacity-40"
          >
            <ArrowLeft className="h-3 w-3" />
            上一步
          </button>
          {step.click ? (
            <span className="text-[13px] font-medium text-primary">请点击高亮位置</span>
          ) : (
            <button
              type="button"
              onClick={next}
              disabled={step.waitForSave && savePending}
              className="inline-flex items-center gap-1 rounded-full bg-primary-solid px-4 py-1.5 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              下一步
              <ArrowRight className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
    </>
  )
}
