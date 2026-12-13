import sequelize from '../db/database';
import User from './User';
import FundFamily from './FundFamily';
import Fund from './Fund';
import InvestorEntity from './InvestorEntity';
import InvestorClass from './InvestorClass';
import Commitment from './Commitment';
import CapitalActivity from './CapitalActivity';
import CapitalAllocation from './CapitalAllocation';
import DistributionAllocation from './DistributionAllocation';
import NotificationTemplate from './NotificationTemplate';
import Transaction from './Transaction';
import Investment from './Investment';
import InvestmentValuation from './InvestmentValuation';
import Closing from './Closing';
import FeeCalculation from './FeeCalculation';
import FeeCharge from './FeeCharge';
import FeeOffset from './FeeOffset';
import FeeWaiver from './FeeWaiver';
import FeeBasis from './FeeBasis';
import WaterfallCalculation from './WaterfallCalculation';
import WaterfallTier from './WaterfallTier';
import DistributionEvent from './DistributionEvent';
import TierAudit from './TierAudit';
import InvestorTransfer from './InvestorTransfer';
import Document from './Document';
import GlobalEntity from './GlobalEntity';
import AuditLog from './AuditLog';
import NotificationQueue from './NotificationQueue';
import SystemConfiguration from './SystemConfiguration';
import WorkflowConfiguration from './WorkflowConfiguration';
import UserPreference from './UserPreference';
import { CreditFacility, initCreditFacility } from './CreditFacility';
import { CreditDrawdown, initCreditDrawdown } from './CreditDrawdown';
import { CreditPaydown, initCreditPaydown } from './CreditPaydown';
import { BorrowingBase, initBorrowingBase } from './BorrowingBase';
import { UserSession, initUserSession } from './UserSession';
import { LoginAttempt, initLoginAttempt } from './LoginAttempt';
import { PasswordResetToken, initPasswordResetToken } from './PasswordResetToken';
// GL models call .init() and wire their own associations when imported.
import GLAccount from './GLAccount';
import GLAccountMapping from './GLAccountMapping';
import { JournalEntry, JournalEntryLineItem } from './JournalEntry';
import RealEstateProperty from './RealEstateProperty';
import PropertyDebt from './PropertyDebt';
import HedgeShareClass from './HedgeShareClass';
import NavValuation from './NavValuation';
import SubscriptionRedemption from './SubscriptionRedemption';
import InvestorHighWaterMark from './InvestorHighWaterMark';
import FXRate from './FXRate';
import FXFeedRun from './FXFeedRun';
import FXRevaluationRun from './FXRevaluationRun';
import PrivateCreditLoan from './PrivateCreditLoan';
import InfrastructureAsset from './InfrastructureAsset';
import ApprovalPolicy from './ApprovalPolicy';
import ApprovalRequest from './ApprovalRequest';
import RevokedToken from './RevokedToken';
import SsoOneTimeToken from './SsoOneTimeToken';
import SubscriptionApplication from './SubscriptionApplication';
import SubscriptionSignature from './SubscriptionSignature';
import InvestorNoticeContact from './InvestorNoticeContact';
import InvestorBankAccount from './InvestorBankAccount';
import WireChangeRequest from './WireChangeRequest';
import FundBankProfile from './FundBankProfile';
import PaymentBatch from './PaymentBatch';
import PaymentInstruction from './PaymentInstruction';
import BankStatementMapping from './BankStatementMapping';
import BankStatement from './BankStatement';
import BankStatementLine from './BankStatementLine';
import BankLineApplication from './BankLineApplication';
import ExternalAccountMapping from './ExternalAccountMapping';
import AccountingExportRun, { AccountingExportRunEntry } from './AccountingExportRun';

// These models export an init function instead of initializing on import.
initCreditFacility(sequelize);
initCreditDrawdown(sequelize);
initCreditPaydown(sequelize);
initBorrowingBase(sequelize);
initUserSession(sequelize);
initLoginAttempt(sequelize);
initPasswordResetToken(sequelize);

const models = {
  User,
  FundFamily,
  Fund,
  InvestorEntity,
  InvestorClass,
  SystemConfiguration,
  WorkflowConfiguration,
  UserPreference,
  NotificationTemplate,
  Commitment,
  CapitalActivity,
  CapitalAllocation,
  DistributionAllocation,
  Transaction,
  Investment,
  InvestmentValuation,
  Closing,
  FeeCalculation,
  FeeCharge,
  FeeOffset,
  FeeWaiver,
  FeeBasis,
  WaterfallCalculation,
  WaterfallTier,
  DistributionEvent,
  TierAudit,
  InvestorTransfer,
  Document,
  GlobalEntity,
  AuditLog,
  NotificationQueue,
  CreditFacility,
  CreditDrawdown,
  CreditPaydown,
  BorrowingBase,
  UserSession,
  LoginAttempt,
  PasswordResetToken,
  GLAccount,
  GLAccountMapping,
  JournalEntry,
  JournalEntryLineItem,
  RealEstateProperty,
  PropertyDebt,
  HedgeShareClass,
  NavValuation,
  SubscriptionRedemption,
  InvestorHighWaterMark,
  FXRate,
  FXFeedRun,
  FXRevaluationRun,
  PrivateCreditLoan,
  InfrastructureAsset,
  ApprovalPolicy,
  ApprovalRequest,
  RevokedToken,
  SsoOneTimeToken,
  SubscriptionApplication,
  SubscriptionSignature,
  InvestorNoticeContact,
  InvestorBankAccount,
  WireChangeRequest,
  FundBankProfile,
  PaymentBatch,
  PaymentInstruction,
  BankStatementMapping,
  BankStatement,
  BankStatementLine,
  BankLineApplication,
  ExternalAccountMapping,
  AccountingExportRun,
  AccountingExportRunEntry,
};

// Initialize associations
Object.values(models).forEach((model: any) => {
  if (model.associate) {
    model.associate(models);
  }
});

// Credit facility and auth model associations (aliases match the services' includes)
CreditFacility.belongsTo(Fund, { foreignKey: 'fundId', as: 'fund' });
Fund.hasMany(CreditFacility, { foreignKey: 'fundId', as: 'creditFacilities' });
for (const [child, alias] of [
  [CreditDrawdown, 'drawdowns'],
  [CreditPaydown, 'paydowns'],
  [BorrowingBase, 'borrowingBases'],
] as const) {
  (child as any).belongsTo(CreditFacility, { foreignKey: 'facilityId', as: 'facility' });
  CreditFacility.hasMany(child as any, { foreignKey: 'facilityId', as: alias });
}
CreditDrawdown.belongsTo(User, { foreignKey: 'requestedBy', as: 'requestedByUser' });
CreditDrawdown.belongsTo(User, { foreignKey: 'approvedBy', as: 'approvedByUser' });
CreditPaydown.belongsTo(User, { foreignKey: 'initiatedBy', as: 'initiatedByUser' });
CreditPaydown.belongsTo(User, { foreignKey: 'processedBy', as: 'processedByUser' });
BorrowingBase.belongsTo(User, { foreignKey: 'calculatedBy', as: 'calculatedByUser' });
BorrowingBase.belongsTo(User, { foreignKey: 'approvedBy', as: 'approvedByUser' });
UserSession.belongsTo(User, { foreignKey: 'userId', as: 'user' });
PasswordResetToken.belongsTo(User, { foreignKey: 'userId', as: 'user' });

// Configuration model associations (aliases match the models' declared association fields)
WorkflowConfiguration.belongsTo(Fund, { foreignKey: 'fundId', as: 'fund' });
WorkflowConfiguration.belongsTo(User, { foreignKey: 'createdBy', as: 'creator' });
WorkflowConfiguration.belongsTo(User, { foreignKey: 'lastModifiedBy', as: 'lastModifier' });
UserPreference.belongsTo(User, { foreignKey: 'userId', as: 'user' });
User.hasMany(UserPreference, { foreignKey: 'userId', as: 'preferences' });

export {
  sequelize,
  User,
  FundFamily,
  Fund,
  InvestorEntity,
  InvestorClass,
  Commitment,
  CapitalActivity,
  Transaction,
  Investment,
  InvestmentValuation,
  Closing,
  FeeCalculation,
  FeeCharge,
  FeeOffset,
  FeeWaiver,
  FeeBasis,
  WaterfallCalculation,
  WaterfallTier,
  DistributionEvent,
  TierAudit,
  InvestorTransfer,
  Document,
  GlobalEntity,
  AuditLog,
  NotificationQueue,
  SystemConfiguration,
  WorkflowConfiguration,
  UserPreference,
  CreditFacility,
  CreditDrawdown,
  CreditPaydown,
  BorrowingBase,
  UserSession,
  LoginAttempt,
  PasswordResetToken,
  GLAccount,
  GLAccountMapping,
  JournalEntry,
  JournalEntryLineItem,
  RealEstateProperty,
  PropertyDebt,
  HedgeShareClass,
  NavValuation,
  SubscriptionRedemption,
  InvestorHighWaterMark,
  FXRate,
  FXFeedRun,
  FXRevaluationRun,
  PrivateCreditLoan,
  InfrastructureAsset,
  ApprovalPolicy,
  ApprovalRequest,
  RevokedToken,
  SsoOneTimeToken,
  SubscriptionApplication,
  SubscriptionSignature,
  InvestorNoticeContact,
  InvestorBankAccount,
  WireChangeRequest,
  FundBankProfile,
  PaymentBatch,
  PaymentInstruction,
  BankStatementMapping,
  BankStatement,
  BankStatementLine,
  BankLineApplication,
  ExternalAccountMapping,
  AccountingExportRun,
  AccountingExportRunEntry,
};

export default models;