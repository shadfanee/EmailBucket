import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AccountDto,
  ActionRequestDto,
  AuditEntryDto,
  CountsDto,
  Folder,
  McpInfoDto,
  McpTokenDto,
  MessageDetailDto,
  MessageListDto,
  ProviderDto,
  SendRequestDto,
  SendResultDto,
  SettingsDto,
  SetupDto,
} from '@emailbucket/core/api';
import { api } from './client';

export const keys = {
  setup: ['setup'] as const,
  accounts: ['accounts'] as const,
  counts: ['counts'] as const,
  messages: (scope: string, folder: string, q: string) => ['messages', scope, folder, q] as const,
  message: (id: string) => ['message', id] as const,
  providers: ['providers'] as const,
  settings: ['settings'] as const,
  mcpInfo: ['mcp-info'] as const,
  mcpTokens: ['mcp-tokens'] as const,
  audit: ['audit'] as const,
};

export function useSetup() {
  return useQuery({
    queryKey: keys.setup,
    queryFn: () => api.get<SetupDto>('/setup'),
    staleTime: Infinity,
  });
}

export function useAccounts() {
  return useQuery({
    queryKey: keys.accounts,
    queryFn: () => api.get<AccountDto[]>('/accounts'),
    refetchInterval: (q) => (q.state.data?.some((a) => a.status === 'syncing') ? 2_000 : 15_000),
  });
}

export function useCounts() {
  return useQuery({
    queryKey: keys.counts,
    queryFn: () => api.get<CountsDto>('/counts'),
    refetchInterval: 15_000,
  });
}

export function useMessages(scope: string, folder: Folder, q: string) {
  return useInfiniteQuery({
    queryKey: keys.messages(scope, folder, q),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ folder, limit: '50' });
      if (scope !== 'all') params.set('account', scope);
      if (q) params.set('q', q);
      if (pageParam) params.set('cursor', pageParam);
      return api.get<MessageListDto>(`/messages?${params.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: 30_000,
  });
}

export function useMessage(id: string | null) {
  return useQuery({
    queryKey: keys.message(id ?? ''),
    queryFn: () => api.get<MessageDetailDto>(`/messages/${id}`),
    enabled: Boolean(id),
  });
}

export function useProviders() {
  return useQuery({
    queryKey: keys.providers,
    queryFn: () => api.get<ProviderDto[]>('/providers'),
  });
}

export function useSettings() {
  return useQuery({ queryKey: keys.settings, queryFn: () => api.get<SettingsDto>('/settings') });
}

export function useMcpInfo() {
  return useQuery({ queryKey: keys.mcpInfo, queryFn: () => api.get<McpInfoDto>('/mcp/info') });
}

export function useMcpTokens() {
  return useQuery({
    queryKey: keys.mcpTokens,
    queryFn: () => api.get<McpTokenDto[]>('/mcp/tokens'),
  });
}

export function useAudit() {
  return useQuery({
    queryKey: keys.audit,
    queryFn: () => api.get<AuditEntryDto[]>('/audit'),
    refetchInterval: 30_000,
  });
}

/** Invalidates everything that depends on mailbox contents. */
export function useInvalidateMail() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['messages'] });
    void qc.invalidateQueries({ queryKey: keys.counts });
    void qc.invalidateQueries({ queryKey: keys.accounts });
  };
}

export function useMessageAction() {
  const qc = useQueryClient();
  const invalidate = useInvalidateMail();
  return useMutation({
    mutationFn: (body: ActionRequestDto) =>
      api.post<{ updated: number; errors: string[] }>('/messages/actions', body),
    onMutate: (body) => {
      // Optimistically update the open message so the reading pane reacts instantly.
      for (const id of body.ids) {
        qc.setQueryData<MessageDetailDto>(keys.message(id), (old) => {
          if (!old) return old;
          if (body.action === 'read' || body.action === 'unread')
            return { ...old, isRead: body.action === 'read' };
          return { ...old, folder: body.action === 'archive' ? 'archive' : 'trash' };
        });
      }
    },
    onSettled: (_data, _err, body) => {
      invalidate();
      // The open message may have loaded before the action finished.
      for (const id of body.ids) void qc.invalidateQueries({ queryKey: keys.message(id) });
    },
  });
}

export function useSend() {
  const invalidate = useInvalidateMail();
  return useMutation({
    mutationFn: (body: SendRequestDto) => api.post<SendResultDto>('/send', body),
    onSuccess: () => {
      invalidate();
      setTimeout(invalidate, 6_000);
    },
  });
}
