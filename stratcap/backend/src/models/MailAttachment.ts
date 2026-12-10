import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

/** A file sent with a MailMessage, kept so a retry or resend sends exactly what the first attempt did. */
interface MailAttachmentAttributes {
  id: number;
  mailMessageId: number;
  filename: string;
  contentType: string;
  size: number;
  content: Buffer;
  createdAt?: Date;
  updatedAt?: Date;
}

type MailAttachmentCreation = Optional<MailAttachmentAttributes, 'id' | 'createdAt' | 'updatedAt'>;

class MailAttachment extends Model<MailAttachmentAttributes, MailAttachmentCreation> implements MailAttachmentAttributes {
  public declare id: number;
  public declare mailMessageId: number;
  public declare filename: string;
  public declare contentType: string;
  public declare size: number;
  public declare content: Buffer;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;
}

MailAttachment.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    mailMessageId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'MailMessages', key: 'id' },
      onDelete: 'CASCADE',
    },
    filename: { type: DataTypes.STRING, allowNull: false },
    contentType: { type: DataTypes.STRING, allowNull: false },
    size: { type: DataTypes.INTEGER, allowNull: false },
    content: { type: DataTypes.BLOB, allowNull: false },
  },
  {
    sequelize,
    modelName: 'MailAttachment',
    tableName: 'MailAttachments',
    timestamps: true,
    indexes: [{ fields: ['mail_message_id'] }],
  }
);

export default MailAttachment;
