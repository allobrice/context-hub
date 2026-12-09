import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { NewAgentToken } from '../../../application/ports/TokenRepository.ts'
import { useServices } from '../../app/providers/servicesContext.ts'

export const tokenKeys = { all: ['tokens'] as const }

export function useTokens() {
  const { tokens } = useServices()
  return useQuery({ queryKey: tokenKeys.all, queryFn: () => tokens.list() })
}

export function useIssueToken() {
  const { tokens } = useServices()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: NewAgentToken) => tokens.issue(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: tokenKeys.all }),
  })
}

export function useRevokeToken() {
  const { tokens } = useServices()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => tokens.revoke(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: tokenKeys.all }),
  })
}
