import React, { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { Alert, Box, FormControl, InputLabel, MenuItem, Paper, Select, Tab, Tabs, Typography } from '@mui/material';
import { RootState } from '../../store/store';
import { fundAPI } from '../../services/api';
import { asList } from '../../utils/apiData';
import ReconciliationTab from './ReconciliationTab';
import AccountingExportTab from './AccountingExportTab';

const FINANCE_ROLES = ['admin', 'manager', 'analyst'];

interface FundOption {
  id: number;
  name: string;
  code?: string;
}

const TreasuryPage: React.FC = () => {
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const canEdit = role === 'admin' || role === 'manager';
  const [funds, setFunds] = useState<FundOption[]>([]);
  const [fundId, setFundId] = useState<number | ''>('');
  const [tab, setTab] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => {
        const list = asList<FundOption>(res.data);
        setFunds(list);
        if (list.length) setFundId(list[0].id);
      })
      .catch(() => setError('Could not load funds'));
  }, []);

  if (!role || !FINANCE_ROLES.includes(role)) {
    return (
      <Box sx={{ p: 3 }}>
        <Alert severity="info">Treasury is available to GP finance roles only.</Alert>
      </Box>
    );
  }

  return (
    <Box sx={{ p: 3 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 2, mb: 2 }}>
        <Box>
          <Typography variant="h4" component="h1">
            Treasury
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Bank statement reconciliation against capital calls and payments, and journal export to the books of record.
          </Typography>
        </Box>
        <FormControl size="small" sx={{ minWidth: 260 }}>
          <InputLabel id="treasury-fund-label">Fund</InputLabel>
          <Select
            labelId="treasury-fund-label"
            label="Fund"
            value={fundId}
            onChange={(e) => setFundId(Number(e.target.value))}
          >
            {funds.map((f) => (
              <MenuItem key={f.id} value={f.id}>
                {f.code ? `${f.code} · ${f.name}` : f.name}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      </Box>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {!canEdit && <Alert severity="info" sx={{ mb: 2 }}>Read-only: matching, imports and exports need the admin or manager role.</Alert>}
      <Paper sx={{ mb: 2 }}>
        <Tabs value={tab} onChange={(_, v) => setTab(v)} aria-label="Treasury sections">
          <Tab label="Bank reconciliation" />
          <Tab label="Accounting export" />
        </Tabs>
      </Paper>
      {fundId === '' ? (
        <Alert severity="info">Select a fund.</Alert>
      ) : tab === 0 ? (
        <ReconciliationTab fundId={fundId} canEdit={canEdit} />
      ) : (
        <AccountingExportTab fundId={fundId} canEdit={canEdit} />
      )}
    </Box>
  );
};

export default TreasuryPage;
