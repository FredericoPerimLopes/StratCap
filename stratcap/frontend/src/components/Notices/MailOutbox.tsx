// Outbox / Sent mail: every email the app wrote, whether it was sent, held or failed, with the
// rendered message and a way to send it again. For admins and managers.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, Paper, Table, TableBody,
  TableCell, TableContainer, TableHead, TablePagination, TableRow, ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import { MAIL_STATUS, MailStatus, noticeAPI, saveBlob } from '../../services/noticeApi';
import { errorText } from '../CreditFacility/creditShared';

const KIND_LABELS: Record<string, string> = {
  capital_call: 'Capital call notice',
  distribution: 'Distribution notice',
  reminder: 'Payment reminder',
  password_reset: 'Password reset',
};
const FILTERS: Array<[string, string]> = [
  ['', 'All'], ['sent', 'Sent'], ['outboxed', 'In outbox'], ['failed', 'Failed'], ['no_address', 'No email'], ['queued', 'Queued'],
];
const when = (value?: string | null) =>
  value ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '-';
const statusChip = (status: MailStatus) => (
  <Tooltip title={MAIL_STATUS[status]?.hint ?? ''}>
    <Chip size="small" color={MAIL_STATUS[status]?.color ?? 'default'} label={MAIL_STATUS[status]?.label ?? status} />
  </Tooltip>
);

const MessageDialog: React.FC<{ id: number; onClose: () => void; onResend: (id: number) => void; busy: boolean }> = ({ id, onClose, onResend, busy }) => {
  const [message, setMessage] = useState<any>();
  const [error, setError] = useState('');
  const [view, setView] = useState<'html' | 'text'>('html');

  useEffect(() => {
    noticeAPI.message(id).then(({ data }) => setMessage(data.data)).catch((e) => setError(errorText(e)));
  }, [id]);

  const download = async (attachment: { id: number; filename: string }) => {
    try {
      saveBlob((await noticeAPI.attachment(id, attachment.id)).data, attachment.filename);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>{message ? message.subject : 'Message'}</DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {!message && !error && <LinearProgress />}
        {message && (
          <>
            <Box display="flex" flexWrap="wrap" gap={3} sx={{ mb: 2 }}>
              <Box>
                <Typography variant="caption" color="textSecondary">To</Typography>
                <Typography id="mail-to">{message.toAddress ? `${message.toName ? `${message.toName} ` : ''}<${message.toAddress}>` : 'No address on file'}</Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="textSecondary">Status</Typography>
                <Box>{statusChip(message.status)}</Box>
              </Box>
              <Box>
                <Typography variant="caption" color="textSecondary">Written</Typography>
                <Typography>{when(message.createdAt)}</Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="textSecondary">Sent</Typography>
                <Typography>{when(message.sentAt)}</Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="textSecondary">Attempts</Typography>
                <Typography>{message.attempts}</Typography>
              </Box>
            </Box>
            {message.lastError && <Alert severity="error" sx={{ mb: 2 }}>Last attempt: {message.lastError}</Alert>}
            <ToggleButtonGroup size="small" exclusive value={view} onChange={(_e, value) => value && setView(value)} sx={{ mb: 1 }}>
              <ToggleButton value="html">Formatted</ToggleButton>
              <ToggleButton value="text">Plain text</ToggleButton>
            </ToggleButtonGroup>
            {view === 'html' ? (
              // sandbox with no permissions: the stored HTML is shown, never run.
              <iframe title="Rendered message" id="mail-rendered" sandbox="" srcDoc={message.html}
                style={{ width: '100%', height: 420, border: '1px solid #cbd2d9', borderRadius: 4, background: '#fff' }} />
            ) : (
              <Paper variant="outlined" sx={{ p: 2, whiteSpace: 'pre-wrap', fontFamily: 'monospace', fontSize: 13 }}>{message.text}</Paper>
            )}
            {message.attachments?.length > 0 && (
              <Box sx={{ mt: 2 }}>
                <Typography variant="subtitle2">Attachments</Typography>
                {message.attachments.map((attachment: any) => (
                  <Button key={attachment.id} size="small" onClick={() => download(attachment)}>
                    {attachment.filename} ({Math.ceil(attachment.size / 1024)} KB)
                  </Button>
                ))}
              </Box>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        {message && <Button disabled={busy} onClick={() => onResend(message.id)}>Resend</Button>}
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
};

const MailOutbox: React.FC = () => {
  const { enqueueSnackbar } = useSnackbar();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<any>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<number>();
  const limit = 25;

  const reload = useCallback(async () => {
    try {
      setResult((await noticeAPI.mail({ status: status || undefined, page: page + 1, limit })).data.data);
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [status, page]);

  useEffect(() => {
    reload();
  }, [reload]);

  const resend = async (id: number) => {
    setBusy(true);
    setNotice('');
    try {
      const { message, note } = (await noticeAPI.resend(id)).data.data;
      if (message.status === 'sent') enqueueSnackbar(note, { variant: 'success' });
      else setNotice(note);
      setOpen(undefined);
      await reload();
    } catch (e) {
      setNotice(errorText(e));
    }
    setBusy(false);
  };

  const sendHeld = async () => {
    setBusy(true);
    try {
      const { queued } = (await noticeAPI.sendHeld()).data.data;
      enqueueSnackbar(`Sending ${queued} held message${queued === 1 ? '' : 's'}`, { variant: 'success' });
      setTimeout(reload, 2000);
    } catch (e) {
      setNotice(errorText(e));
    }
    setBusy(false);
  };

  if (error) return <Alert severity="error">{error}</Alert>;
  if (!result) return <LinearProgress />;

  const counts: Record<string, number> = result.counts || {};
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="flex-start" flexWrap="wrap" gap={2} sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h4" component="h1">Outbox &amp; Sent Mail</Typography>
          <Typography color="textSecondary">Investor notices, payment reminders and password reset emails.</Typography>
        </Box>
        {result.transport === 'smtp' && (counts.outboxed ?? 0) > 0 && (
          <Button variant="contained" disabled={busy} onClick={sendHeld}>Send {counts.outboxed} held</Button>
        )}
      </Box>

      {result.transport === 'outbox' ? (
        <Alert severity="warning" sx={{ mb: 2 }} id="mail-transport">
          Mail is not set up, so nothing is emailed: every message is held here. Set SMTP_HOST (with SMTP_PORT, SMTP_USER,
          SMTP_PASS, SMTP_FROM and SMTP_SECURE) on the server, then send what is held.
        </Alert>
      ) : (
        <Alert severity="info" sx={{ mb: 2 }} id="mail-transport">
          Sending through {result.host}:{result.port} as {result.from}. A failed message is retried three times, after 1, 5 and 30 minutes.
        </Alert>
      )}
      {notice && <Alert severity="warning" onClose={() => setNotice('')} sx={{ mb: 2 }}>{notice}</Alert>}

      <ToggleButtonGroup size="small" exclusive value={status} sx={{ mb: 2, flexWrap: 'wrap' }}
        onChange={(_e, value) => { if (value !== null) { setStatus(value); setPage(0); } }}>
        {FILTERS.map(([value, label]) => (
          <ToggleButton key={value} value={value}>{label} ({value ? counts[value] ?? 0 : total})</ToggleButton>
        ))}
      </ToggleButtonGroup>

      <TableContainer component={Paper}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Written</TableCell>
              <TableCell>Type</TableCell>
              <TableCell>To</TableCell>
              <TableCell>Subject</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Sent</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {result.messages.length === 0 && (
              <TableRow><TableCell colSpan={7} align="center">No messages</TableCell></TableRow>
            )}
            {result.messages.map((message: any) => (
              <TableRow key={message.id} hover>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{when(message.createdAt)}</TableCell>
                <TableCell>
                  {KIND_LABELS[message.kind] ?? message.kind}
                  {message.capitalActivity && (
                    <Typography variant="caption" color="textSecondary" display="block">
                      {message.capitalActivity.eventNumber}{message.fund ? ` · ${message.fund.code}` : ''}
                    </Typography>
                  )}
                </TableCell>
                <TableCell>
                  {message.investorEntity?.name ?? message.toName ?? ''}
                  <Typography variant="caption" color={message.toAddress ? 'textSecondary' : 'error'} display="block">
                    {message.toAddress ?? 'No address on file'}
                  </Typography>
                </TableCell>
                <TableCell>{message.subject}</TableCell>
                <TableCell>
                  {statusChip(message.status)}
                  {message.status === 'failed' && (
                    <Typography variant="caption" color="error" display="block">{message.lastError}</Typography>
                  )}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{when(message.sentAt)}</TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  <Button size="small" onClick={() => setOpen(message.id)}>View</Button>
                  <Button size="small" disabled={busy || message.status === 'sending'} onClick={() => resend(message.id)}>Resend</Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <TablePagination component="div" rowsPerPageOptions={[limit]} rowsPerPage={limit} page={page}
          count={result.pagination.total} onPageChange={(_e, next) => setPage(next)} />
      </TableContainer>

      {open !== undefined && <MessageDialog id={open} busy={busy} onClose={() => setOpen(undefined)} onResend={resend} />}
    </Box>
  );
};

export default MailOutbox;
