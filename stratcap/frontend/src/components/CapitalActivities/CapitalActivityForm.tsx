import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useSnackbar } from 'notistack';
import { Decimal } from 'decimal.js';
import { capitalActivityAPI, feeAPI, fundAPI } from '../../services/api';
import {
  CurrencyDollarIcon,
  CalendarIcon,
  BanknotesIcon,
  ArrowLeftIcon
} from '@heroicons/react/24/outline';

interface CapitalActivityFormData {
  fundId: number | null;
  eventType: 'capital_call' | 'distribution' | 'equalization' | 'reallocation';
  eventNumber: string;
  eventDate: string;
  dueDate: string;
  baseAmount: number;
  feeAmount: number;
  expenseAmount: number;
  description: string;
  investors: Array<{
    investorId: number;
    amount: number;
    percentage: number;
  }>;
}

interface CapitalActivity {
  id: number;
  fundId: number | null;
  eventType: 'capital_call' | 'distribution' | 'equalization' | 'reallocation';
  eventNumber: string;
  eventDate: string;
  dueDate: string;
  baseAmount: number | string;
  feeAmount: number | string;
  expenseAmount: number | string;
  description: string;
  status: string;
  fundName?: string;
  totalAmount?: number;
  investors?: Array<{
    investorId: number;
    amount: number;
    percentage: number;
  }>;
}

interface Fund {
  id: number;
  name: string;
  // Add other fund properties as needed
}


const CapitalActivityForm: React.FC = () => {
  const navigate = useNavigate();
  const { enqueueSnackbar } = useSnackbar();
  const { id } = useParams<{ id: string }>();
  const isEdit = !!id;
  
  
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  const [funds, setFunds] = useState<Fund[]>([]);
  
  const [formData, setFormData] = useState<CapitalActivityFormData>({
    fundId: null,
    eventType: 'capital_call',
    eventNumber: '',
    eventDate: new Date().toISOString().split('T')[0],
    dueDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
    baseAmount: 0,
    feeAmount: 0,
    expenseAmount: 0,
    description: '',
    investors: []
  });
  
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  // The fee on a capital call is not typed: it is the posted fees chosen here, billed when the call is created.
  const [billableFees, setBillableFees] = useState<any[]>([]);
  const [feeIds, setFeeIds] = useState<number[]>([]);
  const isCall = formData.eventType === 'capital_call';
  const callFee = isEdit
    ? formData.feeAmount
    : billableFees.filter((fee) => feeIds.includes(fee.id)).reduce((sum, fee) => sum + Number(fee.netFeeAmount), 0);

  useEffect(() => {
    setFeeIds([]);
    setBillableFees([]);
    if (isEdit || !formData.fundId || !isCall) return;
    feeAPI.getBillable(formData.fundId)
      .then((response) => setBillableFees(response.data.data.fees || []))
      .catch(() => setBillableFees([]));
  }, [formData.fundId, isCall, isEdit]);
  
  useEffect(() => {
    const fetchInitialData = async () => {
      setLoading(true);
      try {
        // Fetch funds
        const fundsRes = await fundAPI.getAll();
        
        setFunds(fundsRes.data.data || []);
        
        // If editing, fetch the capital activity
        if (isEdit && id) {
          try {
            const activityRes = await capitalActivityAPI.getById(Number(id));
            // GET /capital-activities/:id answers { activity, allocations }, not { data }.
            const body: any = activityRes.data;
            const activity: CapitalActivity = body.data ?? body.activity;
            
            setFormData({
              fundId: activity.fundId,
              eventType: activity.eventType,
              eventNumber: activity.eventNumber,
              eventDate: activity.eventDate.split('T')[0],
              dueDate: activity.dueDate ? activity.dueDate.split('T')[0] : '', // distributions have none
              // Convert string amounts to numbers for form inputs
              baseAmount: typeof activity.baseAmount === 'string' ? parseFloat(activity.baseAmount) : activity.baseAmount || 0,
              feeAmount: typeof activity.feeAmount === 'string' ? parseFloat(activity.feeAmount) : activity.feeAmount || 0,
              expenseAmount: typeof activity.expenseAmount === 'string' ? parseFloat(activity.expenseAmount) : activity.expenseAmount || 0,
              description: activity.description,
              investors: activity.investors || []
            });
          } catch (editError) {
            setError('Failed to load capital activity data');
          }
        }
        
      } catch (err) {
        setError('Failed to load initial data');
      } finally {
        setLoading(false);
      }
    };
    
    fetchInitialData();
  }, [id, isEdit]);
  
  // Auto-generate event number when eventType or fund changes
  useEffect(() => {
    if (formData.fundId && formData.eventType && !isEdit) {
      const fund = funds.find(f => f.id === formData.fundId);
      if (fund) {
        const typePrefix = {
          capital_call: 'CC',
          distribution: 'DIST',
          equalization: 'EQ',
          reallocation: 'REAL'
        }[formData.eventType];
        
        const year = new Date().getFullYear();
        const eventNumber = `${typePrefix}-${year}-${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`;
        
        setFormData(prev => ({ ...prev, eventNumber }));
      }
    }
  }, [formData.fundId, formData.eventType, funds, isEdit]);
  
  const validateForm = (): boolean => {
    const errors: Record<string, string> = {};
    
    if (!formData.fundId) {
      errors.fundId = 'Fund selection is required';
    }
    
    if (!formData.eventNumber.trim()) {
      errors.eventNumber = 'Event number is required';
    }
    
    if (!formData.eventDate) {
      errors.eventDate = 'Event date is required';
    }
    
    if (formData.eventType === 'capital_call') {
      if (!formData.dueDate) {
        errors.dueDate = 'Due date is required';
      } else if (new Date(formData.dueDate) <= new Date(formData.eventDate)) {
        errors.dueDate = 'Due date must be after event date';
      }
    }
    
    if (formData.baseAmount <= 0) {
      errors.baseAmount = 'Base amount must be greater than 0';
    }
    
    if (!formData.description.trim()) {
      errors.description = 'Description is required';
    }
    
    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  };
  
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!validateForm()) {
      return;
    }
    
    setSaving(true);
    setError(null);
    
    try {
      const money = (n: number) => new Decimal(n || 0).toFixed(2);
      const baseAmount = money(formData.baseAmount);
      const feeAmount = money(isCall ? callFee : formData.feeAmount);
      const expenseAmount = money(formData.expenseAmount);
      const totalAmount = new Decimal(baseAmount).plus(feeAmount).plus(expenseAmount).toFixed(2);
      const common = {
        fundId: formData.fundId,
        eventNumber: formData.eventNumber,
        eventDate: formData.eventDate,
        description: formData.description,
      };

      if (isEdit) {
        await capitalActivityAPI.update(Number(id), {
          ...common,
          dueDate: formData.dueDate,
          baseAmount,
          expenseAmount,
          // A capital call keeps the fee billed in it; only a distribution's fee is typed here.
          ...(isCall ? {} : { feeAmount }),
          totalAmount,
        });
      } else if (formData.eventType === 'distribution') {
        // The form's base, fee and expense fields map onto the distribution breakdown.
        await capitalActivityAPI.createDistribution({
          ...common,
          totalDistributionAmount: totalAmount,
          distributionBreakdown: {
            returnOfCapital: baseAmount,
            gain: '0.00',
            carriedInterest: '0.00',
            managementFees: feeAmount,
            otherFees: '0.00',
            expenses: expenseAmount,
          },
        });
      } else {
        await capitalActivityAPI.createCapitalCall({
          ...common,
          dueDate: formData.dueDate,
          baseAmount,
          expenseAmount,
          totalAmount: new Decimal(baseAmount).plus(expenseAmount).toFixed(2),
          allocationMethod: 'pro_rata',
          feeCalculationIds: feeIds,
        });
      }

      enqueueSnackbar(isEdit ? 'Capital activity updated' : 'Capital activity created', { variant: 'success' });
      navigate('/capital-activities');
    } catch (err) {
      setError((err as Error).message || 'Failed to save capital activity');
    } finally {
      setSaving(false);
    }
  };
  
  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0
    }).format(amount);
  };
  
  const totalAmount = formData.baseAmount + (isCall ? callFee : formData.feeAmount) + formData.expenseAmount;
  
  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600"></div>
      </div>
    );
  }
  
  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6 flex items-center">
        <button
          onClick={() => navigate('/capital-activities')}
          className="mr-4 text-gray-400 hover:text-gray-600"
        >
          <ArrowLeftIcon className="h-5 w-5" />
        </button>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            {isEdit ? 'Edit Capital Activity' : 'Create New Capital Activity'}
          </h1>
          <p className="mt-1 text-sm text-gray-600">
            {isEdit ? 'Update the capital activity details.' : 'Set up a new capital call, distribution, or other capital activity.'}
          </p>
        </div>
      </div>
      
      {error && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
          {error}
        </div>
      )}
      
      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Basic Information */}
        <div className="bg-white shadow rounded-lg p-6">
          <div className="flex items-center mb-4">
            <BanknotesIcon className="h-6 w-6 text-gray-400 mr-2" />
            <h2 className="text-lg font-medium text-gray-900">Basic Information</h2>
          </div>
          
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            <div>
              <label htmlFor="fundId" className="block text-sm font-medium text-gray-700">
                Fund *
              </label>
              <select
                id="fundId"
                value={formData.fundId || ''}
                onChange={(e) => setFormData({ ...formData, fundId: e.target.value ? Number(e.target.value) : null })}
                className={`mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm ${
                  validationErrors.fundId ? 'border-red-300' : ''
                }`}
              >
                <option value="">Select a fund...</option>
                {funds.map(fund => (
                  <option key={fund.id} value={fund.id}>{fund.name}</option>
                ))}
              </select>
              {validationErrors.fundId && (
                <p className="mt-1 text-sm text-red-600">{validationErrors.fundId}</p>
              )}
            </div>
            
            <div>
              <label htmlFor="eventType" className="block text-sm font-medium text-gray-700">
                Activity Type *
              </label>
              <select
                id="eventType"
                value={formData.eventType}
                onChange={(e) => setFormData({ ...formData, eventType: e.target.value as any })}
                className="mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
              >
                <option value="capital_call">Capital Call</option>
                <option value="distribution">Distribution</option>
                {/* The API has no create route for these two types. */}
                {isEdit && <option value="equalization">Equalization</option>}
                {isEdit && <option value="reallocation">Reallocation</option>}
              </select>
            </div>
            
            <div>
              <label htmlFor="eventNumber" className="block text-sm font-medium text-gray-700">
                Event Number *
              </label>
              <input
                type="text"
                id="eventNumber"
                value={formData.eventNumber}
                onChange={(e) => setFormData({ ...formData, eventNumber: e.target.value })}
                className={`mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm ${
                  validationErrors.eventNumber ? 'border-red-300' : ''
                }`}
                placeholder="e.g., CC-2023-001"
              />
              {validationErrors.eventNumber && (
                <p className="mt-1 text-sm text-red-600">{validationErrors.eventNumber}</p>
              )}
            </div>
            
            <div className="sm:col-span-2">
              <label htmlFor="description" className="block text-sm font-medium text-gray-700">
                Description *
              </label>
              <textarea
                id="description"
                rows={3}
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                className={`mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm ${
                  validationErrors.description ? 'border-red-300' : ''
                }`}
                placeholder="Describe the purpose of this capital activity..."
              />
              {validationErrors.description && (
                <p className="mt-1 text-sm text-red-600">{validationErrors.description}</p>
              )}
            </div>
          </div>
        </div>
        
        {/* Dates */}
        <div className="bg-white shadow rounded-lg p-6">
          <div className="flex items-center mb-4">
            <CalendarIcon className="h-6 w-6 text-gray-400 mr-2" />
            <h2 className="text-lg font-medium text-gray-900">Dates</h2>
          </div>
          
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            <div>
              <label htmlFor="eventDate" className="block text-sm font-medium text-gray-700">
                Event Date *
              </label>
              <input
                type="date"
                id="eventDate"
                value={formData.eventDate}
                onChange={(e) => setFormData({ ...formData, eventDate: e.target.value })}
                className={`mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm ${
                  validationErrors.eventDate ? 'border-red-300' : ''
                }`}
              />
              {validationErrors.eventDate && (
                <p className="mt-1 text-sm text-red-600">{validationErrors.eventDate}</p>
              )}
            </div>
            
            {formData.eventType === 'capital_call' && (
            <div>
              <label htmlFor="dueDate" className="block text-sm font-medium text-gray-700">
                Due Date *
              </label>
              <input
                type="date"
                id="dueDate"
                value={formData.dueDate}
                onChange={(e) => setFormData({ ...formData, dueDate: e.target.value })}
                className={`mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm ${
                  validationErrors.dueDate ? 'border-red-300' : ''
                }`}
              />
              {validationErrors.dueDate && (
                <p className="mt-1 text-sm text-red-600">{validationErrors.dueDate}</p>
              )}
            </div>
            )}
          </div>
        </div>
        
        {/* Amounts */}
        <div className="bg-white shadow rounded-lg p-6">
          <div className="flex items-center mb-4">
            <CurrencyDollarIcon className="h-6 w-6 text-gray-400 mr-2" />
            <h2 className="text-lg font-medium text-gray-900">Amounts</h2>
          </div>
          
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
            <div>
              <label htmlFor="baseAmount" className="block text-sm font-medium text-gray-700">
                Base Amount *
              </label>
              <input
                type="number"
                id="baseAmount"
                value={formData.baseAmount}
                onChange={(e) => setFormData({ ...formData, baseAmount: Number(e.target.value) })}
                className={`mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm ${
                  validationErrors.baseAmount ? 'border-red-300' : ''
                }`}
                min="0"
                step="0.01"
              />
              {validationErrors.baseAmount && (
                <p className="mt-1 text-sm text-red-600">{validationErrors.baseAmount}</p>
              )}
            </div>
            
            <div>
              <label htmlFor="feeAmount" className="block text-sm font-medium text-gray-700">
                Management Fee
              </label>
              {isCall ? (
                <p id="feeAmount" className="mt-1 py-2 text-sm text-gray-900" data-testid="call-fee">
                  {formatCurrency(callFee)}
                  <span className="block text-xs text-gray-500">
                    {isEdit ? 'Billed from Fee Management; add or remove fees there.' : 'From the posted fees chosen below.'}
                  </span>
                </p>
              ) : (
                <input
                  type="number"
                  id="feeAmount"
                  value={formData.feeAmount}
                  onChange={(e) => setFormData({ ...formData, feeAmount: Number(e.target.value) })}
                  className="mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                  min="0"
                  step="0.01"
                />
              )}
            </div>
            
            <div>
              <label htmlFor="expenseAmount" className="block text-sm font-medium text-gray-700">
                Expenses
              </label>
              <input
                type="number"
                id="expenseAmount"
                value={formData.expenseAmount}
                onChange={(e) => setFormData({ ...formData, expenseAmount: Number(e.target.value) })}
                className="mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                min="0"
                step="0.01"
              />
            </div>
          </div>
          
          {isCall && !isEdit && (
            <div className="mt-4" data-testid="call-fees">
              <p className="text-sm font-medium text-gray-700">Management fees to bill in this call</p>
              {billableFees.length === 0 ? (
                <p className="mt-1 text-sm text-gray-500">
                  {formData.fundId
                    ? 'This fund has no posted fee waiting to be billed. Calculate and post one in Fee Management, or bill it into this call later while it is a draft.'
                    : 'Choose a fund to see its posted fees.'}
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {billableFees.map((fee) => (
                    <li key={fee.id}>
                      <label className="flex items-center text-sm text-gray-900">
                        <input
                          type="checkbox"
                          className="mr-2 h-4 w-4 text-indigo-600 border-gray-300 rounded"
                          checked={feeIds.includes(fee.id)}
                          onChange={(e) => setFeeIds(e.target.checked ? [...feeIds, fee.id] : feeIds.filter((feeId) => feeId !== fee.id))}
                        />
                        {String(fee.periodStartDate).slice(0, 10)} to {String(fee.periodEndDate).slice(0, 10)} · {formatCurrency(Number(fee.netFeeAmount))}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-xs text-gray-500">
                Each investor is charged its own share of a fee, on top of its share of the base amount.
              </p>
            </div>
          )}

          <div className="mt-4 p-4 bg-gray-50 rounded-lg">
            <div className="flex justify-between items-center">
              <span className="text-sm font-medium text-gray-700">Total Amount:</span>
              <span className="text-lg font-semibold text-gray-900">{formatCurrency(totalAmount)}</span>
            </div>
          </div>
        </div>
        
        {/* Form Actions */}
        <div className="flex justify-end space-x-3">
          <button
            type="button"
            onClick={() => navigate('/capital-activities')}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md shadow-sm hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 border border-transparent rounded-md shadow-sm hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50"
          >
            {saving ? 'Saving...' : (isEdit ? 'Update Activity' : 'Create Activity')}
          </button>
        </div>
      </form>
    </div>
  );
};

export default CapitalActivityForm;
