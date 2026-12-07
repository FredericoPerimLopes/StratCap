import React, { useState, useEffect } from 'react';
import { feeAPI, fundAPI } from '../../services/api';
import {
  PlusIcon,
  TrashIcon,
  TrendingUpIcon,
  CalculatorIcon,
  CurrencyDollarIcon,
  ChartBarIcon,
  ExclamationTriangleIcon,
  CheckCircleIcon,
  InformationCircleIcon,
  Cog6ToothIcon
} from '@heroicons/react/24/outline';

interface CarriedInterestStructure {
  id: number;
  fundId: number;
  fundName: string;
  name: string;
  description: string;
  carryRate: number; // As decimal (e.g., 0.20 for 20%)
  hurdleRate: number; // As decimal (e.g., 0.08 for 8%)
  preferredReturn: number; // As decimal (e.g., 0.08 for 8%)
  catchupProvisions: {
    enabled: boolean;
    catchupRate: number; // As decimal
    catchupCap?: number; // As decimal or percentage of total carry
  };
  distributionWaterfall: Array<{
    id: string;
    priority: number;
    name: string;
    description: string;
    allocationType: 'return_of_capital' | 'preferred_return' | 'catchup' | 'carried_interest' | 'remaining_profit';
    rate?: number; // As decimal when applicable
    cap?: number; // As decimal or amount
    recipients: Array<{
      type: 'lp' | 'gp';
      allocation: number; // As decimal
    }>;
  }>;
  vestingSchedule: {
    enabled: boolean;
    vestingPeriod: number; // In months
    cliffPeriod: number; // In months
    vestingType: 'time_based' | 'performance_based' | 'hybrid';
    performanceTriggers?: Array<{
      metric: 'irr' | 'multiple' | 'fund_size' | 'custom';
      threshold: number;
      vestingPercentage: number;
    }>;
  };
  clawbackProvisions: {
    enabled: boolean;
    clawbackPeriod: number; // In months after fund termination
    interestRate: number; // As decimal
    escrowPercentage: number; // As decimal
  };
  taxConsiderations: {
    section83b: boolean;
    deferredCompensation: boolean;
    internationalTaxTreaty: boolean;
    customProvisions: string;
  };
  applicableFrom: string;
  isActive: boolean;
}

interface CarriedInterestCalculation {
  totalFundValue: number;
  totalDistributed: number;
  totalReturned: number;
  preferredReturnAccrued: number;
  hurdleRateAchieved: number;
  carriedInterestEarned: number;
  carriedInterestDistributed: number;
  carriedInterestAccrued: number;
  clawbackLiability: number;
  projectedCarry: Array<{
    scenario: 'conservative' | 'base' | 'upside';
    finalFundValue: number;
    totalCarry: number;
    gpDistribution: number;
    clawbackRisk: number;
  }>;
}

const CarriedInterestConfiguration: React.FC = () => {
  const [carryStructures, setCarryStructures] = useState<CarriedInterestStructure[]>([]);
  const [funds, setFunds] = useState<any[]>([]);
  const [selectedStructure, setSelectedStructure] = useState<CarriedInterestStructure | null>(null);
  const [carryCalculation, setCarryCalculation] = useState<CarriedInterestCalculation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showNewStructure, setShowNewStructure] = useState(false);
  const [showCalculator, setShowCalculator] = useState(false);
  const [activeTab, setActiveTab] = useState<'structure' | 'waterfall' | 'vesting' | 'tax'>('structure');
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setLoading(true);
    try {
      const [structuresResponse, fundsResponse] = await Promise.all([
        feeAPI.getCarriedInterestStructures(),
        fundAPI.getAll()
      ]);
      
      setCarryStructures(structuresResponse.data.data || []);
      setFunds(fundsResponse.data.data || []);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to load carried interest structures');
    } finally {
      setLoading(false);
    }
  };

  const createNewStructure = (): CarriedInterestStructure => ({
    id: 0,
    fundId: 0,
    fundName: '',
    name: '',
    description: '',
    carryRate: 0.20,
    hurdleRate: 0.08,
    preferredReturn: 0.08,
    catchupProvisions: {
      enabled: true,
      catchupRate: 1.0
    },
    distributionWaterfall: [
      {
        id: '1',
        priority: 1,
        name: 'Return of Capital',
        description: 'Return of LP capital contributions',
        allocationType: 'return_of_capital',
        recipients: [{ type: 'lp', allocation: 1.0 }]
      },
      {
        id: '2',
        priority: 2,
        name: 'Preferred Return',
        description: 'Preferred return to LPs',
        allocationType: 'preferred_return',
        rate: 0.08,
        recipients: [{ type: 'lp', allocation: 1.0 }]
      },
      {
        id: '3',
        priority: 3,
        name: 'GP Catchup',
        description: 'GP catchup to achieve overall carry rate',
        allocationType: 'catchup',
        recipients: [{ type: 'gp', allocation: 1.0 }]
      },
      {
        id: '4',
        priority: 4,
        name: 'Remaining Profits',
        description: 'Remaining profits split per carry rate',
        allocationType: 'carried_interest',
        recipients: [
          { type: 'lp', allocation: 0.80 },
          { type: 'gp', allocation: 0.20 }
        ]
      }
    ],
    vestingSchedule: {
      enabled: true,
      vestingPeriod: 60, // 5 years
      cliffPeriod: 12, // 1 year
      vestingType: 'time_based'
    },
    clawbackProvisions: {
      enabled: true,
      clawbackPeriod: 12,
      interestRate: 0.05,
      escrowPercentage: 0.20
    },
    taxConsiderations: {
      section83b: false,
      deferredCompensation: true,
      internationalTaxTreaty: false,
      customProvisions: ''
    },
    applicableFrom: new Date().toISOString().split('T')[0],
    isActive: true
  });

  const validateStructure = (structure: CarriedInterestStructure): boolean => {
    const errors: Record<string, string> = {};
    
    if (!structure.name?.trim()) {
      errors.name = 'Structure name is required';
    }
    
    if (!structure.fundId || structure.fundId === 0) {
      errors.fundId = 'Please select a fund';
    }
    
    if (structure.carryRate <= 0 || structure.carryRate > 1) {
      errors.carryRate = 'Carry rate must be between 0 and 100%';
    }
    
    if (structure.hurdleRate < 0 || structure.hurdleRate > 1) {
      errors.hurdleRate = 'Hurdle rate must be between 0 and 100%';
    }
    
    if (structure.preferredReturn < 0 || structure.preferredReturn > 1) {
      errors.preferredReturn = 'Preferred return must be between 0 and 100%';
    }
    
    // Validate waterfall allocations
    structure.distributionWaterfall.forEach((tier, index) => {
      const totalAllocation = tier.recipients.reduce((sum, recipient) => sum + recipient.allocation, 0);
      if (Math.abs(totalAllocation - 1.0) > 0.001) {
        errors[`waterfall_${index}`] = `Tier ${index + 1} allocations must sum to 100%`;
      }
    });
    
    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSaveStructure = async () => {
    if (!selectedStructure || !validateStructure(selectedStructure)) return;
    
    setLoading(true);
    try {
      let response;
      if (showNewStructure) {
        response = await feeAPI.createCarriedInterestStructure(selectedStructure);
      } else {
        response = await feeAPI.updateCarriedInterestStructure(selectedStructure.id, selectedStructure);
      }
      
      if (response.data.success) {
        await fetchData();
        setSelectedStructure(null);
        setShowNewStructure(false);
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to save carried interest structure');
    } finally {
      setLoading(false);
    }
  };

  const calculateCarriedInterest = async (structureId: number, scenarioInputs: any) => {
    try {
      const response = await feeAPI.calculateCarriedInterest(structureId, scenarioInputs);
      if (response.data.success) {
        setCarryCalculation(response.data.data);
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to calculate carried interest');
    }
  };

  const handleAddWaterfallTier = () => {
    if (!selectedStructure) return;
    
    const newTier = {
      id: Date.now().toString(),
      priority: selectedStructure.distributionWaterfall.length + 1,
      name: `Tier ${selectedStructure.distributionWaterfall.length + 1}`,
      description: '',
      allocationType: 'remaining_profit' as const,
      recipients: [{ type: 'lp' as const, allocation: 1.0 }]
    };
    
    setSelectedStructure({
      ...selectedStructure,
      distributionWaterfall: [...selectedStructure.distributionWaterfall, newTier]
    });
  };

  const formatPercentage = (value: number) => {
    return `${(value * 100).toFixed(2)}%`;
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

  const renderStructureEditor = () => {
    if (!selectedStructure) return null;

    return (
      <div className="bg-white border border-gray-200 rounded-lg">
        <div className="px-6 py-4 border-b border-gray-200">
          <div className="flex justify-between items-center">
            <h3 className="text-lg font-medium text-gray-900">
              {showNewStructure ? 'New Carried Interest Structure' : 'Edit Carried Interest Structure'}
            </h3>
            <div className="flex space-x-2">
              <button
                onClick={() => setShowCalculator(true)}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50"
              >
                <CalculatorIcon className="h-4 w-4 mr-2 inline" />
                Calculator
              </button>
              <button
                onClick={() => {
                  setSelectedStructure(null);
                  setShowNewStructure(false);
                }}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveStructure}
                disabled={loading}
                className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 border border-transparent rounded-md hover:bg-indigo-700 disabled:opacity-50"
              >
                {loading ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>

        {/* Tabs */}
        <div className="border-b border-gray-200">
          <nav className="-mb-px flex space-x-8 px-6">
            {[
              { key: 'structure', label: 'Structure', icon: Cog6ToothIcon },
              { key: 'waterfall', label: 'Waterfall', icon: ChartBarIcon },
              { key: 'vesting', label: 'Vesting & Clawback', icon: TrendingUpIcon },
              { key: 'tax', label: 'Tax Considerations', icon: CurrencyDollarIcon }
            ].map((tab) => (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key as any)}
                className={`group inline-flex items-center py-4 px-1 border-b-2 font-medium text-sm ${
                  activeTab === tab.key
                    ? 'border-indigo-500 text-indigo-600'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
              >
                <tab.icon className="h-5 w-5 mr-2" />
                {tab.label}
              </button>
            ))}
          </nav>
        </div>

        <div className="p-6">
          {activeTab === 'structure' && (
            <div className="space-y-6">
              {/* Basic Information */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Structure Name *
                  </label>
                  <input
                    type="text"
                    value={selectedStructure.name}
                    onChange={(e) => setSelectedStructure({ ...selectedStructure, name: e.target.value })}
                    className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                    placeholder="e.g., Standard 20% Carry"
                  />
                  {validationErrors.name && (
                    <p className="mt-1 text-sm text-red-600">{validationErrors.name}</p>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Fund *
                  </label>
                  <select
                    value={selectedStructure.fundId}
                    onChange={(e) => {
                      const fundId = Number(e.target.value);
                      const fund = funds.find(f => f.id === fundId);
                      setSelectedStructure({
                        ...selectedStructure,
                        fundId,
                        fundName: fund?.name || ''
                      });
                    }}
                    className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                  >
                    <option value={0}>Select a fund...</option>
                    {funds.map(fund => (
                      <option key={fund.id} value={fund.id}>{fund.name}</option>
                    ))}
                  </select>
                  {validationErrors.fundId && (
                    <p className="mt-1 text-sm text-red-600">{validationErrors.fundId}</p>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Description
                </label>
                <textarea
                  rows={3}
                  value={selectedStructure.description}
                  onChange={(e) => setSelectedStructure({ ...selectedStructure, description: e.target.value })}
                  className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                  placeholder="Describe this carried interest structure..."
                />
              </div>

              {/* Core Rates */}
              <div className="bg-gray-50 rounded-lg p-4">
                <h4 className="text-sm font-medium text-gray-900 mb-4">Core Rates</h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Carried Interest Rate (%)
                    </label>
                    <input
                      type="number"
                      value={selectedStructure.carryRate * 100}
                      onChange={(e) => setSelectedStructure({ 
                        ...selectedStructure, 
                        carryRate: Number(e.target.value) / 100 
                      })}
                      className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                      min="0"
                      max="100"
                      step="0.1"
                    />
                    {validationErrors.carryRate && (
                      <p className="mt-1 text-sm text-red-600">{validationErrors.carryRate}</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Hurdle Rate (%)
                    </label>
                    <input
                      type="number"
                      value={selectedStructure.hurdleRate * 100}
                      onChange={(e) => setSelectedStructure({ 
                        ...selectedStructure, 
                        hurdleRate: Number(e.target.value) / 100 
                      })}
                      className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                      min="0"
                      max="100"
                      step="0.1"
                    />
                    {validationErrors.hurdleRate && (
                      <p className="mt-1 text-sm text-red-600">{validationErrors.hurdleRate}</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Preferred Return (%)
                    </label>
                    <input
                      type="number"
                      value={selectedStructure.preferredReturn * 100}
                      onChange={(e) => setSelectedStructure({ 
                        ...selectedStructure, 
                        preferredReturn: Number(e.target.value) / 100 
                      })}
                      className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                      min="0"
                      max="100"
                      step="0.1"
                    />
                    {validationErrors.preferredReturn && (
                      <p className="mt-1 text-sm text-red-600">{validationErrors.preferredReturn}</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Catchup Provisions */}
              <div className="bg-gray-50 rounded-lg p-4">
                <div className="flex items-center justify-between mb-4">
                  <h4 className="text-sm font-medium text-gray-900">Catchup Provisions</h4>
                  <label className="inline-flex items-center">
                    <input
                      type="checkbox"
                      checked={selectedStructure.catchupProvisions.enabled}
                      onChange={(e) => setSelectedStructure({
                        ...selectedStructure,
                        catchupProvisions: {
                          ...selectedStructure.catchupProvisions,
                          enabled: e.target.checked
                        }
                      })}
                      className="rounded border-gray-300 text-indigo-600 shadow-sm focus:border-indigo-300 focus:ring focus:ring-indigo-200 focus:ring-opacity-50"
                    />
                    <span className="ml-2 text-sm text-gray-700">Enable Catchup</span>
                  </label>
                </div>
                {selectedStructure.catchupProvisions.enabled && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Catchup Rate (%)
                      </label>
                      <input
                        type="number"
                        value={selectedStructure.catchupProvisions.catchupRate * 100}
                        onChange={(e) => setSelectedStructure({
                          ...selectedStructure,
                          catchupProvisions: {
                            ...selectedStructure.catchupProvisions,
                            catchupRate: Number(e.target.value) / 100
                          }
                        })}
                        className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                        min="0"
                        max="100"
                        step="1"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Catchup Cap (%)
                      </label>
                      <input
                        type="number"
                        value={(selectedStructure.catchupProvisions.catchupCap || 0) * 100}
                        onChange={(e) => setSelectedStructure({
                          ...selectedStructure,
                          catchupProvisions: {
                            ...selectedStructure.catchupProvisions,
                            catchupCap: Number(e.target.value) / 100
                          }
                        })}
                        className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                        min="0"
                        max="100"
                        step="1"
                        placeholder="No cap"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'waterfall' && (
            <div className="space-y-6">
              <div className="flex justify-between items-center">
                <div>
                  <h4 className="text-lg font-medium text-gray-900">Distribution Waterfall</h4>
                  <p className="text-sm text-gray-600 mt-1">
                    Configure the order and allocation of distributions between LPs and GPs.
                  </p>
                </div>
                <button
                  onClick={handleAddWaterfallTier}
                  className="inline-flex items-center px-4 py-2 border border-gray-300 shadow-sm text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50"
                >
                  <PlusIcon className="h-4 w-4 mr-2" />
                  Add Tier
                </button>
              </div>

              <div className="space-y-4">
                {selectedStructure.distributionWaterfall
                  .sort((a, b) => a.priority - b.priority)
                  .map((tier, index) => (
                  <div key={tier.id} className="border border-gray-200 rounded-lg p-4">
                    <div className="flex justify-between items-start mb-4">
                      <div className="flex items-center">
                        <div className="bg-indigo-100 text-indigo-800 rounded-full w-8 h-8 flex items-center justify-center text-sm font-medium mr-3">
                          {tier.priority}
                        </div>
                        <div>
                          <h5 className="text-sm font-medium text-gray-900">{tier.name}</h5>
                          <p className="text-sm text-gray-500">{tier.description}</p>
                        </div>
                      </div>
                      <button
                        onClick={() => setSelectedStructure({
                          ...selectedStructure,
                          distributionWaterfall: selectedStructure.distributionWaterfall.filter(t => t.id !== tier.id)
                        })}
                        className="text-red-600 hover:text-red-700"
                      >
                        <TrashIcon className="h-4 w-4" />
                      </button>
                    </div>
                    
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Name</label>
                        <input
                          type="text"
                          value={tier.name}
                          onChange={(e) => {
                            const updatedWaterfall = selectedStructure.distributionWaterfall.map(t =>
                              t.id === tier.id ? { ...t, name: e.target.value } : t
                            );
                            setSelectedStructure({ ...selectedStructure, distributionWaterfall: updatedWaterfall });
                          }}
                          className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Type</label>
                        <select
                          value={tier.allocationType}
                          onChange={(e) => {
                            const updatedWaterfall = selectedStructure.distributionWaterfall.map(t =>
                              t.id === tier.id ? { ...t, allocationType: e.target.value as any } : t
                            );
                            setSelectedStructure({ ...selectedStructure, distributionWaterfall: updatedWaterfall });
                          }}
                          className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                        >
                          <option value="return_of_capital">Return of Capital</option>
                          <option value="preferred_return">Preferred Return</option>
                          <option value="catchup">Catchup</option>
                          <option value="carried_interest">Carried Interest</option>
                          <option value="remaining_profit">Remaining Profit</option>
                        </select>
                      </div>
                    </div>
                    
                    <div className="mt-4">
                      <label className="block text-sm font-medium text-gray-700 mb-2">Recipients</label>
                      <div className="space-y-2">
                        {tier.recipients.map((recipient, recipientIndex) => (
                          <div key={recipientIndex} className="flex items-center space-x-4">
                            <select
                              value={recipient.type}
                              onChange={(e) => {
                                const updatedWaterfall = selectedStructure.distributionWaterfall.map(t =>
                                  t.id === tier.id ? {
                                    ...t,
                                    recipients: t.recipients.map((r, i) =>
                                      i === recipientIndex ? { ...r, type: e.target.value as any } : r
                                    )
                                  } : t
                                );
                                setSelectedStructure({ ...selectedStructure, distributionWaterfall: updatedWaterfall });
                              }}
                              className="block w-24 border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                            >
                              <option value="lp">LP</option>
                              <option value="gp">GP</option>
                            </select>
                            <input
                              type="number"
                              value={recipient.allocation * 100}
                              onChange={(e) => {
                                const updatedWaterfall = selectedStructure.distributionWaterfall.map(t =>
                                  t.id === tier.id ? {
                                    ...t,
                                    recipients: t.recipients.map((r, i) =>
                                      i === recipientIndex ? { ...r, allocation: Number(e.target.value) / 100 } : r
                                    )
                                  } : t
                                );
                                setSelectedStructure({ ...selectedStructure, distributionWaterfall: updatedWaterfall });
                              }}
                              className="block w-24 border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                              min="0"
                              max="100"
                              step="0.1"
                            />
                            <span className="text-sm text-gray-500">%</span>
                          </div>
                        ))}
                      </div>
                      {validationErrors[`waterfall_${index}`] && (
                        <p className="mt-1 text-sm text-red-600">{validationErrors[`waterfall_${index}`]}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'vesting' && (
            <div className="space-y-6">
              {/* Vesting Schedule */}
              <div className="bg-gray-50 rounded-lg p-4">
                <div className="flex items-center justify-between mb-4">
                  <h4 className="text-sm font-medium text-gray-900">Vesting Schedule</h4>
                  <label className="inline-flex items-center">
                    <input
                      type="checkbox"
                      checked={selectedStructure.vestingSchedule.enabled}
                      onChange={(e) => setSelectedStructure({
                        ...selectedStructure,
                        vestingSchedule: {
                          ...selectedStructure.vestingSchedule,
                          enabled: e.target.checked
                        }
                      })}
                      className="rounded border-gray-300 text-indigo-600 shadow-sm focus:border-indigo-300 focus:ring focus:ring-indigo-200 focus:ring-opacity-50"
                    />
                    <span className="ml-2 text-sm text-gray-700">Enable Vesting</span>
                  </label>
                </div>
                {selectedStructure.vestingSchedule.enabled && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Vesting Period (months)
                        </label>
                        <input
                          type="number"
                          value={selectedStructure.vestingSchedule.vestingPeriod}
                          onChange={(e) => setSelectedStructure({
                            ...selectedStructure,
                            vestingSchedule: {
                              ...selectedStructure.vestingSchedule,
                              vestingPeriod: Number(e.target.value)
                            }
                          })}
                          className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                          min="0"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Cliff Period (months)
                        </label>
                        <input
                          type="number"
                          value={selectedStructure.vestingSchedule.cliffPeriod}
                          onChange={(e) => setSelectedStructure({
                            ...selectedStructure,
                            vestingSchedule: {
                              ...selectedStructure.vestingSchedule,
                              cliffPeriod: Number(e.target.value)
                            }
                          })}
                          className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                          min="0"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Vesting Type
                        </label>
                        <select
                          value={selectedStructure.vestingSchedule.vestingType}
                          onChange={(e) => setSelectedStructure({
                            ...selectedStructure,
                            vestingSchedule: {
                              ...selectedStructure.vestingSchedule,
                              vestingType: e.target.value as any
                            }
                          })}
                          className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                        >
                          <option value="time_based">Time-Based</option>
                          <option value="performance_based">Performance-Based</option>
                          <option value="hybrid">Hybrid</option>
                        </select>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Clawback Provisions */}
              <div className="bg-gray-50 rounded-lg p-4">
                <div className="flex items-center justify-between mb-4">
                  <h4 className="text-sm font-medium text-gray-900">Clawback Provisions</h4>
                  <label className="inline-flex items-center">
                    <input
                      type="checkbox"
                      checked={selectedStructure.clawbackProvisions.enabled}
                      onChange={(e) => setSelectedStructure({
                        ...selectedStructure,
                        clawbackProvisions: {
                          ...selectedStructure.clawbackProvisions,
                          enabled: e.target.checked
                        }
                      })}
                      className="rounded border-gray-300 text-indigo-600 shadow-sm focus:border-indigo-300 focus:ring focus:ring-indigo-200 focus:ring-opacity-50"
                    />
                    <span className="ml-2 text-sm text-gray-700">Enable Clawback</span>
                  </label>
                </div>
                {selectedStructure.clawbackProvisions.enabled && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Clawback Period (months)
                      </label>
                      <input
                        type="number"
                        value={selectedStructure.clawbackProvisions.clawbackPeriod}
                        onChange={(e) => setSelectedStructure({
                          ...selectedStructure,
                          clawbackProvisions: {
                            ...selectedStructure.clawbackProvisions,
                            clawbackPeriod: Number(e.target.value)
                          }
                        })}
                        className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                        min="0"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Interest Rate (%)
                      </label>
                      <input
                        type="number"
                        value={selectedStructure.clawbackProvisions.interestRate * 100}
                        onChange={(e) => setSelectedStructure({
                          ...selectedStructure,
                          clawbackProvisions: {
                            ...selectedStructure.clawbackProvisions,
                            interestRate: Number(e.target.value) / 100
                          }
                        })}
                        className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                        min="0"
                        max="100"
                        step="0.1"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Escrow Percentage (%)
                      </label>
                      <input
                        type="number"
                        value={selectedStructure.clawbackProvisions.escrowPercentage * 100}
                        onChange={(e) => setSelectedStructure({
                          ...selectedStructure,
                          clawbackProvisions: {
                            ...selectedStructure.clawbackProvisions,
                            escrowPercentage: Number(e.target.value) / 100
                          }
                        })}
                        className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                        min="0"
                        max="100"
                        step="1"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'tax' && (
            <div className="space-y-6">
              <div>
                <h4 className="text-lg font-medium text-gray-900 mb-4">Tax Considerations</h4>
                <p className="text-sm text-gray-600 mb-6">
                  Configure tax-related provisions and elections for carried interest treatment.
                </p>
              </div>

              <div className="space-y-4">
                <div className="flex items-center justify-between p-4 bg-gray-50 rounded-lg">
                  <div>
                    <h5 className="text-sm font-medium text-gray-900">Section 83(b) Election</h5>
                    <p className="text-sm text-gray-600">Early income recognition election</p>
                  </div>
                  <label className="inline-flex items-center">
                    <input
                      type="checkbox"
                      checked={selectedStructure.taxConsiderations.section83b}
                      onChange={(e) => setSelectedStructure({
                        ...selectedStructure,
                        taxConsiderations: {
                          ...selectedStructure.taxConsiderations,
                          section83b: e.target.checked
                        }
                      })}
                      className="rounded border-gray-300 text-indigo-600 shadow-sm focus:border-indigo-300 focus:ring focus:ring-indigo-200 focus:ring-opacity-50"
                    />
                    <span className="ml-2 text-sm text-gray-700">Enable</span>
                  </label>
                </div>

                <div className="flex items-center justify-between p-4 bg-gray-50 rounded-lg">
                  <div>
                    <h5 className="text-sm font-medium text-gray-900">Deferred Compensation</h5>
                    <p className="text-sm text-gray-600">409A deferred compensation treatment</p>
                  </div>
                  <label className="inline-flex items-center">
                    <input
                      type="checkbox"
                      checked={selectedStructure.taxConsiderations.deferredCompensation}
                      onChange={(e) => setSelectedStructure({
                        ...selectedStructure,
                        taxConsiderations: {
                          ...selectedStructure.taxConsiderations,
                          deferredCompensation: e.target.checked
                        }
                      })}
                      className="rounded border-gray-300 text-indigo-600 shadow-sm focus:border-indigo-300 focus:ring focus:ring-indigo-200 focus:ring-opacity-50"
                    />
                    <span className="ml-2 text-sm text-gray-700">Enable</span>
                  </label>
                </div>

                <div className="flex items-center justify-between p-4 bg-gray-50 rounded-lg">
                  <div>
                    <h5 className="text-sm font-medium text-gray-900">International Tax Treaty</h5>
                    <p className="text-sm text-gray-600">Treaty benefits for international investors</p>
                  </div>
                  <label className="inline-flex items-center">
                    <input
                      type="checkbox"
                      checked={selectedStructure.taxConsiderations.internationalTaxTreaty}
                      onChange={(e) => setSelectedStructure({
                        ...selectedStructure,
                        taxConsiderations: {
                          ...selectedStructure.taxConsiderations,
                          internationalTaxTreaty: e.target.checked
                        }
                      })}
                      className="rounded border-gray-300 text-indigo-600 shadow-sm focus:border-indigo-300 focus:ring focus:ring-indigo-200 focus:ring-opacity-50"
                    />
                    <span className="ml-2 text-sm text-gray-700">Enable</span>
                  </label>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Custom Tax Provisions
                  </label>
                  <textarea
                    rows={4}
                    value={selectedStructure.taxConsiderations.customProvisions}
                    onChange={(e) => setSelectedStructure({
                      ...selectedStructure,
                      taxConsiderations: {
                        ...selectedStructure.taxConsiderations,
                        customProvisions: e.target.value
                      }
                    })}
                    className="block w-full border-gray-300 rounded-md shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                    placeholder="Enter any custom tax provisions or special considerations..."
                  />
                </div>
              </div>

              <div className="bg-yellow-50 border border-yellow-200 rounded-md p-4">
                <div className="flex">
                  <ExclamationTriangleIcon className="h-5 w-5 text-yellow-400" />
                  <div className="ml-3">
                    <h6 className="text-sm font-medium text-yellow-800">Tax Advice Required</h6>
                    <p className="text-sm text-yellow-700 mt-1">
                      Tax elections and provisions should be reviewed by qualified tax advisors. 
                      These settings affect how carried interest is reported and taxed.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
          {error}
        </div>
      )}

      <div className="flex justify-between items-center">
        <div>
          <h2 className="text-xl font-semibold text-gray-900">Carried Interest Configuration</h2>
          <p className="text-sm text-gray-600 mt-1">
            Configure carried interest structures, waterfall distributions, vesting schedules, and tax provisions.
          </p>
        </div>
        <button
          onClick={() => {
            setSelectedStructure(createNewStructure());
            setShowNewStructure(true);
          }}
          className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700"
        >
          <PlusIcon className="h-4 w-4 mr-2" />
          New Structure
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Structure List */}
        <div className="lg:col-span-1">
          <div className="bg-white border border-gray-200 rounded-lg">
            <div className="px-4 py-3 border-b border-gray-200">
              <h3 className="text-sm font-medium text-gray-900">Carried Interest Structures</h3>
            </div>
            <div className="divide-y divide-gray-200 max-h-96 overflow-y-auto">
              {carryStructures.map((structure) => (
                <div
                  key={structure.id}
                  onClick={() => {
                    setSelectedStructure(structure);
                    setShowNewStructure(false);
                  }}
                  className={`p-4 cursor-pointer hover:bg-gray-50 ${
                    selectedStructure?.id === structure.id ? 'bg-indigo-50 border-r-2 border-indigo-500' : ''
                  }`}
                >
                  <div className="flex justify-between items-start">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate">{structure.name}</p>
                      <p className="text-sm text-gray-500 truncate">{structure.fundName}</p>
                      <div className="flex items-center mt-2 space-x-4">
                        <div className="flex items-center">
                          <TrendingUpIcon className="h-4 w-4 text-green-500 mr-1" />
                          <span className="text-xs text-gray-600">{formatPercentage(structure.carryRate)}</span>
                        </div>
                        <div className="flex items-center">
                          <ChartBarIcon className="h-4 w-4 text-blue-500 mr-1" />
                          <span className="text-xs text-gray-600">{formatPercentage(structure.hurdleRate)}</span>
                        </div>
                      </div>
                      <div className="flex items-center mt-1">
                        <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                          structure.isActive ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'
                        }`}>
                          {structure.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
              {carryStructures.length === 0 && (
                <div className="p-4 text-center text-gray-500">
                  <TrendingUpIcon className="h-8 w-8 mx-auto mb-2 text-gray-400" />
                  <p className="text-sm">No carry structures configured</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Structure Editor */}
        <div className="lg:col-span-2">
          {selectedStructure ? (
            renderStructureEditor()
          ) : (
            <div className="bg-white border border-gray-200 rounded-lg p-12 text-center">
              <TrendingUpIcon className="h-12 w-12 text-gray-400 mx-auto mb-4" />
              <h3 className="text-lg font-medium text-gray-900 mb-2">Carried Interest Configuration</h3>
              <p className="text-gray-600 mb-6">
                Select a carried interest structure to edit or create a new one to get started.
              </p>
              <button
                onClick={() => {
                  setSelectedStructure(createNewStructure());
                  setShowNewStructure(true);
                }}
                className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700"
              >
                <PlusIcon className="h-4 w-4 mr-2" />
                Create New Structure
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CarriedInterestConfiguration;
