import { Transaction } from 'sequelize';
import sequelize from '../../db/database';
import ApprovalPolicy from '../../models/ApprovalPolicy';
import ApprovalRequest from '../../models/ApprovalRequest';
import { appendAuditEntry } from './auditChain';
import type { ApprovalStore, NewRequestRecord, PolicyRecord, RequestRecord } from './types';

const toPolicy = (row: ApprovalPolicy): PolicyRecord => ({
  actionType: row.actionType,
  description: row.description ?? null,
  enabled: Boolean(row.enabled),
  mandatory: Boolean(row.mandatory),
  thresholdAmount: row.thresholdAmount ?? null,
  approverRoles: Array.isArray(row.approverRoles) ? row.approverRoles : [],
  requiredApprovals: Number(row.requiredApprovals),
  expiryHours: Number(row.expiryHours),
});

export const toRequestRecord = (row: ApprovalRequest): RequestRecord => {
  const plain = row.get({ plain: true }) as RequestRecord;
  return {
    ...plain,
    decisions: Array.isArray(plain.decisions) ? plain.decisions : [],
    approverRoles: Array.isArray(plain.approverRoles) ? plain.approverRoles : [],
    expiresAt: new Date(plain.expiresAt),
  };
};

const SAVED_FIELDS = ['status', 'decisions', 'executionResult', 'executionError', 'decidedAt', 'executedAt'] as const;

export const sequelizeApprovalStore: ApprovalStore = {
  transaction: (fn) => sequelize.transaction((t) => fn(t)),

  savepoint: (tx, fn) => sequelize.transaction({ transaction: tx as Transaction }, (sp) => fn(sp)),

  async getPolicy(policyKey) {
    const row = await ApprovalPolicy.findOne({ where: { actionType: policyKey } });
    return row ? toPolicy(row) : null;
  },

  async findOpenRequest(actionType, entityType, entityId, tx) {
    const row = await ApprovalRequest.findOne({
      where: { actionType, entityType, entityId, status: 'pending' },
      transaction: tx as Transaction | undefined,
      lock: tx ? Transaction.LOCK.UPDATE : undefined,
    });
    return row ? toRequestRecord(row) : null;
  },

  async createRequest(data: NewRequestRecord, tx) {
    const row = await ApprovalRequest.create(data as any, { transaction: tx as Transaction });
    return toRequestRecord(row);
  },

  async lockRequest(id, tx) {
    const row = await ApprovalRequest.findByPk(id, { transaction: tx as Transaction, lock: Transaction.LOCK.UPDATE });
    return row ? toRequestRecord(row) : null;
  },

  async saveRequest(record, tx) {
    const changes: Record<string, unknown> = {};
    for (const field of SAVED_FIELDS) changes[field] = record[field] ?? null;
    await ApprovalRequest.update(changes as any, { where: { id: record.id }, transaction: tx as Transaction });
  },

  async audit(entry, tx) {
    await appendAuditEntry(entry, { transaction: tx as Transaction });
  },
};
