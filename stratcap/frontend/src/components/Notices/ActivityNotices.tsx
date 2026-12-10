// What the capital activity page shows about notices: each investor's notice status, the PDF
// download, the reminder action and the warnings about notices that did not go out.
import React, { useCallback, useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Chip, Link, Tooltip, Typography } from '@mui/material';
import { ActivityNotices, AllocationNotice, MAIL_STATUS, noticeAPI, NoticeBrief, saveBlob } from '../../services/noticeApi';
import { errorText } from '../CreditFacility/creditShared';

const when = (value?: string | null) =>
  value ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const inFlight = (notice?: NoticeBrief | null) => notice?.status === 'queued' || notice?.status === 'sending';

/** The notices of one activity. Reloads when `refreshKey` changes, and while any message is still going out. */
export function useActivityNotices(activityId?: string | number, refreshKey?: unknown) {
  const [notices, setNotices] = useState<ActivityNotices>();
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!activityId) return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    noticeAPI.forActivity(Number(activityId))
      .then(({ data }) => {
        if (!live) return;
        setNotices(data.data);
        if (data.data.allocations.some((a) => inFlight(a.notice) || inFlight(a.lastReminder))) {
          timer = setTimeout(reload, 2500);
        }
      })
      .catch(() => live && setNotices(undefined));
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [activityId, refreshKey, tick, reload]);

  const forAllocation = (allocationId: number): AllocationNotice | undefined =>
    notices?.allocations.find((a) => a.allocationId === allocationId);
  return { notices, forAllocation, reload };
}

const StatusChip: React.FC<{ notice: NoticeBrief; prefix?: string }> = ({ notice, prefix = '' }) => {
  const status = MAIL_STATUS[notice.status];
  const detail = [
    status.hint,
    notice.toAddress && `To ${notice.toAddress}`,
    notice.sentAt ? `Sent ${when(notice.sentAt)}` : `Written ${when(notice.createdAt)}`,
    notice.lastError,
  ].filter(Boolean).join('. ');
  return (
    <Tooltip title={detail}>
      <Chip size="small" variant="outlined" color={status.color} label={`${prefix}${status.label}`} />
    </Tooltip>
  );
};

/** The Notice cell of an allocation row. */
export const NoticeCell: React.FC<{ entry?: AllocationNotice; approved: boolean }> = ({ entry, approved }) => {
  if (!entry) return <>-</>;
  return (
    <Box display="flex" flexDirection="column" alignItems="flex-start" gap={0.5} data-notice-status={entry.notice?.status ?? 'none'}>
      {entry.notice ? <StatusChip notice={entry.notice} /> : <Typography variant="body2" color="textSecondary">{approved ? 'Not written' : 'On approval'}</Typography>}
      {entry.lastReminder && <StatusChip notice={entry.lastReminder} prefix={`Reminder${entry.reminders > 1 ? ` x${entry.reminders}` : ''}: `} />}
      {!entry.email && !entry.notice && <Typography variant="caption" color="error">No contact email</Typography>}
    </Box>
  );
};

export const NoticePdfButton: React.FC<{ activityId: number; allocationId: number; filename: string; onError: (message: string) => void }> = ({
  activityId, allocationId, filename, onError,
}) => {
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      saveBlob((await noticeAPI.pdf(activityId, allocationId)).data, filename);
    } catch (e) {
      onError(`The notice PDF could not be downloaded: ${errorText(e)}`);
    }
    setBusy(false);
  };
  return (
    <Button size="small" disabled={busy} onClick={download} sx={{ whiteSpace: 'nowrap' }} title="Download this investor's notice as a PDF">
      Notice PDF
    </Button>
  );
};

/** Sends a payment reminder to every investor who still owes money on the call. */
export const ReminderButton: React.FC<{ activityId: number; unpaid: number; onDone: (message: string) => void; onError: (message: string) => void }> = ({
  activityId, unpaid, onDone, onError,
}) => {
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!window.confirm(`Send a payment reminder to ${plural(unpaid, 'investor')} with an unpaid or part-paid allocation?`)) return;
    setBusy(true);
    try {
      onDone((await noticeAPI.sendReminders(activityId)).data.data.message);
    } catch (e) {
      onError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <Button variant="outlined" disabled={busy || unpaid === 0} onClick={send}>
      Send reminders
    </Button>
  );
};

/** Standing warnings for an activity whose notices did not all reach an inbox. */
export const NoticeWarnings: React.FC<{ notices?: ActivityNotices; isCall: boolean; canManageMail: boolean }> = ({ notices, isCall, canManageMail }) => {
  if (!notices) return null;
  const written = notices.allocations.filter((a) => a.notice);
  if (written.length === 0) return null;
  const names = (status: string) => written.filter((a) => a.notice?.status === status).map((a) => a.investor ?? `Investor ${a.investorEntityId}`);
  const noAddress = names('no_address');
  const held = names('outboxed');
  const failed = names('failed');
  const lines = [
    held.length > 0 && `Mail is not set up, so ${plural(held.length, 'notice')} ${held.length === 1 ? 'is' : 'are'} held in the outbox and ${held.length === 1 ? 'was' : 'were'} not emailed.`,
    noAddress.length > 0 && `${plural(noAddress.length, 'investor')} had no contact email, so no notice was sent: ${noAddress.join(', ')}. Add an email on the investor page, then resend from the outbox.`,
    failed.length > 0 && `${plural(failed.length, 'notice')} could not be delivered: ${failed.join(', ')}.`,
    isCall && !notices.hasWireInstructions && 'This fund has no wire instructions on file, so the notices do not say where to pay.',
  ].filter(Boolean) as string[];
  if (lines.length === 0) return null;
  return (
    <Alert severity="warning" sx={{ mb: 2 }} data-testid="notice-warnings">
      {lines.map((line) => <div key={line}>{line}</div>)}
      {canManageMail && (
        <Box sx={{ mt: 0.5 }}>
          <Link component={RouterLink} to="/mail">Open Outbox &amp; Sent Mail</Link>
          {isCall && !notices.hasWireInstructions && <> · <Link component={RouterLink} to="/notice-templates">Set wire instructions</Link></>}
        </Box>
      )}
    </Alert>
  );
};
