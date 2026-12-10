// User administration: who has an account, who is waiting for approval, each person's role and
// last sign-in. For administrators.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Card, Chip, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, LinearProgress,
  MenuItem, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, ToggleButton, ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import { useAppSelector } from '../../hooks/redux';
import { adminUsersAPI, AdminUser, hasRole, Role, ROLES } from '../../services/accessApi';
import { formatWhen, usePreferences } from './auditFormat';

const ROLE_HINTS: Record<Role, string> = {
  admin: 'Everything a manager can do, plus users and system settings',
  manager: 'Approves, posts, completes, cancels and deletes',
  analyst: 'Creates drafts and runs calculations',
  viewer: 'Reads only',
};
const STATUS_COLORS = { active: 'success', pending: 'warning', disabled: 'default' } as const;
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong');
const nameOf = (user: AdminUser) => `${user.firstName} ${user.lastName}`.trim() || user.email;

type StatusFilter = 'all' | AdminUser['status'];

interface Confirmation {
  title: string;
  text: string;
  action: string;
  run: () => Promise<unknown>;
  done: string;
}

const Users: React.FC = () => {
  const me = useAppSelector((state) => state.auth.user);
  const { enqueueSnackbar } = useSnackbar();
  const { dateFormat } = usePreferences();
  const [users, setUsers] = useState<AdminUser[]>();
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [busy, setBusy] = useState(false);
  const [approving, setApproving] = useState<AdminUser>();
  const [approveRole, setApproveRole] = useState<Role>('viewer');
  const [confirming, setConfirming] = useState<Confirmation>();
  const isAdmin = hasRole(me?.role, 'admin');

  const reload = useCallback(async () => {
    try {
      setUsers(await adminUsersAPI.list());
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    if (isAdmin) reload();
  }, [isAdmin, reload]);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      const result = await action();
      enqueueSnackbar(typeof result === 'string' ? result : done, { variant: 'success' });
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
    await reload();
    setBusy(false);
  };

  if (!isAdmin) {
    return <Alert severity="warning" sx={{ m: 3 }}>Users are managed by administrators.</Alert>;
  }

  const waiting = (users ?? []).filter((user) => user.status === 'pending').length;
  const shown = (users ?? []).filter((user) => filter === 'all' || user.status === filter);

  const confirm = (confirmation: Confirmation) => setConfirming(confirmation);

  return (
    <Box sx={{ p: 3 }}>
      <Typography variant="h4" gutterBottom>Users</Typography>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        A new account cannot sign in until an administrator approves it. One active administrator always remains.
      </Typography>

      {waiting > 0 && (
        <Alert severity="info" sx={{ mb: 2 }} data-testid="users-waiting">
          {waiting === 1 ? '1 account is' : `${waiting} accounts are`} waiting for approval.
        </Alert>
      )}
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}

      <ToggleButtonGroup
        size="small" exclusive value={filter} sx={{ mb: 2 }}
        onChange={(_event, value: StatusFilter | null) => value && setFilter(value)}
      >
        <ToggleButton value="all">All</ToggleButton>
        <ToggleButton value="pending">Waiting for approval</ToggleButton>
        <ToggleButton value="active">Active</ToggleButton>
        <ToggleButton value="disabled">Disabled</ToggleButton>
      </ToggleButtonGroup>

      <Card>
        {!users && !error && <LinearProgress />}
        <TableContainer>
          <Table size="small" data-testid="users-table">
            <TableHead>
              <TableRow>
                <TableCell>Name</TableCell>
                <TableCell>Email</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Role</TableCell>
                <TableCell>Last sign-in</TableCell>
                <TableCell>Registered</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {shown.map((user) => (
                <TableRow key={user.id} hover data-testid={`user-row-${user.email}`}>
                  <TableCell>
                    {nameOf(user)}
                    {user.id === me?.id && <Chip size="small" label="You" sx={{ ml: 1 }} />}
                  </TableCell>
                  <TableCell>{user.email}</TableCell>
                  <TableCell>
                    <Chip size="small" color={STATUS_COLORS[user.status]} label={user.status === 'pending' ? 'waiting for approval' : user.status} />
                    {user.mfaEnabled && <Chip size="small" variant="outlined" label="two-step" sx={{ ml: 1 }} />}
                  </TableCell>
                  <TableCell sx={{ minWidth: 140 }}>
                    {user.status === 'pending' ? (
                      <Typography variant="body2" color="text.secondary">Chosen on approval</Typography>
                    ) : (
                      <TextField
                        select fullWidth size="small" variant="standard" value={user.role} disabled={busy}
                        slotProps={{ htmlInput: { 'aria-label': `Role of ${user.email}` } }}
                        onChange={(event) => {
                          const role = event.target.value as Role;
                          run(() => adminUsersAPI.setRole(user.id, role), `${nameOf(user)} is now ${role === 'admin' || role === 'analyst' ? 'an' : 'a'} ${role}`);
                        }}
                      >
                        {ROLES.map((role) => <MenuItem key={role} value={role}>{role}</MenuItem>)}
                      </TextField>
                    )}
                  </TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatWhen(user.lastLogin, dateFormat)}</TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatWhen(user.createdAt, dateFormat)}</TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    {user.status === 'pending' && (
                      <Button size="small" variant="contained" disabled={busy} onClick={() => { setApproveRole('viewer'); setApproving(user); }}>
                        Approve
                      </Button>
                    )}
                    {user.status === 'disabled' && (
                      <Button size="small" disabled={busy} onClick={() => run(() => adminUsersAPI.enable(user.id), `${nameOf(user)} can sign in again`)}>
                        Enable
                      </Button>
                    )}
                    {user.status !== 'disabled' && user.id !== me?.id && (
                      <Button
                        size="small" color="error" disabled={busy}
                        onClick={() => confirm({
                          title: user.status === 'pending' ? `Decline ${user.email}?` : `Disable ${user.email}?`,
                          text: user.status === 'pending'
                            ? 'The registration is turned down. The account stays in the list as disabled and can be enabled later.'
                            : 'They are signed out at their next request and cannot sign in until the account is enabled again.',
                          action: user.status === 'pending' ? 'Decline' : 'Disable',
                          run: () => adminUsersAPI.disable(user.id),
                          done: `${nameOf(user)} can no longer sign in`,
                        })}
                      >
                        {user.status === 'pending' ? 'Decline' : 'Disable'}
                      </Button>
                    )}
                    {user.status === 'active' && (
                      <Button
                        size="small" disabled={busy}
                        onClick={() => confirm({
                          title: `Send ${user.email} a password reset?`,
                          text: 'A link to choose a new password is emailed to them. Their current password keeps working until they use it.',
                          action: 'Send reset',
                          run: () => adminUsersAPI.resetPassword(user.id),
                          done: 'Password reset requested',
                        })}
                      >
                        Reset password
                      </Button>
                    )}
                    {user.mfaEnabled && (
                      <Button
                        size="small" disabled={busy}
                        onClick={() => confirm({
                          title: `Turn off two-step sign-in for ${user.email}?`,
                          text: 'For someone who lost their authenticator. They sign in with the password alone and can enrol again.',
                          action: 'Turn off',
                          run: () => adminUsersAPI.resetTwoStep(user.id),
                          done: 'Two-step sign-in turned off',
                        })}
                      >
                        Reset two-step
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {users && shown.length === 0 && (
                <TableRow><TableCell colSpan={7} align="center" sx={{ py: 4, color: 'text.secondary' }}>No accounts here.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
      </Card>

      <Dialog open={Boolean(approving)} onClose={() => setApproving(undefined)} maxWidth="xs" fullWidth>
        <DialogTitle>Approve {approving?.email}</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            {approving && nameOf(approving)} will be able to sign in. Choose what they may do.
          </DialogContentText>
          <TextField
            select fullWidth label="Role" value={approveRole} helperText={ROLE_HINTS[approveRole]}
            onChange={(event) => setApproveRole(event.target.value as Role)}
            slotProps={{ htmlInput: { 'data-testid': 'approve-role' } }}
          >
            {ROLES.map((role) => <MenuItem key={role} value={role}>{role}</MenuItem>)}
          </TextField>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setApproving(undefined)}>Cancel</Button>
          <Button
            variant="contained" disabled={busy}
            onClick={() => {
              const user = approving!;
              setApproving(undefined);
              run(() => adminUsersAPI.approve(user.id, approveRole), `${nameOf(user)} approved as ${approveRole}`);
            }}
          >
            Approve
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(confirming)} onClose={() => setConfirming(undefined)} maxWidth="xs" fullWidth>
        <DialogTitle>{confirming?.title}</DialogTitle>
        <DialogContent><DialogContentText>{confirming?.text}</DialogContentText></DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirming(undefined)}>Cancel</Button>
          <Button
            variant="contained" disabled={busy}
            onClick={() => {
              const { run: action, done } = confirming!;
              setConfirming(undefined);
              run(action, done);
            }}
          >
            {confirming?.action}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default Users;
