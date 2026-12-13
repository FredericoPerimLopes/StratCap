import crypto from 'crypto';
import PDFDocument from 'pdfkit';
import sequelize from '../src/db/database';
import SubscriptionApplication from '../src/models/SubscriptionApplication';
import SubscriptionSignature from '../src/models/SubscriptionSignature';
import User from '../src/models/User';
import Fund from '../src/models/Fund';
import InvestorEntity from '../src/models/InvestorEntity';
import InvestorClass from '../src/models/InvestorClass';
import Commitment from '../src/models/Commitment';
import DocumentModel from '../src/models/Document';
import NotificationQueue from '../src/models/NotificationQueue';
import CapitalActivity from '../src/models/CapitalActivity';
import { PasswordResetToken } from '../src/models/PasswordResetToken';
import { resetStorageForTests } from '../src/services/storage';
import {
  SUBSCRIPTION_STATUSES,
  TRANSITIONS,
  assertTransition,
  canTransition,
  recordTransition,
  IllegalTransitionError,
} from '../src/services/subscriptions/stateMachine';
import { evaluateEligibility } from '../src/services/subscriptions/eligibility';
import { CapacityContext, checkCommitmentAmount, resolveShareClass } from '../src/services/subscriptions/amounts';
import { actorFrom, loadScopedApplication, requireLpOwner, scopeWhere } from '../src/services/subscriptions/access';
import { afterDataChange } from '../src/services/subscriptions/common';
import { computeDataHash, maskedData } from '../src/services/subscriptions/sensitive';
import { completenessErrors, validateSection } from '../src/services/subscriptions/sections';
import { ensureCommitmentForApplication } from '../src/services/subscriptions/commitmentLink';
import { countersign, signAsInvestor, verifyExecutedDocument } from '../src/services/subscriptions/signingService';
import { acceptInvitation, hashToken } from '../src/services/subscriptions/invitations';
import {
  BuiltInSignatureProvider,
  CONSENT_VERSION,
  amountInWords,
  appendPages,
  checkLastXref,
  namesMatch,
  sha256Hex,
} from '../src/services/esign';
import { resolveRecipients, validateContactSet } from '../src/services/noticePreferences';
import { dispatchCapitalActivityNotices } from '../src/services/notifications/dispatch';

const fakeTx: any = { LOCK: { UPDATE: 'UPDATE' } };
const mockTransactions = () =>
  jest.spyOn(sequelize, 'transaction').mockImplementation((async (fn: any) => fn(fakeTx)) as any);

const req = (user: Record<string, unknown>) => ({ user } as any);
const LP = actorFrom(req({ id: 20, role: 'viewer', investorEntityId: 7, email: 'lp@x.example' }));
const OTHER_LP = actorFrom(req({ id: 21, role: 'viewer', investorEntityId: 8 }));
const GP = actorFrom(req({ id: 1, role: 'admin', firstName: 'Grace', lastName: 'Partner', email: 'gp@x.example' }));

const pdf = (text: string): Promise<Buffer> => new Promise((resolve) => {
  const d = new PDFDocument();
  const chunks: Buffer[] = [];
  d.on('data', (c: Buffer) => chunks.push(c));
  d.on('end', () => resolve(Buffer.concat(chunks)));
  d.text(text);
  d.end();
});

/** In-memory storage driver. */
const memoryStorage = () => {
  const objects = new Map<string, Buffer>();
  const driver: any = {
    name: 'local',
    objects,
    put: jest.fn(async (key: string, body: Buffer) => { objects.set(key, Buffer.from(body)); return { driver: 'local', key, size: body.length, contentType: 'application/pdf' }; }),
    getBuffer: jest.fn(async (key: string) => { const b = objects.get(key); if (!b) throw new Error(`missing ${key}`); return Buffer.from(b); }),
    delete: jest.fn(async (key: string) => { objects.delete(key); }),
  };
  resetStorageForTests(driver);
  return driver;
};

afterEach(() => {
  jest.restoreAllMocks();
  resetStorageForTests();
});

describe('subscription state machine', () => {
  it('allows exactly the listed transitions and refuses every other pair', () => {
    let refused = 0;
    for (const from of SUBSCRIPTION_STATUSES) {
      for (const to of SUBSCRIPTION_STATUSES) {
        const legal = (TRANSITIONS[from] as readonly string[]).includes(to);
        expect(canTransition(from, to)).toBe(legal);
        if (legal) {
          expect(() => assertTransition(from, to)).not.toThrow();
        } else {
          expect(() => assertTransition(from, to)).toThrow(IllegalTransitionError);
          refused += 1;
        }
      }
    }
    expect(refused).toBe(100 - Object.values(TRANSITIONS).reduce((n, list) => n + list.length, 0));
    for (const terminal of ['countersigned', 'rejected', 'withdrawn', 'expired'] as const) {
      expect(TRANSITIONS[terminal]).toHaveLength(0);
    }
    expect(canTransition('draft', 'approved')).toBe(false);
    expect(canTransition('submitted', 'approved')).toBe(false);
    expect(canTransition('approved', 'draft')).toBe(false);
  });

  it('records who, when and why for each transition and never mutates the history', () => {
    const history = [{ from: null, to: 'invited' as const, by: 1, at: '2026-12-01T00:00:00.000Z', comment: null }];
    const next = recordTransition(history, 'invited', 'draft', 20, 'started', new Date('2026-12-02T00:00:00Z'));
    expect(history).toHaveLength(1);
    expect(next[1]).toEqual({ from: 'invited', to: 'draft', by: 20, at: '2026-12-02T00:00:00.000Z', comment: 'started' });
    expect(() => recordTransition(next, 'draft', 'countersigned', 1)).toThrow('Cannot move a subscription from draft to countersigned');
  });
});

describe('eligibility questionnaire', () => {
  it('accepts a basis only when the answers support it and it applies to the investor type', () => {
    expect(evaluateEligibility('individual', { accreditedBases: ['net_worth_1m'], netWorth: '1500000' }, 'accredited').eligible).toBe(true);
    const tooPoor = evaluateEligibility('individual', { accreditedBases: ['net_worth_1m'], netWorth: '900000' }, 'accredited');
    expect(tooPoor.eligible).toBe(false);
    expect(tooPoor.errors.join()).toMatch(/at least 1,000,000/);
    const wrongType = evaluateEligibility('corporation', { accreditedBases: ['net_worth_1m'], netWorth: '9000000' }, 'accredited');
    expect(wrongType.errors.join()).toMatch(/does not apply to a corporation investor/);
    const entity = evaluateEligibility('corporation', { accreditedBases: ['entity_assets_5m'], totalAssets: '6000000', formedForPurpose: true }, 'accredited');
    expect(entity.errors.join()).toMatch(/not formed for the purpose/);
    expect(evaluateEligibility('corporation', { accreditedBases: ['entity_assets_5m'], totalAssets: '6000000', formedForPurpose: false }, 'accredited').eligible).toBe(true);
    expect(evaluateEligibility('individual', { accreditedBases: ['income_200k'], incomeYear1: '250000', incomeYear2: '150000' }, 'accredited').eligible).toBe(false);
  });

  it('enforces the fund requirement (accredited, 3(c)(7) qualified purchaser, none)', () => {
    expect(evaluateEligibility('individual', {}, 'accredited').errors.join()).toMatch(/accredited investors only/);
    expect(evaluateEligibility('individual', {}, 'none').eligible).toBe(true);
    const accreditedOnly = { accreditedBases: ['net_worth_1m'], netWorth: '2000000', investmentsOwned: '1000000' };
    expect(evaluateEligibility('individual', accreditedOnly, 'qualified_purchaser').errors.join()).toMatch(/qualified purchasers only/);
    const qp = { ...accreditedOnly, investmentsOwned: '5000000', qualifiedPurchaserBases: ['natural_person_5m'] };
    const r = evaluateEligibility('individual', qp, 'qualified_purchaser');
    expect(r).toMatchObject({ eligible: true, accredited: true, qualifiedPurchaser: true });
    expect(evaluateEligibility(undefined, qp, 'accredited').eligible).toBe(false);
  });
});

describe('commitment amount, minimum and capacity', () => {
  const ctx = (over: Partial<CapacityContext> = {}): CapacityContext => ({
    currency: 'USD', fundMinimum: '1000000', classMinimum: null, classMaximum: null, hardCap: '100000000', committed: '97000000', classes: [], ...over,
  });

  it('checks the fund and class minimum, class maximum and remaining hard-cap capacity with decimals', () => {
    expect(checkCommitmentAmount('1000000', ctx())).toEqual([]);
    expect(checkCommitmentAmount('999999.99', ctx())[0]).toMatch(/below the minimum commitment of USD 1000000.00/);
    expect(checkCommitmentAmount('2000000', ctx({ classMinimum: '2500000' }))[0]).toMatch(/2500000.00/);
    expect(checkCommitmentAmount('3000000.01', ctx())[0]).toMatch(/remaining capacity of USD 3000000.00/);
    expect(checkCommitmentAmount('3000000', ctx())).toEqual([]);
    expect(checkCommitmentAmount('2000000', ctx({ classMaximum: '1500000' }))[0]).toMatch(/share class maximum/);
    expect(checkCommitmentAmount('5000000', ctx({ hardCap: null, fundMinimum: null }))).toEqual([]);
    expect(checkCommitmentAmount('-5', ctx())[0]).toMatch(/positive amount/);
    expect(checkCommitmentAmount('10.001', ctx())[0]).toMatch(/two decimals/);
  });

  it('requires a share class when the fund has several and defaults the only one', () => {
    const one = ctx({ classes: [{ id: 3, name: 'A', code: 'A', minCommitment: null, maxCommitment: null, isDefault: true }] });
    expect(resolveShareClass(undefined, one)).toEqual({ investorClassId: 3 });
    const two = ctx({ classes: [...one.classes, { id: 4, name: 'B', code: 'B', minCommitment: null, maxCommitment: null, isDefault: false }] });
    expect(resolveShareClass(undefined, two).error).toBe('Select a share class');
    expect(resolveShareClass(9, two).error).toMatch(/does not belong/);
    expect(resolveShareClass(4, two)).toEqual({ investorClassId: 4 });
  });
});

describe('section validation', () => {
  it('validates the tax step and never keeps the plaintext TIN in the returned data', () => {
    expect(() => validateSection('tax', { usPerson: true, taxClassification: 'individual', taxId: '12345', certified: true })).toThrow(/SSN/);
    expect(() => validateSection('tax', { usPerson: false, certified: true })).toThrow(/countryOfTaxResidence/);
    expect(validateSection('tax', { usPerson: true, taxClassification: 'individual', taxId: '123-45-6789', certified: true }).taxId).toBe('123-45-6789');
    const app = { data: { tax: { usPerson: true, form: 'W-9' } }, taxIdLast4: '6789', taxIdEncrypted: 'enc:x' } as any;
    expect(maskedData(app).tax).toEqual({ usPerson: true, form: 'W-9', taxIdMasked: '***-**-6789', taxIdProvided: true });
  });

  it('requires beneficial owners with a control person for entities and every representation at submission', () => {
    expect(() => validateSection('beneficial_owners', { owners: [] }, { investorType: 'llc' })).toThrow(/beneficial owners/);
    expect(() => validateSection('beneficial_owners', { owners: [{ name: 'A B', ownershipPercent: '60', country: 'US' }] }, { investorType: 'llc' })).toThrow(/control person/);
    expect(() => validateSection('beneficial_owners', { owners: [
      { name: 'A B', ownershipPercent: '60', country: 'US', controlPerson: true }, { name: 'C D', ownershipPercent: '50', country: 'US' },
    ] }, { investorType: 'llc' })).toThrow(/100%/);
    expect(completenessErrors('representations', { readOfferingDocuments: true }, { hasTaxId: true })).toHaveLength(5);
    expect(completenessErrors('tax', { usPerson: true }, { hasTaxId: false })[0]).toMatch(/taxpayer identification number/);
  });
});

describe('LP scoping', () => {
  it('limits LP users to their own investor and refuses unlinked non-staff users', async () => {
    expect(scopeWhere(GP)).toEqual({});
    expect(scopeWhere(LP)).toEqual({ investorEntityId: 7 });
    expect(() => scopeWhere(actorFrom(req({ id: 3, role: 'viewer' })))).toThrow(/not linked/);
    const findOne = jest.spyOn(SubscriptionApplication, 'findOne').mockResolvedValue(null);
    await expect(loadScopedApplication(OTHER_LP, 5)).rejects.toMatchObject({ statusCode: 404 });
    expect((findOne.mock.calls[0][0] as any).where).toEqual({ investorEntityId: 8, id: 5 });
    const app = { investorEntityId: 7 } as any;
    expect(() => requireLpOwner(LP, app)).not.toThrow();
    expect(() => requireLpOwner(OTHER_LP, app)).toThrow(/Only the investor/);
    expect(() => requireLpOwner(GP, app)).toThrow(/Only the investor/);
  });
});

/** A signed-and-approved application wired to mocks and in-memory storage. */
async function approvedApplication(storage: any) {
  const agreement = await pdf('Subscription Agreement for test');
  const app: any = {
    id: 42, fundId: 1, investorEntityId: 7, investorClassId: 3, status: 'approved', requestedAmount: '2000000.00', currency: 'USD',
    data: { profile: { investorType: 'individual', legalName: 'Jane Q. Investor', signatoryName: 'Jane Q. Investor' } },
    documents: [], statusHistory: [], taxIdEncrypted: null,
    save: jest.fn(async () => app),
  };
  app.dataHash = computeDataHash(app);
  storage.objects.set('subscriptions/42/agreement.pdf', agreement);
  app.preparedDocument = { storageDriver: 'local', storageKey: 'subscriptions/42/agreement.pdf', sha256: sha256Hex(agreement), size: agreement.length, dataHash: app.dataHash, preparedAt: 'now', preparedBy: 1 };
  jest.spyOn(SubscriptionApplication, 'findOne').mockImplementation((async (opts: any) => {
    const w = opts.where;
    if (w.id !== app.id || (w.investorEntityId && w.investorEntityId !== app.investorEntityId)) return null;
    return app;
  }) as any);
  return { app, agreement };
}

const signBody = (sha: string, over: Record<string, unknown> = {}) => ({
  password: 'right-password', typedName: 'Jane Q. Investor', consentAccepted: true, consentVersion: CONSENT_VERSION, intentConfirmed: true, documentSha256: sha, ...over,
});

const mockUser = (id: number, firstName: string, lastName: string, role = 'viewer') =>
  ({ id, firstName, lastName, role, email: `${id}@x.example`, isActive: true, validatePassword: jest.fn(async (p: string) => p === 'right-password') });

describe('built-in e-signature provider', () => {
  const provider = new BuiltInSignatureProvider();
  const base = (doc: Buffer, over: Record<string, unknown> = {}) => ({
    role: 'lp' as const, signer: { userId: 20 }, document: doc, presentedDocumentSha256: sha256Hex(doc), dataHash: 'd'.repeat(64),
    expectedName: 'José  Álvarez-Smith', typedName: 'jose alvarez-smith', consentAccepted: true, consentVersion: CONSENT_VERSION,
    intentConfirmed: true, reauthenticate: jest.fn(async () => true), ipAddress: '10.0.0.1', userAgent: 'jest', ...over,
  });

  it('requires consent, intent, a matching name, the presented document and the password', async () => {
    const doc = Buffer.from('%PDF-1.3 doc');
    await expect(provider.captureSignature(base(doc, { consentAccepted: false }))).rejects.toMatchObject({ code: 'consent_required' });
    await expect(provider.captureSignature(base(doc, { consentVersion: 'old' }))).rejects.toMatchObject({ code: 'consent_outdated' });
    await expect(provider.captureSignature(base(doc, { intentConfirmed: false }))).rejects.toMatchObject({ code: 'intent_required' });
    await expect(provider.captureSignature(base(doc, { typedName: 'Jose Alvarez' }))).rejects.toMatchObject({ code: 'name_mismatch' });
    await expect(provider.captureSignature(base(doc, { presentedDocumentSha256: 'a'.repeat(64) }))).rejects.toMatchObject({ code: 'document_changed' });
    await expect(provider.captureSignature(base(doc, { reauthenticate: async () => false }))).rejects.toMatchObject({ code: 'reauthentication_failed', statusCode: 403 });
    const evidence = await provider.captureSignature(base(doc));
    expect(evidence).toMatchObject({ documentSha256: sha256Hex(doc), consentVersion: CONSENT_VERSION, reauthenticated: true, ipAddress: '10.0.0.1', userAgent: 'jest' });
    expect(Math.abs(evidence.signedAt.getTime() - Date.now())).toBeLessThan(5000);
    expect(namesMatch('', '')).toBe(false);
  });

  it('appends the certificate as an incremental update: the agreement stays a byte prefix and the xref is valid', async () => {
    const agreement = await pdf('Agreement body');
    const lines = [{ text: 'Electronic Signature Certificate', font: 'bold' as const, size: 15 }, { text: 'x'.repeat(400) }];
    const executed = appendPages(agreement, lines);
    expect(executed.subarray(0, agreement.length).equals(agreement)).toBe(true);
    expect(checkLastXref(executed)).toMatchObject({ ok: true, objects: 6 });
    const tail = executed.subarray(agreement.length).toString('latin1');
    expect(tail).toMatch(/\/Count 2/);
    expect(tail).toMatch(/\/Prev \d+/);
    expect(amountInWords('1250000.5', 'USD')).toBe('One Million Two Hundred Fifty Thousand and 50/100 USD');
  });
});

describe('signing, invalidation, countersignature and verification', () => {
  it('invalidates existing signatures when the application data changes', async () => {
    const update = jest.spyOn(SubscriptionSignature, 'update').mockResolvedValue([1] as any);
    const app: any = { id: 9, fundId: 1, investorEntityId: 7, data: { investment: { amount: '1000000.00' } }, documents: [] };
    app.dataHash = computeDataHash(app);
    app.preparedDocument = { sha256: 'x' };
    expect(await afterDataChange(app, 'no-op')).toBe(0);
    expect(update).not.toHaveBeenCalled();
    app.data = { investment: { amount: '900000.00' } };
    expect(await afterDataChange(app, 'GP changed the allocation')).toBe(1);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'invalidated', invalidatedReason: 'GP changed the allocation' }),
      expect.objectContaining({ where: { applicationId: 9, status: 'valid' } }),
    );
    expect(app.preparedDocument).toBeNull();
  });

  it('records the LP signature only with the right password and signatory name', async () => {
    mockTransactions();
    const storage = memoryStorage();
    const { agreement } = await approvedApplication(storage);
    jest.spyOn(SubscriptionSignature, 'findAll').mockResolvedValue([]);
    jest.spyOn(User, 'findByPk').mockResolvedValue(mockUser(20, 'Jane', 'Investor') as any);
    const create = jest.spyOn(SubscriptionSignature, 'create').mockImplementation((async (v: any) => ({ id: 1, ...v })) as any);
    const meta = { ipAddress: '203.0.113.9', userAgent: 'UA/1' };
    await expect(signAsInvestor(LP, 42, signBody(sha256Hex(agreement), { password: 'wrong' }), meta)).rejects.toMatchObject({ code: 'reauthentication_failed' });
    await expect(signAsInvestor(LP, 42, signBody(sha256Hex(agreement), { typedName: 'J. Investor' }), meta)).rejects.toMatchObject({ code: 'name_mismatch' });
    await expect(signAsInvestor(OTHER_LP, 42, signBody(sha256Hex(agreement)), meta)).rejects.toMatchObject({ statusCode: 404 });
    expect(create).not.toHaveBeenCalled();
    const sig = await signAsInvestor(LP, 42, signBody(sha256Hex(agreement)), meta);
    expect(sig).toMatchObject({ role: 'lp', ipAddress: '203.0.113.9', userAgent: 'UA/1', documentSha256: sha256Hex(agreement), consentVersion: CONSENT_VERSION });
  });

  it('refuses to countersign once the data changed after the LP signed', async () => {
    mockTransactions();
    const storage = memoryStorage();
    const { app, agreement } = await approvedApplication(storage);
    const lpSig: any = { role: 'lp', status: 'valid', dataHash: app.dataHash, documentSha256: sha256Hex(agreement) };
    jest.spyOn(SubscriptionSignature, 'findAll').mockResolvedValue([lpSig]);
    // Data changed and the prepared document was re-rendered for it; the old signature no longer matches.
    app.data = { ...app.data, investment: { amount: '1500000.00' } };
    app.dataHash = computeDataHash(app);
    app.preparedDocument = { ...app.preparedDocument, dataHash: app.dataHash };
    await expect(countersign(GP, 42, signBody(sha256Hex(agreement), { typedName: 'Grace Partner' }), {}))
      .rejects.toThrow(/has not signed the current version/);
  });

  it('countersigns once, creates exactly one commitment through the existing path and verifies the executed hash', async () => {
    mockTransactions();
    const storage = memoryStorage();
    const { app, agreement } = await approvedApplication(storage);
    const lpSig: any = {
      role: 'lp', status: 'valid', provider: 'builtin', signerUserId: 20, signerName: 'Jane Q. Investor', signedAt: new Date(), ipAddress: '203.0.113.9',
      userAgent: 'UA/1', documentSha256: sha256Hex(agreement), dataHash: app.dataHash, consentVersion: CONSENT_VERSION, consentTextSha256: 'c'.repeat(64),
      intentConfirmed: true, reauthenticated: true,
    };
    const signatures: any[] = [lpSig];
    jest.spyOn(SubscriptionSignature, 'findAll').mockImplementation((async () => signatures) as any);
    jest.spyOn(SubscriptionSignature, 'create').mockImplementation((async (v: any) => { const s = { ...v, status: 'valid' }; signatures.push(s); return s; }) as any);
    jest.spyOn(User, 'findByPk').mockResolvedValue(mockUser(1, 'Grace', 'Partner', 'admin') as any);
    jest.spyOn(Fund, 'findByPk').mockResolvedValue({ id: 1, name: 'Fund I', code: 'F1', currency: 'USD' } as any);
    const investorRow: any = { id: 7, name: 'Jane Q. Investor', save: jest.fn() };
    jest.spyOn(InvestorEntity, 'findByPk').mockResolvedValue(investorRow);
    jest.spyOn(InvestorClass, 'findOne').mockResolvedValue({ id: 3, fundId: 1 } as any);
    jest.spyOn(User, 'findAll').mockResolvedValue([]);
    const commitments: any[] = [];
    jest.spyOn(Commitment, 'findOne').mockImplementation((async () => commitments[0] || null) as any);
    jest.spyOn(Commitment, 'findByPk').mockImplementation((async (id: number) => commitments.find((c) => c.id === id) || null) as any);
    const commitmentCreate = jest.spyOn(Commitment, 'create').mockImplementation((async (v: any) => { const c = { id: 900, ...v }; commitments.push(c); return c; }) as any);
    const docCreate = jest.spyOn(DocumentModel, 'create').mockResolvedValue({} as any);

    const body = signBody(sha256Hex(agreement), { typedName: 'grace partner', title: 'Managing Partner' });
    await expect(countersign(GP, 42, { ...body, password: 'bad' }, {})).rejects.toMatchObject({ code: 'reauthentication_failed' });
    await expect(countersign(LP, 42, body, {})).rejects.toMatchObject({ statusCode: 403 });
    expect(commitmentCreate).not.toHaveBeenCalled();

    const result = await countersign(GP, 42, body, { ipAddress: '198.51.100.2', userAgent: 'GP/1' });
    expect(result).toMatchObject({ status: 'countersigned', alreadyCountersigned: false, commitmentId: 900 });
    expect(commitmentCreate).toHaveBeenCalledTimes(1);
    expect(commitmentCreate.mock.calls[0][0]).toMatchObject({
      fundId: 1, investorEntityId: 7, investorClassId: 3, commitmentAmount: '2000000.00', status: 'active',
      metadata: { subscriptionApplicationId: 42, source: 'subscription' },
    });
    expect(docCreate.mock.calls[0][0]).toMatchObject({ entityType: 'investor', entityId: 7, accessLevel: 'public', category: 'legal' });
    expect(app.statusHistory.at(-1)).toMatchObject({ from: 'approved', to: 'countersigned', by: 1 });
    expect(investorRow.save).toHaveBeenCalled();

    // Retry: same outcome, no second commitment.
    const again = await countersign(GP, 42, body, {});
    expect(again).toMatchObject({ alreadyCountersigned: true, commitmentId: 900, executedDocumentHash: result.executedDocumentHash });
    expect(commitmentCreate).toHaveBeenCalledTimes(1);

    // Executed document: agreement prefix + certificate; verification detects tampering.
    const executed = storage.objects.get(app.executedStorageKey);
    expect(sha256Hex(executed)).toBe(app.executedDocumentHash);
    expect(executed.subarray(0, agreement.length).equals(agreement)).toBe(true);
    expect(executed.subarray(agreement.length).toString('latin1')).toMatch(/Electronic Signature Certificate/);
    const ok = await verifyExecutedDocument(LP, 42);
    expect(ok).toMatchObject({ match: true, agreementPrefixMatches: true, signaturesCoverAgreement: true, pdfStructureOk: true });
    await expect(verifyExecutedDocument(OTHER_LP, 42)).rejects.toMatchObject({ statusCode: 404 });
    const tampered = Buffer.from(executed);
    tampered[100] ^= 0xff;
    storage.objects.set(app.executedStorageKey, tampered);
    const bad = await verifyExecutedDocument(GP, 42);
    expect(bad.match).toBe(false);
    expect(bad.computedSha256).not.toBe(bad.storedSha256);
  });

  it('reuses a linked or tagged commitment instead of creating another', async () => {
    const app: any = { id: 5, fundId: 1, investorEntityId: 7, investorClassId: 3, requestedAmount: '1.00', commitmentId: 77 };
    const create = jest.spyOn(Commitment, 'create');
    jest.spyOn(Commitment, 'findByPk').mockResolvedValue({ id: 77 } as any);
    expect(await ensureCommitmentForApplication(app, { id: 1, role: 'admin' })).toMatchObject({ created: false, commitment: { id: 77 } });
    app.commitmentId = null;
    const findOne = jest.spyOn(Commitment, 'findOne').mockResolvedValue({ id: 78 } as any);
    expect(await ensureCommitmentForApplication(app, { id: 1, role: 'admin' })).toMatchObject({ created: false, commitment: { id: 78 } });
    expect((findOne.mock.calls[0][0] as any).where).toMatchObject({ metadata: { subscriptionApplicationId: 5 } });
    expect(create).not.toHaveBeenCalled();
  });
});

describe('invitation tokens', () => {
  it('are single use and expire: lookups require unused, unexpired, matching-hash tokens', async () => {
    mockTransactions();
    const token = crypto.randomBytes(32).toString('hex');
    const row: any = { userId: 30, expiresAt: new Date(Date.now() + 3600e3), markAsUsed: jest.fn(), save: jest.fn() };
    const findToken = jest.spyOn(PasswordResetToken, 'findOne').mockResolvedValueOnce(row).mockResolvedValueOnce(null);
    jest.spyOn(SubscriptionApplication, 'findOne').mockResolvedValue({ id: 3, invitedUserId: 30 } as any);
    const user: any = { id: 30, email: 'new@lp.example', isActive: true, save: jest.fn() };
    jest.spyOn(User, 'findByPk').mockResolvedValue(user);
    const invalidateOthers = jest.spyOn(PasswordResetToken, 'update').mockResolvedValue([0] as any);

    await expect(acceptInvitation({ token, password: 'weak' }, {})).rejects.toMatchObject({ statusCode: 400 });
    const res = await acceptInvitation({ token, password: 'Strong-Password-1' }, { ipAddress: '127.0.0.1' });
    expect(res).toEqual({ email: 'new@lp.example', applicationId: 3 });
    const where = (findToken.mock.calls[0][0] as any).where;
    expect(where.token).toBe(hashToken(token));
    expect(where.used).toBe(false);
    expect(Object.getOwnPropertySymbols(where.expiresAt).length).toBe(1); // { [Op.gt]: now }
    expect(user.password).toBe('Strong-Password-1');
    expect(row.markAsUsed).toHaveBeenCalled();
    expect(invalidateOthers).toHaveBeenCalledWith(expect.objectContaining({ used: true }), expect.objectContaining({ where: { userId: 30, used: false } }));
    // Second use: the token row is now used, so the lookup finds nothing.
    await expect(acceptInvitation({ token, password: 'Strong-Password-1' }, {})).rejects.toThrow('Invalid or expired invitation');
  });

  it('refuses a valid reset token that was not issued for a subscription invitation', async () => {
    mockTransactions();
    jest.spyOn(PasswordResetToken, 'findOne').mockResolvedValue({ userId: 30 } as any);
    jest.spyOn(SubscriptionApplication, 'findOne').mockResolvedValue(null);
    await expect(acceptInvitation({ token: 'a'.repeat(64), password: 'Strong-Password-1' }, {})).rejects.toThrow('Invalid or expired invitation');
  });
});

describe('notice preferences and dispatch', () => {
  const investor = { name: 'Apex', primaryContact: 'Pat', primaryEmail: 'pat@apex.example' };

  it('resolves recipients through preferences and falls back to the primary email', () => {
    expect(resolveRecipients({ ...investor, noticeContacts: [] }, 'capital_call')).toEqual([
      { email: 'pat@apex.example', name: 'Pat', role: null, contactId: null, source: 'primary_email' },
    ]);
    const contacts = [
      { id: 1, name: 'A', email: 'A@apex.example', role: 'primary', categories: ['capital_call', 'tax_k1'] },
      { id: 2, name: 'B', email: 'ops@apex.example', role: 'operations', categories: ['capital_call', 'distribution'] },
      { id: 3, name: 'A again', email: 'a@apex.example', role: 'other', categories: ['capital_call'] },
    ];
    expect(resolveRecipients({ ...investor, noticeContacts: contacts }, 'capital_call').map((r) => r.email)).toEqual(['a@apex.example', 'ops@apex.example']);
    expect(resolveRecipients({ ...investor, noticeContacts: contacts }, 'statements')).toEqual([]);
    expect(resolveRecipients({ name: 'No email' }, 'general')).toEqual([]);
  });

  it('never lets the required categories be emptied', () => {
    const c = (categories: string[], extra = {}) => ({ name: 'A', email: 'a@apex.example', role: 'primary', categories, ...extra });
    expect(() => validateContactSet({ contacts: [c(['capital_call', 'tax_k1'])] }, 'x@y.example')).toThrow(/Distribution notices are contractually required/);
    expect(() => validateContactSet({ contacts: [c(['tax_k1'])] }, 'x@y.example')).toThrow(/Capital call notices are contractually required/);
    expect(validateContactSet({ contacts: [c(['capital_call', 'distribution'])] }, null)).toHaveLength(1);
    expect(validateContactSet({ contacts: [] }, 'x@y.example')).toEqual([]);
    expect(() => validateContactSet({ contacts: [] }, null)).toThrow(/no primary email to fall back to/);
    expect(() => validateContactSet({ contacts: [c(['capital_call', 'distribution']), c(['general'], { name: 'B' })] }, null)).toThrow(/more than once/);
    expect(() => validateContactSet({ contacts: [c(['capital_call', 'distribution']), c([], { email: 'b@apex.example' })] }, null)).toThrow(/one contact can be the primary/);
  });

  it('queues one outbox row per chosen contact and keeps the duplicate guard per recipient', async () => {
    const storage = memoryStorage();
    const update = jest.fn();
    jest.spyOn(CapitalActivity, 'findByPk').mockResolvedValue({
      id: 5, fundId: 1, eventType: 'capital_call', eventNumber: 'CC-5', eventDate: new Date('2026-12-01'), dueDate: new Date('2026-12-15'),
      description: 'Call', totalAmount: '100.00', fund: { id: 1, name: 'Fund I', code: 'F1', currency: 'USD' },
      capitalAllocations: [{
        id: 101, investorEntityId: 7, allocationAmount: '100.00', notificationsSent: {}, update,
        investorEntity: { id: 7, name: 'Apex', primaryEmail: 'pat@apex.example', noticeContacts: [
          { id: 1, name: 'Ops', email: 'ops@apex.example', role: 'operations', categories: ['capital_call'] },
          { id: 2, name: 'CFO', email: 'cfo@apex.example', role: 'primary', categories: ['capital_call', 'distribution'] },
          { id: 3, name: 'Tax', email: 'tax@apex.example', role: 'tax', categories: ['tax_k1'] },
        ] },
        commitment: { unfundedCommitment: '900.00' },
      }],
    } as any);
    // ops@ already has a live row from an earlier dispatch; cfo@ does not.
    jest.spyOn(NotificationQueue, 'findOne').mockImplementation((async (opts: any) =>
      String(opts.where.dedupeKey).endsWith(':ops@apex.example') ? { id: 1, status: 'sent', retryCount: 0 } : null) as any);
    const created = jest.spyOn(NotificationQueue, 'create').mockImplementation((async (v: any) => ({ id: 2, ...v, retryCount: 0 })) as any);

    const res = await dispatchCapitalActivityNotices(5, 1);
    expect(res).toMatchObject({ queued: 1, alreadyQueued: 1, dispatched: 1, skipped: 0, failed: 0 });
    expect(created).toHaveBeenCalledTimes(1);
    expect((created.mock.calls[0][0] as any).channel).toEqual({ email: 'cfo@apex.example' });
    expect((created.mock.calls[0][0] as any).dedupeKey).toBe('capital_activity:5:capital_call:101:cfo@apex.example');
    expect(res.records.map((r: any) => r.email).sort()).toEqual(['cfo@apex.example', 'ops@apex.example']);
    expect(storage.put).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });
});
