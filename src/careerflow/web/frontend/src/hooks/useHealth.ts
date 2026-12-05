import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import type { HealthResponse } from '@/types/careerflow'

export function useHealth() {
  return useQuery<HealthResponse>({
    queryKey: queryKeys.health,
    queryFn: () =>
      apiClient.get<HealthResponse>('/api/health', {
        silent: true,
        timeoutMs: 8000,
        errorMessage: '本地服务不可达',
      }),
    refetchInterval: 10000,
    retry: false,
    staleTime: 4000,
  })
}
