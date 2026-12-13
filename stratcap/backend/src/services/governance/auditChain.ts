import { QueryTypes, Transaction, Op } from 'sequelize';
import sequelize from '../../db/database';
import AuditLog, { AuditLogAttributes } from '../../models/AuditLog';
import logger from '../../utils/logger';
import { canonicalJson, sha256Hex } from './canonical';

/**
 * Tamper-evident audit trail.
 *
 * Every appended row gets `chain_seq` (1, 2, 3 ...), `prev_hash` (the previous row's hash, or
 * GENESIS_HASH for seq 1) and `hash` = SHA-256 over a canonical serialization of the row's
 * content plus seq and prev_hash. Editing a row breaks its own hash; deleting one leaves a gap in
 * chain_seq and a prev_hash that no longer matches.
 *
 * Appends from every replica are serialized by a transaction-scoped Postgres advisory lock held
 * only for the few statements of the append, so seq/prev_hash never fork. The audit middleware
 * writes after the HTTP response is sent, so the lock never sits on an API request's critical path.
 *
 * Rows written before this chain existed keep NULL seq/hash ("legacy"): they are counted by
 * verify but not certified, since hashing them now would vouch for data nobody protected.
 */

export const GENESIS_HASH = '0'.repeat(64);
// Arbitrary constant shared by every replica; only this module takes this advisory lock.
export const AUDIT_CHAIN_LOCK_KEY = 7413900611;
const CHAIN_APPEND_ATTEMPTS = 3;

type AuditAction = AuditLogAttributes['action'];

export interface AuditEntryInput {
  entityType: string;
  entityId: number;
  action: AuditAction;
  userId: number;
  fundId?: number | null;
  userAgent?: string;
  ipAddress?: string;
  sessionId?: string;
  oldValues?: Record<string, any>;
  newValues?: Record<string, any>;
  metadata?: Record<string, any>;
  description?: string;
}

export const classifyAudit = (
  action: string,
  entityType: string,
): { riskLevel: AuditLogAttributes['riskLevel']; complianceRelevant: boolean } => {
  let riskLevel: AuditLogAttributes['riskLevel'] = 'low';
  let complianceRelevant = false;
  if (['delete', 'approve', 'reject'].includes(action)) {
    riskLevel = 'high';
    complianceRelevant = true;
  }
  if (action === 'delete' && ['fund', 'investor', 'transaction'].includes(entityType)) riskLevel = 'critical';
  if (['fund', 'investor', 'commitment', 'transaction', 'fee', 'approval_request', 'approval_policy', 'audit_log'].includes(entityType)) {
    complianceRelevant = true;
  }
  if (action === 'access_denied') {
    riskLevel = 'high';
    complianceRelevant = true;
  }
  if (action === 'export') complianceRelevant = true;
  return { riskLevel, complianceRelevant };
};

export interface HashableAuditRow {
  chainSeq?: string | number | null;
  prevHash?: string | null;
  entityType: string;
  entityId: number;
  action: string;
  userId: number;
  fundId?: number | null;
  userAgent?: string | null;
  ipAddress?: string | null;
  sessionId?: string | null;
  oldValues?: unknown;
  newValues?: unknown;
  changes?: string[] | null;
  metadata?: unknown;
  riskLevel: string;
  complianceRelevant: boolean;
  description?: string | null;
  timestamp: Date | string;
}

const isoOf = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();

/** SHA-256 over the canonical form of a row; `id` and `hash` itself are excluded. */
export const computeAuditHash = (row: HashableAuditRow): string =>
  sha256Hex(
    canonicalJson({
      v: 1,
      chainSeq: row.chainSeq === null || row.chainSeq === undefined ? null : String(row.chainSeq),
      prevHash: row.prevHash ?? null,
      entityType: row.entityType,
      entityId: Number(row.entityId),
      action: row.action,
      userId: Number(row.userId),
      fundId: row.fundId === null || row.fundId === undefined ? null : Number(row.fundId),
      userAgent: row.userAgent ?? null,
      ipAddress: row.ipAddress ?? null,
      sessionId: row.sessionId ?? null,
      oldValues: row.oldValues ?? null,
      newValues: row.newValues ?? null,
      changes: row.changes ?? [],
      metadata: row.metadata ?? {},
      riskLevel: row.riskLevel,
      complianceRelevant: Boolean(row.complianceRelevant),
      description: row.description ?? null,
      timestamp: isoOf(row.timestamp),
    }),
  );

const buildAttributes = (input: AuditEntryInput) => {
  const { riskLevel, complianceRelevant } = classifyAudit(input.action, input.entityType);
  let changes: string[] = [];
  if (input.oldValues && input.newValues) {
    changes = Object.keys(input.newValues).filter(
      (key) => JSON.stringify(input.oldValues![key]) !== JSON.stringify(input.newValues![key]),
    );
  }
  return {
    entityType: input.entityType,
    entityId: input.entityId,
    action: input.action,
    userId: input.userId,
    fundId: input.fundId ?? null,
    userAgent: input.userAgent,
    ipAddress: input.ipAddress,
    sessionId: input.sessionId,
    oldValues: input.oldValues,
    newValues: input.newValues,
    changes,
    metadata: input.metadata ?? {},
    riskLevel,
    complianceRelevant,
    description: input.description,
    timestamp: new Date(),
  };
};

const appendChainedIn = async (attrs: ReturnType<typeof buildAttributes>, transaction: Transaction): Promise<AuditLog> => {
  await sequelize.query('SELECT pg_advisory_xact_lock(:key)', {
    replacements: { key: AUDIT_CHAIN_LOCK_KEY },
    transaction,
  });
  const [last] = await sequelize.query<{ chain_seq: string; hash: string | null }>(
    'SELECT chain_seq, hash FROM "AuditLogs" WHERE chain_seq IS NOT NULL ORDER BY chain_seq DESC LIMIT 1',
    { type: QueryTypes.SELECT, transaction },
  );
  const chainSeq = last ? Number(last.chain_seq) + 1 : 1;
  const prevHash = last ? last.hash ?? GENESIS_HASH : GENESIS_HASH;
  // Postgres RETURNING gives the stored (normalized) values, so the hash covers exactly what verify will read.
  const row = await AuditLog.create({ ...attrs, chainSeq, prevHash } as any, { transaction });
  const hash = computeAuditHash(row.get({ plain: true }) as HashableAuditRow);
  await AuditLog.update({ hash } as any, { where: { id: row.id }, transaction });
  row.setDataValue('hash', hash);
  return row;
};

/**
 * Append an audit row to the chain.
 *
 * With `transaction`, the row commits or rolls back with the caller's work (a failure throws and
 * aborts the caller). Without one, the append retries and, if the chain still cannot be
 * extended, stores the row unchained with `metadata.chainError` so the event is never dropped;
 * verify reports such rows. Only if that insert also fails is the full entry written to the
 * error log as the last copy.
 */
export async function appendAuditEntry(
  input: AuditEntryInput,
  options: { transaction?: Transaction } = {},
): Promise<AuditLog> {
  const attrs = buildAttributes(input);
  if (options.transaction) return appendChainedIn(attrs, options.transaction);

  let lastError: unknown;
  for (let attempt = 1; attempt <= CHAIN_APPEND_ATTEMPTS; attempt += 1) {
    try {
      return await sequelize.transaction((t) => appendChainedIn(attrs, t));
    } catch (error) {
      lastError = error;
    }
  }
  const chainError = lastError instanceof Error ? lastError.message : String(lastError);
  logger.error('Audit chain append failed; storing the row unchained', { chainError, entityType: input.entityType });
  try {
    return await AuditLog.create({ ...attrs, metadata: { ...attrs.metadata, chainError } } as any);
  } catch (error) {
    logger.error('AUDIT_WRITE_FAILED', {
      entry: attrs,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export type ChainBreakReason = 'missing_rows' | 'prev_hash_mismatch' | 'hash_mismatch' | 'hash_missing';

export interface ChainBreak {
  reason: ChainBreakReason;
  chainSeq: number;
  auditLogId: number | null;
  detail: string;
}

export interface VerifiableRow extends HashableAuditRow {
  id: number;
  hash?: string | null;
}

/** Stateful walker so verify can stream rows in batches; pure, used directly by unit tests. */
export class ChainVerifier {
  private expectedSeq = 1;
  private prevHash = GENESIS_HASH;
  checked = 0;
  broken: ChainBreak | null = null;
  head: { chainSeq: number; auditLogId: number; hash: string; timestamp: string } | null = null;

  /** Returns false once a break has been found. */
  push(row: VerifiableRow): boolean {
    if (this.broken) return false;
    const seq = Number(row.chainSeq);
    if (seq !== this.expectedSeq) {
      this.broken = {
        reason: 'missing_rows',
        chainSeq: this.expectedSeq,
        auditLogId: row.id,
        detail: seq > this.expectedSeq
          ? `chain_seq ${this.expectedSeq}..${seq - 1} missing before audit log ${row.id}`
          : `chain_seq ${seq} out of order at audit log ${row.id}`,
      };
      return false;
    }
    if ((row.prevHash ?? null) !== this.prevHash) {
      this.broken = {
        reason: 'prev_hash_mismatch',
        chainSeq: seq,
        auditLogId: row.id,
        detail: `prev_hash of audit log ${row.id} does not match the hash of chain_seq ${seq - 1} (that row was altered or replaced)`,
      };
      return false;
    }
    if (!row.hash) {
      this.broken = { reason: 'hash_missing', chainSeq: seq, auditLogId: row.id, detail: `audit log ${row.id} has no hash` };
      return false;
    }
    const recomputed = computeAuditHash(row);
    if (recomputed !== row.hash) {
      this.broken = {
        reason: 'hash_mismatch',
        chainSeq: seq,
        auditLogId: row.id,
        detail: `content of audit log ${row.id} no longer matches its stored hash (row edited)`,
      };
      return false;
    }
    this.checked += 1;
    this.prevHash = row.hash;
    this.expectedSeq += 1;
    this.head = { chainSeq: seq, auditLogId: row.id, hash: row.hash, timestamp: isoOf(row.timestamp) };
    return true;
  }
}

export interface ChainVerification {
  ok: boolean;
  checkedRows: number;
  legacyUnchainedRows: number;
  unchainedRowsAfterChainStart: number;
  head: ChainVerifier['head'];
  firstBrokenLink: ChainBreak | null;
  verifiedAt: string;
}

export async function verifyAuditChain(batchSize = 1000): Promise<ChainVerification> {
  const verifier = new ChainVerifier();
  let after = 0;
  for (;;) {
    const rows = (await AuditLog.findAll({
      where: { chainSeq: { [Op.gt]: after } } as any,
      order: [['chainSeq', 'ASC']],
      limit: batchSize,
      raw: true,
    })) as unknown as VerifiableRow[];
    if (rows.length === 0) break;
    let keepGoing = true;
    for (const row of rows) {
      if (!verifier.push(row)) {
        keepGoing = false;
        break;
      }
    }
    if (!keepGoing || rows.length < batchSize) break;
    after = Number(rows[rows.length - 1].chainSeq);
  }

  const [counts] = await sequelize.query<{ legacy: string; after_start: string }>(
    `WITH start AS (SELECT MIN(id) AS first_id FROM "AuditLogs" WHERE chain_seq IS NOT NULL)
     SELECT
       COUNT(*) FILTER (WHERE a.chain_seq IS NULL AND (s.first_id IS NULL OR a.id < s.first_id)) AS legacy,
       COUNT(*) FILTER (WHERE a.chain_seq IS NULL AND s.first_id IS NOT NULL AND a.id > s.first_id) AS after_start
     FROM "AuditLogs" a CROSS JOIN start s`,
    { type: QueryTypes.SELECT },
  );

  return {
    ok: verifier.broken === null,
    checkedRows: verifier.checked,
    legacyUnchainedRows: Number(counts?.legacy ?? 0),
    unchainedRowsAfterChainStart: Number(counts?.after_start ?? 0),
    head: verifier.head,
    firstBrokenLink: verifier.broken,
    verifiedAt: new Date().toISOString(),
  };
}
