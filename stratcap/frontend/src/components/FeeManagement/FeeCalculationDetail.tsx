// One fee calculation: its step-down parts, each investor's share, where it is billed and paid, and its working.
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { feeAPI } from '../../services/api';
import CalculationTrail, { CalculationTrailData } from './CalculationTrail';
import FeeBillingActions from './FeeBillingActions';

export const usd = (value: string | number | null | undefined) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(Number(value || 0));
export const pct = (fraction: string | number | null | undefined, digits = 2) => `${(Number(fraction || 0) * 100).toFixed(digits)}%`;
export const dayOf = (value?: string | null) => (value ? String(value).slice(0, 10) : '');
const BASIS_NAMES: Record<string, string> = {
  commitments: 'committed capital', invested_capital: 'invested capital', nav: 'net asset value', distributions: 'distributions',
};
export const basisName = (basis?: string | null) => (basis ? BASIS_NAMES[basis] ?? basis : '');

const STATUS_STYLES: Record<string, string> = {
  calculated: 'bg-blue-100 text-blue-800',
  posted: 'bg-green-100 text-green-800',
  billed: 'bg-indigo-100 text-indigo-800',
  paid: 'bg-purple-100 text-purple-800',
  reversed: 'bg-red-100 text-red-800',
  pending: 'bg-gray-100 text-gray-800',
  invoiced: 'bg-indigo-100 text-indigo-800',
};
export const StatusBadge: React.FC<{ status: string; label?: string }> = ({ status, label }) => (
  <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_STYLES[status] ?? 'bg-gray-100 text-gray-800'}`}>
    {label ?? status}
  </span>
);

/** What the fund charges after its investment period, in words, or nothing when it has no step-down. */
export const stepDownText = (fund?: { managementFeeRate?: string; investmentPeriodEnd?: string | null; postPeriodFeeRate?: string | null; postPeriodFeeBasis?: string | null } | null) => {
  if (!fund?.investmentPeriodEnd || (fund.postPeriodFeeRate == null && !fund.postPeriodFeeBasis)) return '';
  const after = `${pct(fund.postPeriodFeeRate ?? fund.managementFeeRate)}${fund.postPeriodFeeBasis ? ` on ${basisName(fund.postPeriodFeeBasis)}` : ''}`;
  return `${pct(fund.managementFeeRate)} through ${dayOf(fund.investmentPeriodEnd)}, then ${after}`;
};

interface Props {
  calculationId: number;
  /** Called after the fee is posted, billed, removed from a call, paid or reversed. */
  onChanged?: () => void;
}

const FeeCalculationDetail: React.FC<Props> = ({ calculationId, onChanged }) => {
  const [fee, setFee] = useState<any>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setFee((await feeAPI.getFeeCalculation(calculationId)).data.data);
      setError('');
    } catch (e) {
      setError((e as Error).message || 'Could not load the fee calculation');
    }
  }, [calculationId]);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded text-sm">{error}</div>;
  if (!fee) return <p className="text-sm text-gray-500">Loading…</p>;

  const segments: any[] = fee.metadata?.segments ?? [];
  const stepped = Boolean(fee.metadata?.steppedDown);
  const charges: any[] = fee.charges ?? [];
  const waivedInvestors: any[] = fee.metadata?.waivedInvestors ?? [];
  const terms = stepDownText(fee.fund);
  const sourceBadge = (source?: string) => {
    if (source === 'side_letter') {
      return <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-800">Side letter</span>;
    }
    if (source === 'investor_class') {
      return <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">Class</span>;
    }
    return null;
  };
  const changed = async () => {
    await load();
    onChanged?.();
  };

  return (
    <div className="space-y-5" data-testid="fee-detail">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
        <StatusBadge status={fee.status} />
        {fee.isAccrual && <StatusBadge status="pending" label="accrual" />}
        <span className="text-gray-500">Gross <span className="font-semibold text-gray-900">{usd(fee.grossFeeAmount)}</span></span>
        <span className="text-gray-500">Net <span className="font-semibold text-gray-900">{usd(fee.netFeeAmount)}</span></span>
        {!stepped && fee.feeType === 'management' && (
          <span className="text-gray-500">{pct(fee.feeRate)} on {basisName(fee.basis)} of {usd(fee.basisAmount)}</span>
        )}
      </div>

      {fee.feeType === 'management' && terms && (
        <p className="text-sm text-gray-600">
          <span className="font-medium text-gray-900">Step-down terms:</span> {terms}.
          {!stepped && ' This period falls on one side of that date, so one rate applies.'}
        </p>
      )}

      {stepped && (
        <div>
          <h4 className="text-sm font-medium text-gray-900 mb-2">Step-down</h4>
          <table className="min-w-full text-sm border border-gray-200" data-testid="fee-segments">
            <thead className="bg-gray-50 text-xs uppercase text-gray-500">
              <tr>
                <th className="px-3 py-2 text-left">Part of the period</th>
                <th className="px-3 py-2 text-right">Days</th>
                <th className="px-3 py-2 text-left">Basis</th>
                <th className="px-3 py-2 text-right">Rate</th>
                <th className="px-3 py-2 text-right">Fee</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {segments.map((segment) => (
                <tr key={segment.startDate}>
                  <td className="px-3 py-2">
                    {segment.phase === 'investment_period' ? 'Investment period' : 'After the investment period'}
                    <span className="block text-xs text-gray-500">{segment.startDate} to {segment.endDate}</span>
                  </td>
                  <td className="px-3 py-2 text-right">{segment.days}</td>
                  <td className="px-3 py-2">{usd(segment.basisAmount)} <span className="text-xs text-gray-500">{basisName(segment.basisType)}</span></td>
                  <td className="px-3 py-2 text-right">{pct(segment.rate)}</td>
                  <td className="px-3 py-2 text-right font-medium">{usd(segment.fee)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {fee.feeType === 'management' && (
        <div>
          <h4 className="text-sm font-medium text-gray-900 mb-2">Investor shares</h4>
          {charges.length === 0 && waivedInvestors.length === 0 ? (
            <p className="text-sm text-gray-500">No investor shares: the net fee is zero, or the fund had no commitments in the basis.</p>
          ) : (
            <table className="min-w-full text-sm border border-gray-200" data-testid="fee-investor-shares">
              <thead className="bg-gray-50 text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2 text-left">Investor</th>
                  <th className="px-3 py-2 text-right">Effective rate</th>
                  <th className="px-3 py-2 text-left">Adjustments</th>
                  <th className="px-3 py-2 text-right">Share of fee</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2 text-left">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {charges.map((charge) => {
                  const adjustments: any[] = charge.metadata?.adjustments ?? [];
                  const effectiveRate = charge.metadata?.effectiveRate ?? fee.feeRate;
                  const source = charge.metadata?.source;
                  const standardAmt = charge.metadata?.standardAmount;
                  const adjusted = standardAmt && Number(standardAmt) !== Number(charge.chargeAmount);
                  return (
                    <tr key={charge.id}>
                      <td className="px-3 py-2">{charge.investor?.name ?? `Investor ${charge.investorEntityId}`}</td>
                      <td className="px-3 py-2 text-right">{pct(effectiveRate)}</td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {sourceBadge(source)}
                          {adjustments.length > 0 ? (
                            <span className="text-xs text-gray-600">
                              {adjustments.map((a) => a.label).join('; ')}
                              {adjusted ? ` (std ${usd(standardAmt)})` : ''}
                            </span>
                          ) : (
                            <span className="text-xs text-gray-400">Standard</span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right">{pct(charge.metadata?.shareOfFee, 4)}</td>
                      <td className="px-3 py-2 text-right font-medium">{usd(charge.chargeAmount)}</td>
                      <td className="px-3 py-2">
                        <StatusBadge status={charge.status} label={charge.status === 'invoiced' ? 'billed' : charge.status === 'pending' ? 'not billed' : charge.status} />
                      </td>
                    </tr>
                  );
                })}
                {waivedInvestors.map((waived) => (
                  <tr key={`waived-${waived.commitmentId}`} className="bg-gray-50/50 text-gray-600">
                    <td className="px-3 py-2">{waived.investorName}</td>
                    <td className="px-3 py-2 text-right">0.00%</td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {sourceBadge(waived.source)}
                        <span className="text-xs text-gray-600">
                          {(waived.adjustments || []).map((a: any) => a.label).join('; ') || 'Waived'}
                          {waived.standardAmount ? ` (std ${usd(waived.standardAmount)})` : ''}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right">0.0000%</td>
                    <td className="px-3 py-2 text-right font-medium">{usd(0)}</td>
                    <td className="px-3 py-2">
                      <StatusBadge status="pending" label="waived" />
                    </td>
                  </tr>
                ))}
                <tr className="bg-gray-50 font-medium">
                  <td className="px-3 py-2">Total</td>
                  <td className="px-3 py-2" />
                  <td className="px-3 py-2" />
                  <td className="px-3 py-2" />
                  <td className="px-3 py-2 text-right">{usd(charges.reduce((sum, charge) => sum + Math.round(Number(charge.chargeAmount) * 100), 0) / 100)}</td>
                  <td className="px-3 py-2" />
                </tr>
              </tbody>
            </table>
          )}
        </div>
      )}

      {fee.capitalCall && (
        <p className="text-sm text-gray-700" data-testid="fee-call">
          {fee.status === 'paid' ? 'Paid through' : 'Billed in'} capital call{' '}
          <Link className="text-indigo-600 hover:text-indigo-800 font-medium" to={`/capital-activities/${fee.capitalCall.id}`}>
            {fee.capitalCall.eventNumber}
          </Link>{' '}
          ({fee.capitalCall.status}).
          {fee.status === 'billed' && ' The fee becomes paid when every investor has paid that call in full.'}
        </p>
      )}
      {fee.status === 'paid' && (
        <p className="text-sm text-gray-700">
          Paid on {dayOf(fee.paidAt)}
          {fee.metadata?.payment?.method === 'fund_cash' && ` from fund cash${fee.metadata.payment.reference ? ` (${fee.metadata.payment.reference})` : ''}`}.
        </p>
      )}

      <FeeBillingActions key={fee.id} fee={fee} onChanged={changed} />

      <div>
        <h4 className="text-sm font-medium text-gray-900 mb-2">Working</h4>
        <CalculationTrail trail={fee.metadata?.trail as CalculationTrailData} />
      </div>
    </div>
  );
};

export default FeeCalculationDetail;
