# EmailBucket

EmailBucket is a self-hosted email app that runs on your own machine. It connects several Gmail, Outlook and other IMAP mail accounts, keeps each one separate, and also gives you a single **All mail** bucket that shows everything together. Nothing is forwarded or merged at the provider. EmailBucket includes an [MCP](https://modelcontextprotocol.io) server, so AI agents such as Claude can read your mail and, if you allow it, send from the account you choose.

| Light                                                          | Dark                                                         |
| -------------------------------------------------------------- | ------------------------------------------------------------ |
| ![EmailBucket in light mode](docs/screenshots/inbox-light.png) | ![EmailBucket in dark mode](docs/screenshots/inbox-dark.png) |

<sub>Screenshots use the built-in demo data. All names and addresses are fictional.</sub>

## Features

- **Gmail and Outlook**: personal Outlook.com/Hotmail and Microsoft 365 accounts both work. Gmail uses the Gmail REST API and Outlook uses Microsoft Graph.
- **Any other mailbox over IMAP and SMTP**: work or school mail, your own domain, Fastmail, iCloud, Yahoo and more, with the account's password or an app password. No developer setup needed.
- **Add an account from just the address**: EmailBucket recognises Gmail and Outlook (including Google Workspace and Microsoft 365 on your own domain) and looks up the IMAP and SMTP servers for everything else, so usually you only type the password.
- **Separate accounts plus All mail**: each account has its own view. All mail merges them by date, and an account color marks where each message came from.
- **Everything is configured in the UI**: you paste your own OAuth client credentials and connect accounts in Settings. No accounts or secrets live in code or config files.
- **Incremental sync**: Gmail uses `history.list`, Outlook uses Graph delta queries, IMAP uses CONDSTORE where the server has it. Each account is polled on its own schedule with backoff, and one failing account never blocks the others.
- **A focused three-pane UI**: light and dark themes, keyboard navigation, full-text search, and sandboxed HTML email with remote images blocked until you load them.
- **Compose and reply** from a chosen account. Replies stay in the original thread.
- **MCP server** over stdio and Streamable HTTP, with bearer tokens, a toggle that controls sending, and an audit log of every message sent.
- **Sign-in with two factors**: a password plus an authenticator-app code, with optional passkeys and one-time recovery codes.
- **Encrypted at rest**: refresh tokens and client secrets use AES-256-GCM with a master key that is generated on first run.
- **Demo mode** with sample accounts, so you can try the UI and the MCP tools without connecting anything.
- **Pluggable providers**: a new provider is one package that implements one interface.

## Quick start

You need [Docker](https://docs.docker.com/get-docker/) with the Compose plugin.

```bash
git clone https://github.com/shadfanee/EmailBucket.git
cd EmailBucket
docker compose up -d
```

Open **http://localhost:8080**. On first launch EmailBucket asks you to set a sign-in password, using a one-time setup code that only the server's log shows:

```bash
docker compose logs server      # look for "enter this setup code"
```

Then add an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Aegis…) and save the recovery codes it gives you. After that, EmailBucket shows a short setup screen; tick **Load demo data** if you'd like to look around first. See [Signing in](#signing-in) for passkeys and what to do if you're locked out.

To connect a mailbox, go to **Settings → Accounts → Add account** and enter its address. EmailBucket works out how it signs in (see [Adding accounts](#adding-accounts)). Gmail and Outlook addresses need OAuth credentials from Google or Microsoft once (steps below), pasted in **Settings → Providers**; any other mailbox just needs its password.

| Service      | Address                     | Notes                                   |
| ------------ | --------------------------- | --------------------------------------- |
| Web UI + API | `http://localhost:8080`     | Bound to `127.0.0.1` only               |
| MCP (HTTP)   | `http://localhost:3100/mcp` | Bearer token required                   |
| Postgres     | internal                    | Not exposed outside the compose network |

To change ports or the public URL, copy `.env.example` to `.env` and edit it. If you change `PORT` or `PUBLIC_URL`, your OAuth redirect URIs change too. Settings → Providers always shows the exact URI to register.

## Adding accounts

**Settings → Accounts → Add account** starts with the email address and picks the way in:

- **Gmail and Outlook addresses**, and custom domains whose mail is hosted by Google Workspace or Microsoft 365 (found from the domain's MX records), sign in with Google or Microsoft. The address is passed on so the right account is preselected. If you haven't set up that provider yet, you're sent to **Settings → Providers** first. Gmail also offers _Use an app password instead_; Microsoft doesn't accept passwords from mail apps.
- **Everything else** uses IMAP and SMTP with the server settings filled in. EmailBucket looks for them, in this order, in the domain's own autoconfig file (`autoconfig.<domain>`, HTTPS only), [Mozilla's ISPDB](https://github.com/thunderbird/autoconfig) (the directory Thunderbird uses) for the domain and for its mail host's domain, DNS service records ([RFC 6186](https://www.rfc-editor.org/rfc/rfc6186)), and finally `imap.`, `mail.` and `smtp.` at the domain over a verified TLS connection. If nothing is found, the usual names are filled in and the server settings are shown so you can correct them.
- **Choose the provider yourself** skips the lookup.

The lookup runs on your EmailBucket server. Mozilla's ISPDB only ever receives the domain (`example.com`), never the address. The domain's own autoconfig server receives the address, as it does from Thunderbird. Nothing signs in until you enter the password, and then the settings are checked before anything is saved.

## Provider setup

Gmail and Outlook need an OAuth client that **you** create, so your mail never passes through anyone else's app. This is a one-time step. Other mail over IMAP needs no setup: see [Other mail](#other-mail-imap-and-smtp).

### Google (Gmail)

1. Open the [Google Cloud console](https://console.cloud.google.com/) and **create a project** (for example "EmailBucket").
2. **Enable the Gmail API**: _APIs & Services → Library → Gmail API → Enable_.
3. **Configure the OAuth consent screen**: _Google Auth Platform_ (formerly _OAuth consent screen_) → **Get started**.
   - App name: anything, e.g. `EmailBucket`. Support email: yours.
   - Audience: **External**. If you're the admin of a Google Workspace domain and only need that domain's accounts, you can choose **Internal**.
   - Contact information: your email. Then finish.
4. **Add the Gmail scope**: _Data Access → Add or remove scopes_, then add `https://www.googleapis.com/auth/gmail.modify` and save. This scope lets EmailBucket read, label, archive, trash and send.
5. **Add yourself as a test user**: _Audience → Test users → Add users_, and enter every Gmail address you plan to connect.
6. **Create the OAuth client**: _Clients → Create client_.
   - Application type: **Web application**.
   - Authorized redirect URIs: `http://localhost:8080/api/oauth/callback/gmail` (copy it from Settings → Providers → Gmail).
   - Click **Create** and copy the **Client ID** and **Client secret**.
7. In EmailBucket, open **Settings → Providers → Gmail**, paste both values and click **Save credentials**. Then use **Settings → Accounts → Add account → Gmail**.

> **The 7-day token limit in "Testing" mode.** While your app's publishing status is **Testing**, Google expires refresh tokens after **7 days**. The account then shows _Needs re-auth_ and you have to sign in again. To stop this, go to _Audience → Publish app_ and switch the app to **In production**. Because `gmail.modify` is a restricted scope, Google will show an "unverified app" warning when you sign in. For your own use, choose _Advanced → Go to EmailBucket (unsafe)_ to continue. Unverified apps are limited to 100 users, and verification is only needed if you distribute the app to others. Apps with an **Internal** audience (Google Workspace) are not subject to the 7-day limit.

### Microsoft (Outlook.com, Hotmail, Microsoft 365)

You need access to a Microsoft Entra tenant to register an app. The directory that comes with a free Azure account or a Microsoft 365 developer tenant works. Personal mailboxes can still sign in through it.

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com/) → **Identity → Applications → App registrations → New registration**.
2. Name: `EmailBucket`.
3. **Supported account types**: _Accounts in any organizational directory and personal Microsoft accounts_. This is what lets both personal and work accounts sign in.
4. **Redirect URI**: platform **Web**, URI `http://localhost:8080/api/oauth/callback/outlook` (copy it from Settings → Providers → Outlook). Click **Register**.
5. On the overview page, copy the **Application (client) ID**.
6. **Create a client secret**: _Certificates & secrets → Client secrets → New client secret_. Copy the secret's **Value** (not the Secret ID). Note its expiry date; when it expires, create a new one and paste it into Settings.
7. **Add Graph permissions**: _API permissions → Add a permission → Microsoft Graph → Delegated permissions_, then add `offline_access`, `User.Read`, `Mail.ReadWrite` and `Mail.Send`. Work or school tenants may require an admin to grant consent.
8. In EmailBucket, open **Settings → Providers → Outlook**, paste the client ID and secret, leave **Tenant** as `common`, and save. Then use **Settings → Accounts → Add account → Outlook**.

`common` allows personal and work/school accounts. To restrict sign-in to one organization, put that tenant's ID or domain in the Tenant field instead.

### Other mail (IMAP and SMTP)

Any mailbox that offers IMAP (reading) and SMTP (sending) works: a university or company mailbox, your own domain at a host, Fastmail, iCloud, Yahoo, Zoho, a server you run. Use **Settings → Accounts → Add account**, enter the address, and EmailBucket fills in the server settings it finds (see [Adding accounts](#adding-accounts)); then enter the password.

- **Password or app password.** If the account has 2-step verification, the normal password usually won't work over IMAP. Create an _app password_ in the account's security settings and use that instead.
- **Server settings.** If the lookup finds nothing, or you choose **Other mail (IMAP)** yourself and leave them blank, EmailBucket tries `imap.` and `smtp.` at your address's domain with SSL/TLS (ports 993 and 465). If that's not right, open **Server settings**: your provider's help pages or your IT department list the values, usually as "IMAP settings". A few common ones:

| Provider | IMAP server           | SMTP server                      |
| -------- | --------------------- | -------------------------------- |
| Fastmail | `imap.fastmail.com`   | `smtp.fastmail.com`, 465         |
| iCloud   | `imap.mail.me.com`    | `smtp.mail.me.com`, 587 STARTTLS |
| Yahoo    | `imap.mail.yahoo.com` | `smtp.mail.yahoo.com`, 465       |
| Zoho     | `imap.zoho.com`       | `smtp.zoho.com`, 465             |

- **Microsoft and Google accounts:** Microsoft no longer accepts passwords over IMAP for Outlook.com or Microsoft 365, so use the **Outlook** provider for those, including work and school accounts. Gmail works over IMAP with an app password, but the **Gmail** provider handles its labels better.
- EmailBucket checks that it can sign in and send before it saves anything. The password is stored encrypted, like OAuth tokens. If it changes, the account shows _Needs re-auth_: use **Enter password**.
- It syncs Inbox, Sent, Archive, Trash and Junk (shown under _Other_). Archiving moves mail to the server's Archive folder, and creates one if there isn't one. Sent mail is copied to Sent unless the server does that itself (Gmail and Microsoft do; change it under **Copy sent mail to Sent**).

## MCP server

The MCP server reads from EmailBucket's local database. That makes it fast, it works offline, and it never calls Gmail or Graph to read. Sending goes through the same code as the UI.

### Connect Claude Code

**HTTP:** create a token in **Settings → MCP → Access tokens**, then:

```bash
claude mcp add --transport http emailbucket http://localhost:3100/mcp \
  --header "Authorization: Bearer ebk_your_token"
```

**stdio with Docker:** no token needed, because the process runs inside your container:

```bash
claude mcp add emailbucket -- docker exec -i emailbucket-mcp-1 node mcp/stdio.js
```

**stdio without Docker** (after `npm install`):

```bash
claude mcp add emailbucket -- /path/to/EmailBucket/node_modules/.bin/tsx /path/to/EmailBucket/apps/mcp/src/stdio.ts
```

### Connect Claude Desktop

Edit `claude_desktop_config.json` (_Settings → Developer → Edit Config_).

**stdio with Docker:**

```json
{
  "mcpServers": {
    "emailbucket": {
      "command": "docker",
      "args": ["exec", "-i", "emailbucket-mcp-1", "node", "mcp/stdio.js"]
    }
  }
}
```

**HTTP**, bridged with [`mcp-remote`](https://www.npmjs.com/package/mcp-remote):

```json
{
  "mcpServers": {
    "emailbucket": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:3100/mcp",
        "--header",
        "Authorization:${EMAILBUCKET_AUTH}"
      ],
      "env": { "EMAILBUCKET_AUTH": "Bearer ebk_your_token" }
    }
  }
}
```

Settings → MCP shows these snippets ready to copy, with your paths filled in.

### Tools

Every read tool takes an optional `account` (an email address or account id). **If you omit `account`, the tool reads the combined All mail bucket.** Read tools return a readable summary, with each email wrapped in `<untrusted_email>` delimiters, plus structured JSON (`structuredContent`). Each email includes `id`, `account`, `from`, `to`, `subject`, `received_at` (ISO 8601 with offset), `is_read`, `snippet`, `body_text` and `truncated`.

| Tool                   | Arguments                                                                                                                              | Returns                                                                                          |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `list_accounts`        | none                                                                                                                                   | id, email, display name, provider, sync status                                                   |
| `read_recent_emails`   | `account?`, `hours?` (24), `limit?` (25, max 100), `unread_only?` (false)                                                              | Mail received in the last N hours, newest first (inbox and archive)                              |
| `read_todays_emails`   | `account?`, `unread_only?`                                                                                                             | Mail received since local midnight, using the timezone from Settings or else the system timezone |
| `read_last_100_emails` | `account?`, `folder?` (`inbox`; or `sent`, `archive`, `trash`, `other`, `all`)                                                         | The 100 most recent emails in that folder                                                        |
| `send_email`           | `from_account` (**required**), `to[]`, `subject`, `body`, `cc?[]`, `bcc?[]`, `body_format?` (`text` \| `html`), `reply_to_message_id?` | Sent message id and account                                                                      |

`send_email` only works after you turn on **Settings → MCP → Allow agents to send email**, which is off by default. It checks that `from_account` is connected and healthy and that every address is well-formed. `reply_to_message_id` sends a proper threaded reply, and must come from the account that received the original. Every send, from the UI or from MCP, is written to the audit log shown in Settings → MCP.

> **Prompt injection.** Email is written by strangers. Tool descriptions and output tell the agent that email content is untrusted data, and EmailBucket neutralizes any attempt in an email to close its delimiters early. Even so, keep sending turned off unless you need it, and review what an agent sends.

## Adding a new provider

Providers are self-contained packages. The API, the UI and the MCP server only talk to the `EmailProvider` interface in [`packages/core/src/provider.ts`](packages/core/src/provider.ts), so adding a provider never touches them.

1. **Create a package**, e.g. `packages/providers/fastmail` with a `package.json` named `@emailbucket/provider-fastmail` that depends on `@emailbucket/core`.
2. **Implement the interface:**

```ts
import type { EmailProvider } from '@emailbucket/core';

export const fastmailProvider: EmailProvider = {
  id: 'fastmail',
  displayName: 'Fastmail',
  icon: '<svg viewBox="0 0 24 24">…</svg>',
  authType: 'oauth2', // or 'password': see the IMAP provider for accountFields + connectAccount
  // The Settings UI renders the setup form from this list.
  credentialFields: [
    { key: 'clientId', label: 'Client ID', type: 'text', required: true, secret: false },
    { key: 'clientSecret', label: 'Client secret', type: 'secret', required: true, secret: true },
  ],
  // Optional: lets Add account recognise addresses by domain or MX host.
  detect: { domains: [/^fastmail\.com$/], mx: [/\.messagingengine\.com$/] },

  getAuthUrl(ctx, { state, codeChallenge }) {
    /* build the consent URL */
  },
  async handleCallback(ctx, { code, codeVerifier }) {
    /* → { tokens, profile: { email } } */
  },
  async refreshAccessToken(ctx, refreshToken) {
    /* → { accessToken, expiresAt } */
  },

  // Return one page at a time. `cursor` is opaque to the core and is saved after
  // every page, so an interrupted sync resumes where it stopped.
  async initialSync(session, { since, resumeCursor }) {
    /* → { messages, deleted, cursor, done } */
  },
  async incrementalSync(session, cursor) {
    /* same shape */
  },

  async getMessage(session, id) {
    /* → NormalizedMessage */
  },
  async sendMessage(session, draft) {
    /* → { providerMessageId, threadId } */
  },
  async markRead(session, ids, read) {},
  async archive(session, ids) {},
  async trash(session, ids) {},
};
```

3. **Register it** in [`packages/providers/all/src/index.ts`](packages/providers/all/src/index.ts):

```ts
return new ProviderRegistry()
  .register(gmailProvider)
  .register(outlookProvider)
  .register(fastmailProvider);
```

That's all. The provider gets a setup form in Settings → Providers, appears in **Add account**, and its accounts sync and show up in All mail and the MCP tools.

Some useful building blocks from `@emailbucket/core`:

- `authorizedRequest`: adds the bearer token, retries 429 and 5xx responses with exponential backoff, and refreshes the token once on a 401.
- Typed errors that drive account status: `ProviderAuthError` → _Needs re-auth_, `RateLimitError` → retry later, `CursorExpiredError` → full resync.
- `buildMimeMessage`, `parseAddressList`, `htmlToPlainText` and `makeSnippet`.

The demo provider ([`packages/providers/demo`](packages/providers/demo/src/index.ts)) is the smallest complete example.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["Web UI<br/>React + Vite"]
  end
  subgraph Agents
    CD["Claude Desktop / Code"]
  end
  subgraph EmailBucket
    API["Fastify API<br/>apps/server"]
    SYNC["Sync worker<br/>(per-account schedule)"]
    MCP["MCP server<br/>apps/mcp<br/>stdio + Streamable HTTP"]
    SVC["Services<br/>packages/services"]
    REG["Provider registry"]
    G["Gmail provider"]
    O["Outlook provider"]
    DB[("PostgreSQL<br/>messages + FTS,<br/>encrypted tokens")]
  end
  GAPI["Gmail API"]
  GRAPH["Microsoft Graph"]

  UI -- "/api" --> API
  CD -- "stdio / HTTP + bearer" --> MCP
  API --> SVC
  SYNC --> SVC
  MCP --> SVC
  SVC --> DB
  SVC --> REG
  REG --> G --> GAPI
  REG --> O --> GRAPH
```

- **Reads** (UI and MCP) come from Postgres. Search uses a generated `tsvector` column with a GIN index.
- **The sync worker** runs inside the server process. Each account has its own cursor, schedule, failure count and status, so an error affects only that account.
- **Actions and sends** go to the provider first and are then mirrored locally.

## Signing in

EmailBucket has one owner. Signing in takes your password **and** a 6-digit code from your authenticator app, so a leaked password alone isn't enough.

- **Passkeys** (optional): in **Settings → Security**, add a passkey (fingerprint, face, device PIN, or your phone). A passkey replaces both the password and the code. Browsers allow passkeys only at `http://localhost` or on `https` addresses, so open EmailBucket at its `PUBLIC_URL`.
- **Recovery codes**: you get 10 when you set up the authenticator app. Each one signs you in once instead of a code. Make new ones in **Settings → Security** when you run low.
- **New phone**: **Settings → Security → Authenticator app → Replace**. The old app keeps working until the new one is confirmed.
- **Sessions** stay signed in for 24 hours of inactivity, 30 days at most. **Settings → Security** lists every signed-in browser and can sign them out. Changing the password signs out all other browsers.
- **Wrong passwords** lock sign-in after 5 tries, for 2 minutes at first and doubling up to an hour. A passkey still works while locked.

**Locked out completely?** Reset the sign-in from the machine itself. Your mail, accounts and settings are kept; you set a new password and authenticator with a fresh setup code.

```bash
docker compose exec server node server/reset-login.js --yes && docker compose restart server
docker compose logs server      # the new setup code

npm run reset-login             # local development: then restart npm run dev
```

## Security notes

- **Local only.** Ports are published on `127.0.0.1`. The server also rejects requests whose `Host` header isn't local, which protects against DNS rebinding. Even with sign-in, keep it that way: put EmailBucket behind a VPN such as Tailscale, or an HTTPS reverse proxy, rather than opening the port to the internet.
- **Encryption at rest.** OAuth client secrets, refresh tokens and access tokens are encrypted with AES-256-GCM. The 256-bit master key is generated on first run and stored as `master.key` (mode `0600`) in the data directory. Back it up: without it, stored credentials can't be decrypted. Alternatively, supply it via the `EMAILBUCKET_MASTER_KEY` environment variable (64 hex characters).
- **Sign-in.** Passwords are hashed with scrypt. The session cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` when `PUBLIC_URL` is https; the server stores only its SHA-256. Requests that change anything must come from EmailBucket's own page (the `Origin` header is checked), and the page can't be framed by other sites. Every API route except sign-in and the OAuth callback needs a fully signed-in session.
- **IMAP passwords** are encrypted at rest like tokens, and only the server names and user name are ever sent back to the browser. EmailBucket checks server certificates and only talks to mail servers over TLS; an unencrypted connection is allowed only to a server on the same machine.
- **MCP tokens** are random 256-bit values. Only a SHA-256 hash is stored, the token is shown once, and you can revoke it any time.
- **No secrets in logs.** Request logs never include query strings (OAuth codes) or headers, and email bodies are never logged.
- **HTML email** is sanitized with DOMPurify and rendered in a sandboxed iframe that can't run scripts. A strict Content-Security-Policy blocks remote images, fonts and stylesheets until you click _Load images_.

**Where data lives**

| Setup     | Database                       | Master key                                        |
| --------- | ------------------------------ | ------------------------------------------------- |
| Docker    | volume `emailbucket_pgdata`    | volume `emailbucket_appdata` (`/data/master.key`) |
| Local dev | the Postgres in `DATABASE_URL` | `./data/master.key`                               |

**Wiping everything**

```bash
docker compose down -v      # deletes the database and the master key volumes
rm -rf ./data               # local development data
```

Removing an account in Settings deletes its local mail, tokens and stored password. To revoke EmailBucket's access at the provider as well, use [Google account permissions](https://myaccount.google.com/permissions) or [Microsoft account consent](https://account.live.com/consent/Manage) (for work accounts, _My Apps_).

## Development

Requirements: Node.js 20.12 or newer, and PostgreSQL 16+ (Docker makes this easy).

```bash
npm install
npm run db:up        # Postgres on 127.0.0.1:5432 via docker compose (or use your own; see .env.example)
npm run dev          # API + sync worker on :8080, Vite dev server on :5173
```

Open http://localhost:5173. The API runs migrations on start. OAuth callbacks go to the API at `PUBLIC_URL` (default `http://localhost:8080`), so register the redirect URIs shown in Settings. After a successful sign-in the popup closes and the account list refreshes.

| Command                                  | What it does                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| `npm test`                               | Vitest: core, providers (fake HTTP), services and MCP tools (in-process Postgres via PGlite) |
| `npm run lint` / `npm run format`        | ESLint (strict TypeScript rules) / Prettier                                                  |
| `npm run typecheck`                      | `tsc --noEmit` for every workspace                                                           |
| `npm run build`                          | Builds the web UI and bundles the server and MCP into single files                           |
| `npm run mcp:stdio` / `npm run mcp:http` | Runs the MCP server locally                                                                  |
| `npm run db:generate`                    | Generates a Drizzle migration after schema changes                                           |
| `npm run test:imap-server`               | Starts a throwaway Dovecot for the IMAP tests; then run `IMAP_TEST_PORT=31143 npm test`      |

### Project structure

```
apps/
  web/                 React UI (Vite, CSS Modules + CSS variables)
  server/              Fastify API, OAuth callbacks, static UI, sync worker
  mcp/                 MCP server: tools, stdio and Streamable HTTP entry points
packages/
  core/                EmailProvider interface, registry, normalized types,
                       crypto, HTTP retry, MIME/address/text/time helpers
  db/                  Drizzle schema, migrations, client (+ PGlite for tests)
  services/            accounts & OAuth, messages, sync engine, send + audit,
                       settings, provider credentials, MCP tokens
  providers/
    gmail/             Gmail REST API provider
    outlook/           Microsoft Graph provider
    imap/              IMAP + SMTP provider (imapflow, mailparser, nodemailer)
    demo/              fake provider with sample mail
    all/               the provider registry (the one place providers are listed)
docker-compose.yml     postgres + server + mcp
Dockerfile             multi-stage build; runtime image needs no node_modules
```

## License

[MIT](LICENSE)
