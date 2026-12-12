import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Box, Tab, Tabs } from '@mui/material';

const TABS = [
  { label: 'Journal Entries History', path: '/general-ledger/journal-entries' },
  { label: 'New Journal Entry', path: '/general-ledger/journal-entries/new' },
  { label: 'Trial Balance', path: '/general-ledger/trial-balance' },
];

/** Shared navigation across the General Ledger screens. */
const GeneralLedgerTabs: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const path = location.pathname.replace(/\/$/, '');
  const exact = TABS.findIndex((t) => t.path === path);
  // An existing entry (/journal-entries/:id/edit) belongs to the history tab.
  const value = exact >= 0 ? exact : path.startsWith('/general-ledger/journal-entries') ? 0 : false;

  return (
    <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 3 }}>
      <Tabs value={value} onChange={(_, i: number) => navigate(TABS[i].path)} aria-label="General ledger sections">
        {TABS.map((t) => (
          <Tab key={t.path} label={t.label} />
        ))}
      </Tabs>
    </Box>
  );
};

export default GeneralLedgerTabs;
