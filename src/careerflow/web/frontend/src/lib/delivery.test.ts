import { describe, expect, it } from 'vitest'
import { describeDeliveryOutcome } from './delivery'
import type { WorkbenchTask } from '@/types/careerflow'

const task = (metrics: Record<string, number>, stop_reason: string | null = null) =>
  ({ id: 't', mode: 'deliver', status: 'completed', logs: [], stop_requested: false, metrics, stop_reason }) as unknown as WorkbenchTask

describe('describeDeliveryOutcome', () => {
  it('only calls a delivery a success when everything went out', () => {
    expect(describeDeliveryOutcome(task({ send_success: 2 }))).toEqual({ kind: 'success', title: '已投出 2 个岗位' })
    expect(describeDeliveryOutcome(task({ send_success: 1, send_failed: 1 }))).toMatchObject({
      kind: 'warning', title: '投出 1 个，1 个没有投出', detail: '原因写在工作台的“发送失败”里。',
    })
    expect(describeDeliveryOutcome(task({ send_deferred: 2 }, 'outside_window'))).toMatchObject({
      kind: 'error', title: '这次没有投出去', detail: expect.stringContaining('不在发送时间窗口内'),
    })
    expect(describeDeliveryOutcome(task({})).kind).toBe('error')
  })
})
