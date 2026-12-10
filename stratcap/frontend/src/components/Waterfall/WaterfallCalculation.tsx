import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { waterfallAPI, fundAPI } from '../../services/api';
import { resolveFundWaterfallTerms } from '../../services/termsApi';
import { fractionToPercent } from '../../utils/rates';
import {
  CalculatorIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  BanknotesIcon,
  CurrencyDollarIcon,
  ChartBarIcon,
  UsersIcon,
  EyeIcon,
  DocumentArrowDownIcon,
  ArrowPathIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
  InformationCircleIcon
} from '@heroicons/react/24/outline';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Legend,
  Cell,
} from 'recharts';

interface WaterfallTier {
  id: string;
  name: string;
  type: 'return_of_capital' | 'preferred_return' | 'catch_up' | 'carried_interest' | 'split';
  description: string;
  targetAmount: number;
  allocatedAmount: number;
  remainingAmount: number;
  percentage?: number;
  lpPercentage?: number;
  gpPercentage?: number;
  status: 'complete' | 'partial' | 'pending';
  order: number;
}

interface InvestorAllocation {
  investorId: string;
  investorName: string;
  commitmentAmount: number;
  ownershipPercentage: number;
  returnOfCapital: number;
  preferredReturn: number;
  carriedInterest: number;
  totalDistribution: number;
  remainingBalance: number;
  effectiveTerms?: {
    carriedInterestRate: string;
    preferredReturnRate: string;
    catchUpRate?: string;
    source: 'fund' | 'investor_class' | 'side_letter';
  };
}

interface WaterfallScenario {
  id: string;
  name: string;
  totalProceedsAmount: number;
  lpTotal: number;
  gpTotal: number;
  isActive: boolean;
  /** False for a hypothetical run, which cannot become a distribution. */
  isDistribution: boolean;
  /** The distribution created from this calculation, unless it was cancelled. */
  distribution: { id: number; eventNumber: string; status: string } | null;
  calculatedAt: string;
  tiers: WaterfallTier[];
  investorAllocations: InvestorAllocation[];
}

const formatCurrency = (amount: number) => {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0
  }).format(amount);
};

const TIER_TYPES: Record<string, WaterfallTier['type']> = {
  distribution: 'return_of_capital',
  preferred_return: 'preferred_return',
  catch_up: 'catch_up',
  carried_interest: 'split',
};

/** A saved waterfall calculation (with its tiers, and its distribution events when loaded) as the page shows it. */
const toScenario = (calc: any): WaterfallScenario => {
  const total = parseFloat(calc.totalDistribution || '0');
  const tiers: WaterfallTier[] = [...(calc.tiers || [])]
    .sort((a: any, b: any) => a.tierLevel - b.tierLevel)
    .map((tier: any) => ({
      id: String(tier.id),
      name: tier.tierName,
      type: TIER_TYPES[tier.tierType] || 'split',
      description: tier.calculations?.formula || '',
      targetAmount: parseFloat(tier.actualAmount || '0'),
      allocatedAmount: parseFloat(tier.distributedAmount || '0'),
      remainingAmount: parseFloat(tier.remainingAmount || '0'),
      percentage: tier.tierType === 'preferred_return' && tier.calculations?.preferredReturnRate
        ? parseFloat(tier.calculations.preferredReturnRate) * 100
        : undefined,
      lpPercentage: parseFloat(tier.lpAllocation),
      gpPercentage: parseFloat(tier.gpAllocation),
      status: tier.calculations?.status || 'complete',
      order: tier.tierLevel,
    }));

  const byInvestor = new Map<number, InvestorAllocation>();
  for (const event of calc.distributionEvents || []) {
    const amount = parseFloat(event.distributionAmount || '0');
    const row: InvestorAllocation = byInvestor.get(event.investorEntityId) || {
      investorId: String(event.investorEntityId),
      investorName: event.investor?.name || `Investor ${event.investorEntityId}`,
      commitmentAmount: parseFloat(event.commitment?.commitmentAmount || '0'),
      ownershipPercentage: 0,
      returnOfCapital: 0,
      preferredReturn: 0,
      carriedInterest: 0,
      totalDistribution: 0,
      remainingBalance: 0,
    };
    if (event.eventType === 'return_of_capital') row.returnOfCapital += amount;
    if (event.eventType === 'preferred_return') row.preferredReturn += amount;
    if (event.eventType === 'catch_up' || event.eventType === 'carried_interest') row.carriedInterest += amount;
    if (event.metadata?.effectiveTerms && !row.effectiveTerms) {
      row.effectiveTerms = event.metadata.effectiveTerms;
    }
    row.totalDistribution += amount;
    byInvestor.set(event.investorEntityId, row);
  }
  const investorAllocations = [...byInvestor.values()].map((row) => ({
    ...row,
    ownershipPercentage: total > 0 ? (row.totalDistribution / total) * 100 : 0,
  }));

  return {
    id: String(calc.id),
    name: `${formatCurrency(total)} on ${String(calc.calculationDate).slice(0, 10)}`,
    totalProceedsAmount: total,
    lpTotal: parseFloat(calc.tierResults?.summary?.lpTotal || '0'),
    gpTotal: parseFloat(calc.tierResults?.summary?.gpTotal || '0'),
    isActive: calc.status === 'approved',
    isDistribution: calc.calculationType === 'distribution',
    distribution: calc.capitalActivity && calc.capitalActivity.status !== 'cancelled' ? calc.capitalActivity : null,
    calculatedAt: calc.createdAt,
    tiers,
    investorAllocations,
  };
};

const apiError = (err: any, fallback: string): string =>
  err?.response?.data?.details || err?.response?.data?.error || err?.response?.data?.message || fallback;

const WaterfallCalculation: React.FC = () => {
  const navigate = useNavigate();
  const [creatingDistributionFor, setCreatingDistributionFor] = useState<string | null>(null);
  const [scenarios, setScenarios] = useState<WaterfallScenario[]>([]);
  const [activeScenario, setActiveScenario] = useState<WaterfallScenario | null>(null);
  const [expandedTiers, setExpandedTiers] = useState<Set<string>>(new Set());
  const [selectedFund, setSelectedFund] = useState('');
  const [funds, setFunds] = useState<any[]>([]);
  // Kept as typed: a number would turn an emptied box into 0 and show 015000000.
  const [proceedsText, setProceedsText] = useState('100000000');
  const proceedsAmount = Number(proceedsText);
  const [distributionDate, setDistributionDate] = useState(new Date().toISOString().slice(0, 10));
  const [isCalculating, setIsCalculating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showInvestorDetails, setShowInvestorDetails] = useState(false);

  useEffect(() => {
    const fetchFunds = async () => {
      setLoading(true);
      setError(null);
      try {
        const fundsResponse = await fundAPI.getAll();
        const fundsData = fundsResponse.data.data || [];
        setFunds(fundsData);
        if (fundsData.length > 0) setSelectedFund(fundsData[0].id.toString());
      } catch (err) {
        console.error('Error fetching funds:', err);
        setError('Failed to load waterfall data');
      } finally {
        setLoading(false);
      }
    };
    fetchFunds();
  }, []);

  /** Opens one calculation with its investor allocations. */
  const openCalculation = async (id: string) => {
    try {
      const response = await waterfallAPI.getWaterfallCalculation(parseInt(id));
      const scenario = toScenario(response.data.data);
      setActiveScenario(scenario);
      setScenarios(prev => prev.map(s => (s.id === scenario.id ? scenario : s)));
    } catch (err) {
      console.error('Error loading waterfall calculation:', err);
      setError(apiError(err, 'Failed to load the waterfall calculation'));
    }
  };

  const loadScenarioHistory = async () => {
    if (!selectedFund) {
      setScenarios([]);
      setActiveScenario(null);
      return;
    }
    try {
      const response = await waterfallAPI.getFundWaterfallCalculations(parseInt(selectedFund));
      const calculations = (response.data.data as any)?.calculations || [];
      const history: WaterfallScenario[] = calculations.map(toScenario);
      setScenarios(history);
      if (history.length > 0) {
        await openCalculation(history[0].id);
      } else {
        setActiveScenario(null);
      }
    } catch (err) {
      console.error('Error loading scenario history:', err);
      setError(apiError(err, 'Failed to load waterfall history'));
    }
  };

  // Load the fund's calculations when the fund changes
  useEffect(() => {
    loadScenarioHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFund]);

  const formatPercentage = (value: number) => {
    return `${value.toFixed(1)}%`;
  };

  const getTierStatusColor = (status: string) => {
    switch (status) {
      case 'complete': return 'bg-green-100 text-green-800';
      case 'partial': return 'bg-yellow-100 text-yellow-800';
      case 'pending': return 'bg-gray-100 text-gray-800';
      default: return 'bg-gray-100 text-gray-800';
    }
  };

  const getTierStatusIcon = (status: string) => {
    switch (status) {
      case 'complete': return <CheckCircleIcon className="h-4 w-4 text-green-500" />;
      case 'partial': return <ExclamationTriangleIcon className="h-4 w-4 text-yellow-500" />;
      case 'pending': return <InformationCircleIcon className="h-4 w-4 text-gray-500" />;
      default: return null;
    }
  };

  const toggleTierExpansion = (tierId: string) => {
    const newExpanded = new Set(expandedTiers);
    if (newExpanded.has(tierId)) {
      newExpanded.delete(tierId);
    } else {
      newExpanded.add(tierId);
    }
    setExpandedTiers(newExpanded);
  };
  
  const exportResults = async () => {
    if (!activeScenario) {
      alert('No scenario selected to export');
      return;
    }
    
    try {
      const csvData = [
        ['Tier', 'Type', 'Available', 'Allocated Amount', 'LP %', 'GP %', 'Status'],
        ...activeScenario.tiers.map(tier => [
          tier.name,
          tier.type,
          tier.targetAmount.toString(),
          tier.allocatedAmount.toString(),
          String(tier.lpPercentage ?? ''),
          String(tier.gpPercentage ?? ''),
          tier.status
        ])
      ];
      
      const csvContent = csvData.map(row => row.join(',')).join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `waterfall-calculation-${activeScenario.id}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      
    } catch (error) {
      console.error('Error exporting results:', error);
      alert('Failed to export results');
    }
  };
  
  const approveScenario = async (scenarioId: string) => {
    try {
      await waterfallAPI.approveCalculation(parseInt(scenarioId));
      setScenarios(prev => prev.map(scenario => (scenario.id === scenarioId ? { ...scenario, isActive: true } : scenario)));
      if (activeScenario?.id === scenarioId) setActiveScenario({ ...activeScenario, isActive: true });
    } catch (err) {
      console.error('Error approving scenario:', err);
      setError(apiError(err, 'Failed to approve the calculation'));
    }
  };

  /** Creates the draft distribution of an approved calculation and opens it. */
  const createDistribution = async (scenarioId: string) => {
    setCreatingDistributionFor(scenarioId);
    setError(null);
    try {
      const response = await waterfallAPI.createDistribution(parseInt(scenarioId));
      navigate(`/capital-activities/${response.data.data.capitalActivity.id}`);
    } catch (err) {
      console.error('Error creating distribution:', err);
      setError(apiError(err, 'Failed to create the distribution'));
      // A refusal may mean one exists already: reload so its link shows.
      await loadScenarioHistory();
    } finally {
      setCreatingDistributionFor(null);
    }
  };

  /** For an approved calculation: the link to its distribution, or the button that creates it. */
  const distributionAction = (scenario: WaterfallScenario, className: string) => {
    if (!scenario.isActive || !scenario.isDistribution) return null;
    if (scenario.distribution) {
      return (
        <Link to={`/capital-activities/${scenario.distribution.id}`} onClick={(e) => e.stopPropagation()} className={className}>
          View distribution {scenario.distribution.eventNumber}
        </Link>
      );
    }
    return (
      <button
        onClick={(e) => {
          e.stopPropagation();
          createDistribution(scenario.id);
        }}
        disabled={creatingDistributionFor !== null}
        className={`${className} disabled:opacity-50`}
      >
        {creatingDistributionFor === scenario.id ? 'Creating...' : 'Create distribution'}
      </button>
    );
  };

  const runWaterfallCalculation = async () => {
    if (!selectedFund) {
      alert('Please select a fund first');
      return;
    }
    if (!(proceedsAmount > 0)) {
      setError('Enter proceeds above zero');
      return;
    }
    
    setIsCalculating(true);
    setError(null);
    
    try {
      const response = await waterfallAPI.calculateWaterfall({
        fundId: parseInt(selectedFund),
        distributionAmount: proceedsAmount.toFixed(2),
        distributionDate,
      });
      const calculationId = String(response.data.data.calculation.id);
      const history = await waterfallAPI.getFundWaterfallCalculations(parseInt(selectedFund));
      setScenarios(((history.data.data as any)?.calculations || []).map(toScenario));
      await openCalculation(calculationId);
    } catch (err) {
      console.error('Error calculating waterfall:', err);
      setError(apiError(err, 'Failed to calculate waterfall distribution'));
    } finally {
      setIsCalculating(false);
    }
  };

  // Chart data
  const waterfallChartData = activeScenario?.tiers.map(tier => ({
    name: tier.name,
    amount: tier.allocatedAmount,
    percentage: (tier.allocatedAmount / activeScenario.totalProceedsAmount) * 100
  })) || [];

  const distributionByInvestor = activeScenario?.investorAllocations.map(investor => ({
    name: investor.investorName,
    amount: investor.totalDistribution,
    percentage: investor.ownershipPercentage
  })) || [];

  const tierColors = ['#3B82F6', '#10B981', '#F59E0B', '#8B5CF6', '#EF4444'];

  const totalLPDistribution = activeScenario?.lpTotal || 0;
  const totalGPDistribution = activeScenario?.gpTotal || 0;
  const gpSharePercentage = activeScenario?.totalProceedsAmount ? (totalGPDistribution / activeScenario.totalProceedsAmount) * 100 : 0;
  // Carry is the GP's share of profit: what was distributed beyond the capital returned.
  const capitalReturned = activeScenario?.tiers.filter(t => t.type === 'return_of_capital').reduce((sum, t) => sum + t.allocatedAmount, 0) || 0;
  const profitDistributed = (activeScenario?.totalProceedsAmount || 0) - capitalReturned;
  const gpCarryPercentage = profitDistributed > 0 ? (totalGPDistribution / profitDistributed) * 100 : 0;

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600"></div>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      {/* Error Display */}
      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded mb-4">
          {error}
        </div>
      )}
      
      {/* Header */}
      <div className="flex justify-between items-center">
        <h1 className="text-2xl font-bold text-gray-900">Waterfall Calculation</h1>
        <div className="flex space-x-3">
          {activeScenario && distributionAction(
            activeScenario,
            'inline-flex items-center px-4 py-2 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-green-600 hover:bg-green-700'
          )}
          <button 
            onClick={exportResults}
            disabled={!activeScenario}
            className="inline-flex items-center px-4 py-2 border border-gray-300 rounded-md shadow-sm text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50"
          >
            <DocumentArrowDownIcon className="h-4 w-4 mr-2" />
            Export Results
          </button>
          <button
            onClick={loadScenarioHistory}
            className="inline-flex items-center px-4 py-2 border border-gray-300 rounded-md shadow-sm text-sm font-medium text-gray-700 bg-white hover:bg-gray-50"
          >
            <EyeIcon className="h-4 w-4 mr-2" />
            Refresh History
          </button>
          <Link
            to="/waterfall/history"
            className="inline-flex items-center px-4 py-2 border border-gray-300 rounded-md shadow-sm text-sm font-medium text-gray-700 bg-white hover:bg-gray-50"
          >
            <EyeIcon className="h-4 w-4 mr-2" />
            View All History
          </Link>
        </div>
      </div>

      {/* Calculation Input */}
      <div className="bg-white p-6 rounded-lg shadow">
        <h2 className="text-lg font-medium text-gray-900 mb-4">Scenario Configuration</h2>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Fund Selection
            </label>
            <select
              value={selectedFund}
              onChange={(e) => setSelectedFund(e.target.value)}
              className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
              disabled={loading}
            >
              <option value="">Select a fund...</option>
              {funds.map(fund => (
                <option key={fund.id} value={fund.id.toString()}>
                  {fund.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Total Proceeds ($)
            </label>
            <input
              type="number"
              value={proceedsText}
              onChange={(e) => setProceedsText(e.target.value)}
              className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
              step="1000000"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Distribution Date
            </label>
            <input
              type="date"
              value={distributionDate}
              onChange={(e) => setDistributionDate(e.target.value)}
              className="block w-full border-gray-300 rounded-md focus:ring-indigo-500 focus:border-indigo-500"
            />
          </div>
          <div className="flex items-end">
            <button
              onClick={runWaterfallCalculation}
              disabled={isCalculating || !selectedFund || loading}
              className="w-full inline-flex items-center justify-center px-4 py-2 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50"
            >
              {isCalculating ? (
                <>
                  <ArrowPathIcon className="h-4 w-4 mr-2 animate-spin" />
                  Calculating...
                </>
              ) : (
                <>
                  <CalculatorIcon className="h-4 w-4 mr-2" />
                  Run Calculation
                </>
              )}
            </button>
          </div>
        </div>

        {/* Active Fund Waterfall Structure */}
        {(() => {
          const currentFund = funds.find((f) => f.id.toString() === selectedFund);
          if (!currentFund) return null;
          const { terms: wf, isAdopted } = resolveFundWaterfallTerms(currentFund);
          return (
            <div className="mt-4 pt-4 border-t border-gray-200 flex flex-wrap items-center justify-between gap-3 text-sm" data-testid="active-waterfall-structure">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-gray-900">Active waterfall structure:</span>
                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${isAdopted ? 'bg-indigo-100 text-indigo-800' : 'bg-gray-100 text-gray-700'}`}>
                  {isAdopted ? 'Adopted' : 'Default'}
                </span>
                <span className="text-gray-700">
                  {wf.style === 'american' ? 'American (deal-by-deal)' : 'European (whole-fund)'} ·{' '}
                  {wf.compounding === 'compound' ? 'Compound' : 'Simple'} ·{' '}
                  {wf.hurdles.length} {wf.hurdles.length === 1 ? 'hurdle' : 'hurdles'}:{' '}
                  {wf.hurdles
                    .map(
                      (h) =>
                        `${fractionToPercent(h.rate)}% pref / ${fractionToPercent(h.carry)}% carry` +
                        (Number(h.catchUp) > 0 ? ` / ${fractionToPercent(h.catchUp)}% catch-up` : ' / no catch-up'),
                    )
                    .join(' → ')}
                </span>
              </div>
              <Link
                to={`/scenarios?fundId=${currentFund.id}`}
                className="text-indigo-600 hover:text-indigo-800 font-medium text-xs"
              >
                Change in Scenarios →
              </Link>
            </div>
          );
        })()}
      </div>

      {activeScenario && (
        <>
          {/* Summary Metrics */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            <div className="bg-white p-6 rounded-lg shadow">
              <div className="flex items-center">
                <CurrencyDollarIcon className="h-8 w-8 text-blue-500" />
                <div className="ml-3">
                  <p className="text-sm font-medium text-gray-500">Total Proceeds</p>
                  <p className="text-2xl font-semibold text-gray-900">
                    {formatCurrency(activeScenario.totalProceedsAmount)}
                  </p>
                </div>
              </div>
            </div>
            <div className="bg-white p-6 rounded-lg shadow">
              <div className="flex items-center">
                <UsersIcon className="h-8 w-8 text-green-500" />
                <div className="ml-3">
                  <p className="text-sm font-medium text-gray-500">LP Distribution</p>
                  <p className="text-2xl font-semibold text-gray-900">
                    {formatCurrency(totalLPDistribution)}
                  </p>
                  <p className="text-sm text-gray-500">
                    {formatPercentage((totalLPDistribution / activeScenario.totalProceedsAmount) * 100)}
                  </p>
                </div>
              </div>
            </div>
            <div className="bg-white p-6 rounded-lg shadow">
              <div className="flex items-center">
                <BanknotesIcon className="h-8 w-8 text-purple-500" />
                <div className="ml-3">
                  <p className="text-sm font-medium text-gray-500">GP Distribution</p>
                  <p className="text-2xl font-semibold text-gray-900">
                    {formatCurrency(totalGPDistribution)}
                  </p>
                  <p className="text-sm text-gray-500">
                    {formatPercentage(gpSharePercentage)}
                  </p>
                </div>
              </div>
            </div>
            <div className="bg-white p-6 rounded-lg shadow">
              <div className="flex items-center">
                <ChartBarIcon className="h-8 w-8 text-orange-500" />
                <div className="ml-3">
                  <p className="text-sm font-medium text-gray-500">Effective Carry</p>
                  <p className="text-2xl font-semibold text-gray-900">
                    {formatPercentage(gpCarryPercentage)}
                  </p>
                  <p className="text-sm text-gray-500">GP share of profit</p>
                </div>
              </div>
            </div>
          </div>

          {/* Visualization Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white p-6 rounded-lg shadow">
              <h3 className="text-lg font-medium text-gray-900 mb-4">Waterfall Distribution</h3>
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={waterfallChartData} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis type="number" />
                  <YAxis dataKey="name" type="category" width={120} />
                  <Tooltip formatter={(value) => [formatCurrency(value as number), 'Amount']} />
                  <Bar dataKey="amount" fill="#3B82F6" />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="bg-white p-6 rounded-lg shadow">
              <h3 className="text-lg font-medium text-gray-900 mb-4">Distribution by Investor</h3>
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie
                    data={distributionByInvestor}
                    cx="50%"
                    cy="50%"
                    outerRadius={100}
                    fill="#8884d8"
                    dataKey="amount"
                  >
                    {distributionByInvestor.map((_, index) => (
                      <Cell key={`cell-${index}`} fill={tierColors[index % tierColors.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => [formatCurrency(value as number), 'Distribution']} />
                  {/* A legend, not slice labels: long names were cut off at the card's edges. */}
                  <Legend formatter={(name, entry: any) => `${name} ${Number(entry.payload.percentage).toFixed(1)}%`} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Waterfall Tiers */}
          <div className="bg-white shadow rounded-lg">
            <div className="px-6 py-4 border-b border-gray-200">
              <h3 className="text-lg font-medium text-gray-900">Waterfall Tier Analysis</h3>
              <p className="text-sm text-gray-500 mt-1">
                Detailed breakdown of distribution tiers and allocations
              </p>
            </div>
            <div className="divide-y divide-gray-200">
              {activeScenario.tiers.map((tier, index) => (
                <div key={tier.id} className="p-6">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center flex-1">
                      <button
                        onClick={() => toggleTierExpansion(tier.id)}
                        className="mr-3 text-gray-400 hover:text-gray-600"
                      >
                        {expandedTiers.has(tier.id) ? (
                          <ChevronDownIcon className="h-5 w-5" />
                        ) : (
                          <ChevronRightIcon className="h-5 w-5" />
                        )}
                      </button>
                      <div className="flex-1">
                        <div className="flex items-center">
                          <span className="text-lg font-medium text-gray-900 mr-3">
                            {index + 1}. {tier.name}
                          </span>
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getTierStatusColor(tier.status)}`}>
                            {getTierStatusIcon(tier.status)}
                            <span className="ml-1">{tier.status}</span>
                          </span>
                        </div>
                        <p className="text-sm text-gray-500 mt-1">{tier.description}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-lg font-semibold text-gray-900">
                        {formatCurrency(tier.allocatedAmount)}
                      </p>
                      <p className="text-sm text-gray-500">
                        {formatPercentage((tier.allocatedAmount / activeScenario.totalProceedsAmount) * 100)} of total
                      </p>
                    </div>
                  </div>

                  {expandedTiers.has(tier.id) && (
                    <div className="mt-4 pl-8 space-y-3">
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div className="bg-gray-50 p-3 rounded">
                          <p className="text-xs font-medium text-gray-500 uppercase">Target Amount</p>
                          <p className="text-lg font-semibold text-gray-900">
                            {formatCurrency(tier.targetAmount)}
                          </p>
                        </div>
                        <div className="bg-gray-50 p-3 rounded">
                          <p className="text-xs font-medium text-gray-500 uppercase">Allocated Amount</p>
                          <p className="text-lg font-semibold text-gray-900">
                            {formatCurrency(tier.allocatedAmount)}
                          </p>
                        </div>
                        <div className="bg-gray-50 p-3 rounded">
                          <p className="text-xs font-medium text-gray-500 uppercase">Remaining</p>
                          <p className="text-lg font-semibold text-gray-900">
                            {formatCurrency(tier.remainingAmount)}
                          </p>
                        </div>
                      </div>

                      {tier.type === 'split' && tier.lpPercentage && tier.gpPercentage && (
                        <div className="bg-blue-50 p-4 rounded-lg">
                          <h4 className="text-sm font-medium text-blue-900 mb-2">Split Details</h4>
                          <div className="grid grid-cols-2 gap-4">
                            <div>
                              <p className="text-xs text-blue-700">LP Share ({tier.lpPercentage}%)</p>
                              <p className="text-lg font-semibold text-blue-900">
                                {formatCurrency(tier.allocatedAmount * (tier.lpPercentage / 100))}
                              </p>
                            </div>
                            <div>
                              <p className="text-xs text-blue-700">GP Share ({tier.gpPercentage}%)</p>
                              <p className="text-lg font-semibold text-blue-900">
                                {formatCurrency(tier.allocatedAmount * (tier.gpPercentage / 100))}
                              </p>
                            </div>
                          </div>
                        </div>
                      )}

                      {tier.percentage && tier.type === 'preferred_return' && (
                        <div className="bg-green-50 p-4 rounded-lg">
                          <h4 className="text-sm font-medium text-green-900 mb-2">Preferred Return Details</h4>
                          <p className="text-sm text-green-700">
                            {tier.percentage}% annual preferred return on invested capital
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Investor Allocations */}
          <div className="bg-white shadow rounded-lg">
            <div className="px-6 py-4 border-b border-gray-200">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-medium text-gray-900">Investor Allocations</h3>
                  <p className="text-sm text-gray-500 mt-1">
                    Individual investor distributions and remaining balances
                  </p>
                </div>
                <button
                  onClick={() => setShowInvestorDetails(!showInvestorDetails)}
                  className="inline-flex items-center px-3 py-2 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50"
                >
                  {showInvestorDetails ? 'Hide Details' : 'Show Details'}
                  <ChevronDownIcon className={`ml-2 h-4 w-4 transform ${showInvestorDetails ? 'rotate-180' : ''}`} />
                </button>
              </div>
            </div>

            {showInvestorDetails && (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Investor
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Commitment
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Ownership %
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Return of Capital
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Preferred Return
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Total Distribution
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                        Multiple
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {activeScenario.investorAllocations.map((investor) => (
                      <tr key={investor.investorId} className="hover:bg-gray-50">
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="text-sm font-medium text-gray-900">{investor.investorName}</div>
                          {investor.effectiveTerms && investor.effectiveTerms.source !== 'fund' && (
                            <span className="inline-flex items-center px-2 py-0.5 mt-1 rounded-full text-xs font-medium bg-purple-100 text-purple-800">
                              {investor.effectiveTerms.source === 'side_letter' ? 'Side letter' : 'Class'}:{' '}
                              {fractionToPercent(investor.effectiveTerms.preferredReturnRate)}% pref / {fractionToPercent(investor.effectiveTerms.carriedInterestRate)}% carry
                            </span>
                          )}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                          {formatCurrency(investor.commitmentAmount)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                          {formatPercentage(investor.ownershipPercentage)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                          {formatCurrency(investor.returnOfCapital)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                          {formatCurrency(investor.preferredReturn)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="text-sm font-semibold text-gray-900">
                            {formatCurrency(investor.totalDistribution)}
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                          {investor.commitmentAmount > 0 ? `${(investor.totalDistribution / investor.commitmentAmount).toFixed(2)}x` : '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Scenario History */}
          <div className="bg-white shadow rounded-lg">
            <div className="px-6 py-4 border-b border-gray-200">
              <h3 className="text-lg font-medium text-gray-900">Scenario History</h3>
              <p className="text-sm text-gray-500 mt-1">
                Previous calculations and scenarios
              </p>
            </div>
            <div className="p-6">
              <div className="space-y-3">
                {scenarios.slice(0, 5).map((scenario) => (
                  <div 
                    key={scenario.id}
                    className={`flex items-center justify-between p-3 rounded-lg border hover:bg-gray-50 ${
                      scenario.id === activeScenario?.id ? 'border-indigo-300 bg-indigo-50' : 'border-gray-200'
                    }`}
                  >
                    <div 
                      className="flex-1 cursor-pointer"
                      onClick={() => openCalculation(scenario.id)}
                    >
                      <p className="text-sm font-medium text-gray-900">{scenario.name}</p>
                      <p className="text-xs text-gray-500">
                        Calculated {new Date(scenario.calculatedAt).toLocaleString()}
                      </p>
                    </div>
                    <div className="text-right flex items-center space-x-2">
                      <div>
                        <p className="text-sm font-semibold text-gray-900">
                          {formatCurrency(scenario.totalProceedsAmount)}
                        </p>
                        {scenario.isActive && (
                          <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800">
                            Approved
                          </span>
                        )}
                        {scenario.id === activeScenario?.id && (
                          <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-indigo-100 text-indigo-800">
                            Active
                          </span>
                        )}
                      </div>
                      {!scenario.isActive && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            approveScenario(scenario.id);
                          }}
                          className="px-2 py-1 text-xs font-medium text-green-600 hover:text-green-900 border border-green-300 rounded hover:bg-green-50"
                        >
                          Approve
                        </button>
                      )}
                      {distributionAction(
                        scenario,
                        'px-2 py-1 text-xs font-medium text-indigo-600 hover:text-indigo-900 border border-indigo-300 rounded hover:bg-indigo-50'
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {scenarios.length > 5 && (
                <div className="mt-4 text-center">
                  <Link
                    to="/waterfall/history"
                    className="text-indigo-600 hover:text-indigo-900 text-sm font-medium"
                  >
                    View all scenarios ({scenarios.length})
                  </Link>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default WaterfallCalculation;