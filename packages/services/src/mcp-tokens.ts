import { and, desc, eq, isNull } from 'drizzle-orm';
import { mcpTokens } from '@emailbucket/db';
import { randomToken, sha256Hex } from '@emailbucket/core';
import type { McpTokenDto } from '@emailbucket/core/api';
import type { ServiceDeps } from './deps.js';
import { first, UserError } from './deps.js';

const TOKEN_PREFIX = 'ebk_';

export class McpTokenService {
  constructor(private readonly deps: ServiceDeps) {}

  /** Creates a token. The plaintext is returned once and never stored. */
  async create(name: string): Promise<{ token: string; info: McpTokenDto }> {
    const label = name.trim() || 'MCP client';
    if (label.length > 64) throw new UserError('Token name must be at most 64 characters');
    const token = TOKEN_PREFIX + randomToken(32);
    const row = first(
      await this.deps.db
        .insert(mcpTokens)
        .values({ name: label, tokenHash: sha256Hex(token), prefix: token.slice(0, 10) })
        .returning(),
    );
    return { token, info: this.toDto(row) };
  }

  async list(): Promise<McpTokenDto[]> {
    const rows = await this.deps.db.select().from(mcpTokens).orderBy(desc(mcpTokens.createdAt));
    return rows.map((r) => this.toDto(r));
  }

  async revoke(id: string): Promise<void> {
    await this.deps.db.update(mcpTokens).set({ revokedAt: new Date() }).where(eq(mcpTokens.id, id));
  }

  /** Returns true if the token is valid and not revoked; records last use. */
  async verify(token: string): Promise<boolean> {
    if (!token.startsWith(TOKEN_PREFIX)) return false;
    const [row] = await this.deps.db
      .select()
      .from(mcpTokens)
      .where(and(eq(mcpTokens.tokenHash, sha256Hex(token)), isNull(mcpTokens.revokedAt)));
    if (!row) return false;
    await this.deps.db
      .update(mcpTokens)
      .set({ lastUsedAt: new Date() })
      .where(eq(mcpTokens.id, row.id));
    return true;
  }

  private toDto(r: typeof mcpTokens.$inferSelect): McpTokenDto {
    return {
      id: r.id,
      name: r.name,
      prefix: r.prefix,
      createdAt: r.createdAt.toISOString(),
      lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
      revokedAt: r.revokedAt?.toISOString() ?? null,
    };
  }
}
