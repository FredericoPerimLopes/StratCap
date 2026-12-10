import React from 'react';
import { CalculatorIcon } from '@heroicons/react/24/outline';

export interface TrailSource {
  label: string;
  amount?: string;
  date?: string;
}

export interface TrailStep {
  label: string;
  formula: string;
  result: string | number;
  sources?: TrailSource[];
}

export interface CalculationTrailData {
  headline: string;
  inputs?: Record<string, any>;
  steps: TrailStep[];
}

const formatAmount = (value: string | number): string => {
  const parsed = typeof value === 'number' ? value : parseFloat(value);
  if (Number.isFinite(parsed)) {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(parsed);
  }
  return String(value);
};

const looksLikeMoney = (label: string): boolean => {
  const moneySteps = ['basis', 'gross', 'net', 'offset', 'waiver', 'returns', 'preferred', 'excess', 'carried', 'fee', 'total', 'portfolio', 'uninvested', 'liquidation'];
  return moneySteps.some((word) => label.toLowerCase().includes(word));
};

/**
 * Renders the working behind a calculation: each step's formula, operands and
 * result, with the records the numbers were built from. The trail is stored
 * by the backend on the calculation record (metadata.trail).
 */
const CalculationTrail: React.FC<{ trail: CalculationTrailData }> = ({ trail }) => {
  if (!trail || !Array.isArray(trail.steps)) {
    return (
      <div className="text-sm text-gray-500">
        This calculation was recorded before trails were stored, so its working is not available.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start">
        <CalculatorIcon className="h-5 w-5 text-indigo-500 mt-0.5 mr-2 flex-shrink-0" />
        <p className="text-sm font-medium text-gray-900">{trail.headline}</p>
      </div>

      <ol className="space-y-3">
        {trail.steps.map((step, index) => (
          <li key={index} className="border border-gray-200 rounded-md p-3 bg-gray-50">
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-sm font-medium text-gray-900">
                {index + 1}. {step.label}
              </span>
              <span className={`text-sm font-semibold ${looksLikeMoney(step.label) ? 'text-gray-900' : 'text-indigo-600'}`}>
                {looksLikeMoney(step.label) && typeof step.result === 'string' && step.result.indexOf('.') >= 0
                  ? formatAmount(step.result)
                  : String(step.result)}
              </span>
            </div>
            <p className="mt-1 text-xs text-gray-500 font-mono break-words">{step.formula}</p>
            {step.sources && step.sources.length > 0 && (
              <div className="mt-2 border-t border-gray-200 pt-2">
                <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Built from</p>
                <ul className="mt-1 space-y-1">
                  {step.sources.map((source, i) => (
                    <li key={i} className="text-xs text-gray-600 flex justify-between gap-4">
                      <span>{source.label}{source.date ? ` · ${source.date}` : ''}</span>
                      {source.amount !== undefined && <span className="font-mono">{formatAmount(source.amount)}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
};

export default CalculationTrail;
