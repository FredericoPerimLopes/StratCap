// Accrued carried interest: what the GP would earn if the fund sold everything at its recorded value today.
import React, { useState } from 'react';
import { feeAPI } from '../../services/api';
import { useAppSelector } from '../../hooks/redux';
import CalculationTrail, { CalculationTrailData } from './CalculationTrail';
import { dayOf, usd } from './FeeCalculationDetail';

interface Accrual {
  id: number;
  fundId: number;
  netFeeAmount: number | string;
  periodEndDate: string;
  metadata?: Record<string, any>;
}

interface Props {
  funds: Array<{ id: number; name: string }>;
  /** Stored accruals, newest first, so the latest shows without recalculating. */
  accruals: Accrual[];
  onCalculated?: () => void;
}

const AccruedCarryPanel: React.FC<Props> = ({ funds, accruals, onCalculated }) => {
  const readOnly = useAppSelector((state) => state.auth.user?.role) === 'viewer';
  const [fundId, setFundId] = useState('');
  const [asOf, setAsOf] = useState(new Date().toISOString().slice(0, 10));
  const [fresh, setFresh] = useState<Accrual>();
  const [showWorking, setShowWorking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const selected = fundId || (funds[0] ? String(funds[0].id) : '');
  const stored = accruals.find((accrual) => String(accrual.fundId) === selected);
  const shown = fresh && String(fresh.fundId) === selected ? fresh : stored;
  const figures = shown?.metadata ?? {};

  const calculate = async () => {
    setBusy(true);
    setError('');
    try {
      const response = await feeAPI.calculateCarriedInterest(Number(selected), { asOfDate: asOf, useAccrualMethod: true });
      setFresh(response.data.data.calculation);
      onCalculated?.();
    } catch (e) {
      setError((e as Error).message || 'The accrual was refused');
    }
    setBusy(false);
  };

  return (
    <div className="border border-gray-200 rounded-lg p-4" data-testid="accrued-carry">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-lg font-medium text-gray-900">Accrued carried interest</h3>
          <p className="text-sm text-gray-500">
            Carry the GP would earn if the fund sold its portfolio at recorded value on the date and distributed it, less carry already distributed.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <select id="accrualFundId" value={selected} onChange={(e) => { setFundId(e.target.value); setShowWorking(false); }} className="border-gray-300 rounded-md text-sm">
            {funds.map((fund) => <option key={fund.id} value={fund.id}>{fund.name}</option>)}
          </select>
          <input id="accrualAsOf" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} className="border-gray-300 rounded-md text-sm" />
          {!readOnly && (
            <button
              type="button"
              onClick={calculate}
              disabled={busy || !selected || !asOf}
              className="px-3 py-2 text-sm font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-50"
            >
              {busy ? 'Calculating…' : 'Calculate accrued carry'}
            </button>
          )}
        </div>
      </div>

      {error && <div className="mt-3 bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded text-sm" role="alert">{error}</div>}

      {shown ? (
        <div className="mt-4">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-sm">
            <div>
              <p className="text-gray-500">Accrued carry</p>
              <p className="text-xl font-semibold text-gray-900" data-testid="accrued-carry-amount">{usd(shown.netFeeAmount)}</p>
              <p className="text-xs text-gray-500">as of {dayOf(shown.periodEndDate)}</p>
            </div>
            <div><p className="text-gray-500">Portfolio at value</p><p className="font-medium text-gray-900">{usd(figures.portfolioValue)}</p></div>
            <div><p className="text-gray-500">Uninvested cash (est.)</p><p className="font-medium text-gray-900">{usd(figures.uninvestedCash)}</p></div>
            <div><p className="text-gray-500">Carry at liquidation</p><p className="font-medium text-gray-900">{usd(figures.carryAtLiquidation)}</p></div>
            <div><p className="text-gray-500">Already distributed</p><p className="font-medium text-gray-900">{usd(figures.carryDistributed)}</p></div>
          </div>
          <button type="button" onClick={() => setShowWorking((open) => !open)} className="mt-3 text-sm font-medium text-indigo-600 hover:text-indigo-800">
            {showWorking ? 'Hide working' : 'Show working'}
          </button>
          {showWorking && (
            <div className="mt-3">
              <CalculationTrail trail={figures.trail as CalculationTrailData} />
            </div>
          )}
        </div>
      ) : (
        <p className="mt-4 text-sm text-gray-500">No accrual has been calculated for this fund yet.</p>
      )}
    </div>
  );
};

export default AccruedCarryPanel;
