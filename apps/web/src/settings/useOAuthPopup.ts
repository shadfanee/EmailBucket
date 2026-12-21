import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { keys } from '../api/hooks';
import { useToast } from '../components/Toast';

/**
 * Opens the provider's consent screen in a popup. The popup is opened
 * synchronously (before the API call) so browsers don't block it.
 */
export function useOAuthPopup() {
  const qc = useQueryClient();
  const toast = useToast();
  return async (path: string, body: object = {}) => {
    const popup = window.open('about:blank', 'emailbucket-oauth', 'width=520,height=700');
    try {
      const { authUrl } = await api.post<{ authUrl: string }>(path, body);
      if (popup) {
        popup.location.href = authUrl;
        const timer = setInterval(() => {
          if (popup.closed) {
            clearInterval(timer);
            void qc.invalidateQueries({ queryKey: keys.accounts });
          }
        }, 700);
      } else {
        window.location.href = authUrl;
      }
    } catch (err) {
      popup?.close();
      toast(err instanceof Error ? err.message : 'Could not start sign-in', 'error');
    }
  };
}
