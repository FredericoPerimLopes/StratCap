import { Model, DataTypes, Sequelize, Association } from 'sequelize';
import type { TermsEntry } from '../services/creditAccrual';
import { Fund } from './Fund';
import { Decimal } from 'decimal.js';

// One upfront fee charge: at close on the commitment, or later on an increase of it.
export interface UpfrontFeeCharge {
  date: string;
  reason: 'close' | 'increase';
  basis: string;
  rate: string;
  amount: string;
}

export interface CreditFacilityAttributes {
  id: number;
  fundId: number;
  facilityName: string;
  lender: string;
  facilityType: 'revolving' | 'term_loan' | 'bridge' | 'subscription_line';
  totalCommitment: string; // Decimal as string
  outstandingBalance: string; // Decimal as string
  availableAmount: string; // Decimal as string
  interestRate: string; // Decimal as string (annual percentage)
  rateType: 'fixed' | 'floating';
  benchmarkRate?: string; // For floating rates (e.g., LIBOR, SOFR)
  margin?: string; // Spread over benchmark for floating rates
  commitmentFeeRate?: string; // Fee on unused commitment
  utilizationFeeRate?: string; // Fee on utilized amount
  upfrontFeeRate?: string; // One-time fee on the total commitment at close
  upfrontFees: UpfrontFeeCharge[]; // Charged at close, and on each commitment increase
  termsHistory: TermsEntry[]; // Commitment and rates, each from the day it applied
  maturityDate: Date;
  effectiveDate: Date;
  terminationDate?: Date;
  facilityStatus: 'active' | 'terminated' | 'matured' | 'suspended';
  borrowingBaseRequired: boolean;
  borrowingBaseLimit?: string; // Maximum based on borrowing base
  covenants: any; // JSON object for financial covenants
  securityInterest: any; // JSON object for collateral details
  guarantors: string[]; // Array of guarantor entity IDs
  keyTerms: any; // JSON object for other key terms
  createdAt?: Date;
  updatedAt?: Date;
}

export interface CreditFacilityCreationAttributes extends Omit<CreditFacilityAttributes, 'id' | 'createdAt' | 'updatedAt' | 'upfrontFees' | 'termsHistory'> {
  upfrontFees?: UpfrontFeeCharge[];
  termsHistory?: TermsEntry[];
}

export class CreditFacility extends Model<CreditFacilityAttributes, CreditFacilityCreationAttributes> implements CreditFacilityAttributes {
  public declare id: number;
  public declare fundId: number;
  public declare facilityName: string;
  public declare lender: string;
  public declare facilityType: 'revolving' | 'term_loan' | 'bridge' | 'subscription_line';
  public declare totalCommitment: string;
  public declare outstandingBalance: string;
  public declare availableAmount: string;
  public declare interestRate: string;
  public declare rateType: 'fixed' | 'floating';
  public declare benchmarkRate?: string;
  public declare margin?: string;
  public declare commitmentFeeRate?: string;
  public declare utilizationFeeRate?: string;
  public declare upfrontFeeRate?: string;
  public declare upfrontFees: UpfrontFeeCharge[];
  public declare termsHistory: TermsEntry[];
  public declare maturityDate: Date;
  public declare effectiveDate: Date;
  public declare terminationDate?: Date;
  public declare facilityStatus: 'active' | 'terminated' | 'matured' | 'suspended';
  public declare borrowingBaseRequired: boolean;
  public declare borrowingBaseLimit?: string;
  public declare covenants: any;
  public declare securityInterest: any;
  public declare guarantors: string[];
  public declare keyTerms: any;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Associations
  public static associations: {
    fund: Association<CreditFacility, Fund>;
  };

  // Helper methods for Decimal operations
  public getTotalCommitmentDecimal(): Decimal {
    return new Decimal(this.totalCommitment);
  }

  public getOutstandingBalanceDecimal(): Decimal {
    return new Decimal(this.outstandingBalance);
  }

  public getAvailableAmountDecimal(): Decimal {
    return new Decimal(this.availableAmount);
  }

  public getInterestRateDecimal(): Decimal {
    return new Decimal(this.interestRate);
  }

  public getCommitmentFeeRateDecimal(): Decimal {
    return this.commitmentFeeRate ? new Decimal(this.commitmentFeeRate) : new Decimal(0);
  }

  public getUtilizationFeeRateDecimal(): Decimal {
    return this.utilizationFeeRate ? new Decimal(this.utilizationFeeRate) : new Decimal(0);
  }

  public getBorrowingBaseLimitDecimal(): Decimal {
    return this.borrowingBaseLimit ? new Decimal(this.borrowingBaseLimit) : new Decimal(0);
  }

  // Business logic methods
  public canDrawdown(requestedAmount: Decimal): boolean {
    const available = this.getAvailableAmountDecimal();
    const borrowingBaseLimit = this.getBorrowingBaseLimitDecimal();
    
    if (this.facilityStatus !== 'active') {
      return false;
    }

    if (requestedAmount.greaterThan(available)) {
      return false;
    }

    if (this.borrowingBaseRequired && borrowingBaseLimit.greaterThan(0)) {
      const newOutstanding = this.getOutstandingBalanceDecimal().plus(requestedAmount);
      return newOutstanding.lessThanOrEqualTo(borrowingBaseLimit);
    }

    return true;
  }

  public canPaydown(paymentAmount: Decimal): boolean {
    return this.facilityStatus === 'active' && 
           paymentAmount.lessThanOrEqualTo(this.getOutstandingBalanceDecimal());
  }

  public calculateDailyInterest(_date: Date = new Date()): Decimal {
    const principal = this.getOutstandingBalanceDecimal();
    const annualRate = this.getInterestRateDecimal();
    const dailyRate = annualRate.dividedBy(365);
    
    return principal.times(dailyRate);
  }

  public calculateCommitmentFee(_date: Date = new Date()): Decimal {
    if (!this.commitmentFeeRate) {
      return new Decimal(0);
    }

    const unusedCommitment = this.getTotalCommitmentDecimal().minus(this.getOutstandingBalanceDecimal());
    const annualRate = this.getCommitmentFeeRateDecimal();
    const dailyRate = annualRate.dividedBy(365);
    
    return unusedCommitment.times(dailyRate);
  }

  public isNearMaturity(daysThreshold: number = 30): boolean {
    const today = new Date();
    const daysToMaturity = Math.ceil((this.maturityDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    return daysToMaturity <= daysThreshold && daysToMaturity > 0;
  }

  public isOverdue(): boolean {
    const today = new Date();
    return this.maturityDate < today && this.facilityStatus === 'active';
  }
}

export default CreditFacility;

export function initCreditFacility(sequelize: Sequelize): typeof CreditFacility {
  CreditFacility.init(
    {
      id: {
        type: DataTypes.INTEGER,
        autoIncrement: true,
        primaryKey: true,
      },
      fundId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: {
          model: 'Funds',
          key: 'id',
        },
      },
      facilityName: {
        type: DataTypes.STRING(255),
        allowNull: false,
      },
      lender: {
        type: DataTypes.STRING(255),
        allowNull: false,
      },
      facilityType: {
        type: DataTypes.ENUM('revolving', 'term_loan', 'bridge', 'subscription_line'),
        allowNull: false,
      },
      totalCommitment: {
        type: DataTypes.DECIMAL(20, 2),
        allowNull: false,
        get() {
          const value = this.getDataValue('totalCommitment');
          return value ? value.toString() : '0';
        },
      },
      outstandingBalance: {
        type: DataTypes.DECIMAL(20, 2),
        allowNull: false,
        defaultValue: '0.00',
        get() {
          const value = this.getDataValue('outstandingBalance');
          return value ? value.toString() : '0';
        },
      },
      availableAmount: {
        type: DataTypes.DECIMAL(20, 2),
        allowNull: false,
        get() {
          const value = this.getDataValue('availableAmount');
          return value ? value.toString() : '0';
        },
      },
      interestRate: {
        type: DataTypes.DECIMAL(9, 6),
        allowNull: false,
        get() {
          const value = this.getDataValue('interestRate');
          return value ? value.toString() : '0';
        },
      },
      rateType: {
        type: DataTypes.ENUM('fixed', 'floating'),
        allowNull: false,
      },
      benchmarkRate: {
        type: DataTypes.STRING(50),
        allowNull: true,
      },
      margin: {
        type: DataTypes.DECIMAL(9, 6),
        allowNull: true,
        get() {
          const value = this.getDataValue('margin');
          return value ? value.toString() : null;
        },
      },
      commitmentFeeRate: {
        type: DataTypes.DECIMAL(9, 6),
        allowNull: true,
        get() {
          const value = this.getDataValue('commitmentFeeRate');
          return value ? value.toString() : null;
        },
      },
      utilizationFeeRate: {
        type: DataTypes.DECIMAL(9, 6),
        allowNull: true,
        get() {
          const value = this.getDataValue('utilizationFeeRate');
          return value ? value.toString() : null;
        },
      },
      // One-time fee on the total commitment, charged when the facility closes. A fraction.
      upfrontFeeRate: {
        type: DataTypes.DECIMAL(9, 6),
        allowNull: true,
        get() {
          const value = this.getDataValue('upfrontFeeRate');
          return value ? value.toString() : null;
        },
      },
      upfrontFees: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: [],
      },
      termsHistory: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: [],
      },
      maturityDate: {
        type: DataTypes.DATE,
        allowNull: false,
      },
      effectiveDate: {
        type: DataTypes.DATE,
        allowNull: false,
      },
      terminationDate: {
        type: DataTypes.DATE,
        allowNull: true,
      },
      facilityStatus: {
        type: DataTypes.ENUM('active', 'terminated', 'matured', 'suspended'),
        allowNull: false,
        defaultValue: 'active',
      },
      borrowingBaseRequired: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      borrowingBaseLimit: {
        type: DataTypes.DECIMAL(20, 2),
        allowNull: true,
        get() {
          const value = this.getDataValue('borrowingBaseLimit');
          return value ? value.toString() : null;
        },
      },
      covenants: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {},
      },
      securityInterest: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {},
      },
      guarantors: {
        type: DataTypes.ARRAY(DataTypes.STRING),
        allowNull: false,
        defaultValue: [],
      },
      keyTerms: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {},
      },
    },
    {
      sequelize,
      modelName: 'CreditFacility',
      tableName: 'CreditFacilities',
      timestamps: true,
      indexes: [
        {
          fields: ['fund_id'],
        },
        {
          fields: ['facility_status'],
        },
        {
          fields: ['maturity_date'],
        },
        {
          fields: ['lender'],
        },
      ],
    }
  );

  return CreditFacility;
}