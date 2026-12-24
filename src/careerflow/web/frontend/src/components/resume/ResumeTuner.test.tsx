import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ResumeTuner } from './ResumeTuner'
import { diffText } from '@/lib/textDiff'
import type { ResumeTuning } from '@/types/careerflow'

const API = '/api/jobs/job-1/resume/tuning'
const line = (id: string, kind: ResumeTuning['lines'][number]['kind'], text: string) => ({
  id, kind, text, original: text, hidden: false, word_locked: false,
})
const suggestion = {
  id: 'S1-L3', line: 'L3', text: '• 后端开发：熟悉 Python 服务开发', reason: '靠近岗位用词', requirement: '熟悉 Python 服务开发',
  notes: ['去掉了数字 3'], status: 'pending' as const,
}
let state: ResumeTuning
let saved: Array<{ lines: Array<{ id: string; text: string; hidden: boolean }>; decisions: Record<string, string> }>
let posts: Array<[string, any]>
let failSave: boolean

beforeEach(() => {
  saved = []
  posts = []
  failSave = false
  state = {
    lines: [
      line('L1', 'contact', '张三 13800000000'), line('L2', 'heading', '▌ 技能'),
      line('L3', 'bullet', '• 后端开发：熟悉 Python，3 个项目'), line('L4', 'bullet', '• 数据库：熟悉 PostgreSQL'),
    ],
    groups: [['L3', 'L4']], suggestions: [], gaps: [], round: 0, has_word: true, resume_replaced: false,
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    let data: unknown = {}
    if (url === '/api/jobs/job-1') data = { id: 'job-1', company: '星辰', title: 'Agent 开发', jd: '要求熟悉 Python 服务开发' }
    else if (url === API && init?.method === 'PUT') {
      if (failSave) return new Response(JSON.stringify({ error: '磁盘已满' }), { status: 500 })
      saved.push(body)
    } else if (url === API) data = state
    else {
      posts.push([url, body])
      if (url.endsWith('/suggest')) data = { ...state, suggestions: [suggestion], gaps: ['熟悉 Kubernetes'], round: 1, added: 1, dropped: 0 }
      if (url.endsWith('/revise')) data = { ...state, suggestions: [{ ...suggestion, id: 'R1-L3-2', text: '• 后端开发：专注 Python' }], round: 1 }
      if (url.endsWith('/export')) data = { pdf_ready: true }
    }
    return new Response(JSON.stringify(data), { status: 200 })
  }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function open(onClose = vi.fn()) {
  render(<QueryClientProvider client={new QueryClient()}><ResumeTuner jobId="job-1" onClose={onClose} /></QueryClientProvider>)
  return onClose
}
const row = (text: string | RegExp) => within(screen.getByText(text).closest('li')!)

describe('ResumeTuner', () => {
  it('shows the uploaded resume and changes nothing until the user accepts a proposal', async () => {
    open()
    await screen.findByText('• 后端开发：熟悉 Python，3 个项目')
    fireEvent.change(screen.getByLabelText('想突出什么'), { target: { value: '突出后端' } })
    fireEvent.click(screen.getByRole('button', { name: '让 AI 提建议' }))
    await screen.findByRole('button', { name: '采纳' })
    expect(posts).toEqual([[`${API}/suggest`, { focus: '突出后端' }]])
    expect(saved).toEqual([])
    expect(screen.getByText('去掉了数字 3')).toBeTruthy()
    expect(screen.getByText('熟悉 Kubernetes')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '采纳' }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0].lines[2]).toEqual({ id: 'L3', text: suggestion.text, hidden: false })
    expect(saved[0].decisions).toEqual({ 'S1-L3': 'accepted' })
    fireEvent.click(screen.getByRole('button', { name: '完整简历' }))
    fireEvent.click(row(suggestion.text).getByRole('button', { name: '恢复原句' }))
    await waitFor(() => expect(saved).toHaveLength(2))
    expect(saved[1].lines[2].text).toBe('• 后端开发：熟悉 Python，3 个项目')
  })

  it('lets the user refuse a proposal, reword it or finish it by hand', async () => {
    state.suggestions = [suggestion]
    open()
    fireEvent.click(await screen.findByRole('button', { name: '换个说法' }))
    fireEvent.change(screen.getByLabelText('想怎么改'), { target: { value: '更短一点' } })
    fireEvent.click(screen.getByRole('button', { name: '改写' }))
    await waitFor(() => expect(posts).toEqual([[`${API}/revise`, { line: 'L3', instruction: '更短一点' }]]))
    await waitFor(() => expect(screen.queryByLabelText('想怎么改')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: '改一改再用' }))
    const editor = screen.getByLabelText('这一句的内容') as HTMLTextAreaElement
    expect(editor.value).toBe('• 后端开发：专注 Python')
    fireEvent.change(editor, { target: { value: '• 后端开发：我自己写的' } })
    fireEvent.click(screen.getByRole('button', { name: '用这句' }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0].lines[2].text).toBe('• 后端开发：我自己写的')
    expect(saved[0].decisions).toEqual({ 'R1-L3-2': 'accepted' })
  })

  it('refuses a proposal without touching the sentence', async () => {
    state.suggestions = [suggestion]
    open()
    fireEvent.click(await screen.findByRole('button', { name: '不要' }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0].decisions).toEqual({ 'S1-L3': 'rejected' })
    expect(saved[0].lines[2].text).toBe('• 后端开发：熟悉 Python，3 个项目')
    expect(screen.queryByRole('button', { name: '采纳' })).toBeNull()
  })

  it('moves and hides sentences without AI', async () => {
    open()
    await screen.findByText('• 数据库：熟悉 PostgreSQL')
    const database = row('• 数据库：熟悉 PostgreSQL')
    expect((database.getByRole('button', { name: '下移' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(database.getByRole('button', { name: '上移' }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0].lines.map(item => item.id)).toEqual(['L1', 'L2', 'L4', 'L3'])
    fireEvent.click(row('• 数据库：熟悉 PostgreSQL').getByRole('button', { name: '这次不写' }))
    await waitFor(() => expect(saved).toHaveLength(2))
    expect(saved[1].lines[2]).toEqual({ id: 'L4', text: '• 数据库：熟悉 PostgreSQL', hidden: true })
    expect(posts).toEqual([])
  })

  it('does not export while an edit is unsaved, and exports after a retry', async () => {
    failSave = true
    open()
    await screen.findByText('• 数据库：熟悉 PostgreSQL')
    fireEvent.click(row('• 数据库：熟悉 PostgreSQL').getByRole('button', { name: '这次不写' }))
    await screen.findByText(/没保存上：磁盘已满/)
    fireEvent.click(screen.getByRole('button', { name: '导出 PDF' }))
    await waitFor(() => expect((screen.getByRole('button', { name: '导出 PDF' }) as HTMLButtonElement).disabled).toBe(false))
    expect(posts).toEqual([])
    failSave = false
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.queryByText(/没保存上/)).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '导出 PDF' }))
    await waitFor(() => expect(posts).toEqual([[`${API}/export`, {}]]))
  })

  it('uses Escape to leave the editor first and the window second', async () => {
    const outside = vi.fn()
    window.addEventListener('keydown', outside)
    const onClose = open()
    await screen.findByText('• 数据库：熟悉 PostgreSQL')
    fireEvent.click(row('• 数据库：熟悉 PostgreSQL').getByRole('button', { name: '修改这一句' }))
    fireEvent.keyDown(screen.getByLabelText('这一句的内容'), { key: 'Escape' })
    expect(screen.queryByLabelText('这一句的内容')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(outside).not.toHaveBeenCalled()
    window.removeEventListener('keydown', outside)
  })
})

it('compares Chinese by character and English words as a whole', () => {
  expect(diffText('熟悉 Python 开发', '熟悉 PyTorch 开发')).toEqual([
    { kind: 'same', text: '熟悉 ' }, { kind: 'removed', text: 'Python' }, { kind: 'added', text: 'PyTorch' }, { kind: 'same', text: ' 开发' },
  ])
})
