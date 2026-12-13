import React, { useState, useEffect } from 'react';
import { feeAPI, fundAPI } from '../../services/api';
import {
  XMarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CheckIcon,
  CurrencyDollarIcon,
  DocumentDuplicateIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
  InformationCircleIcon,
  ClockIcon
} from '@heroicons/react/24/outline';

interface FeePostingWizardProps {
  isOpen: boolean;
  onClose: () => void;
  onComplete: () => void;
}

interface PostingData {
  fundIds: number[];
  feeTypes: string[];
  postingDate: string;
  periodStart: string;
  periodEnd: string;
  accountingMethod: 'accrual' | 'cash';
  approvalRequired: boolean;
  notifications: {
    enabled: boolean;
    recipients: string[];
    includeDetails: boolean;
  };
  batchSettings: {
    groupByFund: boolean;
    groupByType: boolean;
    splitLargeAmounts: boolean;
    maxAmountPerPosting: number;
  };
}

interface FeeCalculation {
  id: number;
  fundName: string;
  feeType: string;
  amount: number;
  basisAmount: number;
  rate: number;
  period: string;
  status: 'calculated' | 'approved' | 'pending';
  selected: boolean;
}

interface PostingPreview {
  totalAmount: number;
  postingCount: number;
  byFund: Array<{ fundName: string; amount: number; postings: number }>;
  byType: Array<{ feeType: string; amount: number; postings: number }>;
  accountingEntries: Array<{
    debitAccount: string;
    creditAccount: string;
    amount: number;
    description: string;
  }>;
}

const STEPS = [
  { id: 1, name: 'Selection', description: 'Select fees to post' },
  { id: 2, name: 'Configuration', description: 'Configure posting settings' },
  { id: 3, name: 'Review', description: 'Review and validate' },
  { id: 4, name: 'Confirmation', description: 'Confirm and execute' }
];

const FEE_TYPES = [
  { value: 'management', label: 'Management Fees' },
  { value: 'carried_interest', label: 'Carried Interest' },
  { value: 'performance', label: 'Performance Fees' },
  { value: 'transaction', label: 'Transaction Fees' },
  { value: 'monitoring', label: 'Monitoring Fees' },
  { value: 'other', label: 'Other Fees' }
];

const FeePostingWizard: React.FC<FeePostingWizardProps> = ({ isOpen, onClose, onComplete }) => {
  const [currentStep, setCurrentStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [funds, setFunds] = useState<any[]>([]);
  const [availableCalculations, setAvailableCalculations] = useState<FeeCalculation[]>([]);
  const [postingPreview, setPostingPreview] = useState<PostingPreview | null>(null);
  
  const [formData, setFormData] = useState<PostingData>({
    fundIds: [],
    feeTypes: ['management'],
    postingDate: new Date().toISOString().split('T')[0],
    periodStart: new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1).toISOString().split('T')[0],
    periodEnd: new Date(new Date().getFullYear(), new Date().getMonth(), 0).toISOString().split('T')[0],
    accountingMethod: 'accrual',
    approvalRequired: true,
    notifications: {
      enabled: true,
      recipients: [],
      includeDetails: true
    },
    batchSettings: {
      groupByFund: true,
      groupByType: false,
      splitLargeAmounts: false,
      maxAmountPerPosting: 1000000
    }
  });

  useEffect(() => {
    if (isOpen) {
      fetchInitialData();
    }
  }, [isOpen]);

  useEffect(() => {
    if (currentStep === 3 && formData.fundIds.length > 0) {
      generatePostingPreview();
    }
  }, [currentStep, formData]);

  const fetchInitialData = async () => {
    setLoading(true);
    try {
      // Fetch funds
      const fundsResponse = await fundAPI.getAll();
      setFunds(fundsResponse.data.data || []);

      // Fetch available calculations
      const calculationsResponse = await feeAPI.getAvailableCalculations({
        status: ['calculated', 'approved'],
        includePosted: false
      });
      
      const calculations = calculationsResponse.data.data || [];
      setAvailableCalculations(calculations.map((calc: any) => ({
        ...calc,
        selected: false
      })));

    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to load data');
    } finally {
      setLoading(false);
    }
  };

  const generatePostingPreview = async () => {
    if (availableCalculations.filter(calc => calc.selected).length === 0) return;

    setLoading(true);
    try {
      const selectedCalculations = availableCalculations.filter(calc => calc.selected);
      
      const previewResponse = await feeAPI.generatePostingPreview({
        calculationIds: selectedCalculations.map(calc => calc.id),
        postingSettings: formData
      });

      setPostingPreview(previewResponse.data.data);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to generate preview');
    } finally {
      setLoading(false);
    }
  };

  const handleCalculationToggle = (calculationId: number) => {
    setAvailableCalculations(prev => 
      prev.map(calc => 
        calc.id === calculationId 
          ? { ...calc, selected: !calc.selected }
          : calc
      )
    );
  };

  const handleFundToggle = (fundId: number) => {
    setFormData(prev => ({
      ...prev,
      fundIds: prev.fundIds.includes(fundId)
        ? prev.fundIds.filter(id => id !== fundId)
        : [...prev.fundIds, fundId]
    }));
  };

  const handleFeeTypeToggle = (feeType: string) => {
    setFormData(prev => ({
      ...prev,
      feeTypes: prev.feeTypes.includes(feeType)
        ? prev.feeTypes.filter(type => type !== feeType)
        : [...prev.feeTypes, feeType]
    }));
  };

  const validateStep = (step: number): boolean => {
    switch (step) {
      case 1:
        return availableCalculations.some(calc => calc.selected);
      case 2:
        return formData.fundIds.length > 0 && formData.feeTypes.length > 0;
      case 3:
        return postingPreview !== null;
      default:
        return true;
    }
  };

  const handleNext = () => {
    if (validateStep(currentStep)) {
      setCurrentStep(prev => Math.min(prev + 1, STEPS.length));
    }
  };

  const handlePrevious = () => {
    setCurrentStep(prev => Math.max(prev - 1, 1));
  };

  const handleSubmit = async () => {
    setLoading(true);
    try {
      const selectedCalculations = availableCalculations.filter(calc => calc.selected);
      
      const response = await feeAPI.processFeePostings({
        calculationIds: selectedCalculations.map(calc => calc.id),
        postingSettings: formData,
        preview: postingPreview
      });

      if (response.data.success) {
        onComplete();
      } else {
        setError('Failed to process fee postings');
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to process postings');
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

  const renderStepContent = () => {
    switch (currentStep) {
      case 1:
        return (
          <div className="space-y-6">
            <div>
              <h3 className="text-lg font-medium text-gray-900 mb-2">Select Fee Calculations</h3>
              <p className="text-sm text-gray-600">
                Choose which calculated fees you want to post to the general ledger.
              </p>
            </div>

            {/* Quick Filters */}
            <div className="bg-gray-50 rounded-lg p-4">
              <h4 className="text-sm font-medium text-gray-900 mb-3">Quick Filters</h4>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-gray-700 mb-2 block">Funds</label>
                  <div className="space-y-2 max-h-32 overflow-y-auto">
                    {funds.map(fund => (
                      <label key={fund.id} className="flex items-center">
                        <input
                          type="checkbox"
                          checked={formData.fundIds.includes(fund.id)}
                          onChange={() => handleFundToggle(fund.id)}
                          className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                        />
                        <span className="ml-2 text-sm text-gray-700">{fund.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-700 mb-2 block">Fee Types</label>
                  <div className="space-y-2">
                    {FEE_TYPES.map(feeType => (
                      <label key={feeType.value} className="flex items-center">
                        <input
                          type="checkbox"
                          checked={formData.feeTypes.includes(feeType.value)}
                          onChange={() => handleFeeTypeToggle(feeType.value)}
                          className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                        />
                        <span className="ml-2 text-sm text-gray-700">{feeType.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Available Calculations */}
            <div>
              <div className="flex justify-between items-center mb-4">
                <h4 className="text-sm font-medium text-gray-900">Available Calculations</h4>
                <div className="flex space-x-2">
                  <button
                    onClick={() => {
                      setAvailableCalculations(prev => 
                        prev.map(calc => ({ ...calc, selected: true }))
                      );
                    }}
                    className="text-sm text-indigo-600 hover:text-indigo-500"
                  >
                    Select All
                  </button>
                  <button
                    onClick={() => {
                      setAvailableCalculations(prev => 
                        prev.map(calc => ({ ...calc, selected: false }))
                      );
                    }}
                    className="text-sm text-gray-500 hover:text-gray-400"
                  >
                    Clear All
                  </button>
                </div>
              </div>

              <div className="border border-gray-200 rounded-lg overflow-hidden">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        <input
                          type="checkbox"
                          onChange={(e) => {
                            setAvailableCalculations(prev => 
                              prev.map(calc => ({ ...calc, selected: e.target.checked }))
                            );
                          }}
                          className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                        />
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Fund & Period
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Fee Type
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Amount
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {availableCalculations
                      .filter(calc => 
                        (formData.fundIds.length === 0 || formData.fundIds.some(id => funds.find(f => f.id === id)?.name === calc.fundName)) &&
                        (formData.feeTypes.length === 0 || formData.feeTypes.includes(calc.feeType))
                      )
                      .map((calculation) => (
                      <tr key={calculation.id} className="hover:bg-gray-50">
                        <td className="px-6 py-4 whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={calculation.selected}
                            onChange={() => handleCalculationToggle(calculation.id)}
                            className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                          />
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="text-sm font-medium text-gray-900">{calculation.fundName}</div>
                          <div className="text-sm text-gray-500">{calculation.period}</div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <span className="inline-flex px-2 py-1 text-xs font-semibold rounded-full bg-blue-100 text-blue-800">
                            {calculation.feeType.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                          {formatCurrency(calculation.amount)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                            calculation.status === 'approved' ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800'
                          }`}>
                            {calculation.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <div className="flex">
                <InformationCircleIcon className="h-5 w-5 text-blue-400" />
                <div className="ml-3">
                  <h4 className="text-sm font-medium text-blue-800">Selection Summary</h4>
                  <p className="text-sm text-blue-700 mt-1">
                    {availableCalculations.filter(calc => calc.selected).length} calculations selected for posting.
                    Total amount: {formatCurrency(availableCalculations.filter(calc => calc.selected).reduce((sum, calc) => sum + calc.amount, 0))}
                  </p>
                </div>
              </div>
            </div>
          </div>
        );

      case 2:
        return (
          <div className="space-y-6">
            <div>
              <h3 className="text-lg font-medium text-gray-900 mb-2">Posting Configuration</h3>
              <p className="text-sm text-gray-600">
                Configure how the selected fees should be posted to the general ledger.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Posting Date
                </label>
                <input
                  type="date"
                  value={formData.postingDate}
                  onChange={(e) => setFormData(prev => ({ ...prev, postingDate: e.target.value }))}
                  className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Accounting Method
                </label>
                <select
                  value={formData.accountingMethod}
                  onChange={(e) => setFormData(prev => ({ ...prev, accountingMethod: e.target.value as 'accrual' | 'cash' }))}
                  className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                >
                  <option value="accrual">Accrual</option>
                  <option value="cash">Cash</option>
                </select>
              </div>
            </div>

            {/* Batch Settings */}
            <div className="bg-gray-50 rounded-lg p-4">
              <h4 className="text-sm font-medium text-gray-900 mb-3">Batch Settings</h4>
              <div className="space-y-3">
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={formData.batchSettings.groupByFund}
                    onChange={(e) => setFormData(prev => ({
                      ...prev,
                      batchSettings: { ...prev.batchSettings, groupByFund: e.target.checked }
                    }))}
                    className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                  />
                  <span className="ml-2 text-sm text-gray-700">Group postings by fund</span>
                </label>
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={formData.batchSettings.groupByType}
                    onChange={(e) => setFormData(prev => ({
                      ...prev,
                      batchSettings: { ...prev.batchSettings, groupByType: e.target.checked }
                    }))}
                    className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                  />
                  <span className="ml-2 text-sm text-gray-700">Group postings by fee type</span>
                </label>
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={formData.batchSettings.splitLargeAmounts}
                    onChange={(e) => setFormData(prev => ({
                      ...prev,
                      batchSettings: { ...prev.batchSettings, splitLargeAmounts: e.target.checked }
                    }))}
                    className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                  />
                  <span className="ml-2 text-sm text-gray-700">Split large amounts</span>
                </label>
                {formData.batchSettings.splitLargeAmounts && (
                  <div className="ml-6">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Maximum amount per posting
                    </label>
                    <input
                      type="number"
                      value={formData.batchSettings.maxAmountPerPosting}
                      onChange={(e) => setFormData(prev => ({
                        ...prev,
                        batchSettings: { ...prev.batchSettings, maxAmountPerPosting: Number(e.target.value) }
                      }))}
                      className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                      min="1000"
                      step="1000"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Approval & Notifications */}
            <div className="bg-gray-50 rounded-lg p-4">
              <h4 className="text-sm font-medium text-gray-900 mb-3">Approval & Notifications</h4>
              <div className="space-y-3">
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={formData.approvalRequired}
                    onChange={(e) => setFormData(prev => ({ ...prev, approvalRequired: e.target.checked }))}
                    className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                  />
                  <span className="ml-2 text-sm text-gray-700">Require approval before posting</span>
                </label>
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={formData.notifications.enabled}
                    onChange={(e) => setFormData(prev => ({
                      ...prev,
                      notifications: { ...prev.notifications, enabled: e.target.checked }
                    }))}
                    className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                  />
                  <span className="ml-2 text-sm text-gray-700">Send notifications</span>
                </label>
              </div>
            </div>
          </div>
        );

      case 3:
        return (
          <div className="space-y-6">
            <div>
              <h3 className="text-lg font-medium text-gray-900 mb-2">Review & Validate</h3>
              <p className="text-sm text-gray-600">
                Review the posting preview and validate all entries before processing.
              </p>
            </div>

            {postingPreview && (
              <>
                {/* Summary Cards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="bg-white border border-gray-200 rounded-lg p-4">
                    <div className="flex items-center">
                      <CurrencyDollarIcon className="h-8 w-8 text-green-500" />
                      <div className="ml-3">
                        <p className="text-sm font-medium text-gray-500">Total Amount</p>
                        <p className="text-xl font-semibold text-gray-900">
                          {formatCurrency(postingPreview.totalAmount)}
                        </p>
                      </div>
                    </div>
                  </div>
                  <div className="bg-white border border-gray-200 rounded-lg p-4">
                    <div className="flex items-center">
                      <DocumentDuplicateIcon className="h-8 w-8 text-blue-500" />
                      <div className="ml-3">
                        <p className="text-sm font-medium text-gray-500">Postings</p>
                        <p className="text-xl font-semibold text-gray-900">{postingPreview.postingCount}</p>
                      </div>
                    </div>
                  </div>
                  <div className="bg-white border border-gray-200 rounded-lg p-4">
                    <div className="flex items-center">
                      <CheckCircleIcon className="h-8 w-8 text-purple-500" />
                      <div className="ml-3">
                        <p className="text-sm font-medium text-gray-500">Status</p>
                        <p className="text-xl font-semibold text-gray-900">Ready</p>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Breakdown Tables */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
                    <div className="px-4 py-3 border-b border-gray-200">
                      <h4 className="text-sm font-medium text-gray-900">By Fund</h4>
                    </div>
                    <div className="divide-y divide-gray-200">
                      {postingPreview.byFund.map((fund, index) => (
                        <div key={index} className="px-4 py-3 flex justify-between items-center">
                          <div>
                            <p className="text-sm font-medium text-gray-900">{fund.fundName}</p>
                            <p className="text-sm text-gray-500">{fund.postings} postings</p>
                          </div>
                          <p className="text-sm font-semibold text-gray-900">
                            {formatCurrency(fund.amount)}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
                    <div className="px-4 py-3 border-b border-gray-200">
                      <h4 className="text-sm font-medium text-gray-900">By Fee Type</h4>
                    </div>
                    <div className="divide-y divide-gray-200">
                      {postingPreview.byType.map((feeType, index) => (
                        <div key={index} className="px-4 py-3 flex justify-between items-center">
                          <div>
                            <p className="text-sm font-medium text-gray-900">
                              {feeType.feeType.replace('_', ' ')}
                            </p>
                            <p className="text-sm text-gray-500">{feeType.postings} postings</p>
                          </div>
                          <p className="text-sm font-semibold text-gray-900">
                            {formatCurrency(feeType.amount)}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Accounting Entries Preview */}
                <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
                  <div className="px-4 py-3 border-b border-gray-200">
                    <h4 className="text-sm font-medium text-gray-900">Accounting Entries Preview</h4>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            Description
                          </th>
                          <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            Debit Account
                          </th>
                          <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            Credit Account
                          </th>
                          <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            Amount
                          </th>
                        </tr>
                      </thead>
                      <tbody className="bg-white divide-y divide-gray-200">
                        {postingPreview.accountingEntries.map((entry, index) => (
                          <tr key={index}>
                            <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                              {entry.description}
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                              {entry.debitAccount}
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                              {entry.creditAccount}
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap text-sm font-semibold text-gray-900">
                              {formatCurrency(entry.amount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </div>
        );

      case 4:
        return (
          <div className="space-y-6">
            <div>
              <h3 className="text-lg font-medium text-gray-900 mb-2">Confirm Processing</h3>
              <p className="text-sm text-gray-600">
                Please confirm that you want to process these fee postings.
              </p>
            </div>

            <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
              <div className="flex">
                <ExclamationTriangleIcon className="h-5 w-5 text-yellow-400" />
                <div className="ml-3">
                  <h4 className="text-sm font-medium text-yellow-800">Important</h4>
                  <div className="text-sm text-yellow-700 mt-1">
                    <p>This action will:</p>
                    <ul className="list-disc list-inside mt-2 space-y-1">
                      <li>Create {postingPreview?.postingCount || 0} accounting entries</li>
                      <li>Post {formatCurrency(postingPreview?.totalAmount || 0)} in fees</li>
                      <li>Update fee calculation status to &quot;posted&quot;</li>
                      <li>Generate audit trail entries</li>
                      {formData.notifications.enabled && <li>Send notification emails</li>}
                    </ul>
                  </div>
                </div>
              </div>
            </div>

            {formData.approvalRequired && (
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                <div className="flex">
                  <InformationCircleIcon className="h-5 w-5 text-blue-400" />
                  <div className="ml-3">
                    <h4 className="text-sm font-medium text-blue-800">Approval Required</h4>
                    <p className="text-sm text-blue-700 mt-1">
                      These postings will be queued for approval and will not be immediately posted to the general ledger.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        );

      default:
        return null;
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto" aria-labelledby="modal-title" role="dialog" aria-modal="true">
      <div className="flex items-end justify-center min-h-screen pt-4 px-4 pb-20 text-center sm:block sm:p-0">
        <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity" aria-hidden="true"></div>
        
        <span className="hidden sm:inline-block sm:align-middle sm:h-screen" aria-hidden="true">&#8203;</span>
        
        <div className="inline-block align-bottom bg-white rounded-lg text-left overflow-hidden shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-4xl sm:w-full">
          {/* Header */}
          <div className="bg-white px-6 py-4 border-b border-gray-200">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-medium text-gray-900" id="modal-title">
                  Fee Posting Wizard
                </h3>
                <p className="text-sm text-gray-500 mt-1">
                  Step {currentStep} of {STEPS.length}: {STEPS[currentStep - 1].description}
                </p>
              </div>
              <button
                onClick={onClose}
                className="bg-white rounded-md text-gray-400 hover:text-gray-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <XMarkIcon className="h-6 w-6" />
              </button>
            </div>
          </div>

          {/* Progress Bar */}
          <div className="px-6 py-2 bg-gray-50 border-b border-gray-200">
            <div className="flex items-center">
              {STEPS.map((step, index) => (
                <React.Fragment key={step.id}>
                  <div className={`flex items-center ${
                    currentStep > step.id
                      ? 'text-indigo-600'
                      : currentStep === step.id
                      ? 'text-indigo-600'
                      : 'text-gray-400'
                  }`}>
                    <div className={`flex items-center justify-center w-8 h-8 border-2 rounded-full ${
                      currentStep > step.id
                        ? 'bg-indigo-600 border-indigo-600 text-white'
                        : currentStep === step.id
                        ? 'border-indigo-600 bg-white text-indigo-600'
                        : 'border-gray-300 bg-white text-gray-400'
                    }`}>
                      {currentStep > step.id ? (
                        <CheckIcon className="w-5 h-5" />
                      ) : (
                        <span className="text-sm font-medium">{step.id}</span>
                      )}
                    </div>
                    <span className="ml-2 text-sm font-medium">{step.name}</span>
                  </div>
                  {index < STEPS.length - 1 && (
                    <div className={`flex-1 h-0.5 mx-4 ${
                      currentStep > step.id ? 'bg-indigo-600' : 'bg-gray-200'
                    }`} />
                  )}
                </React.Fragment>
              ))}
            </div>
          </div>

          {/* Content */}
          <div className="px-6 py-6 max-h-96 overflow-y-auto">
            {loading ? (
              <div className="flex justify-center items-center py-12">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div>
                <span className="ml-3 text-sm text-gray-600">Processing...</span>
              </div>
            ) : error ? (
              <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
                {error}
              </div>
            ) : (
              renderStepContent()
            )}
          </div>

          {/* Footer */}
          <div className="bg-gray-50 px-6 py-3 flex justify-between">
            <button
              onClick={handlePrevious}
              disabled={currentStep === 1 || loading}
              className="flex items-center px-4 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronLeftIcon className="h-4 w-4 mr-1" />
              Previous
            </button>

            {currentStep < STEPS.length ? (
              <button
                onClick={handleNext}
                disabled={!validateStep(currentStep) || loading}
                className="flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Next
                <ChevronRightIcon className="h-4 w-4 ml-1" />
              </button>
            ) : (
              <button
                onClick={handleSubmit}
                disabled={loading}
                className="flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-green-600 hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <>
                    <ClockIcon className="h-4 w-4 mr-1 animate-spin" />
                    Processing...
                  </>
                ) : (
                  <>
                    <CheckIcon className="h-4 w-4 mr-1" />
                    Process Postings
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default FeePostingWizard;
