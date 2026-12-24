import { ApiError } from '@/lib/apiClient'
import { confirmAction } from '@/store/useAppStore'
import type { SendBlock } from '@/types/careerflow'

export const SEND_SETTINGS_PATH = '/settings?tab=scoring_risk'

/** 后端因为当前不能发送而没有受理时，返回原因；其他错误返回 null。 */
export function sendBlockFromError(error: unknown): SendBlock | null {
  if (!(error instanceof ApiError) || error.code !== 'sending_blocked') return null
  return (error.data as { send_block?: SendBlock } | undefined)?.send_block ?? null
}

/** 说明现在为什么不能发送，以及从什么时候起可以；能在设置里解决的，带用户过去。 */
export async function explainSendBlock(block: SendBlock, navigate: (path: string) => void) {
  const goToSettings = await confirmAction({
    title: '现在还不能发送',
    description: `${block.message}\n\n没有发出任何内容，岗位和招呼语都会保留。`,
    confirmText: block.setting ?? '知道了',
    cancelText: block.setting ? '知道了' : '关闭',
  })
  if (goToSettings && block.setting) navigate(SEND_SETTINGS_PATH)
}
