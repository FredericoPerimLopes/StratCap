import crypto from 'crypto';
import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import sequelize from '../../db/database';
import { JournalEntry, JournalEntryLineItem } from '../../models/JournalEntry';
import { GLAccount } from '../../models/GLAccount';
import Fund from '../../models/Fund';
import ExternalAccountMapping, { ACCOUNTING_TARGETS, AccountingTarget } from '../../models/ExternalAccountMapping';
import AccountingExportRun, { AccountingExportRunEntry } from '../../models/AccountingExportRun';
import logger from '../../utils/logger';
import { getStorage, getStorageFor, signedUrlTtlSeconds } from '../storage';
import { getConnector } from './connectors';
import { toCsv, EXPORT_DATE_FORMATS } from './csv';
import { assertEntriesBalance, buildExportEntries, describeUnmapped, SourceEntry } from './entryBuilder';
import { AccountingExportError, AccountingFileConnector, ConnectorOptions } from './types';

export interface ExportRequest {
  fundId: number;
  target: AccountingTarget;
  periodStart: string;
  periodEnd: string;
  reexport?: boolean;
  reason?: string;
  options?: ConnectorOptions;
  userId: number;
}

function connectorFor(target: string): AccountingFileConnector {
  const connector = getConnector(target);
  if (!connector) throw new AccountingExportError(`Unknown target ${target}; use one of ${ACCOUNTING_TARGETS.join(', ')}`);
  return connector;
}

async function mappingsFor(fundId: number, target: AccountingTarget) {
  const rows = await ExternalAccountMapping.findAll({ where: { fundId, target } });
  return new Map(rows.map((m) => [m.glAccountId, m]));
}

/** Posted entries (and reversed ones, whose reversal entries are posted too) in the period. */
async function loadEntries(fundId: number, target: AccountingTarget, start: string, end: string, includeExported: boolean) {
  const rows = await JournalEntry.findAll({
    where: { fundId, status: { [Op.in]: ['posted', 'reversed'] }, entryDate: { [Op.between]: [start, `${end}T23:59:59.999Z`] } },
    include: [{ model: JournalEntryLineItem, as: 'lineItems', include: [{ model: GLAccount, as: 'glAccount', attributes: ['id', 'accountNumber', 'accountName'] }] }],
    order: [['entryDate', 'ASC'], ['id', 'ASC']],
  });
  const exported = new Set(
    (await AccountingExportRunEntry.findAll({
      where: { target, isReexport: false, journalEntryId: { [Op.in]: rows.map((r) => r.id) } },
      attributes: ['journalEntryId'],
    })).map((r) => r.journalEntryId),
  );
  const originals = new Map<number, string>();
  const reversalOfIds = rows.map((r) => Number(r.metadata?.reversalOf)).filter((n) => Number.isInteger(n) && n > 0);
  if (reversalOfIds.length) {
    for (const o of await JournalEntry.findAll({ where: { id: { [Op.in]: reversalOfIds } }, attributes: ['id', 'entryNumber'] })) {
      originals.set(o.id, o.entryNumber);
    }
  }
  const selected = rows.filter((r) => includeExported || !exported.has(r.id));
  const entries: SourceEntry[] = selected.map((r) => ({
    id: r.id,
    entryNumber: r.entryNumber,
    entryDate: r.entryDate,
    description: r.description,
    reference: r.reference,
    status: r.status as 'posted' | 'reversed',
    currency: r.currency,
    functionalCurrency: r.functionalCurrency,
    exchangeRate: r.exchangeRate,
    reversalOfEntryNumber: originals.get(Number(r.metadata?.reversalOf)) ?? null,
    lines: (r.lineItems || []).map((li: any) => ({
      lineNumber: li.lineNumber,
      glAccountId: li.glAccountId,
      glAccountNumber: li.glAccount?.accountNumber ?? String(li.glAccountId),
      glAccountName: li.glAccount?.accountName ?? '',
      debitAmount: li.debitAmount,
      creditAmount: li.creditAmount,
      functionalDebitAmount: li.functionalDebitAmount,
      functionalCreditAmount: li.functionalCreditAmount,
      description: li.description,
    })),
  }));
  return { entries, alreadyExported: rows.filter((r) => exported.has(r.id)).length, total: rows.length, exported };
}

function validatePeriod(start: string, end: string) {
  const ok = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
  if (!ok(start) || !ok(end)) throw new AccountingExportError('periodStart and periodEnd must be YYYY-MM-DD dates');
  if (start > end) throw new AccountingExportError('periodStart must not be after periodEnd');
}

function validateOptions(options: ConnectorOptions | undefined): ConnectorOptions {
  const o = options || {};
  if (o.dateFormat && !(EXPORT_DATE_FORMATS as readonly string[]).includes(o.dateFormat)) {
    throw new AccountingExportError(`dateFormat must be one of ${EXPORT_DATE_FORMATS.join(', ')}`);
  }
  return {
    dateFormat: o.dateFormat,
    subsidiary: o.subsidiary ? String(o.subsidiary).slice(0, 200) : undefined,
    defaultTaxRate: o.defaultTaxRate ? String(o.defaultTaxRate).slice(0, 100) : undefined,
  };
}

export async function previewExport(fundId: number, target: AccountingTarget, periodStart: string, periodEnd: string) {
  validatePeriod(periodStart, periodEnd);
  const connector = connectorFor(target);
  const { entries, alreadyExported, total } = await loadEntries(fundId, target, periodStart, periodEnd, false);
  const unmapped = describeUnmapped(entries, await mappingsFor(fundId, target), connector);
  return { target, periodStart, periodEnd, entriesInPeriod: total, alreadyExported, toExport: entries.length, unmappedAccounts: unmapped };
}

export async function runExport(req: ExportRequest) {
  validatePeriod(req.periodStart, req.periodEnd);
  const connector = connectorFor(req.target);
  const options = validateOptions(req.options);
  if (req.reexport && !(req.reason && req.reason.trim().length >= 3)) {
    throw new AccountingExportError('A re-export needs a reason');
  }
  const fund = await Fund.findByPk(req.fundId, { attributes: ['id', 'name'] });
  if (!fund) throw new AccountingExportError('Fund not found', 404);

  const { entries: source, exported } = await loadEntries(req.fundId, req.target, req.periodStart, req.periodEnd, Boolean(req.reexport));
  if (!source.length) {
    return { run: null, entryCount: 0, message: 'No posted journal entries in this period that have not already been exported to this target' };
  }
  const mappings = await mappingsFor(req.fundId, req.target);
  const unmapped = describeUnmapped(source, mappings, connector);
  if (unmapped.length) {
    throw new AccountingExportError(`${unmapped.length} GL account(s) are not mapped for ${connector.label}; map them before exporting`, 422, { unmappedAccounts: unmapped });
  }
  const { entries, warnings } = buildExportEntries(source, mappings);
  assertEntriesBalance(entries, connector.currencyMode);
  const rows = connector.buildRows(entries, options);
  const csv = toCsv(connector.columns, rows);
  const buffer = Buffer.from(csv, 'utf8');
  const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const native = connector.currencyMode === 'native';
  const totalDebit = entries.reduce((s, e) => e.lines.reduce((t, l) => t.plus(native ? l.debit : l.functionalDebit), s), new Decimal(0));
  const totalCredit = entries.reduce((s, e) => e.lines.reduce((t, l) => t.plus(native ? l.credit : l.functionalCredit), s), new Decimal(0));
  const fileName = `stratcap-fund${req.fundId}-${req.target}-${req.periodStart}_${req.periodEnd}${req.reexport ? '-reexport' : ''}.csv`;
  const key = `accounting-exports/fund-${req.fundId}/${req.target}/${crypto.randomUUID()}.csv`;
  const stored = await getStorage().put(key, buffer, { contentType: 'text/csv', contentLength: buffer.length });

  try {
    const run = await sequelize.transaction(async (transaction) => {
      const created = await AccountingExportRun.create({
        fundId: req.fundId,
        target: req.target,
        periodStart: req.periodStart,
        periodEnd: req.periodEnd,
        entryCount: entries.length,
        lineCount: rows.length,
        totalDebit: totalDebit.toFixed(2),
        totalCredit: totalCredit.toFixed(2),
        fileName,
        fileHash,
        storageDriver: stored.driver,
        storageKey: stored.key,
        isReexport: Boolean(req.reexport),
        reexportReason: req.reexport ? req.reason!.trim() : null,
        options: { ...options, currencyMode: connector.currencyMode },
        warnings,
        createdBy: req.userId,
      }, { transaction });
      await AccountingExportRunEntry.bulkCreate(
        entries.map((e) => ({
          runId: created.id,
          fundId: req.fundId,
          target: req.target,
          journalEntryId: e.journalEntryId,
          isReexport: exported.has(e.journalEntryId),
        })),
        { transaction },
      );
      return created;
    });
    return { run, entryCount: entries.length, warnings };
  } catch (error) {
    await getStorageFor(stored.driver).delete(stored.key).catch((e) => logger.warn(`Could not remove export file ${stored.key}: ${(e as Error).message}`));
    if ((error as any)?.name === 'SequelizeUniqueConstraintError') {
      throw new AccountingExportError('Another export of these entries to this target finished first; nothing was exported', 409);
    }
    throw error;
  }
}

export async function listRuns(fundId: number, target?: string) {
  return AccountingExportRun.findAll({
    where: { fundId, ...(target ? { target } : {}) },
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: 200,
  });
}

export async function downloadLink(runId: number) {
  const run = await AccountingExportRun.findByPk(runId);
  if (!run) throw new AccountingExportError('Export run not found', 404);
  const signed = await getStorageFor(run.storageDriver).getSignedDownloadUrl(run.storageKey, {
    expiresInSeconds: signedUrlTtlSeconds(),
    downloadFilename: run.fileName,
    contentType: 'text/csv',
  });
  return { url: signed.url, expiresAt: signed.expiresAt, fileName: run.fileName, fileHash: run.fileHash };
}

export async function listMappings(fundId: number, target?: string) {
  const mappings = await ExternalAccountMapping.findAll({
    where: { fundId, ...(target ? { target } : {}) },
    include: [{ model: GLAccount, as: 'glAccount', attributes: ['id', 'accountNumber', 'accountName', 'accountType'] }],
    order: [['target', 'ASC'], ['glAccountId', 'ASC']],
  });
  // Accounts the fund has posted to (or that are scoped to it) are the ones an export can need.
  const used = await sequelize.query<{ gl_account_id: number }>(
    `SELECT DISTINCT li.gl_account_id FROM "JournalEntryLineItems" li
       JOIN "JournalEntries" je ON je.id = li.journal_entry_id
      WHERE je.fund_id = :fundId AND je.status IN ('posted','reversed')`,
    { replacements: { fundId }, type: 'SELECT' as any },
  );
  const accounts = await GLAccount.findAll({
    where: { [Op.or]: [{ id: { [Op.in]: used.map((u) => u.gl_account_id) } }, { fundId }] },
    attributes: ['id', 'accountNumber', 'accountName', 'accountType'],
    order: [['accountNumber', 'ASC']],
  });
  return { mappings, accounts };
}

export interface MappingInput {
  glAccountId: number;
  externalAccountCode?: string | null;
  externalAccountName?: string | null;
  taxCode?: string | null;
}

export async function upsertMappings(fundId: number, target: AccountingTarget, items: MappingInput[], userId: number) {
  connectorFor(target);
  const ids = items.map((i) => i.glAccountId);
  const accounts = await GLAccount.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'fundId'] });
  const known = new Map(accounts.map((a) => [a.id, a]));
  const bad = ids.filter((id) => !known.has(id) || (known.get(id)!.fundId != null && known.get(id)!.fundId !== fundId));
  if (bad.length) throw new AccountingExportError(`GL account(s) ${bad.join(', ')} do not exist for this fund`, 404);
  return sequelize.transaction(async (transaction) => {
    const out: ExternalAccountMapping[] = [];
    for (const item of items) {
      const values = {
        externalAccountCode: item.externalAccountCode?.trim() || null,
        externalAccountName: item.externalAccountName?.trim() || null,
        taxCode: item.taxCode?.trim() || null,
        updatedBy: userId,
      };
      const existing = await ExternalAccountMapping.findOne({ where: { fundId, target, glAccountId: item.glAccountId }, transaction, lock: transaction.LOCK.UPDATE });
      out.push(existing
        ? await existing.update(values, { transaction })
        : await ExternalAccountMapping.create({ fundId, target, glAccountId: item.glAccountId, ...values }, { transaction }));
    }
    return out;
  });
}

export async function deleteMapping(id: number) {
  const row = await ExternalAccountMapping.findByPk(id);
  if (!row) throw new AccountingExportError('Mapping not found', 404);
  await row.destroy();
}
