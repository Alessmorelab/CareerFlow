import { useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Info,
  Loader2,
  MessageCircle,
  MessageSquareText,
  RefreshCw,
  User,
  XCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { parseHistoryDetail } from '@/lib/historyDetail'
import { getActionLabel } from '@/lib/status'
import { PLATFORM_SHORT_LABELS } from '@/lib/platforms'
import { confirmAction, toast } from '@/store/useAppStore'
import type {
  HistoryCategory,
  HistoryItem,
  HistoryMessage,
  MessageSender,
  PaginatedHistoryResponse,
} from '@/types/careerflow'

const PAGE_SIZE = 20

const CATEGORY_TABS: Array<{ key: HistoryCategory; label: string; emptyHint: string }> = [
  { key: 'pending_reply', label: '待处理', emptyHint: '当前暂无待处理的 HR 消息或建议回复。' },
  { key: 'resume_request', label: '简历请求', emptyHint: '当前暂无 HR 简历请求记录。' },
  { key: 'follow_up', label: '自动跟进', emptyHint: '暂无自动跟进记录。' },
  { key: 'replied', label: '已回复', emptyHint: '暂无已回复会话记录。' },
  { key: 'all', label: '全部记录', emptyHint: '暂无沟通与监测记录。' },
]

const VALID_CATEGORIES = new Set<HistoryCategory>(CATEGORY_TABS.map(tab => tab.key))

function normalizeSender(raw: unknown): MessageSender {
  if (raw === 'hr' || raw === 'me' || raw === 'ai' || raw === 'system') {
    return raw
  }
  return 'system'
}

export function extractConversationMessages(item: HistoryItem): HistoryMessage[] {
  // 1. Prefer contract v1.0 structured `messages[]` with explicit sender enum
  if (Array.isArray(item.messages) && item.messages.length > 0) {
    return item.messages
      .filter(msg => typeof msg?.text === 'string' && msg.text.trim().length > 0)
      .map(msg => ({
        sender: normalizeSender(msg.sender),
        text: msg.text.trim(),
        timestamp: msg.timestamp || msg.time,
      }))
  }

  // 2. Graceful fallback to legacy `detail_payload` while strictly preserving `me` vs `ai` vs `hr` vs `system`
  const parsed = parseHistoryDetail(item)
  const messages: HistoryMessage[] = []
  const pushUnique = (sender: MessageSender, text: string, timestamp?: string) => {
    const cleaned = text.trim()
    if (!cleaned) return
    const last = messages[messages.length - 1]
    if (last && last.sender === sender && last.text === cleaned) return
    messages.push({ sender, text: cleaned, timestamp })
  }

  for (const msg of parsed.conversationTail) {
    pushUnique(normalizeSender(msg.sender), msg.text, msg.time)
  }

  if (parsed.hrQuestion && !messages.some(m => m.sender === 'hr' && m.text === parsed.hrQuestion.trim())) {
    pushUnique('hr', parsed.hrQuestion)
  }

  if (item.action === 'auto_replied' && parsed.aiReply) {
    pushUnique('ai', parsed.aiReply)
  } else if (item.action === 'replied' && parsed.aiReply) {
    const sender: MessageSender = item.sender ? normalizeSender(item.sender) : 'me'
    pushUnique(sender, parsed.aiReply)
  }

  if (parsed.systemReason) {
    pushUnique('system', parsed.systemReason)
  }

  if (!messages.length && item.detail && item.action !== 'reply_pending') {
    const fallbackSender: MessageSender = item.sender
      ? normalizeSender(item.sender)
      : item.action === 'hr_reply_detected'
        ? 'hr'
        : item.action === 'auto_replied'
          ? 'ai'
          : item.action === 'resume_failed'
            ? 'system'
            : 'system'
    pushUnique(fallbackSender, item.detail.replace(/^HR回复:\s*/, ''), item.created_at)
  }

  return messages
}

function safeExternalUrl(value: string | undefined, platform: string) {
  if (!value) return ''
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return ''
    const allowedDomain =
      platform === 'zhilian'
        ? 'zhaopin.com'
        : platform === '51job'
          ? '51job.com'
          : platform === 'liepin'
            ? 'liepin.com'
            : ''
    if (!allowedDomain) return ''
    return url.hostname === allowedDomain || url.hostname.endsWith(`.${allowedDomain}`) ? url.href : ''
  } catch {
    return ''
  }
}

export default function OutreachPage() {
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const rawCategory = searchParams.get('category') as HistoryCategory | null
  const category: HistoryCategory =
    rawCategory && VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'pending_reply'
  const rawPage = Number.parseInt(searchParams.get('page') || '1', 10)
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage - 1 : 0

  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({})
  const [busyActions, setBusyActions] = useState<Set<string>>(new Set())

  const isActionBusy = useCallback(
    (itemId: number, action: string) => busyActions.has(`${itemId}:${action}`),
    [busyActions],
  )

  const runItemAction = useCallback(
    async (itemId: number, action: string, fn: () => Promise<void>) => {
      const key = `${itemId}:${action}`
      if (busyActions.has(key)) return
      setBusyActions(prev => {
        const next = new Set(prev)
        next.add(key)
        return next
      })
      try {
        await fn()
      } finally {
        setBusyActions(prev => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      }
    },
    [busyActions],
  )

  const offset = page * PAGE_SIZE
  const historyQuery = useQuery<PaginatedHistoryResponse>({
    queryKey: queryKeys.history({ category, limit: PAGE_SIZE, offset }),
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const params = new URLSearchParams({
        category,
        limit: String(PAGE_SIZE),
        offset: String(offset),
      })
      const data = await apiClient.get<PaginatedHistoryResponse | HistoryItem[]>(
        `/api/history?${params.toString()}`,
        { silent: true, errorMessage: '读取沟通历史失败' },
      )
      if (Array.isArray(data)) {
        return {
          items: data,
          total: data.length,
          limit: PAGE_SIZE,
          offset,
        }
      }
      return {
        items: Array.isArray(data?.items) ? data.items : [],
        total: Number(data?.total) || 0,
        limit: Number(data?.limit) || PAGE_SIZE,
        offset: Number(data?.offset) || offset,
      }
    },
    refetchInterval: 10000,
  })

  const items = historyQuery.data?.items ?? []
  const total = historyQuery.data?.total ?? 0
  const limit = historyQuery.data?.limit ?? PAGE_SIZE
  const totalPages = Math.max(1, Math.ceil(total / limit))

  const updateRoute = (nextCategory: HistoryCategory, nextPage: number) => {
    const next = new URLSearchParams()
    if (nextCategory !== 'pending_reply') next.set('category', nextCategory)
    if (nextPage > 0) next.set('page', String(nextPage + 1))
    setSearchParams(next, { replace: true })
  }

  const invalidateOutreach = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.historyRoot }),
      queryClient.invalidateQueries({ queryKey: queryKeys.unresolvedRepliesCount }),
    ])
  }

  const draftFor = (item: HistoryItem) => {
    const parsed = parseHistoryDetail(item)
    return replyDrafts[item.id] ?? parsed.aiReply ?? item.detail ?? ''
  }

  const handleOpenChat = (item: HistoryItem) => {
    const platform = item.platform || item.source_platform || 'boss'
    if (platform !== 'boss') {
      const targetUrl = safeExternalUrl(item.url, platform)
      if (targetUrl) window.open(targetUrl, '_blank', 'noopener,noreferrer')
      return
    }
    void runItemAction(item.id, 'open-chat', async () => {
      try {
        await apiClient.post(`/api/history/${item.id}/open-chat`, undefined, {
          silent: true,
          errorMessage: '聊天定位失败',
        })
        toast.success('已在 BOSS 直聘中定位到该对话')
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '聊天定位失败')
      }
    })
  }

  const handlePrepareReply = (item: HistoryItem) => {
    void runItemAction(item.id, 'prepare-reply', async () => {
      try {
        const data = await apiClient.post<{ already_processed?: boolean }>(
          `/api/history/${item.id}/prepare-reply`,
          undefined,
          { silent: true, errorMessage: '读取完整对话失败' },
        )
        await invalidateOutreach()
        toast.success(
          data?.already_processed ? '该消息此前已处理' : '已读取完整对话并生成 AI 回复建议',
        )
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '读取完整对话失败')
      }
    })
  }

  const handleSendReply = (item: HistoryItem) => {
    const message = draftFor(item).trim()
    if (!message) {
      toast.warning('回复内容不能为空')
      return
    }
    void runItemAction(item.id, 'reply', async () => {
      try {
        await apiClient.post(
          `/api/history/${item.id}/reply`,
          { message },
          { silent: true, errorMessage: '发送回复失败' },
        )
        await invalidateOutreach()
        toast.success('回复已提交记录')
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '发送回复失败')
      }
    })
  }

  const handleDismissReply = async (item: HistoryItem) => {
    const confirmed = await confirmAction({
      title: '放弃待回复建议',
      description: '确定放弃这条待回复建议吗？放弃后不会发送消息，也不会把岗位标记为已拒绝。',
      confirmText: '确认放弃',
      variant: 'danger',
    })
    if (!confirmed) return
    await runItemAction(item.id, 'dismiss', async () => {
      try {
        await apiClient.post(`/api/history/${item.id}/dismiss`, undefined, {
          silent: true,
          errorMessage: '放弃失败',
        })
        await invalidateOutreach()
        toast.success('已放弃该条待回复建议')
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '放弃失败')
      }
    })
  }

  const handleRetryResume = async (item: HistoryItem) => {
    const confirmed = await confirmAction({
      title: '重试生成定制简历',
      description: '确定重新生成这份定制简历吗？需要 AI 服务与本地 Chrome 环境正常。',
      confirmText: '重新生成',
    })
    if (!confirmed) return
    await runItemAction(item.id, 'resume-retry', async () => {
      try {
        await apiClient.post(`/api/history/${item.id}/resume-retry`, undefined, {
          silent: true,
          errorMessage: '重试生成简历失败',
        })
        await invalidateOutreach()
        toast.success('定制简历已重新生成', '可下载发送给 HR 或在工作台处理。')
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '重试生成失败')
      }
    })
  }

  const handleDismissResumeFailure = async (item: HistoryItem) => {
    const confirmed = await confirmAction({
      title: '忽略简历生成失败记录',
      description: '确定忽略这条简历生成失败记录吗？忽略后将不再出现在待处理列表中。',
      confirmText: '确认忽略',
      variant: 'danger',
    })
    if (!confirmed) return
    await runItemAction(item.id, 'resume-dismiss', async () => {
      try {
        await apiClient.post(`/api/history/${item.id}/resume-dismiss`, undefined, {
          silent: true,
          errorMessage: '忽略失败',
        })
        await invalidateOutreach()
        toast.success('已忽略该条简历失败记录')
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '忽略失败')
      }
    })
  }

  const currentTabMeta = useMemo(
    () => CATEGORY_TABS.find(tab => tab.key === category) || CATEGORY_TABS[0],
    [category],
  )

  const rangeStart = total === 0 ? 0 : offset + 1
  const rangeEnd = Math.min(total, offset + items.length)

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      {/* Header Card */}
      <div className="rounded-2xl border border-card-border bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-secondary text-primary">
              <MessageSquareText className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-foreground">沟通与监测中心</h2>
              <p className="text-xs text-muted">
                集中处理 HR 回复建议、定制简历请求与自动跟进记录（仅 BOSS 支持自动监测与定位聊天）
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-muted">
              {historyQuery.dataUpdatedAt
                ? `更新于 ${new Date(historyQuery.dataUpdatedAt).toLocaleTimeString('zh-CN', { hour12: false })}`
                : '读取中…'}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={historyQuery.isFetching}
              onClick={() => void invalidateOutreach()}
            >
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${historyQuery.isFetching ? 'animate-spin' : ''}`} />
              刷新
            </Button>
          </div>
        </div>

        {/* Category Tabs */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-card-border pt-4">
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="沟通记录分类">
            {CATEGORY_TABS.map(tab => {
              const active = category === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => updateRoute(tab.key, 0)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'border border-card-border bg-surface text-muted hover:border-primary/40 hover:text-foreground'
                  }`}
                >
                  {tab.label}
                  {active && <span className="ml-1.5 opacity-85">({total})</span>}
                </button>
              )
            })}
          </div>
          <div className="text-xs text-muted">
            {total > 0 ? `显示第 ${rangeStart}-${rangeEnd} 条，共 ${total} 条` : '共 0 条'}
          </div>
        </div>
      </div>

      {historyQuery.isError && (
        <div role="alert" className="rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger">
          {historyQuery.error instanceof Error ? historyQuery.error.message : '加载沟通记录失败'}
        </div>
      )}

      {/* Records List */}
      {historyQuery.isLoading ? (
        <div className="rounded-2xl border border-card-border bg-card p-10 text-center text-sm text-muted">
          正在加载沟通与监测记录…
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-card-border bg-card p-10 text-center text-sm text-muted">
          {currentTabMeta.emptyHint}
        </div>
      ) : (
        <div className="space-y-3">
          {items.map(item => {
            const platform = item.platform || item.source_platform || 'boss'
            const jobTitle = item.job_title || item.title || '岗位记录'
            const canReply = item.action === 'reply_pending'
            const isDetected = item.action === 'hr_reply_detected'
            const isResumeFailure = item.action === 'resume_failed'
            const isResumeRequest = item.action === 'needs_resume'
            const isFollowUp = item.action === 'follow_up_sent'
            const messages = extractConversationMessages(item)
            const targetUrl = safeExternalUrl(item.url, platform)
            const canOpenChat = platform === 'boss' ? Boolean(item.id) : Boolean(targetUrl)

            const openChatBusy = isActionBusy(item.id, 'open-chat')
            const prepareBusy = isActionBusy(item.id, 'prepare-reply')
            const replyBusy = isActionBusy(item.id, 'reply')
            const dismissBusy = isActionBusy(item.id, 'dismiss')
            const retryResumeBusy = isActionBusy(item.id, 'resume-retry')
            const dismissResumeBusy = isActionBusy(item.id, 'resume-dismiss')

            return (
              <article
                key={item.id}
                className="rounded-2xl border border-card-border bg-card p-4 shadow-sm"
              >
                <div className="grid gap-4 lg:grid-cols-[1fr_180px]">
                  {/* Main Conversation Content */}
                  <div className="min-w-0 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-bold text-foreground">
                        {item.company || '未知公司'} · {jobTitle}
                      </h3>
                      <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-bold text-primary">
                        {PLATFORM_SHORT_LABELS[platform] || platform}
                      </span>
                      <Badge variant={item.action as any}>{getActionLabel(item.action)}</Badge>
                      {item.hr_name && (
                        <span className="text-xs text-muted">HR：{item.hr_name}</span>
                      )}
                      <time className="ml-auto text-xs text-muted" dateTime={item.created_at}>
                        {item.created_at}
                      </time>
                    </div>

                    {isFollowUp && (
                      <div className="rounded-xl border border-info-border bg-info-soft px-3 py-2 text-xs text-info-strong">
                        HR 超过设定时间未回复，系统已自动触发一次礼貌跟进。
                      </div>
                    )}

                    {/* Chat Bubbles with 4 distinct sender identities */}
                    {messages.length > 0 && (
                      <div
                        className="space-y-2.5 rounded-xl border border-card-border bg-surface p-3.5"
                        aria-label="会话消息记录"
                      >
                        {messages.map((msg, idx) => (
                          <ChatBubble key={`${item.id}-${idx}-${msg.sender}`} message={msg} />
                        ))}
                      </div>
                    )}

                    {/* Pending Reply Draft Editor */}
                    {canReply && (
                      <div className="rounded-xl border border-primary/25 bg-surface p-3">
                        <label
                          htmlFor={`reply-draft-${item.id}`}
                          className="mb-1.5 block text-xs font-bold text-primary"
                        >
                          AI 建议回复（可编辑后人工确认）
                        </label>
                        <textarea
                          id={`reply-draft-${item.id}`}
                          value={draftFor(item)}
                          onChange={event =>
                            setReplyDrafts(prev => ({ ...prev, [item.id]: event.target.value }))
                          }
                          rows={3}
                          className="w-full rounded-xl border border-card-border bg-card p-2.5 text-sm leading-6 text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                        />
                      </div>
                    )}
                  </div>

                  {/* Independent Per-Record Action Column */}
                  <div className="flex flex-col gap-2 border-t border-card-border pt-3 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!canOpenChat || openChatBusy}
                      onClick={() => handleOpenChat(item)}
                    >
                      {openChatBusy ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      {openChatBusy ? '定位中…' : platform === 'boss' ? '打开聊天对话' : '打开原平台'}
                    </Button>

                    {isDetected && (
                      <Button
                        size="sm"
                        disabled={prepareBusy}
                        onClick={() => handlePrepareReply(item)}
                      >
                        {prepareBusy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                        {prepareBusy ? '读取中…' : '读取并生成建议'}
                      </Button>
                    )}

                    {canReply && (
                      <>
                        <Button
                          size="sm"
                          disabled={replyBusy}
                          onClick={() => handleSendReply(item)}
                        >
                          {replyBusy ? (
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <MessageCircle className="mr-1.5 h-3.5 w-3.5" />
                          )}
                          {replyBusy ? '提交中…' : '确认回复'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={dismissBusy}
                          onClick={() => void handleDismissReply(item)}
                        >
                          {dismissBusy ? '处理中…' : '放弃建议'}
                        </Button>
                      </>
                    )}

                    {isResumeRequest && item.job_id && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => window.open(`/api/jobs/${item.job_id}/resume/download`, '_blank')}
                      >
                        <Download className="mr-1.5 h-3.5 w-3.5" />
                        下载定制简历
                      </Button>
                    )}

                    {isResumeFailure && (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={retryResumeBusy}
                          onClick={() => void handleRetryResume(item)}
                        >
                          {retryResumeBusy ? (
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                          )}
                          {retryResumeBusy ? '生成中…' : '重试生成简历'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={dismissResumeBusy}
                          onClick={() => void handleDismissResumeFailure(item)}
                        >
                          {dismissResumeBusy ? (
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <XCircle className="mr-1.5 h-3.5 w-3.5" />
                          )}
                          {dismissResumeBusy ? '忽略中…' : '忽略失败'}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {/* Real Server Pagination Bar */}
      {total > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-card-border bg-card px-4 py-3 text-xs shadow-sm"
          aria-label="沟通记录分页"
        >
          <span className="text-muted">
            第 {page + 1} / {totalPages} 页 · 共 {total} 条记录（每页 {limit} 条）
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={page <= 0 || historyQuery.isFetching}
              onClick={() => updateRoute(category, 0)}
            >
              首页
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={page <= 0 || historyQuery.isFetching}
              onClick={() => updateRoute(category, Math.max(0, page - 1))}
            >
              <ChevronLeft className="mr-1 h-3.5 w-3.5" />
              上一页
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={page >= totalPages - 1 || historyQuery.isFetching}
              onClick={() => updateRoute(category, Math.min(totalPages - 1, page + 1))}
            >
              下一页
              <ChevronRight className="ml-1 h-3.5 w-3.5" />
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={page >= totalPages - 1 || historyQuery.isFetching}
              onClick={() => updateRoute(category, totalPages - 1)}
            >
              尾页
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function ChatBubble({ message }: { message: HistoryMessage }) {
  const { sender, text, timestamp } = message

  if (sender === 'system') {
    return (
      <div className="flex justify-center" data-sender="system">
        <div className="inline-flex max-w-[90%] items-center gap-1.5 rounded-full border border-card-border bg-card px-3 py-1 text-xs text-muted">
          <Info className="h-3.5 w-3.5 shrink-0 text-info" aria-hidden="true" />
          <span className="font-semibold text-foreground">系统</span>
          <span className="break-words">{text}</span>
        </div>
      </div>
    )
  }

  if (sender === 'hr') {
    return (
      <div className="flex items-start gap-2.5" data-sender="hr">
        <div
          aria-label="HR 发送"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-card-border bg-card text-[10px] font-bold text-foreground"
        >
          HR
        </div>
        <div className="max-w-[82%] rounded-2xl rounded-tl-sm border border-card-border bg-card px-3.5 py-2 text-sm leading-6 text-foreground">
          <div className="mb-0.5 flex items-center gap-2 text-[10px] text-muted">
            <span className="font-semibold">HR</span>
            {timestamp && <span>{timestamp}</span>}
          </div>
          <p className="whitespace-pre-wrap break-words">{text}</p>
        </div>
      </div>
    )
  }

  const isAi = sender === 'ai'
  return (
    <div className="flex flex-row-reverse items-start gap-2.5" data-sender={sender}>
      <div
        aria-label={isAi ? 'AI 自动回复' : '我方手动发送'}
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
          isAi
            ? 'bg-success-soft text-success-strong ring-1 ring-success-border'
            : 'bg-primary text-primary-foreground'
        }`}
      >
        {isAi ? <Bot className="h-3.5 w-3.5" /> : <User className="h-3.5 w-3.5" />}
      </div>
      <div
        className={`max-w-[82%] rounded-2xl rounded-tr-sm border px-3.5 py-2 text-sm leading-6 ${
          isAi
            ? 'border-success-border bg-success-soft/70 text-foreground'
            : 'border-primary/25 bg-secondary text-foreground'
        }`}
      >
        <div className="mb-0.5 flex items-center justify-end gap-2 text-[10px] text-muted">
          {timestamp && <span>{timestamp}</span>}
          <span className={`font-semibold ${isAi ? 'text-success-strong' : 'text-primary'}`}>
            {isAi ? 'AI 自动' : '我（手动）'}
          </span>
        </div>
        <p className="whitespace-pre-wrap break-words">{text}</p>
      </div>
    </div>
  )
}
