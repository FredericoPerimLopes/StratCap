import { ANY, defineMachine } from '../utils/stateMachine';
import type ApprovalRequest from './ApprovalRequest';
import type BankLineApplication from './BankLineApplication';
import type BorrowingBase from './BorrowingBase';
import type CapitalActivity from './CapitalActivity';
import type CapitalAllocation from './CapitalAllocation';
import type Closing from './Closing';
import type Commitment from './Commitment';
import type CreditDrawdown from './CreditDrawdown';
import type CreditPaydown from './CreditPaydown';
import type DistributionAllocation from './DistributionAllocation';
import type Document from './Document';
import type FXFeedRun from './FXFeedRun';
import type FXRevaluationRun from './FXRevaluationRun';
import type FeeCalculation from './FeeCalculation';
import type FeeCharge from './FeeCharge';
import type Fund from './Fund';
import type FundFamily from './FundFamily';
import type HedgeShareClass from './HedgeShareClass';
import type InfrastructureAsset from './InfrastructureAsset';
import type Investment from './Investment';
import type InvestorBankAccount from './InvestorBankAccount';
import type InvestorTransfer from './InvestorTransfer';
import type { JournalEntry } from './JournalEntry';
import type NavValuation from './NavValuation';
import type NotificationQueue from './NotificationQueue';
import type PaymentBatch from './PaymentBatch';
import type PaymentInstruction from './PaymentInstruction';
import type PrivateCreditLoan from './PrivateCreditLoan';
import type PropertyDebt from './PropertyDebt';
import type RealEstateProperty from './RealEstateProperty';
import type SubscriptionApplication from './SubscriptionApplication';
import type SubscriptionRedemption from './SubscriptionRedemption';
import type SubscriptionSignature from './SubscriptionSignature';
import type WaterfallCalculation from './WaterfallCalculation';
import type WireChangeRequest from './WireChangeRequest';

/**
 * The statuses of every record and the changes between them that are allowed, one table per model.
 * The database refuses any other change (db/database.ts), whatever code asks for it.
 *
 * A table lists, for each status, the statuses it may change to. `[]` means final. `ANY` means no
 * rule has been declared for that status yet, so it may change to every other one.
 *
 * After a change here, run `npm run statecharts -w backend`: it redraws docs/status-lifecycles.md.
 */
export const LIFECYCLES = {
  ApprovalRequest: defineMachine<ApprovalRequest['status']>('an approval request', {
    pending: ANY,
    approved: ANY,
    rejected: ANY,
    cancelled: ANY,
    expired: ANY,
    executed: ANY,
    failed: ANY,
  }),
  BankLineApplication: defineMachine<BankLineApplication['status']>('a bank line application', {
    active: ['reversed'],
    reversed: [],
  }),
  BorrowingBase: defineMachine<BorrowingBase['status']>('a borrowing base', {
    draft: ANY,
    submitted: ANY,
    approved: ANY,
    rejected: ANY,
    expired: ANY,
  }),
  CapitalActivity: defineMachine<CapitalActivity['status']>('a capital activity', {
    draft: ANY,
    pending: ANY,
    approved: ANY,
    completed: ANY,
    cancelled: ANY,
  }),
  CapitalAllocation: defineMachine<CapitalAllocation['status']>('a capital call allocation', {
    pending: ANY,
    notified: ANY,
    paid: ANY,
    defaulted: ANY,
    waived: ANY,
  }),
  Closing: defineMachine<Closing['status']>('a closing', {
    draft: ANY,
    pending: ANY,
    completed: ANY,
    cancelled: ANY,
  }),
  Commitment: defineMachine<Commitment['status']>('a commitment', {
    pending: ANY,
    active: ANY,
    suspended: ANY,
    terminated: ANY,
  }),
  CreditDrawdown: defineMachine<CreditDrawdown['status']>('a drawdown', {
    pending: ANY,
    approved: ANY,
    rejected: ANY,
    funded: ANY,
    cancelled: ANY,
  }),
  CreditPaydown: defineMachine<CreditPaydown['status']>('a paydown', {
    pending: ANY,
    approved: ANY,
    processing: ANY,
    completed: ANY,
    failed: ANY,
    cancelled: ANY,
  }),
  DistributionAllocation: defineMachine<DistributionAllocation['status']>('a distribution allocation', {
    pending: ANY,
    approved: ANY,
    paid: ANY,
    cancelled: ANY,
  }),
  Document: defineMachine<Document['status']>('a document', {
    pending: ANY,
    processing: ANY,
    approved: ANY,
    rejected: ANY,
    archived: ANY,
  }),
  FXFeedRun: defineMachine<FXFeedRun['status']>('an FX feed run', {
    running: ANY,
    success: ANY,
    failed: ANY,
  }),
  FXRevaluationRun: defineMachine<FXRevaluationRun['status']>('an FX revaluation run', {
    posted: ['reversed'],
    reversed: [],
  }),
  FeeCalculation: defineMachine<FeeCalculation['status']>('a fee calculation', {
    calculated: ['posted', 'reversed'],
    posted: ['reversed'],
    paid: ['reversed'],
    reversed: [],
  }),
  FeeCharge: defineMachine<FeeCharge['status']>('a fee charge', {
    pending: ANY,
    invoiced: ANY,
    paid: ANY,
    overdue: ANY,
    written_off: ANY,
  }),
  Fund: defineMachine<Fund['status']>('a fund', {
    fundraising: ANY,
    investing: ANY,
    harvesting: ANY,
    closed: ANY,
  }),
  FundFamily: defineMachine<FundFamily['status']>('a fund family', {
    active: ANY,
    inactive: ANY,
    archived: ANY,
  }),
  HedgeShareClass: defineMachine<HedgeShareClass['status']>('a share class', {
    active: ANY,
    closed: ANY,
    soft_closed: ANY,
  }),
  InfrastructureAsset: defineMachine<InfrastructureAsset['status']>('an infrastructure asset', {
    development: ANY,
    construction: ANY,
    operational: ANY,
    exited: ANY,
  }),
  Investment: defineMachine<Investment['status']>('an investment', {
    active: ANY,
    partially_exited: ANY,
    fully_exited: ANY,
    written_off: ANY,
  }),
  InvestorBankAccount: defineMachine<InvestorBankAccount['status']>('an investor bank account', {
    pending_verification: ANY,
    active: ANY,
    superseded: ANY,
    rejected: ANY,
  }),
  InvestorTransfer: defineMachine<InvestorTransfer['status']>('an investor transfer', {
    draft: ANY,
    submitted: ANY,
    under_review: ANY,
    approved: ANY,
    completed: ANY,
    rejected: ANY,
    cancelled: ANY,
  }),
  JournalEntry: defineMachine<JournalEntry['status']>('a journal entry', {
    draft: ['posted'],
    posted: ['reversed'],
    reversed: [],
  }),
  NavValuation: defineMachine<NavValuation['status']>('a NAV valuation', {
    draft: ANY,
    struck: ANY,
    finalized: ANY,
  }),
  NotificationQueue: defineMachine<NotificationQueue['status']>('a queued notification', {
    pending: ANY,
    processing: ANY,
    sent: ANY,
    failed: ANY,
    cancelled: ANY,
    dead_letter: ANY,
  }),
  PaymentBatch: defineMachine<PaymentBatch['status']>('a payment batch', {
    draft: ANY,
    pending_approval: ANY,
    released: ANY,
    sent: ANY,
    partially_settled: ANY,
    settled: ANY,
    closed_with_returns: ANY,
    cancelled: ANY,
  }),
  PaymentInstruction: defineMachine<PaymentInstruction['status']>('a payment instruction', {
    pending: ANY,
    included: ANY,
    sent: ANY,
    settled: ANY,
    returned: ANY,
    failed: ANY,
    cancelled: ANY,
  }),
  PrivateCreditLoan: defineMachine<PrivateCreditLoan['status']>('a loan', {
    active: ANY,
    watch: ANY,
    default: ANY,
    repaid: ANY,
    written_off: ANY,
  }),
  PropertyDebt: defineMachine<PropertyDebt['status']>('a property debt', {
    active: ANY,
    drawn: ANY,
    paid_off: ANY,
    defaulted: ANY,
  }),
  RealEstateProperty: defineMachine<RealEstateProperty['status']>('a property', {
    pipeline: ANY,
    stabilized: ANY,
    value_add: ANY,
    development: ANY,
    under_contract: ANY,
    exited: ANY,
  }),
  SubscriptionApplication: defineMachine<SubscriptionApplication['status']>('a subscription', {
    invited: ['draft', 'withdrawn', 'expired'],
    draft: ['submitted', 'withdrawn', 'expired'],
    submitted: ['under_review', 'withdrawn'],
    under_review: ['changes_requested', 'approved', 'rejected'],
    changes_requested: ['submitted', 'withdrawn', 'expired'],
    approved: ['countersigned', 'changes_requested', 'rejected', 'withdrawn'],
    countersigned: [],
    rejected: [],
    withdrawn: [],
    expired: [],
  }),
  SubscriptionRedemption: defineMachine<SubscriptionRedemption['status']>('a subscription or redemption order', {
    pending: ANY,
    approved: ANY,
    gated: ANY,
    settled: ANY,
    rejected: ANY,
    cancelled: ANY,
  }),
  SubscriptionSignature: defineMachine<SubscriptionSignature['status']>('a subscription signature', {
    valid: ['invalidated'],
    invalidated: [],
  }),
  WaterfallCalculation: defineMachine<WaterfallCalculation['status']>('a waterfall calculation', {
    draft: [],
    calculated: ['approved'],
    approved: [],
    distributed: [],
  }),
  WireChangeRequest: defineMachine<WireChangeRequest['status']>('a wire change request', {
    pending_callback: ANY,
    pending_approval: ANY,
    approval_failed: ANY,
    activated: ANY,
    rejected: ANY,
    cancelled: ANY,
  }),
};
