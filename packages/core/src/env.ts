import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/** Finds the monorepo root (the directory whose package.json declares workspaces). */
export function findRepoRoot(start = process.cwd()): string | null {
  let dir = resolve(start);
  for (;;) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const json = JSON.parse(readFileSync(pkg, 'utf8')) as { workspaces?: unknown };
        if (json.workspaces) return dir;
      } catch {
        // keep walking
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Loads `<repo root>/.env` if it exists. Existing environment variables win. */
export function loadDotEnv(): void {
  const root = findRepoRoot();
  if (!root) return;
  const path = join(root, '.env');
  if (existsSync(path)) process.loadEnvFile(path);
}

export interface AppConfig {
  port: number;
  mcpPort: number;
  host: string;
  publicUrl: string;
  dataDir: string;
  databaseUrl: string;
  logLevel: string;
  /** Extra Host header values accepted (DNS-rebinding protection). */
  allowedHosts: string[];
  webDistDir: string | null;
}

export function loadConfig(env = process.env): AppConfig {
  loadDotEnv();
  const root = findRepoRoot() ?? process.cwd();
  const resolveFromRoot = (p: string) => (isAbsolute(p) ? p : resolve(root, p));
  const port = Number(env.PORT ?? 8080);
  const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
  return {
    port,
    mcpPort: Number(env.MCP_PORT ?? 3100),
    host: env.HOST ?? '127.0.0.1',
    publicUrl,
    dataDir: resolveFromRoot(env.DATA_DIR ?? './data'),
    databaseUrl:
      env.DATABASE_URL ?? 'postgres://emailbucket:emailbucket@127.0.0.1:5432/emailbucket',
    logLevel: env.LOG_LEVEL ?? 'info',
    allowedHosts: (env.ALLOWED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
    webDistDir: env.WEB_DIST_DIR ? resolveFromRoot(env.WEB_DIST_DIR) : null,
  };
}
