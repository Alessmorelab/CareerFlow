import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Loader2,
  MessageCircle,
  Pencil,
  RefreshCw,
  XCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { segmentedItem, segmentedTrack } from '@/components/ui/segmented'
import { Badge } from '@/components/ui/badge'
import { ApplicationProgressPanel } from '@/components/applications/ApplicationProgressPanel'
import { ResumeTuner } from '@/components/resume/ResumeTuner'
import { useApplications } from '@/hooks/useApplications'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { parseHistoryDetail } from '@/lib/historyDetail'
import { parseCreatedAt } from '@/lib/jobFilters'
import { getActionLabel } from '@/lib/status'
import {
  getPlatformBadgeClassName,
  getPlatformShortLabel,
  isReadonlyPlatform,
  platformSupportsChat,
  safePlatformUrl,
} from '@/lib/platforms'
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
const APPLICATIONS_TAB = 'applications'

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
  if (platformSupportsChat(platform)) return ''
  return safePlatformUrl(value, platform) || ''
}

export default function OutreachPage() {
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const [tuningJobId, setTuningJobId] = useState('')

  const rawCategory = searchParams.get('category') as HistoryCategory | null
  const category: HistoryCategory =
    rawCategory && VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'pending_reply'
  const rawPage = Number.parseInt(searchParams.get('page') || '1', 10)
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage - 1 : 0

  const showApplications = searchParams.get('category') === APPLICATIONS_TAB
  const applications = useApplications().data
  const applicationNews = (applications?.unseen_count || 0) + (applications?.new_messages ? 1 : 0)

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
    enabled: !showApplications,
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

  // 处理完最后一页的最后一条后，这一页已经不存在了，退回到还有内容的那一页。
  const pageIsGone = historyQuery.isSuccess && !historyQuery.isPlaceholderData && page > totalPages - 1
  useEffect(() => {
    if (pageIsGone && !showApplications) updateRoute(category, totalPages - 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIsGone])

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

  const handleReply = async (item: HistoryItem, send: boolean) => {
    const message = draftFor(item).trim()
    if (!message) {
      toast.warning('回复内容不能为空')
      return
    }
    if (send) {
      const confirmed = await confirmAction({
        title: `发送给 ${item.company || '未知公司'}${item.hr_name ? ` · ${item.hr_name}` : ''}`,
        description: `将在 BOSS 直聘发送以下内容，发出后不能撤回：\n\n${message}`,
        confirmText: '确认发送',
      })
      if (!confirmed) return
    }
    const failure = send ? '发送回复失败' : '记录回复失败'
    await runItemAction(item.id, 'reply', async () => {
      try {
        const result = await apiClient.post<{ message?: string }>(
          `/api/history/${item.id}/reply`,
          { message, send },
          { silent: true, errorMessage: failure },
        )
        toast.success(result?.message || (send ? '回复已发送。' : '已记录为手动回复。'))
      } catch (err) {
        toast.error(err instanceof Error ? err.message : failure)
      }
      await invalidateOutreach()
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
    <div className="mx-auto max-w-6xl space-y-5 pb-10">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className={segmentedTrack} role="tablist" aria-label="沟通记录分类">
            {CATEGORY_TABS.map(tab => {
              const active = !showApplications && category === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => updateRoute(tab.key, 0)}
                  className={segmentedItem(active)}
                >
                  {tab.label}
                  {active && <span className="ml-1.5 font-normal tabular-nums text-muted">{total}</span>}
                </button>
              )
            })}
            <button
              type="button"
              role="tab"
              aria-selected={showApplications}
              onClick={() => setSearchParams({ category: APPLICATIONS_TAB }, { replace: true })}
              className={segmentedItem(showApplications)}
            >
              实习僧投递进度
              {applicationNews > 0 && (
                <span className="ml-1.5 rounded-full bg-danger-solid px-1.5 text-[11px] font-semibold leading-4 tabular-nums text-danger-solid-foreground">
                  {applicationNews}
                </span>
              )}
            </button>
          </div>

          {!showApplications && <div className="flex items-center gap-2">
            <span className="text-xs text-muted">
              {historyQuery.dataUpdatedAt
                ? `更新于 ${new Date(historyQuery.dataUpdatedAt).toLocaleTimeString('zh-CN', { hour12: false })}`
                : '读取中…'}
            </span>
            <Button
              variant="ghost"
              size="sm"
              disabled={historyQuery.isFetching}
              onClick={() => void invalidateOutreach()}
            >
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${historyQuery.isFetching ? 'animate-spin' : ''}`} />
              刷新
            </Button>
          </div>}
        </div>
        {!showApplications && <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted">
          <p>只有 BOSS 直聘支持自动监测和定位到聊天；实习僧的进展在“实习僧投递进度”里。</p>
          <span className="tabular-nums">
            {total > 0 ? `显示第 ${rangeStart}-${rangeEnd} 条，共 ${total} 条` : '共 0 条'}
          </span>
        </div>}
      </div>

      {showApplications ? <ApplicationProgressPanel /> : <>

      {historyQuery.isError && (
        <div role="alert" className="rounded-2xl bg-danger-soft px-5 py-3.5 text-sm text-danger-strong">
          {historyQuery.error instanceof Error ? historyQuery.error.message : '加载沟通记录失败'}
        </div>
      )}

      {/* Records List */}
      {historyQuery.isLoading ? (
        <div className="py-10 text-center text-sm text-muted">
          正在读取沟通记录…
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-input p-14 text-center text-sm text-muted">
          {currentTabMeta.emptyHint}
        </div>
      ) : (
        <div className="space-y-4">
          {items.map(item => {
            const platform = item.platform || item.source_platform || 'boss'
            const isReadonly = isReadonlyPlatform(platform)
            const canChat = platformSupportsChat(platform)
            const jobTitle = item.job_title || item.title || '岗位记录'
            const canReply = canChat && item.action === 'reply_pending' && !item.resolved
            const isDetected = canChat && item.action === 'hr_reply_detected'
            const isResumeFailure = canChat && item.action === 'resume_failed'
            const isResumeRequest = canChat && item.action === 'needs_resume'
            const isFollowUp = item.action === 'follow_up_sent'
            // A pending item carries the AI's draft as its last message; it has not been sent.
            const aiLabel =
              item.action !== 'reply_pending' ? 'AI 自动' : item.resolved ? 'AI 建议' : 'AI 建议 · 未发送'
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
                className="rounded-2xl border border-card-border bg-card shadow-card p-5 md:p-6"
              >
                <div className="grid gap-5 lg:grid-cols-[1fr_176px]">
                  {/* Main Conversation Content */}
                  <div className="min-w-0 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[17px] font-semibold leading-6 text-foreground">
                        {item.company || '未知公司'} · {jobTitle}
                      </h3>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${getPlatformBadgeClassName(platform)}`}
                      >
                        {getPlatformShortLabel(platform)}
                        {isReadonly ? ' · 只读' : ''}
                      </span>
                      <Badge variant={item.action as any}>{getActionLabel(item.action)}</Badge>
                      {item.hr_name && (
                        <span className="text-xs text-muted">HR：{item.hr_name}</span>
                      )}
                      <time className="ml-auto text-xs tabular-nums text-muted" dateTime={item.created_at}>
                        {formatRecordTime(item.created_at)}
                      </time>
                    </div>

                    {isFollowUp && (
                      <div className="text-xs text-muted">
                        HR 超过设定时间没回复，已自动发了一条跟进消息。
                      </div>
                    )}

                    {/* Chat Bubbles with 4 distinct sender identities */}
                    {messages.length > 0 && (
                      <div
                        className="space-y-3 rounded-2xl bg-surface p-4"
                        aria-label="会话消息记录"
                      >
                        {messages.map((msg, idx) => (
                          <ChatBubble key={`${item.id}-${idx}-${msg.sender}`} message={msg} aiLabel={aiLabel} />
                        ))}
                      </div>
                    )}

                    {/* Pending Reply Draft Editor */}
                    {canReply && (
                      <div>
                        <label
                          htmlFor={`reply-draft-${item.id}`}
                          className="mb-1.5 block text-[13px] text-muted"
                        >
                          建议回复（可修改，点「确认发送」才会发给 HR）
                        </label>
                        <textarea
                          id={`reply-draft-${item.id}`}
                          value={draftFor(item)}
                          onChange={event =>
                            setReplyDrafts(prev => ({ ...prev, [item.id]: event.target.value }))
                          }
                          rows={3}
                          className="w-full rounded-xl border border-input bg-card p-3 text-sm leading-6 text-foreground outline-none transition-shadow focus:border-ring focus:ring-[3px] focus:ring-ring/25"
                        />
                      </div>
                    )}
                  </div>

                  {/* Independent Per-Record Action Column */}
                  <div className="flex flex-col gap-2 border-t border-card-border pt-4 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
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

                    {!canChat && (
                      <p className="text-[11px] leading-4 text-muted">
                        这个平台不能在这里回复，请在原平台查看沟通。
                      </p>
                    )}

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
                          onClick={() => void handleReply(item, true)}
                        >
                          {replyBusy ? (
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <MessageCircle className="mr-1.5 h-3.5 w-3.5" />
                          )}
                          {replyBusy ? '处理中…' : '确认发送'}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          title="你已经在 BOSS 里回复过：只做记录，不会再发送"
                          disabled={replyBusy}
                          onClick={() => void handleReply(item, false)}
                        >
                          我已手动回复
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
                        onClick={() => setTuningJobId(item.job_id || '')}
                      >
                        <Pencil className="mr-1.5 h-3.5 w-3.5" />
                        微调简历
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

      {tuningJobId && <ResumeTuner jobId={tuningJobId} onClose={() => setTuningJobId('')} />}

      {/* Real Server Pagination Bar */}
      {total > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs"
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
      </>}
    </div>
  )
}

function formatRecordTime(value: string) {
  const parsed = parseCreatedAt(value)
  if (!parsed) return value
  return parsed.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function ChatBubble({ message, aiLabel }: { message: HistoryMessage; aiLabel: string }) {
  const { sender, text, timestamp } = message

  if (sender === 'system') {
    return (
      <div className="flex justify-center" data-sender="system">
        <div className="inline-flex max-w-[90%] items-center gap-1.5 px-3 py-0.5 text-xs text-muted">
          <span className="font-medium text-foreground">系统</span>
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
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-control/25 text-[11px] font-semibold text-foreground"
        >
          HR
        </div>
        <div className="max-w-[82%] rounded-[18px] rounded-tl-md bg-foreground/[0.08] px-4 py-2.5 text-sm leading-6 text-foreground">
          <div className="mb-0.5 flex items-center gap-2 text-[11px] text-muted">
            <span className="font-medium">HR</span>
            {timestamp && <span>{formatRecordTime(timestamp)}</span>}
          </div>
          <p className="whitespace-pre-wrap break-words">{text}</p>
        </div>
      </div>
    )
  }

  const isAi = sender === 'ai'
  // 虚线框 = 只是建议，没有发出；蓝底 = 我发的；浅蓝底 = AI 已自动发出。
  const isDraft = isAi && aiLabel !== 'AI 自动'
  return (
    <div className="flex flex-row-reverse items-start gap-2.5" data-sender={sender}>
      <div
        aria-label={isAi ? aiLabel : '我方手动发送'}
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
          isDraft
            ? 'border border-dashed border-control text-muted'
            : isAi
              ? 'bg-secondary text-accent-foreground'
              : 'bg-primary-solid text-primary-foreground'
        }`}
      >
        {isAi ? 'AI' : '我'}
      </div>
      <div
        className={`max-w-[82%] rounded-[18px] rounded-tr-md px-4 py-2.5 text-sm leading-6 ${
          isDraft
            ? 'border border-dashed border-control/70 bg-card text-foreground'
            : isAi
              ? 'bg-secondary text-foreground'
              : 'bg-primary-solid text-primary-foreground'
        }`}
      >
        <div
          className={`mb-0.5 flex items-center justify-end gap-2 text-[11px] ${isAi ? 'text-muted' : 'text-primary-foreground'}`}
        >
          {timestamp && <span>{formatRecordTime(timestamp)}</span>}
          <span className={`font-medium ${isAi ? 'text-foreground' : ''}`}>
            {isAi ? aiLabel : '我（手动）'}
          </span>
        </div>
        <p className="whitespace-pre-wrap break-words">{text}</p>
      </div>
    </div>
  )
}
