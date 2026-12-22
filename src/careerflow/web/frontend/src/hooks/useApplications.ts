import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import type { ApplicationProgress } from '@/types/careerflow'

export const EMPTY_APPLICATIONS: ApplicationProgress = {
  platform: 'shixiseng',
  items: [],
  unseen_count: 0,
  new_messages: 0,
  unread_messages: null,
  checked_at: null,
  error: null,
}

export function normalizeApplications(data: Partial<ApplicationProgress> | null | undefined): ApplicationProgress {
  return { ...EMPTY_APPLICATIONS, ...data, items: Array.isArray(data?.items) ? data.items : [] }
}

/** 实习僧的投递记录，由监测任务或“立即检查”更新；这里只读本地保存的结果。 */
export function useApplications() {
  return useQuery<ApplicationProgress>({
    queryKey: queryKeys.applications,
    queryFn: async () =>
      normalizeApplications(
        await apiClient.get<ApplicationProgress>('/api/applications', {
          silent: true,
          errorMessage: '读取投递进度失败',
        }),
      ),
    refetchInterval: 30000,
    retry: false,
  })
}
