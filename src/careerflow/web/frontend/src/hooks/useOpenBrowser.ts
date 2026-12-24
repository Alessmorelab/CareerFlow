import { useCallback, useState } from 'react'
import { apiClient } from '@/lib/apiClient'
import { toast } from '@/store/useAppStore'

/** 打开 CareerFlow 专用的 Chrome 窗口和已启用平台的页面；登录由用户自己完成。 */
export function useOpenBrowser() {
  const [opening, setOpening] = useState(false)
  const openBrowser = useCallback(async () => {
    setOpening(true)
    try {
      const { opened } = await apiClient.post<{ opened: string[] }>('/api/browser/open', undefined, {
        silent: true,
        errorMessage: '专用浏览器没能打开',
      })
      if (opened.length) toast.success('专用浏览器已打开', `请在里面登录${opened.join('、')}。`)
      else toast.info('专用浏览器已经打开', '招聘平台的页面都在，请确认已经登录。')
      return true
    } catch (err) {
      toast.error('专用浏览器没能打开', err instanceof Error ? err.message : undefined)
      return false
    } finally {
      setOpening(false)
    }
  }, [])
  return { opening, openBrowser }
}
