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
import InvestmentEvent from './InvestmentEvent';
import Closing from './Closing';
import ClosingLine from './ClosingLine';
import EqualizationLine from './EqualizationLine';
import FeeCalculation from './FeeCalculation';
import FeeCharge from './FeeCharge';
import FeeOffset from './FeeOffset';
import FeeWaiver from './FeeWaiver';
import FeeBasis from './FeeBasis';
import WaterfallCalculation from './WaterfallCalculation';
import WaterfallTier from './WaterfallTier';
import DistributionEvent from './DistributionEvent';
import TierAudit from './TierAudit';
import WaterfallScenario from './WaterfallScenario';
import InvestorTransfer from './InvestorTransfer';
import Document from './Document';
import GlobalEntity from './GlobalEntity';
import AuditLog from './AuditLog';
import NotificationQueue from './NotificationQueue';
import MailMessage from './MailMessage';
import MailAttachment from './MailAttachment';
import SystemConfiguration from './SystemConfiguration';
import { UserPreference } from './UserPreference';
import { CreditFacility, initCreditFacility } from './CreditFacility';
import { CreditDrawdown, initCreditDrawdown } from './CreditDrawdown';
import { CreditPaydown, initCreditPaydown } from './CreditPaydown';
import { BorrowingBase, initBorrowingBase } from './BorrowingBase';

// The credit models define their columns in init functions rather than at import.
initCreditFacility(sequelize);
initCreditDrawdown(sequelize);
initCreditPaydown(sequelize);
initBorrowingBase(sequelize);

const models = {
  User,
  FundFamily,
  Fund,
  InvestorEntity,
  InvestorClass,
  SystemConfiguration,
  UserPreference,
  NotificationTemplate,
  Commitment,
  CapitalActivity,
  CapitalAllocation,
  DistributionAllocation,
  Transaction,
  Investment,
  InvestmentEvent,
  Closing,
  ClosingLine,
  EqualizationLine,
  FeeCalculation,
  FeeCharge,
  FeeOffset,
  FeeWaiver,
  FeeBasis,
  WaterfallCalculation,
  WaterfallTier,
  DistributionEvent,
  TierAudit,
  WaterfallScenario,
  InvestorTransfer,
  Document,
  GlobalEntity,
  AuditLog,
  NotificationQueue,
  MailMessage,
  MailAttachment,
  CreditFacility,
  CreditDrawdown,
  CreditPaydown,
  BorrowingBase,
};

// Initialize associations
Object.values(models).forEach((model: any) => {
  if (model.associate) {
    model.associate(models);
  }
});

// Credit facilities. Aliases match the includes in the credit services. Deletes are
// restricted: a fund or facility with credit history must not take that history with it.
const restrict = { onDelete: 'RESTRICT', onUpdate: 'CASCADE' } as const;
Fund.hasMany(CreditFacility, { foreignKey: 'fundId', as: 'creditFacilities', ...restrict });
CreditFacility.belongsTo(Fund, { foreignKey: 'fundId', as: 'fund', ...restrict });
for (const [child, as] of [[CreditDrawdown, 'drawdowns'], [CreditPaydown, 'paydowns'], [BorrowingBase, 'borrowingBases']] as const) {
  CreditFacility.hasMany(child as any, { foreignKey: 'facilityId', as, ...restrict });
  (child as any).belongsTo(CreditFacility, { foreignKey: 'facilityId', as: 'facility', ...restrict });
}
CreditDrawdown.belongsTo(User, { foreignKey: 'requestedBy', as: 'requestedByUser' });
CreditDrawdown.belongsTo(User, { foreignKey: 'approvedBy', as: 'approvedByUser' });
CreditPaydown.belongsTo(User, { foreignKey: 'initiatedBy', as: 'initiatedByUser' });
CreditPaydown.belongsTo(User, { foreignKey: 'processedBy', as: 'processedByUser' });
BorrowingBase.belongsTo(User, { foreignKey: 'calculatedBy', as: 'calculatedByUser' });
BorrowingBase.belongsTo(User, { foreignKey: 'approvedBy', as: 'approvedByUser' });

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
  InvestmentEvent,
  Closing,
  ClosingLine,
  EqualizationLine,
  FeeCalculation,
  FeeCharge,
  FeeOffset,
  FeeWaiver,
  FeeBasis,
  WaterfallCalculation,
  WaterfallTier,
  DistributionEvent,
  TierAudit,
  WaterfallScenario,
  InvestorTransfer,
  Document,
  GlobalEntity,
  AuditLog,
  NotificationQueue,
  MailMessage,
  MailAttachment,
  NotificationTemplate,
  SystemConfiguration,
  UserPreference,
  CreditFacility,
  CreditDrawdown,
  CreditPaydown,
  BorrowingBase,
};

export default models;