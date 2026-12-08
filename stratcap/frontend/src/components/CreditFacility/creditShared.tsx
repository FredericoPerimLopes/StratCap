// What the facility detail, drawdown and paydown pages have in common.
import React, { useCallback, useEffect, useState } from 'react';
import { Box, Card, CardContent, Typography } from '@mui/material';
import api from '../../services/api';
import { formatCurrency } from '../../utils/formatters';

export interface Facility {
  id: number;
  facilityName: string;
  lender: string;
  facilityStatus: 'active' | 'suspended' | 'matured' | 'terminated';
  interestRate: string;
  commitmentFeeRate?: string | null;
  utilizationFeeRate?: string | null;
  effectiveDate: string;
  maturityDate: string;
  fund?: { name: string; code: string };
  upfrontFees?: { date: string; reason: 'close' | 'increase'; basis: string; rate: string; amount: string }[];
}

export interface Position {
  asOf: string;
  totalCommitment: string;
  outstandingBalance: string;
  availableAmount: string;
  interestDue: string;
  feesDue: string;
  totalOwed: string;
  lastActivityDate: string | null;
  allocation?: { fees: string; interest: string; principal: string };
}

export const money = (value: string | number) => formatCurrency(Number(value));

// Dates are stored as UTC midnight; formatting them in local time can show the day before.
export const formatDay = (value?: string | null) =>
  value ? new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' }).format(new Date(value)) : '-';

export const today = () => new Date().toISOString().slice(0, 10);

export const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong');

export function useFacility(id?: string) {
  const [facility, setFacility] = useState<Facility>();
  const [position, setPosition] = useState<Position>();
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    try {
      const [facilityResponse, positionResponse] = await Promise.all([
        api.get(`/credit-facilities/${id}`),
        api.get(`/credit-facilities/${id}/position`),
      ]);
      setFacility(facilityResponse.data.data);
      setPosition(positionResponse.data.data);
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [id]);

  useEffect(() => {
    reload();
  }, [reload]);

  return { facility, position, error, reload };
}

export const Figures: React.FC<{ items: [string, string][] }> = ({ items }) => (
  <Box display="flex" flexWrap="wrap" gap={2} sx={{ mb: 3 }}>
    {items.map(([label, value]) => (
      <Card key={label} sx={{ flex: '1 1 160px' }}>
        <CardContent>
          <Typography variant="body2" color="textSecondary" gutterBottom>
            {label}
          </Typography>
          <Typography variant="h6">{value}</Typography>
        </CardContent>
      </Card>
    ))}
  </Box>
);
