import React, { useState } from 'react';
import { useSelector } from 'react-redux';
import { Alert, Box, Paper, Tab, Tabs, Typography } from '@mui/material';
import { RootState } from '../../store/store';
import ApprovalsTab from './ApprovalsTab';
import PoliciesTab from './PoliciesTab';
import AuditLogTab from './AuditLogTab';

const APPROVAL_ROLES = ['admin', 'manager', 'analyst'];

const GovernancePage: React.FC = () => {
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const isAdmin = role === 'admin';
  const tabs = [
    { key: 'approvals', label: 'Approvals', visible: !!role && APPROVAL_ROLES.includes(role) },
    { key: 'policies', label: 'Policies', visible: isAdmin },
    { key: 'audit', label: 'Audit log', visible: isAdmin },
  ].filter((t) => t.visible);
  const [tab, setTab] = useState(0);
  const current = tabs[tab]?.key;

  return (
    <Box sx={{ p: 3 }}>
      <Typography variant="h4" component="h1" gutterBottom>
        Governance
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Four-eyes approvals for money-moving actions and the tamper-evident audit trail.
      </Typography>
      {tabs.length === 0 ? (
        <Alert severity="info">Your role has no governance functions.</Alert>
      ) : (
        <Paper sx={{ mb: 2 }}>
          <Tabs value={tab} onChange={(_, v) => setTab(v)} aria-label="Governance sections">
            {tabs.map((t) => (
              <Tab key={t.key} label={t.label} />
            ))}
          </Tabs>
        </Paper>
      )}
      {current === 'approvals' && <ApprovalsTab />}
      {current === 'policies' && <PoliciesTab />}
      {current === 'audit' && <AuditLogTab />}
    </Box>
  );
};

export default GovernancePage;
