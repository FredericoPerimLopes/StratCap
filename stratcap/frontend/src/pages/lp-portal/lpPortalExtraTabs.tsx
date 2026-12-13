import React from 'react';
import { Alert } from '@mui/material';
import { useAppSelector } from '../../hooks/redux';
import { isInvestorUser } from '../../store/slices/authSlice';
import SubscriptionsTab from './SubscriptionsTab';
import NoticePreferencesTab from './NoticePreferencesTab';
import LpWireInstructionsPanel from '../banking/LpWireInstructionsPanel';

/** The LP endpoints only answer investor logins; GP staff previewing the portal manage wires elsewhere. */
const WireInstructionsTab: React.FC = () => {
  const user = useAppSelector((state) => state.auth.user);
  if (!isInvestorUser(user)) {
    return (
      <Alert severity="info">
        Investors see their wire instructions and change requests here. GP staff manage them under Banking &amp; Payments.
      </Alert>
    );
  }
  return <LpWireInstructionsPanel />;
};

export interface LpPortalExtraTab {
  key: string;
  label: string;
  render: (ctx: { investorEntityId?: number; currency: string }) => React.ReactNode;
}

/** Tabs appended after the built-in LP portal tabs. Add new panels here, in display order. */
export const LP_PORTAL_EXTRA_TABS: LpPortalExtraTab[] = [
  { key: 'subscriptions', label: 'Subscriptions', render: ({ investorEntityId }) => <SubscriptionsTab investorEntityId={investorEntityId} /> },
  { key: 'notice-preferences', label: 'Notice Preferences', render: ({ investorEntityId }) => <NoticePreferencesTab investorEntityId={investorEntityId} /> },
  { key: 'wire-instructions', label: 'Wire Instructions', render: () => <WireInstructionsTab /> },
];
