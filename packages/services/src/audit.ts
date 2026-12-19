import { desc } from 'drizzle-orm';
import { auditLog, type AuditLogRow } from '@emailbucket/db';
import type { AuditEntryDto } from '@emailbucket/core/api';
import { first, type ServiceDeps } from './deps.js';

export class AuditService {
  constructor(private readonly deps: ServiceDeps) {}

  async record(entry: Omit<AuditLogRow, 'id' | 'createdAt'>): Promise<AuditLogRow> {
    return first(await this.deps.db.insert(auditLog).values(entry).returning());
  }

  async list(limit = 100): Promise<AuditEntryDto[]> {
    const rows = await this.deps.db
      .select()
      .from(auditLog)
      .orderBy(desc(auditLog.createdAt))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      accountEmail: r.accountEmail,
      recipients: r.recipients,
      subject: r.subject,
      source: r.source,
      status: r.status,
      error: r.error,
    }));
  }
}
