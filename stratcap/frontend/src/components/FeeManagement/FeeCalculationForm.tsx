import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSnackbar } from 'notistack';
import {
  CalendarIcon,
  CurrencyDollarIcon,
  DocumentTextIcon,
  ArrowLeftIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
  InformationCircleIcon
} from '@heroicons/react/24/outline';
import { fundAPI, feeAPI } from '../../services/api';
import CalculationTrail, { CalculationTrailData } from './CalculationTrail';
import FeeCalculationDetail, { stepDownText } from './FeeCalculationDetail';

interface Fund {
  id: number;
  name: string;
  managementFeeRate: string;
  carriedInterestRate: string;
  investmentPeriodEnd?: string | null;
  postPeriodFeeRate?: string | null;
  postPeriodFeeBasis?: string | null;
  feesOutsideCommitment?: boolean;
}

interface FeeResult {
  calculationId: number;
  basisAmount: string;
  grossFeeAmount: string;
  netFeeAmount: string;
  appliedOffsets: string;
  appliedWaivers: string;
  carriedInterestAmount?: string;
  preferredReturn?: string;
  excessReturns?: string;
  calculation: {
    id: number;
    feeType: string;
    basis: string;
    basisAmount: string;
    feeRate: string;
    grossFeeAmount: string;
    netFeeAmount: string;
    periodStartDate: string;
    periodEndDate: string;
    metadata?: { trail?: CalculationTrailData } & Record<string, any>;
  };
}

const FeeCalculationForm: React.FC = () => {
  const navigate = useNavigate();
  const { enqueueSnackbar } = useSnackbar();

  const [feeType, setFeeType] = useState<'management' | 'carried_interest'>('management');
  const [fundId, setFundId] = useState<string>('');
  const [periodStartDate, setPeriodStartDate] = useState<string>('');
  const [periodEndDate, setPeriodEndDate] = useState<string>('');
  const [basisType, setBasisType] = useState<string>('commitments');
  const [customBasisAmount, setCustomBasisAmount] = useState<string>('');
  const [distributionAmount, setDistributionAmount] = useState<string>('');
  const [onDistribution, setOnDistribution] = useState<boolean>(false);
  const [isAccrual, setIsAccrual] = useState<boolean>(false);
  const [description, setDescription] = useState<string>('');

  const [funds, setFunds] = useState<Fund[]>([]);
  const [loading, setLoading] = useState(false);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [result, setResult] = useState<FeeResult | null>(null);

  useEffect(() => {
    const loadFunds = async () => {
      try {
        const response = await fundAPI.getAll();
        setFunds(response.data.data || []);
      } catch (error) {
        setGeneralError('Could not load funds. Please try again.');
      }
    };
    loadFunds();
  }, []);

  const selectedFund = funds.find((f) => String(f.id) === fundId);

  const validate = (): string | null => {
    if (!fundId) return 'Fund selection is required';
    if (!periodStartDate) return 'Period start date is required';
    if (!periodEndDate) return 'Period end date is required';
    if (new Date(periodStartDate) > new Date(periodEndDate)) return 'Period end date must be on or after the start date';
    if (feeType === 'carried_interest' && onDistribution) {
      if (!distributionAmount || parseFloat(distributionAmount) <= 0) {
        return 'A distribution amount is required when the calculation is triggered by a distribution';
      }
    }
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validationError = validate();
    if (validationError) {
      setGeneralError(validationError);
      return;
    }

    setLoading(true);
    setGeneralError(null);
    setResult(null);

    try {
      let response;
      if (feeType === 'management') {
        response = await feeAPI.calculateManagementFee(parseInt(fundId), {
          periodStartDate,
          periodEndDate,
          basisType: basisType === 'custom' ? 'commitments' : basisType,
          ...(basisType === 'custom' && customBasisAmount
            ? { customBasisAmount: parseFloat(customBasisAmount) }
            : {}),
          isAccrual,
        });
      } else {
        response = await feeAPI.calculateCarriedInterest(parseInt(fundId), {
          asOfDate: periodEndDate,
          ...(onDistribution && distributionAmount
            ? { distributionAmount: parseFloat(distributionAmount), onDistribution: true }
            : {}),
          useAccrualMethod: isAccrual,
        });
      }

      const data = response.data.data as FeeResult;
      setResult(data);
      enqueueSnackbar(
        feeType === 'management'
          ? `Management fee calculated: $${parseFloat(data.netFeeAmount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : 'Carried interest calculated',
        { variant: 'success' }
      );
    } catch (error) {
      // The response interceptor puts the server's reason on error.message.
      setGeneralError(error instanceof Error && error.message ? error.message : 'The calculation was refused. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center">
          <button
            onClick={() => navigate('/fee-management')}
            className="mr-4 text-gray-400 hover:text-gray-600"
          >
            <ArrowLeftIcon className="h-5 w-5" />
          </button>
          <div>
            <h1 className="text-2xl font-bold text-gray-900">New Fee Calculation</h1>
            <p className="text-sm text-gray-500 mt-1">
              The fee is calculated by the API from the fund&apos;s own terms and stored with its working
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Form */}
        <div className="lg:col-span-2">
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="bg-white shadow rounded-lg">
              <div className="px-6 py-4 border-b border-gray-200">
                <h3 className="text-lg font-medium text-gray-900">Calculation Details</h3>
              </div>
              <div className="px-6 py-4 space-y-6">
                {/* General Errors: the server's own reason */}
                {generalError && (
                  <div className="bg-red-50 border border-red-200 rounded-md p-4">
                    <div className="flex">
                      <ExclamationTriangleIcon className="h-5 w-5 text-red-400" />
                      <div className="ml-3">
                        <h3 className="text-sm font-medium text-red-800">The calculation was refused</h3>
                        <div className="mt-2 text-sm text-red-700">{generalError}</div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Fund Selection */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Fund *
                  </label>
                  <select
                    id="fundId"
                    value={fundId}
                    onChange={(e) => setFundId(e.target.value)}
                    className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
                  >
                    <option value="">Select a fund...</option>
                    {funds.map((fund) => (
                      <option key={fund.id} value={fund.id}>{fund.name}</option>
                    ))}
                  </select>
                </div>

                {/* Fee Type */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Fee Type *
                  </label>
                  <select
                    id="feeType"
                    value={feeType}
                    onChange={(e) => setFeeType(e.target.value as 'management' | 'carried_interest')}
                    className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
                  >
                    <option value="management">Management Fee</option>
                    <option value="carried_interest">Carried Interest</option>
                  </select>
                </div>

                {/* Period Dates */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      {feeType === 'management' ? 'Period Start Date *' : 'Period Start (reference) *'}
                    </label>
                    <div className="relative">
                      <input
                        id="periodStartDate"
                        type="date"
                        value={periodStartDate}
                        onChange={(e) => setPeriodStartDate(e.target.value)}
                        className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
                      />
                      <CalendarIcon className="h-5 w-5 text-gray-400 absolute right-3 top-3 pointer-events-none" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      {feeType === 'management' ? 'Period End Date *' : 'As-of Date *'}
                    </label>
                    <div className="relative">
                      <input
                        id="periodEndDate"
                        type="date"
                        value={periodEndDate}
                        onChange={(e) => setPeriodEndDate(e.target.value)}
                        className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
                      />
                      <CalendarIcon className="h-5 w-5 text-gray-400 absolute right-3 top-3 pointer-events-none" />
                    </div>
                  </div>
                </div>

                {/* Basis (management only) */}
                {feeType === 'management' && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Fee Basis
                    </label>
                    <select
                      id="basisType"
                      value={basisType}
                      onChange={(e) => setBasisType(e.target.value)}
                      className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
                    >
                      <option value="commitments">Committed Capital (commitments dated on or before the period end)</option>
                      <option value="nav">Net Asset Value (a basis snapshot, or the recorded portfolio value)</option>
                      <option value="invested_capital">Invested Capital (a basis snapshot, or the cost of investments still held)</option>
                      <option value="custom">Custom Basis Amount</option>
                    </select>
                    {basisType === 'custom' && (
                      <div className="mt-3">
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                          Custom Basis Amount ($) *
                        </label>
                        <div className="relative">
                          <input
                            type="number"
                            step="0.01"
                            value={customBasisAmount}
                            onChange={(e) => setCustomBasisAmount(e.target.value)}
                            className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
                            placeholder="0.00"
                          />
                          <CurrencyDollarIcon className="h-5 w-5 text-gray-400 absolute right-3 top-3 pointer-events-none" />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Distribution trigger (carried interest only) */}
                {feeType === 'carried_interest' && (
                  <div className="space-y-3">
                    <div className="flex items-center">
                      <input
                        type="checkbox"
                        id="onDistribution"
                        checked={onDistribution}
                        onChange={(e) => setOnDistribution(e.target.checked)}
                        className="h-4 w-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500"
                      />
                      <label htmlFor="onDistribution" className="ml-2 text-sm font-medium text-gray-700">
                        This calculation is triggered by a distribution
                      </label>
                    </div>
                    {onDistribution && (
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                          Distribution Amount ($) *
                        </label>
                        <div className="relative">
                          <input
                            type="number"
                            step="0.01"
                            value={distributionAmount}
                            onChange={(e) => setDistributionAmount(e.target.value)}
                            className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
                            placeholder="0.00"
                          />
                          <CurrencyDollarIcon className="h-5 w-5 text-gray-400 absolute right-3 top-3 pointer-events-none" />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Description */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Description
                  </label>
                  <div className="relative">
                    <textarea
                      rows={2}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
                      placeholder="Optional note stored with the calculation..."
                    />
                    <DocumentTextIcon className="h-5 w-5 text-gray-400 absolute right-3 top-3 pointer-events-none" />
                  </div>
                </div>

                {/* Accrual Flag */}
                <div className="flex items-center">
                  <input
                    type="checkbox"
                    id="isAccrual"
                    checked={isAccrual}
                    onChange={(e) => setIsAccrual(e.target.checked)}
                    className="h-4 w-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500"
                  />
                  <label htmlFor="isAccrual" className="ml-2 text-sm font-medium text-gray-700">
                    {feeType === 'carried_interest'
                      ? 'Accrue at value: carry if the fund sold its recorded portfolio on the as-of date'
                      : 'This is an accrual calculation (an estimate; it cannot be billed)'}
                  </label>
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex justify-end space-x-3">
              <button
                type="button"
                onClick={() => navigate('/fee-management')}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center px-4 py-2 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50"
              >
                {loading ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    Calculating...
                  </>
                ) : (
                  <>
                    <CheckCircleIcon className="h-4 w-4 mr-2" />
                    Calculate and Save
                  </>
                )}
              </button>
            </div>
          </form>

          {/* The working, straight from the stored calculation */}
          {result && (
            <div className="bg-white shadow rounded-lg">
              <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
                <h3 className="text-lg font-medium text-gray-900">
                  How this fee was calculated
                </h3>
                <button
                  type="button"
                  onClick={() => navigate('/fee-management')}
                  className="text-sm font-medium text-indigo-600 hover:text-indigo-800"
                >
                  View in fee dashboard →
                </button>
              </div>
              <div className="px-6 py-4">
                {feeType === 'management'
                  ? <FeeCalculationDetail calculationId={result.calculationId} />
                  : <CalculationTrail trail={result.calculation.metadata?.trail as CalculationTrailData} />}
              </div>
            </div>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* Fund Information */}
          {selectedFund && (
            <div className="bg-white shadow rounded-lg p-6">
              <h3 className="text-lg font-medium text-gray-900 mb-4">Fund Terms</h3>
              <div className="space-y-3">
                <div>
                  <p className="text-sm font-medium text-gray-500">Fund Name</p>
                  <p className="text-sm text-gray-900">{selectedFund.name}</p>
                </div>
                <div>
                  <p className="text-sm font-medium text-gray-500">Management Fee Rate</p>
                  <p className="text-sm text-gray-900">
                    {(parseFloat(selectedFund.managementFeeRate) * 100).toFixed(2)}%
                  </p>
                </div>
                {stepDownText(selectedFund) && (
                  <div>
                    <p className="text-sm font-medium text-gray-500">Step-Down</p>
                    <p className="text-sm text-gray-900">{stepDownText(selectedFund)}</p>
                  </div>
                )}
                <div>
                  <p className="text-sm font-medium text-gray-500">Fees and Commitment</p>
                  <p className="text-sm text-gray-900">{selectedFund.feesOutsideCommitment ? 'Outside commitment' : 'Inside commitment'}</p>
                </div>
                <div>
                  <p className="text-sm font-medium text-gray-500">Carried Interest Rate</p>
                  <p className="text-sm text-gray-900">
                    {(parseFloat(selectedFund.carriedInterestRate) * 100).toFixed(2)}%
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Calculation Notes */}
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
            <div className="flex">
              <InformationCircleIcon className="h-5 w-5 text-blue-400" />
              <div className="ml-3">
                <h3 className="text-sm font-medium text-blue-800">Calculation Notes</h3>
                <div className="mt-2 text-sm text-blue-700">
                  <ul className="list-disc list-inside space-y-1">
                    <li>The API calculates from the fund&apos;s own rates; you do not type a rate</li>
                    <li>Day count is actual/365, inclusive of both period dates</li>
                    <li>A period that straddles the end of the investment period is split by days at the step-down terms</li>
                    <li>The net fee is shared between investors to the cent; post it, then bill it in a capital call</li>
                    <li>Rates are fractions: 2% is stored and sent as 0.02</li>
                    <li>Every stored calculation keeps its working, so you can open it later</li>
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FeeCalculationForm;
