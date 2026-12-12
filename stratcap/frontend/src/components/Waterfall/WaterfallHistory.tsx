import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeftIcon } from '@heroicons/react/24/outline';
import { fundAPI, waterfallAPI } from '../../services/api';
import { apiErrorMessage, asList, formatDateShort, formatMoney } from '../../utils/apiData';

const STATUS_STYLES: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-800',
  calculated: 'bg-blue-100 text-blue-800',
  approved: 'bg-green-100 text-green-800',
  distributed: 'bg-purple-100 text-purple-800',
};

const WaterfallHistory: React.FC = () => {
  const [funds, setFunds] = useState<any[]>([]);
  const [fundId, setFundId] = useState('');
  const [calculations, setCalculations] = useState<any[]>([]);
  const [loadingFunds, setLoadingFunds] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => {
        const list = asList(res.data);
        setFunds(list);
        if (list.length) setFundId(String(list[0].id));
      })
      .catch((err) => setError(apiErrorMessage(err, 'Failed to load funds')))
      .finally(() => setLoadingFunds(false));
  }, []);

  useEffect(() => {
    if (!fundId) return;
    setLoading(true);
    setError(null);
    waterfallAPI
      .getFundWaterfallCalculations(Number(fundId), { limit: 50 })
      .then((res) => setCalculations(asList(res.data)))
      .catch((err) => {
        setCalculations([]);
        setError(apiErrorMessage(err, 'Failed to load waterfall history'));
      })
      .finally(() => setLoading(false));
  }, [fundId]);

  const currency = funds.find((f) => String(f.id) === fundId)?.currency || 'USD';

  return (
    <div className="space-y-6">
      <div className="flex items-center">
        <Link to="/waterfall" className="mr-4 text-gray-400 hover:text-gray-600" aria-label="Back to waterfall">
          <ArrowLeftIcon className="h-5 w-5" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Waterfall History</h1>
          <p className="text-sm text-gray-500">Saved waterfall calculations by fund.</p>
        </div>
      </div>

      <div className="bg-white p-4 rounded-lg shadow max-w-md">
        <label htmlFor="history-fund" className="block text-sm font-medium text-gray-700 mb-1">Fund</label>
        <select
          id="history-fund"
          value={fundId}
          onChange={(e) => setFundId(e.target.value)}
          disabled={loadingFunds || funds.length === 0}
          className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
        >
          {funds.length === 0 && <option value="">{loadingFunds ? 'Loading…' : 'No funds'}</option>}
          {funds.map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </select>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded" role="alert">{error}</div>
      )}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              {['Date', 'Type', 'Status', 'Distribution', 'Return of Capital', 'Preferred Return', 'Carried Interest'].map((h) => (
                <th key={h} className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {loading ? (
              <tr>
                <td colSpan={7} className="px-6 py-4 text-center text-gray-500">Loading…</td>
              </tr>
            ) : calculations.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-6 py-4 text-center text-gray-500">
                  No waterfall calculations for this fund yet. <Link to="/waterfall" className="text-indigo-600 underline">Run one</Link>.
                </td>
              </tr>
            ) : (
              calculations.map((c) => (
                <tr key={c.id} className="hover:bg-gray-50">
                  <td className="px-6 py-3 text-sm">{formatDateShort(c.calculationDate || c.createdAt)}</td>
                  <td className="px-6 py-3 text-sm capitalize">{String(c.calculationType || '').replace(/_/g, ' ')}</td>
                  <td className="px-6 py-3 text-sm">
                    <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_STYLES[c.status] || STATUS_STYLES.draft}`}>
                      {c.status}
                    </span>
                  </td>
                  <td className="px-6 py-3 text-sm">{formatMoney(c.totalDistribution, currency)}</td>
                  <td className="px-6 py-3 text-sm">{formatMoney(c.returnOfCapital, currency)}</td>
                  <td className="px-6 py-3 text-sm">{formatMoney(c.preferredReturnPaid, currency)}</td>
                  <td className="px-6 py-3 text-sm">{formatMoney(c.carriedInterestAmount, currency)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default WaterfallHistory;
