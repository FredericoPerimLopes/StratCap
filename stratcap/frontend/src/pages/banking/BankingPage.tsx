import React, { useState } from 'react';
import { useSelector } from 'react-redux';
import { Alert, Box, Paper, Tab, Tabs, Typography } from '@mui/material';
import { RootState } from '../../store/store';
import WireInstructionsTab from './WireInstructionsTab';
import PaymentBatchesTab from './PaymentBatchesTab';
import FundBankProfilesTab from './FundBankProfilesTab';

const GP_ROLES = ['admin', 'manager', 'analyst'];

const BankingPage: React.FC = () => {
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const [tab, setTab] = useState(0);

  if (!role || !GP_ROLES.includes(role)) {
    return <Alert severity="warning">Banking and payments are available to GP staff only.</Alert>;
  }
  const canRelease = role === 'admin' || role === 'manager';

  return (
    <Box sx={{ p: 3 }}>
      <Typography variant="h4" gutterBottom>Banking &amp; Payments</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Verified LP wire instructions (callback + four-eyes approval + cooling-off) and approved bank files (NACHA, ISO 20022 pain.001).
      </Typography>
      <Paper sx={{ mb: 2 }}>
        <Tabs value={tab} onChange={(_e, v) => setTab(v)}>
          <Tab label="Wire instructions" />
          <Tab label="Payment batches" />
          <Tab label="Fund bank profiles" />
        </Tabs>
      </Paper>
      {tab === 0 && <WireInstructionsTab canDecide={canRelease} />}
      {tab === 1 && <PaymentBatchesTab canRelease={canRelease} />}
      {tab === 2 && <FundBankProfilesTab isAdmin={role === 'admin'} />}
    </Box>
  );
};

export default BankingPage;
