import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';
import InvestorEntity from './InvestorEntity';

export const NOTICE_CATEGORIES = ['capital_call', 'distribution', 'tax_k1', 'statements', 'general'] as const;
export type NoticeCategory = (typeof NOTICE_CATEGORIES)[number];

export const NOTICE_CONTACT_ROLES = ['primary', 'tax', 'operations', 'counsel', 'finance', 'other'] as const;
export type NoticeContactRole = (typeof NOTICE_CONTACT_ROLES)[number];

/**
 * One notice contact of an investor. `categories` lists the notice categories this contact
 * receives, so the per-category recipient list of an investor is the set of its contacts whose
 * `categories` contains that category.
 */
interface InvestorNoticeContactAttributes {
  id: number;
  investorEntityId: number;
  name: string;
  email: string;
  role: NoticeContactRole;
  categories: NoticeCategory[];
  createdBy?: number | null;
  updatedBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type CreationAttributes = Optional<InvestorNoticeContactAttributes, 'id' | 'categories' | 'createdAt' | 'updatedAt'>;

class InvestorNoticeContact
  extends Model<InvestorNoticeContactAttributes, CreationAttributes>
  implements InvestorNoticeContactAttributes {
  public id!: number;
  public investorEntityId!: number;
  public name!: string;
  public email!: string;
  public role!: NoticeContactRole;
  public categories!: NoticeCategory[];
  public createdBy?: number | null;
  public updatedBy?: number | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

InvestorNoticeContact.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    investorEntityId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'InvestorEntities', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
    },
    name: { type: DataTypes.STRING(255), allowNull: false },
    email: { type: DataTypes.STRING(255), allowNull: false, validate: { isEmail: true } },
    role: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: 'other',
      validate: { isIn: [NOTICE_CONTACT_ROLES as unknown as string[]] },
    },
    categories: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    createdBy: { type: DataTypes.INTEGER, allowNull: true, references: { model: 'Users', key: 'id' } },
    updatedBy: { type: DataTypes.INTEGER, allowNull: true, references: { model: 'Users', key: 'id' } },
  },
  {
    sequelize,
    modelName: 'InvestorNoticeContact',
    tableName: 'InvestorNoticeContacts',
    indexes: [
      { name: 'investor_notice_contacts_investor_email_uidx', unique: true, fields: ['investor_entity_id', 'email'] },
    ],
  },
);

// Defined here (not in models/index.ts) so notice dispatch can include contacts without loading
// the whole model registry. The typeof check keeps suites that auto-mock InvestorEntity loading.
if (typeof InvestorEntity.hasMany === 'function' && !InvestorEntity.associations?.noticeContacts) {
  InvestorEntity.hasMany(InvestorNoticeContact, { foreignKey: 'investorEntityId', as: 'noticeContacts' });
  InvestorNoticeContact.belongsTo(InvestorEntity, { foreignKey: 'investorEntityId', as: 'investorEntity' });
}

export default InvestorNoticeContact;
export { InvestorNoticeContact };
