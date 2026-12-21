import type { FastifyInstance } from 'fastify';
import { errorMessage } from '@emailbucket/core';
import type { AppOptions } from '../app.js';

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

/** A tiny page shown in the OAuth popup. It notifies the opener and closes itself. */
function callbackPage(ok: boolean, message: string): string {
  const payload = JSON.stringify({ type: 'emailbucket:oauth', ok, message }).replace(
    /</g,
    '\\u003c',
  );
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>EmailBucket</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#fff;color:#18181b}
  @media (prefers-color-scheme:dark){body{background:#161618;color:#ececef}a{color:#8ab4ff}}
  main{max-width:360px;padding:24px;text-align:center}
  h1{font-size:16px;font-weight:600;margin:0 0 8px}
  p{margin:0 0 16px;color:#71717a}
  a{color:#2563eb}
</style></head>
<body><main>
  <h1>${ok ? 'Account connected' : 'Could not connect account'}</h1>
  <p>${escapeHtml(message)}</p>
  <a href="/settings/accounts">Back to EmailBucket</a>
</main>
<script>
  (function(){
    var data = ${payload};
    try { if (window.opener) { window.opener.postMessage(data, window.location.origin); } } catch (e) {}
    try { new BroadcastChannel('emailbucket').postMessage(data); } catch (e) {}
    if (data.ok && window.opener) setTimeout(function(){ window.close(); }, 600);
  })();
</script>
</body></html>`;
}

export async function oauthRoutes(app: FastifyInstance, { services }: AppOptions) {
  app.get<{ Params: { provider: string }; Querystring: Record<string, string | undefined> }>(
    '/oauth/callback/:provider',
    async (req, reply) => {
      reply.type('text/html; charset=utf-8').header('cache-control', 'no-store');
      if (!req.auth?.verified) {
        return reply
          .code(401)
          .send(callbackPage(false, 'Sign in to EmailBucket first, then add the account again.'));
      }
      const { code, state, error, error_description: description } = req.query;
      if (error) {
        return callbackPage(
          false,
          services.accounts.explainOAuthError(
            req.params.provider,
            description ? `${error}: ${description}` : error,
          ),
        );
      }
      if (!code || !state)
        return callbackPage(false, 'The provider did not return an authorization code.');
      try {
        const account = await services.accounts.completeOAuth(req.params.provider, state, code);
        void services.sync.syncAccount(account.id);
        return callbackPage(true, `${account.email} is connected. Syncing has started.`);
      } catch (err) {
        req.log.warn(
          { provider: req.params.provider, err: errorMessage(err) },
          'OAuth callback failed',
        );
        return callbackPage(
          false,
          services.accounts.explainOAuthError(req.params.provider, errorMessage(err)),
        );
      }
    },
  );
}
