import React, { useState, useEffect } from 'react';
import { feeAPI, fundAPI } from '../../services/api';
import {
  XMarkIcon,
  CalculatorIcon,
  CurrencyDollarIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
  InformationCircleIcon,
  AdjustmentsHorizontalIcon
} from '@heroicons/react/24/outline';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';

interface FeeCalculationPreviewProps {
  isOpen: boolean;
  onClose: () => void;
  onCalculate: () => void;
}

interface CalculationParameters {
  fundIds: number[];
  feeTypes: string[];
  periodStart: string;
  periodEnd: string;
  basisType: 'nav' | 'commitments' | 'invested_capital' | 'cost_basis';
  calculationDate: string;
  includeAccruals: boolean;
  applyDiscounts: boolean;
  applyWaivers: boolean;
  previewMode: boolean;
}

interface FeePreview {
  fundId: number;
  fundName: string;
  calculations: Array<{
    feeType: string;
    basisAmount: number;
    feeRate: number;
    grossAmount: number;
    adjustments: Array<{ type: string; amount: number; reason: string }>;
    netAmount: number;
    accrualAmount?: number;
  }>;
  totalGross: number;
  totalAdjustments: number;
  totalNet: number;
  warnings: string[];
  errors: string[];
}

interface CalculationSummary {
  totalFunds: number;
  totalCalculations: number;
  totalGrossAmount: number;
  totalAdjustments: number;
  totalNetAmount: number;
  estimatedProcessingTime: number;
  previews: FeePreview[];
}

const FeeCalculationPreview: React.FC<FeeCalculationPreviewProps> = ({ isOpen, onClose, onCalculate }) => {
  const [funds, setFunds] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [calculationSummary, setCalculationSummary] = useState<CalculationSummary | null>(null);
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);
  
  const [parameters, setParameters] = useState<CalculationParameters>({
    fundIds: [],
    feeTypes: ['management'],
    periodStart: new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().split('T')[0],
    periodEnd: new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).toISOString().split('T')[0],
    basisType: 'nav',
    calculationDate: new Date().toISOString().split('T')[0],
    includeAccruals: false,
    applyDiscounts: true,
    applyWaivers: true,
    previewMode: true
  });

  useEffect(() => {
    if (isOpen) {
      fetchFunds();
    }
  }, [isOpen]);

  useEffect(() => {
    if (parameters.fundIds.length > 0 && parameters.feeTypes.length > 0) {
      generatePreview();
    }
  }, [parameters]);

  const fetchFunds = async () => {
    try {
      const response = await fundAPI.getAll();
      setFunds(response.data.data || []);
      
      // Auto-select first fund
      if (response.data.data?.length > 0) {
        setParameters(prev => ({
          ...prev,
          fundIds: [response.data.data[0].id]
        }));
      }
    } catch (err: any) {
      setError('Failed to load funds');
    }
  };

  const generatePreview = async () => {
    if (parameters.fundIds.length === 0 || parameters.feeTypes.length === 0) return;
    
    setLoading(true);
    try {
      const response = await feeAPI.generateCalculationPreview({
        ...parameters,
        previewMode: true
      });
      
      if (response.data.success) {
        setCalculationSummary(response.data.data);
        setError(null);
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to generate preview');
    } finally {
      setLoading(false);
    }
  };

  const handleExecuteCalculation = async () => {
    setLoading(true);
    try {
      const response = await feeAPI.executeCalculations({
        ...parameters,
        previewMode: false
      });
      
      if (response.data.success) {
        onCalculate();
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to execute calculations');
    } finally {
      setLoading(false);
    }
  };

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
      notation: amount >= 1000000 ? 'compact' : 'standard'
    }).format(amount);
  };

  const formatPercentage = (value: number) => {
    return `${(value * 100).toFixed(3)}%`;
  };

  const handleFundToggle = (fundId: number) => {
    setParameters(prev => ({
      ...prev,
      fundIds: prev.fundIds.includes(fundId)
        ? prev.fundIds.filter(id => id !== fundId)
        : [...prev.fundIds, fundId]
    }));
  };

  const handleFeeTypeToggle = (feeType: string) => {
    setParameters(prev => ({
      ...prev,
      feeTypes: prev.feeTypes.includes(feeType)
        ? prev.feeTypes.filter(type => type !== feeType)
        : [...prev.feeTypes, feeType]
    }));
  };

  const getPreviewChart = () => {
    if (!calculationSummary) return [];
    
    return calculationSummary.previews.map(preview => ({
      fundName: preview.fundName.length > 15 ? preview.fundName.substring(0, 15) + '...' : preview.fundName,
      grossAmount: preview.totalGross,
      netAmount: preview.totalNet,
      adjustments: Math.abs(preview.totalAdjustments)
    }));
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto" aria-labelledby="modal-title" role="dialog" aria-modal="true">
      <div className="flex items-end justify-center min-h-screen pt-4 px-4 pb-20 text-center sm:block sm:p-0">
        <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity" aria-hidden="true"></div>
        
        <span className="hidden sm:inline-block sm:align-middle sm:h-screen" aria-hidden="true">&#8203;</span>
        
        <div className="inline-block align-bottom bg-white rounded-lg text-left overflow-hidden shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-6xl sm:w-full">
          {/* Header */}
          <div className="bg-white px-6 py-4 border-b border-gray-200">
            <div className="flex items-center justify-between">
              <div className="flex items-center">
                <CalculatorIcon className="h-6 w-6 text-indigo-600 mr-3" />
                <div>
                  <h3 className="text-lg font-medium text-gray-900" id="modal-title">
                    Fee Calculation Preview
                  </h3>
                  <p className="text-sm text-gray-500">
                    Preview and configure fee calculations before execution
                  </p>
                </div>
              </div>
              <button
                onClick={onClose}
                className="bg-white rounded-md text-gray-400 hover:text-gray-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <XMarkIcon className="h-6 w-6" />
              </button>
            </div>
          </div>

          {/* Content */}
          <div className="px-6 py-6 max-h-96 overflow-y-auto">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Configuration Panel */}
              <div className="lg:col-span-1 space-y-6">
                <div>
                  <h4 className="text-sm font-medium text-gray-900 mb-3">Calculation Parameters</h4>
                  
                  {/* Fund Selection */}
                  <div className="mb-4">
                    <label className="block text-sm font-medium text-gray-700 mb-2">Funds</label>
                    <div className="space-y-2 max-h-32 overflow-y-auto border border-gray-300 rounded-md p-2">
                      {funds.map(fund => (
                        <label key={fund.id} className="flex items-center">
                          <input
                            type="checkbox"
                            checked={parameters.fundIds.includes(fund.id)}
                            onChange={() => handleFundToggle(fund.id)}
                            className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                          />
                          <span className="ml-2 text-sm text-gray-700">{fund.name}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Fee Types */}
                  <div className="mb-4">
                    <label className="block text-sm font-medium text-gray-700 mb-2">Fee Types</label>
                    <div className="space-y-2">
                      {[
                        { value: 'management', label: 'Management Fees' },
                        { value: 'carried_interest', label: 'Carried Interest' },
                        { value: 'performance', label: 'Performance Fees' },
                        { value: 'transaction', label: 'Transaction Fees' }
                      ].map(feeType => (
                        <label key={feeType.value} className="flex items-center">
                          <input
                            type="checkbox"
                            checked={parameters.feeTypes.includes(feeType.value)}
                            onChange={() => handleFeeTypeToggle(feeType.value)}
                            className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                          />
                          <span className="ml-2 text-sm text-gray-700">{feeType.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Period Selection */}
                  <div className="grid grid-cols-2 gap-3 mb-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Period Start</label>
                      <input
                        type="date"
                        value={parameters.periodStart}
                        onChange={(e) => setParameters(prev => ({ ...prev, periodStart: e.target.value }))}
                        className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Period End</label>
                      <input
                        type="date"
                        value={parameters.periodEnd}
                        onChange={(e) => setParameters(prev => ({ ...prev, periodEnd: e.target.value }))}
                        className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                      />
                    </div>
                  </div>

                  {/* Basis Type */}
                  <div className="mb-4">
                    <label className="block text-sm font-medium text-gray-700 mb-2">Calculation Basis</label>
                    <select
                      value={parameters.basisType}
                      onChange={(e) => setParameters(prev => ({ ...prev, basisType: e.target.value as any }))}
                      className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                    >
                      <option value="nav">Net Asset Value</option>
                      <option value="commitments">Commitments</option>
                      <option value="invested_capital">Invested Capital</option>
                      <option value="cost_basis">Cost Basis</option>
                    </select>
                  </div>

                  {/* Advanced Options Toggle */}
                  <button
                    onClick={() => setShowAdvancedOptions(!showAdvancedOptions)}
                    className="flex items-center text-sm text-indigo-600 hover:text-indigo-500 mb-2"
                  >
                    <AdjustmentsHorizontalIcon className="h-4 w-4 mr-1" />
                    Advanced Options
                  </button>

                  {showAdvancedOptions && (
                    <div className="bg-gray-50 rounded-lg p-3 space-y-3">
                      <label className="flex items-center">
                        <input
                          type="checkbox"
                          checked={parameters.includeAccruals}
                          onChange={(e) => setParameters(prev => ({ ...prev, includeAccruals: e.target.checked }))}
                          className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                        />
                        <span className="ml-2 text-sm text-gray-700">Include Accruals</span>
                      </label>
                      <label className="flex items-center">
                        <input
                          type="checkbox"
                          checked={parameters.applyDiscounts}
                          onChange={(e) => setParameters(prev => ({ ...prev, applyDiscounts: e.target.checked }))}
                          className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                        />
                        <span className="ml-2 text-sm text-gray-700">Apply Discounts</span>
                      </label>
                      <label className="flex items-center">
                        <input
                          type="checkbox"
                          checked={parameters.applyWaivers}
                          onChange={(e) => setParameters(prev => ({ ...prev, applyWaivers: e.target.checked }))}
                          className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                        />
                        <span className="ml-2 text-sm text-gray-700">Apply Waivers</span>
                      </label>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Calculation Date</label>
                        <input
                          type="date"
                          value={parameters.calculationDate}
                          onChange={(e) => setParameters(prev => ({ ...prev, calculationDate: e.target.value }))}
                          className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Preview Panel */}
              <div className="lg:col-span-2 space-y-6">
                {loading ? (
                  <div className="flex justify-center items-center py-12">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div>
                    <span className="ml-3 text-sm text-gray-600">Generating preview...</span>
                  </div>
                ) : error ? (
                  <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
                    {error}
                  </div>
                ) : calculationSummary ? (
                  <>
                    {/* Summary Cards */}
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                      <div className="bg-white border border-gray-200 rounded-lg p-4">
                        <div className="flex items-center">
                          <CurrencyDollarIcon className="h-6 w-6 text-green-500" />
                          <div className="ml-3">
                            <p className="text-xs font-medium text-gray-500">Gross Amount</p>
                            <p className="text-lg font-semibold text-gray-900">
                              {formatCurrency(calculationSummary.totalGrossAmount)}
                            </p>
                          </div>
                        </div>
                      </div>
                      <div className="bg-white border border-gray-200 rounded-lg p-4">
                        <div className="flex items-center">
                          <AdjustmentsHorizontalIcon className="h-6 w-6 text-orange-500" />
                          <div className="ml-3">
                            <p className="text-xs font-medium text-gray-500">Adjustments</p>
                            <p className="text-lg font-semibold text-gray-900">
                              {formatCurrency(Math.abs(calculationSummary.totalAdjustments))}
                            </p>
                          </div>
                        </div>
                      </div>
                      <div className="bg-white border border-gray-200 rounded-lg p-4">
                        <div className="flex items-center">
                          <CheckCircleIcon className="h-6 w-6 text-blue-500" />
                          <div className="ml-3">
                            <p className="text-xs font-medium text-gray-500">Net Amount</p>
                            <p className="text-lg font-semibold text-gray-900">
                              {formatCurrency(calculationSummary.totalNetAmount)}
                            </p>
                          </div>
                        </div>
                      </div>
                      <div className="bg-white border border-gray-200 rounded-lg p-4">
                        <div className="flex items-center">
                          <ClockIcon className="h-6 w-6 text-purple-500" />
                          <div className="ml-3">
                            <p className="text-xs font-medium text-gray-500">Est. Time</p>
                            <p className="text-lg font-semibold text-gray-900">
                              {calculationSummary.estimatedProcessingTime}s
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Chart */}
                    <div className="bg-white border border-gray-200 rounded-lg p-6">
                      <h4 className="text-lg font-medium text-gray-900 mb-4">Fee Preview by Fund</h4>
                      <ResponsiveContainer width="100%" height={200}>
                        <LineChart data={getPreviewChart()}>
                          <CartesianGrid strokeDasharray="3 3" />
                          <XAxis dataKey="fundName" />
                          <YAxis />
                          <Tooltip formatter={(value) => [formatCurrency(value as number), '']} />
                          <Line type="monotone" dataKey="grossAmount" stroke="#10B981" strokeWidth={2} name="Gross" />
                          <Line type="monotone" dataKey="netAmount" stroke="#3B82F6" strokeWidth={2} name="Net" />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>

                    {/* Detailed Preview */}
                    <div className="space-y-4">
                      {calculationSummary.previews.map((preview) => (
                        <div key={preview.fundId} className="bg-white border border-gray-200 rounded-lg overflow-hidden">
                          <div className="px-4 py-3 bg-gray-50 border-b border-gray-200">
                            <div className="flex justify-between items-center">
                              <h5 className="text-sm font-medium text-gray-900">{preview.fundName}</h5>
                              <div className="text-right">
                                <p className="text-sm font-semibold text-gray-900">
                                  {formatCurrency(preview.totalNet)}
                                </p>
                                <p className="text-xs text-gray-500">Net Total</p>
                              </div>
                            </div>
                          </div>
                          <div className="px-4 py-3">
                            <div className="space-y-2">
                              {preview.calculations.map((calc, index) => (
                                <div key={index} className="flex justify-between items-center">
                                  <div>
                                    <p className="text-sm font-medium text-gray-900">
                                      {calc.feeType.replace('_', ' ').toUpperCase()}
                                    </p>
                                    <p className="text-xs text-gray-500">
                                      {formatCurrency(calc.basisAmount)} @ {formatPercentage(calc.feeRate)}
                                    </p>
                                  </div>
                                  <div className="text-right">
                                    <p className="text-sm font-medium text-gray-900">
                                      {formatCurrency(calc.netAmount)}
                                    </p>
                                    {calc.adjustments.length > 0 && (
                                      <p className="text-xs text-orange-600">
                                        {calc.adjustments.length} adjustments
                                      </p>
                                    )}
                                  </div>
                                </div>
                              ))}
                            </div>
                            
                            {/* Warnings and Errors */}
                            {preview.warnings.length > 0 && (
                              <div className="mt-3 bg-yellow-50 border border-yellow-200 rounded-md p-3">
                                <div className="flex">
                                  <ExclamationTriangleIcon className="h-5 w-5 text-yellow-400" />
                                  <div className="ml-3">
                                    <h6 className="text-sm font-medium text-yellow-800">Warnings</h6>
                                    <ul className="text-sm text-yellow-700 mt-1">
                                      {preview.warnings.map((warning, index) => (
                                        <li key={index}>• {warning}</li>
                                      ))}
                                    </ul>
                                  </div>
                                </div>
                              </div>
                            )}
                            
                            {preview.errors.length > 0 && (
                              <div className="mt-3 bg-red-50 border border-red-200 rounded-md p-3">
                                <div className="flex">
                                  <ExclamationTriangleIcon className="h-5 w-5 text-red-400" />
                                  <div className="ml-3">
                                    <h6 className="text-sm font-medium text-red-800">Errors</h6>
                                    <ul className="text-sm text-red-700 mt-1">
                                      {preview.errors.map((error, index) => (
                                        <li key={index}>• {error}</li>
                                      ))}
                                    </ul>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="flex justify-center items-center py-12">
                    <div className="text-center">
                      <CalculatorIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
                      <p className="text-sm text-gray-500">
                        Select funds and fee types to generate preview
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="bg-gray-50 px-6 py-3 flex justify-between items-center">
            <div className="flex items-center text-sm text-gray-500">
              <InformationCircleIcon className="h-5 w-5 mr-2" />
              Preview calculations are estimates and may differ from actual results
            </div>
            <div className="flex space-x-3">
              <button
                onClick={onClose}
                className="px-4 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={handleExecuteCalculation}
                disabled={!calculationSummary || calculationSummary.previews.some(p => p.errors.length > 0) || loading}
                className="px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <>
                    <ClockIcon className="h-4 w-4 mr-2 inline animate-spin" />
                    Calculating...
                  </>
                ) : (
                  <>
                    <CalculatorIcon className="h-4 w-4 mr-2 inline" />
                    Execute Calculations
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FeeCalculationPreview;
