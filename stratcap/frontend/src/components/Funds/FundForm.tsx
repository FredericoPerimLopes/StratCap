import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { fundAPI, fundFamilyAPI } from '../../services/api';
import { Fund } from '../../store/slices/fundSlice';
import {
  SUPPORTED_CURRENCIES,
  apiErrorMessage,
  asList,
  asRecord,
  percentToRate,
  rateToPercent,
} from '../../utils/apiData';
import { formatDateForInput } from '../../utils/validation';
import {
  ASSET_CLASSES,
  ASSET_CLASS_LABELS,
  LIQUIDITY_STRUCTURES,
  LIQUIDITY_LABELS,
  TAX_STRUCTURES,
  TAX_STRUCTURE_LABELS,
  AssetClass,
  LiquidityStructure,
  fundAssetClass,
  fundLiquidity,
  assetClassLabel,
} from '../../utils/strategy';

interface FundFormProps {
  fund?: Fund;
  onSubmit?: (fund: Fund) => void;
  onCancel?: () => void;
}

interface FundFormState {
  fundFamilyId: string;
  name: string;
  code: string;
  type: 'master' | 'feeder' | 'parallel' | 'subsidiary';
  vintage: string;
  targetSize: string;
  hardCap: string;
  managementFeeRate: string; // percent, e.g. "2.0"
  carriedInterestRate: string; // percent, e.g. "20.0"
  preferredReturnRate: string; // percent, e.g. "8.0"
  investmentPeriodEnd: string;
  termEnd: string;
  extensionPeriods: string;
  extensionLength: string;
  currency: string;
  status: 'fundraising' | 'investing' | 'harvesting' | 'closed';
  settings: Record<string, any>;
  assetClass: AssetClass;
  liquidityStructure: LiquidityStructure;
  taxStructure: string; // '' = not set
  parentFundId: string; // '' = standalone fund
}

const EMPTY_FORM: FundFormState = {
  fundFamilyId: '',
  name: '',
  code: '',
  type: 'master',
  vintage: String(new Date().getFullYear()),
  targetSize: '',
  hardCap: '',
  managementFeeRate: '2.0',
  carriedInterestRate: '20.0',
  preferredReturnRate: '8.0',
  investmentPeriodEnd: '',
  termEnd: '',
  extensionPeriods: '0',
  extensionLength: '12',
  currency: 'USD',
  status: 'fundraising',
  settings: {},
  assetClass: 'private_equity',
  liquidityStructure: 'closed_end',
  taxStructure: '',
  parentFundId: '',
};

const fundToForm = (fund: any): FundFormState => ({
  fundFamilyId: fund.fundFamilyId ? String(fund.fundFamilyId) : '',
  name: fund.name || '',
  code: fund.code || '',
  type: fund.type || 'master',
  vintage: fund.vintage ? String(fund.vintage) : String(new Date().getFullYear()),
  targetSize: fund.targetSize ? String(parseFloat(fund.targetSize)) : '',
  hardCap: fund.hardCap ? String(parseFloat(fund.hardCap)) : '',
  managementFeeRate: rateToPercent(fund.managementFeeRate),
  carriedInterestRate: rateToPercent(fund.carriedInterestRate),
  preferredReturnRate: rateToPercent(fund.preferredReturnRate),
  investmentPeriodEnd: formatDateForInput(fund.investmentPeriodEnd),
  termEnd: formatDateForInput(fund.termEnd),
  extensionPeriods: fund.extensionPeriods !== undefined && fund.extensionPeriods !== null ? String(fund.extensionPeriods) : '0',
  extensionLength: fund.extensionLength !== undefined && fund.extensionLength !== null ? String(fund.extensionLength) : '12',
  currency: fund.currency || 'USD',
  status: fund.status || 'fundraising',
  settings: fund.settings && typeof fund.settings === 'object' ? fund.settings : {},
  assetClass: fundAssetClass(fund),
  liquidityStructure: fundLiquidity(fund),
  taxStructure: fund.taxStructure || '',
  parentFundId: fund.parentFundId ? String(fund.parentFundId) : '',
});

const isAmount = (v: string) => /^\d+(\.\d+)?$/.test(v.replace(/,/g, '').trim());
const cleanAmount = (v: string) => v.replace(/,/g, '').trim();

const inputClass = (hasError?: string) =>
  `w-full px-3 py-2 border rounded-md focus:ring-indigo-500 focus:border-indigo-500 ${
    hasError ? 'border-red-300' : 'border-gray-300'
  }`;

const FundForm: React.FC<FundFormProps> = ({ fund, onSubmit, onCancel }) => {
  const navigate = useNavigate();
  const { id: routeId } = useParams<{ id: string }>();
  const fundId = fund?.id ?? (routeId ? Number(routeId) : undefined);
  const isEdit = Boolean(fundId);

  const [formData, setFormData] = useState<FundFormState>(fund ? fundToForm(fund) : EMPTY_FORM);
  const [fundFamilies, setFundFamilies] = useState<any[]>([]);
  const [parentCandidates, setParentCandidates] = useState<any[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [loadingFund, setLoadingFund] = useState(Boolean(!fund && routeId));
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    fundFamilyAPI
      .getAll({ limit: 100 })
      .then((res) => {
        const families = asList(res.data);
        setFundFamilies(families);
        // Pre-select the only family when creating, so the user is not forced to pick.
        setFormData((prev) =>
          !prev.fundFamilyId && families.length === 1 ? { ...prev, fundFamilyId: String(families[0].id) } : prev
        );
      })
      .catch(() => setFundFamilies([]));
  }, []);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => setParentCandidates(asList(res?.data)))
      .catch(() => setParentCandidates([]));
  }, []);

  // A fund cannot be its own parent.
  const parentOptions = parentCandidates.filter((f) => f && f.id !== fundId);

  useEffect(() => {
    if (fund) {
      setFormData(fundToForm(fund));
      return;
    }
    if (!routeId) return;
    setLoadingFund(true);
    fundAPI
      .getById(Number(routeId))
      .then((res) => {
        const record = asRecord(res.data);
        if (record) setFormData(fundToForm(record));
      })
      .catch((err) => setErrors({ general: apiErrorMessage(err, 'Failed to load fund') }))
      .finally(() => setLoadingFund(false));
  }, [fund, routeId]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) {
      setErrors((prev) => ({ ...prev, [name]: '' }));
    }
  };

  const validate = (): Record<string, string> => {
    const next: Record<string, string> = {};
    if (!formData.fundFamilyId) next.fundFamilyId = 'Fund family is required';
    if (!formData.name.trim()) next.name = 'Fund name is required';
    if (!formData.code.trim()) next.code = 'Fund code is required';
    const vintage = Number(formData.vintage);
    if (!Number.isInteger(vintage) || vintage < 1900 || vintage > 2100) next.vintage = 'Vintage must be a year between 1900 and 2100';
    if (!isAmount(formData.targetSize)) next.targetSize = 'Target size must be a positive number';
    if (formData.hardCap.trim() && !isAmount(formData.hardCap)) next.hardCap = 'Hard cap must be a positive number';
    if (
      formData.hardCap.trim() &&
      isAmount(formData.hardCap) &&
      isAmount(formData.targetSize) &&
      parseFloat(cleanAmount(formData.hardCap)) < parseFloat(cleanAmount(formData.targetSize))
    ) {
      next.hardCap = 'Hard cap cannot be below the target size';
    }
    const percentFields: Array<[keyof FundFormState, string, number]> = [
      ['managementFeeRate', 'Management fee', 10],
      ['carriedInterestRate', 'Carried interest', 50],
      ['preferredReturnRate', 'Preferred return', 30],
    ];
    percentFields.forEach(([key, label, max]) => {
      const raw = String(formData[key]).trim();
      const n = parseFloat(raw);
      if (raw === '' || !Number.isFinite(n) || n < 0 || n > max) {
        next[key] = `${label} must be a percentage between 0 and ${max}`;
      }
    });
    if (!SUPPORTED_CURRENCIES.includes(formData.currency as any)) next.currency = 'Choose a supported currency';
    return next;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSuccess(null);

    const validationErrors = validate();
    if (Object.values(validationErrors).some(Boolean)) {
      setErrors(validationErrors);
      return;
    }
    setErrors({});
    setIsLoading(true);

    // The API stores rates as decimals ("0.02") and rejects empty optional strings.
    const payload: Record<string, any> = {
      fundFamilyId: Number(formData.fundFamilyId),
      name: formData.name.trim(),
      code: formData.code.trim(),
      type: formData.type,
      vintage: Number(formData.vintage),
      targetSize: cleanAmount(formData.targetSize),
      managementFeeRate: percentToRate(formData.managementFeeRate),
      carriedInterestRate: percentToRate(formData.carriedInterestRate),
      preferredReturnRate: percentToRate(formData.preferredReturnRate),
      extensionPeriods: Number(formData.extensionPeriods) || 0,
      extensionLength: Number(formData.extensionLength) || 0,
      currency: formData.currency,
      settings: formData.settings || {},
      assetClass: formData.assetClass,
      liquidityStructure: formData.liquidityStructure,
    };
    // On create, leave unset optional links out; on edit, send null so a cleared value is saved.
    if (formData.parentFundId) payload.parentFundId = Number(formData.parentFundId);
    else if (isEdit) payload.parentFundId = null;
    if (formData.taxStructure) payload.taxStructure = formData.taxStructure;
    else if (isEdit) payload.taxStructure = null;
    if (formData.hardCap.trim()) payload.hardCap = cleanAmount(formData.hardCap);
    if (formData.investmentPeriodEnd) payload.investmentPeriodEnd = formData.investmentPeriodEnd;
    if (formData.termEnd) payload.termEnd = formData.termEnd;
    if (isEdit) payload.status = formData.status;

    try {
      const res = isEdit && fundId ? await fundAPI.update(fundId, payload) : await fundAPI.create(payload);
      const saved = asRecord<Fund>(res.data);
      setSuccess(isEdit ? 'Fund updated.' : 'Fund created.');
      if (onSubmit && saved) {
        onSubmit(saved);
      } else {
        setTimeout(() => navigate('/funds'), 800);
      }
    } catch (error) {
      setErrors({ general: apiErrorMessage(error, 'Failed to save fund') });
    } finally {
      setIsLoading(false);
    }
  };

  const handleCancel = () => (onCancel ? onCancel() : navigate('/funds'));

  if (loadingFund) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600" />
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto p-6 bg-white shadow-lg rounded-lg">
      <h2 className="text-2xl font-bold text-gray-900 mb-6">{isEdit ? 'Edit Fund' : 'Create New Fund'}</h2>

      {errors.general && (
        <div className="bg-red-50 border border-red-200 rounded-md p-4 mb-6" role="alert">
          <p className="text-red-800">{errors.general}</p>
        </div>
      )}
      {success && (
        <div className="bg-green-50 border border-green-200 rounded-md p-4 mb-6" role="status">
          <p className="text-green-800">{success}</p>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6" noValidate>
        <div className="bg-gray-50 p-4 rounded-lg">
          <h3 className="text-lg font-medium text-gray-900 mb-4">Basic Information</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="fundFamilyId" className="block text-sm font-medium text-gray-700 mb-1">Fund Family *</label>
              <select
                id="fundFamilyId"
                name="fundFamilyId"
                value={formData.fundFamilyId}
                onChange={handleChange}
                className={inputClass(errors.fundFamilyId)}
                required
              >
                <option value="">Select a fund family…</option>
                {fundFamilies.map((family) => (
                  <option key={family.id} value={String(family.id)}>
                    {family.name}{family.code ? ` (${family.code})` : ''}
                  </option>
                ))}
              </select>
              {fundFamilies.length === 0 && (
                <p className="mt-1 text-sm text-gray-500">No fund families yet — create one first.</p>
              )}
              {errors.fundFamilyId && <p className="mt-1 text-sm text-red-600">{errors.fundFamilyId}</p>}
            </div>

            <div>
              <label htmlFor="name" className="block text-sm font-medium text-gray-700 mb-1">Fund Name *</label>
              <input id="name" type="text" name="name" value={formData.name} onChange={handleChange} className={inputClass(errors.name)} required />
              {errors.name && <p className="mt-1 text-sm text-red-600">{errors.name}</p>}
            </div>

            <div>
              <label htmlFor="code" className="block text-sm font-medium text-gray-700 mb-1">Fund Code *</label>
              <input id="code" type="text" name="code" value={formData.code} onChange={handleChange} className={inputClass(errors.code)} required />
              {errors.code && <p className="mt-1 text-sm text-red-600">{errors.code}</p>}
            </div>

            <div>
              <label htmlFor="type" className="block text-sm font-medium text-gray-700 mb-1">Fund Type *</label>
              <select id="type" name="type" value={formData.type} onChange={handleChange} className={inputClass(errors.type)} required>
                <option value="master">Master</option>
                <option value="feeder">Feeder</option>
                <option value="parallel">Parallel</option>
                <option value="subsidiary">Subsidiary</option>
              </select>
            </div>

            <div>
              <label htmlFor="vintage" className="block text-sm font-medium text-gray-700 mb-1">Vintage Year *</label>
              <input id="vintage" type="number" name="vintage" value={formData.vintage} onChange={handleChange} min="1900" max="2100" className={inputClass(errors.vintage)} required />
              {errors.vintage && <p className="mt-1 text-sm text-red-600">{errors.vintage}</p>}
            </div>

            {isEdit && (
              <div>
                <label htmlFor="status" className="block text-sm font-medium text-gray-700 mb-1">Status</label>
                <select id="status" name="status" value={formData.status} onChange={handleChange} className={inputClass()}>
                  <option value="fundraising">Fundraising</option>
                  <option value="investing">Investing</option>
                  <option value="harvesting">Harvesting</option>
                  <option value="closed">Closed</option>
                </select>
              </div>
            )}

            <div>
              <label htmlFor="currency" className="block text-sm font-medium text-gray-700 mb-1">Currency *</label>
              <select id="currency" name="currency" value={formData.currency} onChange={handleChange} className={inputClass(errors.currency)}>
                {SUPPORTED_CURRENCIES.map((code) => (
                  <option key={code} value={code}>{code}</option>
                ))}
              </select>
              {errors.currency && <p className="mt-1 text-sm text-red-600">{errors.currency}</p>}
            </div>
          </div>
        </div>

        <div className="bg-gray-50 p-4 rounded-lg">
          <h3 className="text-lg font-medium text-gray-900 mb-4">Strategy &amp; Structure</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="assetClass" className="block text-sm font-medium text-gray-700 mb-1">Asset Class</label>
              <select id="assetClass" name="assetClass" value={formData.assetClass} onChange={handleChange} className={inputClass()}>
                {ASSET_CLASSES.map((value) => (
                  <option key={value} value={value}>{ASSET_CLASS_LABELS[value]}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="liquidityStructure" className="block text-sm font-medium text-gray-700 mb-1">Liquidity Structure</label>
              <select id="liquidityStructure" name="liquidityStructure" value={formData.liquidityStructure} onChange={handleChange} className={inputClass()}>
                {LIQUIDITY_STRUCTURES.map((value) => (
                  <option key={value} value={value}>{LIQUIDITY_LABELS[value]}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="taxStructure" className="block text-sm font-medium text-gray-700 mb-1">Tax Structure</label>
              <select id="taxStructure" name="taxStructure" value={formData.taxStructure} onChange={handleChange} className={inputClass()}>
                <option value="">Not specified</option>
                {TAX_STRUCTURES.map((value) => (
                  <option key={value} value={value}>{TAX_STRUCTURE_LABELS[value]}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="parentFundId" className="block text-sm font-medium text-gray-700 mb-1">Parent / Master Fund</label>
              <select id="parentFundId" name="parentFundId" value={formData.parentFundId} onChange={handleChange} className={inputClass()}>
                <option value="">None (standalone vehicle)</option>
                {parentOptions.map((f) => (
                  <option key={f.id} value={String(f.id)}>
                    {f.name}{f.code ? ` (${f.code})` : ''} · {assetClassLabel(f.assetClass)}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-sm text-gray-500">Link feeders, parallels, blockers or SPVs to their master fund.</p>
            </div>
          </div>
        </div>

        <div className="bg-gray-50 p-4 rounded-lg">
          <h3 className="text-lg font-medium text-gray-900 mb-4">Financial Information</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="targetSize" className="block text-sm font-medium text-gray-700 mb-1">Target Size ({formData.currency}) *</label>
              <input id="targetSize" type="text" inputMode="decimal" name="targetSize" value={formData.targetSize} onChange={handleChange} placeholder="100000000" className={inputClass(errors.targetSize)} required />
              {errors.targetSize && <p className="mt-1 text-sm text-red-600">{errors.targetSize}</p>}
            </div>

            <div>
              <label htmlFor="hardCap" className="block text-sm font-medium text-gray-700 mb-1">Hard Cap ({formData.currency})</label>
              <input id="hardCap" type="text" inputMode="decimal" name="hardCap" value={formData.hardCap} onChange={handleChange} placeholder="Optional" className={inputClass(errors.hardCap)} />
              {errors.hardCap && <p className="mt-1 text-sm text-red-600">{errors.hardCap}</p>}
            </div>

            <div>
              <label htmlFor="managementFeeRate" className="block text-sm font-medium text-gray-700 mb-1">Management Fee Rate (%) *</label>
              <input id="managementFeeRate" type="number" step="0.01" name="managementFeeRate" value={formData.managementFeeRate} onChange={handleChange} placeholder="2.0" className={inputClass(errors.managementFeeRate)} required />
              {errors.managementFeeRate && <p className="mt-1 text-sm text-red-600">{errors.managementFeeRate}</p>}
            </div>

            <div>
              <label htmlFor="carriedInterestRate" className="block text-sm font-medium text-gray-700 mb-1">Carried Interest Rate (%) *</label>
              <input id="carriedInterestRate" type="number" step="0.01" name="carriedInterestRate" value={formData.carriedInterestRate} onChange={handleChange} placeholder="20.0" className={inputClass(errors.carriedInterestRate)} required />
              {errors.carriedInterestRate && <p className="mt-1 text-sm text-red-600">{errors.carriedInterestRate}</p>}
            </div>

            <div>
              <label htmlFor="preferredReturnRate" className="block text-sm font-medium text-gray-700 mb-1">Preferred Return Rate (%) *</label>
              <input id="preferredReturnRate" type="number" step="0.01" name="preferredReturnRate" value={formData.preferredReturnRate} onChange={handleChange} placeholder="8.0" className={inputClass(errors.preferredReturnRate)} required />
              {errors.preferredReturnRate && <p className="mt-1 text-sm text-red-600">{errors.preferredReturnRate}</p>}
            </div>
          </div>
        </div>

        <div className="bg-gray-50 p-4 rounded-lg">
          <h3 className="text-lg font-medium text-gray-900 mb-4">Terms Information</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="investmentPeriodEnd" className="block text-sm font-medium text-gray-700 mb-1">Investment Period End</label>
              <input id="investmentPeriodEnd" type="date" name="investmentPeriodEnd" value={formData.investmentPeriodEnd} onChange={handleChange} className={inputClass()} />
            </div>
            <div>
              <label htmlFor="termEnd" className="block text-sm font-medium text-gray-700 mb-1">Term End</label>
              <input id="termEnd" type="date" name="termEnd" value={formData.termEnd} onChange={handleChange} className={inputClass()} />
            </div>
            <div>
              <label htmlFor="extensionPeriods" className="block text-sm font-medium text-gray-700 mb-1">Extension Periods</label>
              <input id="extensionPeriods" type="number" name="extensionPeriods" value={formData.extensionPeriods} onChange={handleChange} min="0" className={inputClass()} />
            </div>
            <div>
              <label htmlFor="extensionLength" className="block text-sm font-medium text-gray-700 mb-1">Extension Length (months)</label>
              <input id="extensionLength" type="number" name="extensionLength" value={formData.extensionLength} onChange={handleChange} min="0" className={inputClass()} />
            </div>
          </div>
        </div>

        <div className="flex justify-end space-x-3 pt-4 border-t">
          <button
            type="button"
            onClick={handleCancel}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isLoading}
            className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 border border-transparent rounded-md hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isLoading ? 'Saving...' : isEdit ? 'Update Fund' : 'Create Fund'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default FundForm;
