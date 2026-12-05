import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import { queryKeys } from '@/lib/queryKeys'
import { toast } from '@/store/useAppStore'
import type { BlockedCompaniesResponse } from '@/types/careerflow'

export const CONFIG_SAVED_EVENT = 'careerflow:config-saved'

export function useBlockedCompanies() {
  const queryClient = useQueryClient()

  const query = useQuery<string[]>({
    queryKey: queryKeys.blockedCompanies,
    queryFn: async () => {
      const data = await apiClient.get<BlockedCompaniesResponse>('/api/config/blocked-companies', {
        silent: true,
        errorMessage: '读取屏蔽公司列表失败',
      })
      return Array.isArray(data?.companies) ? data.companies : []
    },
    staleTime: 10000,
  })

  const addMutation = useMutation({
    mutationFn: async (company: string) => {
      const trimmed = company.trim()
      if (!trimmed) throw new Error('公司名称不能为空')
      return apiClient.post<BlockedCompaniesResponse>(
        '/api/config/blocked-companies',
        { company: trimmed },
        { silent: true, errorMessage: '屏蔽公司失败，请重试。' },
      )
    },
    onSuccess: (data, company) => {
      const next = Array.isArray(data?.companies) ? data.companies : undefined
      if (next) {
        queryClient.setQueryData(queryKeys.blockedCompanies, next)
      } else {
        void queryClient.invalidateQueries({ queryKey: queryKeys.blockedCompanies })
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.jobsRoot })
      void queryClient.invalidateQueries({ queryKey: queryKeys.config })
      window.dispatchEvent(new Event(CONFIG_SAVED_EVENT))
      toast.success(`已屏蔽“${company.trim()}”`, '匹配岗位已从列表隐藏，历史记录仍保留。')
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : '屏蔽公司失败')
    },
  })

  const removeMutation = useMutation({
    mutationFn: async (company: string) => {
      const trimmed = company.trim()
      if (!trimmed) throw new Error('公司名称不能为空')
      return apiClient.delete<BlockedCompaniesResponse>(
        `/api/config/blocked-companies?company=${encodeURIComponent(trimmed)}`,
        { company: trimmed },
        { silent: true, errorMessage: '解除屏蔽失败，请重试。' },
      )
    },
    onSuccess: (data, company) => {
      const next = Array.isArray(data?.companies) ? data.companies : undefined
      if (next) {
        queryClient.setQueryData(queryKeys.blockedCompanies, next)
      } else {
        void queryClient.invalidateQueries({ queryKey: queryKeys.blockedCompanies })
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.jobsRoot })
      void queryClient.invalidateQueries({ queryKey: queryKeys.config })
      window.dispatchEvent(new Event(CONFIG_SAVED_EVENT))
      toast.success(`已解除屏蔽“${company.trim()}”`)
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : '解除屏蔽失败')
    },
  })

  return {
    companies: query.data ?? [],
    isLoading: query.isLoading,
    refetch: query.refetch,
    addCompany: addMutation.mutateAsync,
    removeCompany: removeMutation.mutateAsync,
    adding: addMutation.isPending,
    removing: removeMutation.isPending,
  }
}
