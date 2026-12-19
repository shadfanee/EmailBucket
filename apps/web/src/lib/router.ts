import { useSyncExternalStore } from 'react';

const NAV_EVENT = 'eb:navigate';

function subscribe(callback: () => void) {
  window.addEventListener('popstate', callback);
  window.addEventListener(NAV_EVENT, callback);
  return () => {
    window.removeEventListener('popstate', callback);
    window.removeEventListener(NAV_EVENT, callback);
  };
}

export function navigate(path: string, options: { replace?: boolean } = {}) {
  if (path === window.location.pathname + window.location.search) return;
  if (options.replace) window.history.replaceState(null, '', path);
  else window.history.pushState(null, '', path);
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

export type Route =
  | { view: 'mail'; scope: string; folder: string; messageId: string | null }
  | { view: 'settings'; section: string };

/** Routes: /mail/:scope/:folder[/:messageId] and /settings/:section */
export function parseRoute(path: string): Route {
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'settings') return { view: 'settings', section: parts[1] ?? 'accounts' };
  if (parts[0] === 'mail') {
    return {
      view: 'mail',
      scope: parts[1] ?? 'all',
      folder: parts[2] ?? 'inbox',
      messageId: parts[3] ?? null,
    };
  }
  return { view: 'mail', scope: 'all', folder: 'inbox', messageId: null };
}

export function mailPath(scope: string, folder: string, messageId?: string | null): string {
  return `/mail/${encodeURIComponent(scope)}/${folder}${messageId ? `/${messageId}` : ''}`;
}
