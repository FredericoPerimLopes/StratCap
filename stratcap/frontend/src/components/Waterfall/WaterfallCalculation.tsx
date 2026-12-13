import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { waterfallAPI, fundAPI, investorAPI, PreferredReturnCompounding, WaterfallStructure } from '../../services/api';
import {
  CalculatorIcon,
  ArrowPathIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
  ClockIcon,
  ShieldExclamationIcon,
} from '@heroicons/react/24/outline';
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip, Legend } from 'recharts';
import { apiErrorMessage, asList, asRecord, formatMoney, formatRate, toNumber, todayISO } from '../../utils/apiData';

interface WaterfallResult {
  calculation: any;
  tiers: any[];
  distributions: any[];
  summary: {
    totalDistributed: string;
    returnOfCapital: string;
    capitalGains: string;
    preferredReturnPaid: string;
    carriedInterestAmount: string;
    lpTotalDistribution: string;
    gpTotalDistribution: string;
  };
  validation?: { isValid?: boolean; errors?: string[]; warnings?: string[] };
  waterfallType?: WaterfallStructure;
  preferredReturnCompounding?: PreferredReturnCompounding;
  clawback?: any;
  clawbackExposure?: any;
}

const STRUCTURE_OPTIONS: Array<{ value: WaterfallStructure; label: string; hint: string }> = [
  { value: 'european', label: 'European (Whole-Fund)', hint: 'LPs get all contributed capital and the preferred return back before any carry.' },
  { value: 'american', label: 'American (Deal-by-Deal)', hint: 'Carry is paid per realized deal; the GP may owe a clawback at fund end.' },
];

const COMPOUNDING_OPTIONS: Array<{ value: PreferredReturnCompounding; label: string }> = [
  { value: 'compound', label: 'Compound (annual)' },
  { value: 'simple', label: 'Simple' },
];

const asStructure = (value: unknown): WaterfallStructure =>
  String(value || '').toLowerCase().startsWith('american') || value === 'deal_by_deal' ? 'american' : 'european';

const asCompounding = (value: unknown): PreferredReturnCompounding =>
  String(value || '').toLowerCase() === 'simple' ? 'simple' : 'compound';

/** Normalise the different shapes a clawback figure can come back in. */
const readClawback = (raw: any): { required: number; overdistribution?: number; netCarry?: number; carryPaid?: number; carryEarned?: number } | null => {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'object') return { required: toNumber(raw) };
  const calc = raw.calculations?.calculations || raw.calculations || {};
  const required = raw.clawbackRequired ?? raw.clawbackExposure ?? raw.exposure ?? raw.amount ?? calc.clawbackRequired;
  if (required === undefined) return null;
  return {
    required: toNumber(required),
    overdistribution: raw.currentOverdistribution ?? calc.currentOverdistribution,
    netCarry: raw.netCarriedInterest ?? calc.netCarriedInterest,
    carryPaid: raw.totalCarriedInterestPaid ?? raw.calculations?.inputs?.totalCarriedInterestPaid,
    carryEarned: raw.correctCarriedInterest ?? calc.correctCarriedInterest,
  };
};

const TIER_LABEL: Record<string, string> = {
  preferred_return: 'Preferred Return',
  catch_up: 'GP Catch-up',
  carried_interest: 'Carried Interest',
  promote: 'Promote',
  distribution: 'Distribution',
};

const EVENT_LABEL: Record<string, string> = {
  return_of_capital: 'Return of Capital',
  preferred_return: 'Preferred Return',
  catch_up: 'Catch-up',
  carried_interest: 'Carried Interest',
  capital_gains: 'Capital Gains',
};

const formatTierSplit = (value: any): string => {
  const n = Number(value) || 0;
  const pct = n > 1 ? n : n * 100;
  return `${pct.toFixed(0)}%`;
};

/** Strip separators and leading zeros so "0750,000,000" is sent as "750000000". */
const cleanAmount = (raw: string): string => {
  const stripped = raw.replace(/[,\s$]/g, '');
  if (!/^\d*\.?\d*$/.test(stripped) || stripped === '' || stripped === '.') return '';
  const [whole, frac] = stripped.split('.');
  const normalisedWhole = whole.replace(/^0+(?=\d)/, '') || '0';
  return frac !== undefined && frac !== '' ? `${normalisedWhole}.${frac.slice(0, 10)}` : normalisedWhole;
};

const SummaryCard: React.FC<{ label: string; value: string; tone?: string }> = ({ label, value, tone = 'text-gray-900' }) => (
  <div className="bg-white p-4 rounded-lg shadow">
    <p className="text-sm font-medium text-gray-500">{label}</p>
    <p className={`text-xl font-semibold ${tone}`}>{value}</p>
  </div>
);

const WaterfallCalculation: React.FC = () => {
  const [funds, setFunds] = useState<any[]>([]);
  const [investorNames, setInvestorNames] = useState<Record<number, string>>({});
  const [selectedFundId, setSelectedFundId] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [asOfDate, setAsOfDate] = useState(todayISO());
  const [loading, setLoading] = useState(true);
  const [isCalculating, setIsCalculating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WaterfallResult | null>(null);
  const [recent, setRecent] = useState<any[]>([]);
  const [structure, setStructure] = useState<WaterfallStructure>('european');
  const [compounding, setCompounding] = useState<PreferredReturnCompounding>('compound');
  const [clawback, setClawback] = useState<any>(null);
  const [clawbackLoading, setClawbackLoading] = useState(false);
  const [clawbackError, setClawbackError] = useState<string | null>(null);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const [fundsRes, investorsRes] = await Promise.all([
          fundAPI.getAll({ limit: 100 }),
          investorAPI.getAll({ limit: 100 }).catch(() => null),
        ]);
        const fundList = asList(fundsRes.data);
        setFunds(fundList);
        if (fundList.length > 0) setSelectedFundId(String(fundList[0].id));
        const names: Record<number, string> = {};
        (investorsRes ? asList(investorsRes.data) : []).forEach((i: any) => {
          names[Number(i.id)] = i.name;
        });
        setInvestorNames(names);
      } catch (err) {
        setError(apiErrorMessage(err, 'Failed to load funds'));
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const loadRecent = async (fundId: string) => {
    if (!fundId) return;
    try {
      const res = await waterfallAPI.getFundWaterfallCalculations(Number(fundId), { limit: 5 });
      setRecent(asList(res.data));
    } catch {
      setRecent([]);
    }
  };

  const selectedFund = funds.find((f) => String(f.id) === selectedFundId);

  useEffect(() => {
    setResult(null);
    setClawback(null);
    setClawbackError(null);
    loadRecent(selectedFundId);
  }, [selectedFundId]);

  // Default the selectors to the fund's own terms when it carries them.
  useEffect(() => {
    if (!selectedFund) return;
    setStructure(asStructure(selectedFund.waterfallType ?? selectedFund.waterfallStructure ?? selectedFund.distributionWaterfall));
    setCompounding(asCompounding(selectedFund.preferredReturnCompounding ?? selectedFund.prefCompounding));
  }, [selectedFund]);
  const currency = selectedFund?.currency || 'USD';
  const cleanedAmount = cleanAmount(amountInput);

  const handleCalculate = async () => {
    setError(null);
    setResult(null);
    if (!selectedFundId) {
      setError('Select a fund first.');
      return;
    }
    if (!cleanedAmount || toNumber(cleanedAmount) <= 0) {
      setError('Enter a distribution amount greater than zero.');
      return;
    }
    if (!asOfDate) {
      setError('Choose a distribution date.');
      return;
    }

    setIsCalculating(true);
    try {
      const res = await waterfallAPI.calculateWaterfall({
        fundId: Number(selectedFundId),
        distributionAmount: String(cleanedAmount),
        distributionDate: asOfDate,
        calculationType: 'distribution',
        waterfallType: structure,
        preferredReturnCompounding: compounding,
      });
      const data = asRecord<WaterfallResult>(res.data);
      if (!data || !data.summary) {
        throw new Error('The API returned no waterfall result.');
      }
      setResult(data);
      loadRecent(selectedFundId);
    } catch (err) {
      // Never substitute fabricated numbers: show the real failure.
      setError(apiErrorMessage(err, 'Waterfall calculation failed'));
    } finally {
      setIsCalculating(false);
    }
  };

  const handleClawback = async () => {
    if (!selectedFundId) return;
    setClawbackLoading(true);
    setClawbackError(null);
    try {
      const res = await waterfallAPI.calculateClawback({
        fundId: Number(selectedFundId),
        asOfDate,
        waterfallType: structure,
      });
      setClawback(asRecord(res.data));
    } catch (err) {
      setClawback(null);
      setClawbackError(apiErrorMessage(err, 'Clawback calculation failed'));
    } finally {
      setClawbackLoading(false);
    }
  };

  const clawbackFigures = readClawback(clawback ?? result?.clawback ?? result?.clawbackExposure ?? (result?.summary as any)?.clawbackExposure);

  const tiers = useMemo(
    () => [...(result?.tiers || [])].sort((a, b) => (a.tierLevel ?? 0) - (b.tierLevel ?? 0)),
    [result]
  );

  const investorRows = useMemo(() => {
    const byInvestor = new Map<number, { investorId: number; byType: Record<string, number>; total: number }>();
    (result?.distributions || []).forEach((d: any) => {
      const key = Number(d.investorEntityId);
      const row = byInvestor.get(key) || { investorId: key, byType: {}, total: 0 };
      const amount = toNumber(d.distributionAmount);
      row.byType[d.eventType] = (row.byType[d.eventType] || 0) + amount;
      row.total += amount;
      byInvestor.set(key, row);
    });
    return Array.from(byInvestor.values()).sort((a, b) => b.total - a.total);
  }, [result]);

  const split = result
    ? [
        { name: 'LPs', value: toNumber(result.summary.lpTotalDistribution), color: '#3B82F6' },
        { name: 'GP', value: toNumber(result.summary.gpTotalDistribution), color: '#F59E0B' },
      ].filter((s) => s.value > 0)
    : [];

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Distribution Waterfall</h1>
          <p className="text-sm text-gray-500">Calculated by the API from the fund&apos;s terms and its commitments.</p>
        </div>
        <Link
          to="/waterfall/history"
          className="inline-flex items-center px-4 py-2 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50"
        >
          <ClockIcon className="h-4 w-4 mr-2" />
          Calculation History
        </Link>
      </div>

      {funds.length === 0 ? (
        <div className="bg-white p-6 rounded-lg shadow text-gray-600">
          No funds exist yet. <Link to="/funds/new" className="text-indigo-600 underline">Create a fund</Link> to run a waterfall.
        </div>
      ) : (
        <div className="bg-white p-6 rounded-lg shadow">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
            <div>
              <label htmlFor="wf-fund" className="block text-sm font-medium text-gray-700 mb-1">Fund</label>
              <select
                id="wf-fund"
                value={selectedFundId}
                onChange={(e) => setSelectedFundId(e.target.value)}
                className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
              >
                {funds.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="wf-amount" className="block text-sm font-medium text-gray-700 mb-1">
                Distribution Amount ({currency})
              </label>
              <input
                id="wf-amount"
                type="text"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="e.g. 750,000,000"
                className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
              />
              {amountInput && (
                <p className="mt-1 text-xs text-gray-500">
                  {cleanedAmount ? formatMoney(cleanedAmount, currency) : 'Not a valid number'}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="wf-date" className="block text-sm font-medium text-gray-700 mb-1">Distribution Date</label>
              <input
                id="wf-date"
                type="date"
                value={asOfDate}
                onChange={(e) => setAsOfDate(e.target.value)}
                className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
              />
            </div>
            <button
              onClick={handleCalculate}
              disabled={isCalculating}
              className="inline-flex justify-center items-center px-4 py-2 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50"
            >
              {isCalculating ? (
                <ArrowPathIcon className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <CalculatorIcon className="h-4 w-4 mr-2" />
              )}
              {isCalculating ? 'Calculating…' : 'Calculate Waterfall'}
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end mt-4">
            <div className="md:col-span-2">
              <span className="block text-sm font-medium text-gray-700 mb-1">Waterfall Structure</span>
              <div className="inline-flex rounded-md shadow-sm" role="group" aria-label="Waterfall structure">
                {STRUCTURE_OPTIONS.map((opt, i) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setStructure(opt.value)}
                    aria-pressed={structure === opt.value}
                    className={`px-4 py-2 text-sm font-medium border ${i === 0 ? 'rounded-l-md' : 'rounded-r-md -ml-px'} ${
                      structure === opt.value ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-xs text-gray-500">{STRUCTURE_OPTIONS.find((o) => o.value === structure)?.hint}</p>
            </div>
            <div>
              <label htmlFor="wf-compounding" className="block text-sm font-medium text-gray-700 mb-1">Preferred Return Compounding</label>
              <select
                id="wf-compounding"
                value={compounding}
                onChange={(e) => setCompounding(e.target.value as PreferredReturnCompounding)}
                className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
              >
                {COMPOUNDING_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={handleClawback}
              disabled={clawbackLoading || !selectedFundId}
              className="inline-flex justify-center items-center px-4 py-2 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50"
            >
              {clawbackLoading ? <ArrowPathIcon className="h-4 w-4 mr-2 animate-spin" /> : <ShieldExclamationIcon className="h-4 w-4 mr-2" />}
              Check Clawback Exposure
            </button>
          </div>
          {selectedFund && (
            <p className="mt-3 text-xs text-gray-500">
              Terms: preferred return {formatRate(selectedFund.preferredReturnRate)}, carried interest {formatRate(selectedFund.carriedInterestRate)}.
            </p>
          )}
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded flex items-start" role="alert">
          <ExclamationTriangleIcon className="h-5 w-5 mr-2 flex-shrink-0" />
          <div>
            <p className="font-medium">The waterfall could not be calculated.</p>
            <p className="text-sm">{error}</p>
          </div>
        </div>
      )}

      {clawbackError && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded text-sm" role="alert">
          {clawbackError}
        </div>
      )}

      {clawbackFigures && (
        <div
          className={`rounded-lg shadow p-4 border ${clawbackFigures.required > 0 ? 'bg-amber-50 border-amber-200' : 'bg-green-50 border-green-200'}`}
          data-testid="clawback-exposure"
        >
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-base font-semibold text-gray-900">GP Clawback Exposure</h3>
              <p className="text-xs text-gray-600">
                {clawbackFigures.required > 0
                  ? 'Carry paid so far exceeds the carry earned on whole-fund results; the GP would return the difference.'
                  : 'No clawback: carry paid does not exceed the carry earned on whole-fund results.'}
              </p>
            </div>
            <p className={`text-2xl font-semibold ${clawbackFigures.required > 0 ? 'text-amber-700' : 'text-green-700'}`}>
              {formatMoney(clawbackFigures.required, currency)}
            </p>
          </div>
          <div className="mt-3 grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            {clawbackFigures.carryPaid !== undefined && (
              <div><span className="text-gray-500">Carry paid</span><div className="font-medium">{formatMoney(clawbackFigures.carryPaid, currency)}</div></div>
            )}
            {clawbackFigures.carryEarned !== undefined && (
              <div><span className="text-gray-500">Carry earned</span><div className="font-medium">{formatMoney(clawbackFigures.carryEarned, currency)}</div></div>
            )}
            {clawbackFigures.overdistribution !== undefined && (
              <div><span className="text-gray-500">Over-distribution</span><div className="font-medium">{formatMoney(clawbackFigures.overdistribution, currency)}</div></div>
            )}
            {clawbackFigures.netCarry !== undefined && (
              <div><span className="text-gray-500">Net carry after clawback</span><div className="font-medium">{formatMoney(clawbackFigures.netCarry, currency)}</div></div>
            )}
          </div>
        </div>
      )}

      {result && (
        <>
          <p className="text-xs text-gray-500">
            Structure: {STRUCTURE_OPTIONS.find((o) => o.value === (result.waterfallType ? asStructure(result.waterfallType) : structure))?.label}
            {' · '}Preferred return: {COMPOUNDING_OPTIONS.find((o) => o.value === (result.preferredReturnCompounding ? asCompounding(result.preferredReturnCompounding) : compounding))?.label}
          </p>
          {result.validation && (
            <div
              className={`px-4 py-3 rounded border flex items-start ${
                result.validation.isValid === false ? 'bg-yellow-50 border-yellow-200 text-yellow-800' : 'bg-green-50 border-green-200 text-green-800'
              }`}
            >
              {result.validation.isValid === false ? (
                <ExclamationTriangleIcon className="h-5 w-5 mr-2" />
              ) : (
                <CheckCircleIcon className="h-5 w-5 mr-2" />
              )}
              <div className="text-sm">
                {result.validation.isValid === false ? 'Calculation has validation issues.' : 'Calculation validated.'}
                {[...(result.validation.errors || []), ...(result.validation.warnings || [])].map((m, i) => (
                  <div key={i}>• {m}</div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            <SummaryCard label="Total Distributed" value={formatMoney(result.summary.totalDistributed, currency)} />
            <SummaryCard label="Return of Capital" value={formatMoney(result.summary.returnOfCapital, currency)} />
            <SummaryCard label="Preferred Return" value={formatMoney(result.summary.preferredReturnPaid, currency)} />
            <SummaryCard label="Carried Interest" value={formatMoney(result.summary.carriedInterestAmount, currency)} tone="text-amber-600" />
            <SummaryCard label="LP Total" value={formatMoney(result.summary.lpTotalDistribution, currency)} tone="text-blue-600" />
            <SummaryCard label="GP Total" value={formatMoney(result.summary.gpTotalDistribution, currency)} tone="text-amber-600" />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-white rounded-lg shadow overflow-hidden">
              <h3 className="text-lg font-medium text-gray-900 px-6 pt-4">Tiers</h3>
              {tiers.length === 0 ? (
                <p className="px-6 py-4 text-sm text-gray-500">The API returned no tier breakdown.</p>
              ) : (
                <table className="min-w-full divide-y divide-gray-200 mt-2">
                  <thead className="bg-gray-50">
                    <tr>
                      {['#', 'Tier', 'LP / GP split', 'Amount', 'Distributed'].map((h) => (
                        <th key={h} className="px-6 py-2 text-left text-xs font-medium text-gray-500 uppercase">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {tiers.map((t: any, i: number) => (
                      <tr key={t.id ?? i}>
                        <td className="px-6 py-2 text-sm">{t.tierLevel ?? i + 1}</td>
                        <td className="px-6 py-2 text-sm">
                          <div className="font-medium text-gray-900">{t.tierName || TIER_LABEL[t.tierType] || t.tierType}</div>
                          <div className="text-xs text-gray-500">{TIER_LABEL[t.tierType] || t.tierType}</div>
                        </td>
                        <td className="px-6 py-2 text-sm">
                          {formatTierSplit(t.lpAllocation)} / {formatTierSplit(t.gpAllocation)}
                        </td>
                        <td className="px-6 py-2 text-sm">{formatMoney(t.actualAmount, currency)}</td>
                        <td className="px-6 py-2 text-sm">{formatMoney(t.distributedAmount, currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="bg-white p-6 rounded-lg shadow">
              <h3 className="text-lg font-medium text-gray-900 mb-2">LP / GP Split</h3>
              {split.length === 0 ? (
                <p className="text-sm text-gray-500">Nothing was distributed.</p>
              ) : (
                <ResponsiveContainer width="100%" height={240}>
                  <PieChart>
                    <Pie data={split} dataKey="value" nameKey="name" outerRadius={80} label={({ name, percent }) => `${name} ${(percent * 100).toFixed(1)}%`}>
                      {split.map((s) => (
                        <Cell key={s.name} fill={s.color} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v) => formatMoney(v as number, currency)} />
                    <Legend />
                  </PieChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="bg-white rounded-lg shadow overflow-hidden">
            <h3 className="text-lg font-medium text-gray-900 px-6 pt-4">Investor Allocations</h3>
            {investorRows.length === 0 ? (
              <p className="px-6 py-4 text-sm text-gray-500">
                No investor-level distributions were produced (the fund may have no active commitments).
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 mt-2">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-6 py-2 text-left text-xs font-medium text-gray-500 uppercase">Investor</th>
                      {Object.keys(EVENT_LABEL).map((k) => (
                        <th key={k} className="px-6 py-2 text-right text-xs font-medium text-gray-500 uppercase">{EVENT_LABEL[k]}</th>
                      ))}
                      <th className="px-6 py-2 text-right text-xs font-medium text-gray-500 uppercase">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {investorRows.map((row) => (
                      <tr key={row.investorId}>
                        <td className="px-6 py-2 text-sm">
                          <Link to={`/investors/${row.investorId}`} className="text-indigo-600 hover:underline">
                            {investorNames[row.investorId] || `Investor #${row.investorId}`}
                          </Link>
                        </td>
                        {Object.keys(EVENT_LABEL).map((k) => (
                          <td key={k} className="px-6 py-2 text-sm text-right">
                            {row.byType[k] ? formatMoney(row.byType[k], currency) : '—'}
                          </td>
                        ))}
                        <td className="px-6 py-2 text-sm text-right font-medium">{formatMoney(row.total, currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {!result && recent.length > 0 && (
        <div className="bg-white rounded-lg shadow p-6">
          <h3 className="text-lg font-medium text-gray-900 mb-2">Recent Calculations for {selectedFund?.name}</h3>
          <ul className="divide-y divide-gray-200">
            {recent.map((c: any) => (
              <li key={c.id} className="py-2 flex justify-between text-sm">
                <span>
                  {new Date(c.calculationDate || c.createdAt).toLocaleDateString()} · {c.calculationType} · {c.status}
                </span>
                <span className="font-medium">{formatMoney(c.totalDistribution ?? c.totalDistributed, currency)}</span>
              </li>
            ))}
          </ul>
          <Link to="/waterfall/history" className="mt-2 inline-block text-sm text-indigo-600 hover:underline">
            View full history →
          </Link>
        </div>
      )}
    </div>
  );
};

export default WaterfallCalculation;
