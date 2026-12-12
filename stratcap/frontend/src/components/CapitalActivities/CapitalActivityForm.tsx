import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { capitalActivityAPI, fundAPI } from '../../services/api';
import {
  CurrencyDollarIcon,
  CalendarIcon,
  BanknotesIcon,
  CheckCircleIcon,
  ArrowLeftIcon
} from '@heroicons/react/24/outline';
import { apiErrorMessage, asList, asRecord, formatMoney, toNumber, todayISO } from '../../utils/apiData';

type EventType = 'capital_call' | 'distribution' | 'equalization' | 'reallocation';

interface FormState {
  fundId: number | null;
  eventType: EventType;
  eventNumber: string;
  eventDate: string;
  dueDate: string;
  description: string;
  purpose: string;
  // Capital call amounts
  baseAmount: string;
  feeAmount: string;
  expenseAmount: string;
  // Distribution breakdown
  returnOfCapital: string;
  gain: string;
  carriedInterest: string;
  managementFees: string;
  otherFees: string;
  expenses: string;
}

interface FundOption {
  id: number;
  name: string;
  currency?: string;
}

const PREFIX: Record<EventType, string> = {
  capital_call: 'CC',
  distribution: 'DIST',
  equalization: 'EQ',
  reallocation: 'REAL',
};

const plusDays = (days: number) => new Date(Date.now() + days * 86400000).toISOString().split('T')[0];

/** Two-decimal string the express-validator `isDecimal({decimal_digits:'0,2'})` rules accept. */
const money = (value: string | number) => toNumber(value).toFixed(2);

const inputClass = (hasError?: string) =>
  `mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm ${
    hasError ? 'border-red-300' : ''
  }`;

const CapitalActivityForm: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const isEdit = Boolean(id);

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [funds, setFunds] = useState<FundOption[]>([]);
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});

  const [formData, setFormData] = useState<FormState>({
    fundId: null,
    eventType: 'capital_call',
    eventNumber: '',
    eventDate: todayISO(),
    dueDate: plusDays(30),
    description: '',
    purpose: '',
    baseAmount: '',
    feeAmount: '',
    expenseAmount: '',
    returnOfCapital: '',
    gain: '',
    carriedInterest: '',
    managementFees: '',
    otherFees: '',
    expenses: '',
  });

  const set = (patch: Partial<FormState>) => setFormData((prev) => ({ ...prev, ...patch }));

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const fundsRes = await fundAPI.getAll({ limit: 100 });
        setFunds(asList<FundOption>(fundsRes.data));

        if (isEdit && id) {
          const res = await capitalActivityAPI.getById(Number(id));
          // GET /capital-activities/:id answers { activity, allocations }.
          const body: any = res.data;
          const activity: any = body?.activity || asRecord(body);
          if (activity) {
            set({
              fundId: activity.fundId,
              eventType: activity.eventType,
              eventNumber: activity.eventNumber || '',
              eventDate: String(activity.eventDate || '').split('T')[0],
              dueDate: activity.dueDate ? String(activity.dueDate).split('T')[0] : '',
              description: activity.description || '',
              purpose: activity.purpose || '',
              baseAmount: activity.baseAmount ? String(toNumber(activity.baseAmount)) : '',
              feeAmount: activity.feeAmount ? String(toNumber(activity.feeAmount)) : '',
              expenseAmount: activity.expenseAmount ? String(toNumber(activity.expenseAmount)) : '',
            });
          }
        }
      } catch (err) {
        setError(apiErrorMessage(err, 'Failed to load form data'));
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [id, isEdit]);

  // Suggest an event number when creating; the user can still edit it.
  useEffect(() => {
    if (isEdit || !formData.fundId) return;
    const year = new Date().getFullYear();
    const suffix = String(Date.now() % 100000).padStart(5, '0');
    setFormData((prev) => ({ ...prev, eventNumber: `${PREFIX[prev.eventType]}-${year}-${suffix}` }));
  }, [formData.fundId, formData.eventType, isEdit]);

  const fund = funds.find((f) => f.id === formData.fundId);
  const currency = fund?.currency || 'USD';
  const isCall = formData.eventType === 'capital_call';
  const isDistribution = formData.eventType === 'distribution';

  const callTotal = toNumber(formData.baseAmount) + toNumber(formData.feeAmount) + toNumber(formData.expenseAmount);
  const grossDistribution = toNumber(formData.returnOfCapital) + toNumber(formData.gain);
  const distributionDeductions =
    toNumber(formData.carriedInterest) +
    toNumber(formData.managementFees) +
    toNumber(formData.otherFees) +
    toNumber(formData.expenses);

  const validate = (): boolean => {
    const errors: Record<string, string> = {};
    if (!formData.fundId) errors.fundId = 'Fund selection is required';
    if (!formData.eventNumber.trim()) errors.eventNumber = 'Event number is required';
    if (!formData.eventDate) errors.eventDate = 'Event date is required';
    if (!formData.description.trim()) errors.description = 'Description is required';
    if (isCall) {
      if (formData.dueDate && new Date(formData.dueDate) < new Date(formData.eventDate)) {
        errors.dueDate = 'Due date cannot be before the event date';
      }
      if (toNumber(formData.baseAmount) <= 0) errors.baseAmount = 'Base amount must be greater than 0';
    }
    if (isDistribution) {
      if (grossDistribution <= 0) errors.returnOfCapital = 'Return of capital plus gain must be greater than 0';
      if (distributionDeductions > grossDistribution) errors.expenses = 'Fees, carry and expenses exceed the gross distribution';
    }
    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    setSaving(true);
    setError(null);
    try {
      if (isEdit && id) {
        await capitalActivityAPI.update(Number(id), {
          eventNumber: formData.eventNumber.trim(),
          eventDate: formData.eventDate,
          dueDate: formData.dueDate || undefined,
          description: formData.description.trim(),
          purpose: formData.purpose.trim() || undefined,
        });
      } else if (isCall) {
        await capitalActivityAPI.createCapitalCall({
          fundId: Number(formData.fundId),
          eventNumber: formData.eventNumber.trim(),
          eventDate: formData.eventDate,
          ...(formData.dueDate ? { dueDate: formData.dueDate } : {}),
          description: formData.description.trim(),
          totalAmount: money(callTotal),
          baseAmount: money(formData.baseAmount),
          feeAmount: money(formData.feeAmount),
          expenseAmount: money(formData.expenseAmount),
          ...(formData.purpose.trim() ? { purpose: formData.purpose.trim() } : {}),
          allocationMethod: 'pro_rata',
        });
      } else if (isDistribution) {
        await capitalActivityAPI.createDistribution({
          fundId: Number(formData.fundId),
          eventNumber: formData.eventNumber.trim(),
          eventDate: formData.eventDate,
          description: formData.description.trim(),
          totalDistributionAmount: money(grossDistribution),
          distributionBreakdown: {
            returnOfCapital: money(formData.returnOfCapital),
            gain: money(formData.gain),
            carriedInterest: money(formData.carriedInterest),
            managementFees: money(formData.managementFees),
            otherFees: money(formData.otherFees),
            expenses: money(formData.expenses),
          },
        });
      } else {
        setError('Equalizations and reallocations are created from their own workflows.');
        return;
      }

      setSuccess(true);
      setTimeout(() => navigate('/capital-activities'), 800);
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to save capital activity'));
    } finally {
      setSaving(false);
    }
  };

  const amountInput = (key: keyof FormState, label: string, required = false) => (
    <div>
      <label htmlFor={key} className="block text-sm font-medium text-gray-700">
        {label}{required ? ' *' : ''}
      </label>
      <input
        type="number"
        id={key}
        value={formData[key] as string}
        onChange={(e) => set({ [key]: e.target.value } as Partial<FormState>)}
        className={inputClass(validationErrors[key])}
        min="0"
        step="0.01"
        placeholder="0.00"
        disabled={isEdit}
      />
      {validationErrors[key] && <p className="mt-1 text-sm text-red-600">{validationErrors[key]}</p>}
    </div>
  );

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600" />
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6 flex items-center">
        <button onClick={() => navigate('/capital-activities')} className="mr-4 text-gray-400 hover:text-gray-600" aria-label="Back">
          <ArrowLeftIcon className="h-5 w-5" />
        </button>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{isEdit ? 'Edit Capital Activity' : 'Create New Capital Activity'}</h1>
          <p className="mt-1 text-sm text-gray-600">
            {isEdit
              ? 'Update the activity details. Amounts and allocations are fixed once created.'
              : 'Create a capital call or distribution. Allocations to investors are calculated pro rata by the API.'}
          </p>
        </div>
      </div>

      {error && <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded" role="alert">{error}</div>}
      {success && (
        <div className="mb-4 bg-green-50 border border-green-200 text-green-700 px-4 py-3 rounded flex items-center" role="status">
          <CheckCircleIcon className="h-5 w-5 mr-2" />
          Capital activity {isEdit ? 'updated' : 'created'}. Redirecting…
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6" noValidate>
        <div className="bg-white shadow rounded-lg p-6">
          <div className="flex items-center mb-4">
            <BanknotesIcon className="h-6 w-6 text-gray-400 mr-2" />
            <h2 className="text-lg font-medium text-gray-900">Basic Information</h2>
          </div>
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            <div>
              <label htmlFor="fundId" className="block text-sm font-medium text-gray-700">Fund *</label>
              <select
                id="fundId"
                value={formData.fundId || ''}
                onChange={(e) => set({ fundId: e.target.value ? Number(e.target.value) : null })}
                className={inputClass(validationErrors.fundId)}
                disabled={isEdit}
              >
                <option value="">Select a fund...</option>
                {funds.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}{f.currency ? ` (${f.currency})` : ''}</option>
                ))}
              </select>
              {validationErrors.fundId && <p className="mt-1 text-sm text-red-600">{validationErrors.fundId}</p>}
            </div>

            <div>
              <label htmlFor="eventType" className="block text-sm font-medium text-gray-700">Activity Type *</label>
              <select
                id="eventType"
                value={formData.eventType}
                onChange={(e) => set({ eventType: e.target.value as EventType })}
                className={inputClass()}
                disabled={isEdit}
              >
                <option value="capital_call">Capital Call</option>
                <option value="distribution">Distribution</option>
                {isEdit && <option value="equalization">Equalization</option>}
                {isEdit && <option value="reallocation">Reallocation</option>}
              </select>
            </div>

            <div>
              <label htmlFor="eventNumber" className="block text-sm font-medium text-gray-700">Event Number *</label>
              <input
                type="text"
                id="eventNumber"
                value={formData.eventNumber}
                onChange={(e) => set({ eventNumber: e.target.value })}
                className={inputClass(validationErrors.eventNumber)}
                placeholder="e.g., CC-2026-001"
              />
              {validationErrors.eventNumber && <p className="mt-1 text-sm text-red-600">{validationErrors.eventNumber}</p>}
            </div>

            {isCall && (
              <div>
                <label htmlFor="purpose" className="block text-sm font-medium text-gray-700">Purpose</label>
                <input
                  type="text"
                  id="purpose"
                  value={formData.purpose}
                  onChange={(e) => set({ purpose: e.target.value })}
                  className={inputClass()}
                  placeholder="e.g., New investment, fees"
                />
              </div>
            )}

            <div className="sm:col-span-2">
              <label htmlFor="description" className="block text-sm font-medium text-gray-700">Description *</label>
              <textarea
                id="description"
                rows={3}
                value={formData.description}
                onChange={(e) => set({ description: e.target.value })}
                className={inputClass(validationErrors.description)}
                placeholder="Describe the purpose of this capital activity..."
              />
              {validationErrors.description && <p className="mt-1 text-sm text-red-600">{validationErrors.description}</p>}
            </div>
          </div>
        </div>

        <div className="bg-white shadow rounded-lg p-6">
          <div className="flex items-center mb-4">
            <CalendarIcon className="h-6 w-6 text-gray-400 mr-2" />
            <h2 className="text-lg font-medium text-gray-900">Dates</h2>
          </div>
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            <div>
              <label htmlFor="eventDate" className="block text-sm font-medium text-gray-700">Event Date *</label>
              <input type="date" id="eventDate" value={formData.eventDate} onChange={(e) => set({ eventDate: e.target.value })} className={inputClass(validationErrors.eventDate)} />
              {validationErrors.eventDate && <p className="mt-1 text-sm text-red-600">{validationErrors.eventDate}</p>}
            </div>
            {!isDistribution && (
              <div>
                <label htmlFor="dueDate" className="block text-sm font-medium text-gray-700">Due Date</label>
                <input type="date" id="dueDate" value={formData.dueDate} onChange={(e) => set({ dueDate: e.target.value })} className={inputClass(validationErrors.dueDate)} />
                {validationErrors.dueDate && <p className="mt-1 text-sm text-red-600">{validationErrors.dueDate}</p>}
              </div>
            )}
          </div>
        </div>

        {(isCall || isDistribution) && (
          <div className="bg-white shadow rounded-lg p-6">
            <div className="flex items-center mb-4">
              <CurrencyDollarIcon className="h-6 w-6 text-gray-400 mr-2" />
              <h2 className="text-lg font-medium text-gray-900">Amounts ({currency})</h2>
            </div>

            {isCall ? (
              <>
                <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
                  {amountInput('baseAmount', 'Base Amount', true)}
                  {amountInput('feeAmount', 'Management Fee')}
                  {amountInput('expenseAmount', 'Expenses')}
                </div>
                <div className="mt-4 p-4 bg-gray-50 rounded-lg flex justify-between items-center">
                  <span className="text-sm font-medium text-gray-700">Total Call Amount:</span>
                  <span className="text-lg font-semibold text-gray-900">{formatMoney(callTotal, currency)}</span>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                  {amountInput('returnOfCapital', 'Return of Capital', true)}
                  {amountInput('gain', 'Gain')}
                </div>
                <h3 className="mt-6 mb-2 text-sm font-medium text-gray-700">Deductions</h3>
                <div className="grid grid-cols-1 gap-6 sm:grid-cols-4">
                  {amountInput('carriedInterest', 'Carried Interest')}
                  {amountInput('managementFees', 'Management Fees')}
                  {amountInput('otherFees', 'Other Fees')}
                  {amountInput('expenses', 'Expenses')}
                </div>
                <div className="mt-4 p-4 bg-gray-50 rounded-lg space-y-1">
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-700">Gross Distribution</span>
                    <span className="font-semibold">{formatMoney(grossDistribution, currency)}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-700">Less deductions</span>
                    <span>{formatMoney(-distributionDeductions, currency)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-sm font-medium text-gray-700">Net to Investors</span>
                    <span className="text-lg font-semibold text-gray-900">
                      {formatMoney(grossDistribution - distributionDeductions, currency)}
                    </span>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        <div className="flex justify-end space-x-3">
          <button
            type="button"
            onClick={() => navigate('/capital-activities')}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md shadow-sm hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 border border-transparent rounded-md shadow-sm hover:bg-indigo-700 disabled:opacity-50"
          >
            {saving ? 'Saving...' : isEdit ? 'Update Activity' : isCall ? 'Create Capital Call' : 'Create Distribution'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default CapitalActivityForm;
