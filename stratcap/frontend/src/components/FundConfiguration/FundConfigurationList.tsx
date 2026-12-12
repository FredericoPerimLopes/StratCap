import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CogIcon,
  PlusIcon,
  EyeIcon,
  PencilIcon,
  TrashIcon,
  FunnelIcon,
  MagnifyingGlassIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  ChartBarIcon,
} from '@heroicons/react/24/outline';
import { commitmentAPI, fundAPI } from '../../services/api';
import { apiErrorMessage, asList, formatMoney, formatRate, toNumber } from '../../utils/apiData';

interface FundRow {
  id: number;
  name: string;
  code: string;
  type: 'master' | 'feeder' | 'parallel' | 'subsidiary';
  status: 'fundraising' | 'investing' | 'harvesting' | 'closed';
  targetSize: number;
  currency: string;
  vintage: number;
  managementFeeRate: string;
  carriedInterestRate: string;
  preferredReturnRate: string;
  updatedAt?: string;
  configurationScore: number;
  investorCount: number;
  totalCommitments: number;
}

// Fields a fully configured fund should have; the score is the share that are filled in.
const CONFIG_FIELDS = ['hardCap', 'investmentPeriodEnd', 'termEnd', 'managementFeeRate', 'carriedInterestRate', 'preferredReturnRate'];

const configurationScore = (fund: any): number => {
  const filled = CONFIG_FIELDS.filter((k) => fund[k] !== null && fund[k] !== undefined && fund[k] !== '').length;
  const hasSettings = fund.settings && Object.keys(fund.settings).length > 0 ? 1 : 0;
  return Math.round(((filled + hasSettings) / (CONFIG_FIELDS.length + 1)) * 100);
};

const STATUS_STYLES: Record<string, string> = {
  fundraising: 'bg-blue-100 text-blue-800',
  investing: 'bg-green-100 text-green-800',
  harvesting: 'bg-yellow-100 text-yellow-800',
  closed: 'bg-gray-100 text-gray-800',
};

const scoreColor = (score: number) => (score >= 90 ? 'text-green-600' : score >= 70 ? 'text-yellow-600' : 'text-red-600');

const FundConfigurationList: React.FC = () => {
  const [funds, setFunds] = useState<FundRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterType, setFilterType] = useState('');
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [fundsRes, commitmentsRes] = await Promise.all([
        fundAPI.getAll({ limit: 100 }),
        commitmentAPI.getAll({ limit: 100 }).catch(() => null),
      ]);
      const commitments = commitmentsRes ? asList(commitmentsRes.data) : [];
      setFunds(
        asList(fundsRes.data).map((fund: any) => {
          const fundCommitments = commitments.filter(
            (c: any) => Number(c.fundId) === Number(fund.id) && c.status !== 'terminated'
          );
          return {
            id: fund.id,
            name: fund.name,
            code: fund.code,
            type: fund.type,
            status: fund.status,
            targetSize: toNumber(fund.targetSize),
            currency: fund.currency || 'USD',
            vintage: fund.vintage,
            managementFeeRate: fund.managementFeeRate,
            carriedInterestRate: fund.carriedInterestRate,
            preferredReturnRate: fund.preferredReturnRate,
            updatedAt: fund.updatedAt,
            configurationScore: configurationScore(fund),
            investorCount: new Set(fundCommitments.map((c: any) => c.investorEntityId)).size,
            totalCommitments: fundCommitments.reduce((sum: number, c: any) => sum + toNumber(c.commitmentAmount), 0),
          };
        })
      );
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to load funds'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async (id: number) => {
    setDeleting(true);
    try {
      await fundAPI.delete(id);
      setFunds((prev) => prev.filter((f) => f.id !== id));
      setDeleteId(null);
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to delete fund'));
      setDeleteId(null);
    } finally {
      setDeleting(false);
    }
  };

  const filtered = useMemo(
    () =>
      funds.filter((f) => {
        const q = searchTerm.toLowerCase();
        const matchesSearch = !q || f.name.toLowerCase().includes(q) || (f.code || '').toLowerCase().includes(q);
        return matchesSearch && (!filterStatus || f.status === filterStatus) && (!filterType || f.type === filterType);
      }),
    [funds, searchTerm, filterStatus, filterType]
  );

  const activeFunds = funds.filter((f) => f.status !== 'closed').length;
  const incomplete = funds.filter((f) => f.configurationScore < 100).length;
  const totalTarget = funds.reduce((sum, f) => sum + f.targetSize, 0);
  const avgScore = funds.length ? Math.round(funds.reduce((s, f) => s + f.configurationScore, 0) / funds.length) : 0;

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <h1 className="text-2xl font-bold text-gray-900">Fund Configuration Management</h1>
        <Link
          to="/fund-configuration/wizard"
          className="inline-flex items-center px-4 py-2 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700"
        >
          <PlusIcon className="h-4 w-4 mr-2" />
          New Fund Configuration
        </Link>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded" role="alert">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        {[
          { label: 'Total Funds', value: String(funds.length), icon: <CogIcon className="h-8 w-8 text-blue-500" /> },
          { label: 'Active Funds', value: String(activeFunds), icon: <CheckCircleIcon className="h-8 w-8 text-green-500" /> },
          { label: 'Incomplete Configurations', value: String(incomplete), icon: <ExclamationTriangleIcon className="h-8 w-8 text-orange-500" /> },
          { label: 'Total Target Size', value: formatMoney(totalTarget, 'USD', { compact: true }), icon: <ChartBarIcon className="h-8 w-8 text-purple-500" /> },
        ].map((card) => (
          <div key={card.label} className="bg-white p-6 rounded-lg shadow">
            <div className="flex items-center">
              {card.icon}
              <div className="ml-3">
                <p className="text-sm font-medium text-gray-500">{card.label}</p>
                <p className="text-2xl font-semibold text-gray-900">{loading ? '…' : card.value}</p>
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="bg-white p-4 rounded-lg shadow">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="relative">
            <MagnifyingGlassIcon className="h-5 w-5 absolute left-3 top-3 text-gray-400" />
            <input
              type="text"
              placeholder="Search funds..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10 block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
            />
          </div>
          <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} className="block w-full border-gray-300 rounded-md">
            <option value="">All Status</option>
            <option value="fundraising">Fundraising</option>
            <option value="investing">Investing</option>
            <option value="harvesting">Harvesting</option>
            <option value="closed">Closed</option>
          </select>
          <select value={filterType} onChange={(e) => setFilterType(e.target.value)} className="block w-full border-gray-300 rounded-md">
            <option value="">All Structures</option>
            <option value="master">Master</option>
            <option value="feeder">Feeder</option>
            <option value="parallel">Parallel</option>
            <option value="subsidiary">Subsidiary</option>
          </select>
          <div className="flex items-center text-sm text-gray-500">
            <FunnelIcon className="h-4 w-4 mr-1" />
            {filtered.length} of {funds.length} funds · avg completeness {avgScore}%
          </div>
        </div>
      </div>

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                {['Fund', 'Structure', 'Target Size', 'Fee Structure', 'Configuration', 'Status', 'Investors'].map((h) => (
                  <th key={h} className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">{h}</th>
                ))}
                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-6 py-4 text-center text-gray-500">Loading funds…</td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-4 text-center text-gray-500">
                    {funds.length === 0 ? 'No funds yet. Use "New Fund Configuration" to create one.' : 'No funds match these filters.'}
                  </td>
                </tr>
              ) : (
                filtered.map((fund) => (
                  <tr key={fund.id} className="hover:bg-gray-50">
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm font-medium text-gray-900">{fund.name}</div>
                      <div className="text-sm text-gray-500">{fund.code} • {fund.vintage}</div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 capitalize">{fund.type}</td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm text-gray-900">{formatMoney(fund.targetSize, fund.currency, { compact: true })}</div>
                      <div className="text-sm text-gray-500">{fund.currency}</div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm text-gray-900">Mgmt: {formatRate(fund.managementFeeRate)}</div>
                      <div className="text-sm text-gray-500">
                        Carry: {formatRate(fund.carriedInterestRate)} · Pref: {formatRate(fund.preferredReturnRate)}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className={`text-sm font-medium ${scoreColor(fund.configurationScore)}`}>{fund.configurationScore}%</span>
                      <div className="w-full bg-gray-200 rounded-full h-1.5 mt-1">
                        <div className="bg-indigo-600 h-1.5 rounded-full" style={{ width: `${fund.configurationScore}%` }} />
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${STATUS_STYLES[fund.status] || STATUS_STYLES.closed}`}>
                        {fund.status}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm text-gray-900">{fund.investorCount}</div>
                      <div className="text-sm text-gray-500">
                        {fund.totalCommitments > 0 ? formatMoney(fund.totalCommitments, fund.currency, { compact: true }) : 'No commitments'}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                      <div className="flex justify-end space-x-2">
                        <Link to={`/funds/${fund.id}`} className="text-indigo-600 hover:text-indigo-900" title="View Fund">
                          <EyeIcon className="h-4 w-4" />
                        </Link>
                        <Link to={`/fund-configuration/${fund.id}/edit`} className="text-green-600 hover:text-green-900" title="Edit Configuration">
                          <PencilIcon className="h-4 w-4" />
                        </Link>
                        <button onClick={() => setDeleteId(fund.id)} className="text-red-600 hover:text-red-900" title="Delete Fund">
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {deleteId !== null && (
        <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50">
          <div className="relative top-20 mx-auto p-5 border w-96 shadow-lg rounded-md bg-white">
            <div className="mt-3 text-center">
              <h3 className="text-lg font-medium text-gray-900">Delete Fund</h3>
              <p className="mt-2 px-7 py-3 text-sm text-gray-500">
                Are you sure you want to delete this fund? This cannot be undone.
              </p>
              <div className="flex justify-center space-x-3 pt-4">
                <button onClick={() => setDeleteId(null)} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50">
                  Cancel
                </button>
                <button
                  onClick={() => handleDelete(deleteId)}
                  disabled={deleting}
                  className="px-4 py-2 text-sm font-medium text-white bg-red-600 border border-transparent rounded-md hover:bg-red-700 disabled:opacity-50"
                >
                  {deleting ? 'Deleting…' : 'Delete'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default FundConfigurationList;
