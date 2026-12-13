import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  FormControlLabel,
  FormGroup,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { ApprovalPolicyView, governanceAPI, PolicyUpdate } from '../../services/governanceApi';
import { apiErrorMessage } from '../../utils/apiData';
import { actionLabel } from './governanceFormat';

const ROLE_CHOICES = ['admin', 'manager', 'analyst'];

interface Draft {
  enabled: boolean;
  thresholdAmount: string;
  approverRoles: string[];
  requiredApprovals: string;
  expiryHours: string;
}

const draftOf = (p: ApprovalPolicyView): Draft => ({
  enabled: p.enabled,
  thresholdAmount: p.thresholdAmount ?? '',
  approverRoles: p.approverRoles,
  requiredApprovals: String(p.requiredApprovals),
  expiryHours: String(p.expiryHours),
});

const PoliciesTab: React.FC = () => {
  const [policies, setPolicies] = useState<ApprovalPolicyView[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const rows = await governanceAPI.policies();
      setPolicies(rows);
      setDrafts(Object.fromEntries(rows.map((p) => [p.actionType, draftOf(p)])));
    } catch (e) {
      setError(apiErrorMessage(e, 'Failed to load policies'));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const patch = (key: string, change: Partial<Draft>) =>
    setDrafts((prev) => ({ ...prev, [key]: { ...prev[key], ...change } }));

  const save = async (policy: ApprovalPolicyView) => {
    const d = drafts[policy.actionType];
    const update: PolicyUpdate = {
      enabled: d.enabled,
      thresholdAmount: d.thresholdAmount.trim() === '' ? null : d.thresholdAmount.trim(),
      approverRoles: d.approverRoles,
      requiredApprovals: Number(d.requiredApprovals),
      expiryHours: Number(d.expiryHours),
    };
    setSaving(policy.actionType);
    setError(null);
    setMessage(null);
    try {
      await governanceAPI.updatePolicy(policy.actionType, update);
      setMessage(`Policy "${actionLabel(policy.actionType)}" saved (change recorded in the audit log).`);
      await load();
    } catch (e) {
      setError(apiErrorMessage(e, 'Failed to save policy'));
    } finally {
      setSaving(null);
    }
  };

  return (
    <Card>
      <CardContent>
        <Typography variant="h6" gutterBottom>Approval policies</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          When a policy is on, the action needs a second user holding one of the approver roles. Amounts below the
          threshold run immediately; leave the threshold empty to require approval for every amount.
        </Typography>
        {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
        {message && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setMessage(null)}>{message}</Alert>}
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Action</TableCell>
                <TableCell>On</TableCell>
                <TableCell>Threshold</TableCell>
                <TableCell>Approver roles</TableCell>
                <TableCell>Approvals</TableCell>
                <TableCell>Expiry (h)</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {policies.map((p) => {
                const d = drafts[p.actionType];
                if (!d) return null;
                return (
                  <TableRow key={p.actionType}>
                    <TableCell>
                      <Typography variant="body2" fontWeight={600}>{actionLabel(p.actionType)}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {p.coversActions.map(actionLabel).join(', ')}
                      </Typography>
                      {p.mandatory && <Chip size="small" label="mandatory" sx={{ ml: 1 }} />}
                    </TableCell>
                    <TableCell>
                      <Tooltip title={p.mandatory ? 'Mandatory four-eyes policy' : ''}>
                        <span>
                          <Switch
                            checked={d.enabled}
                            disabled={p.mandatory}
                            onChange={(e) => patch(p.actionType, { enabled: e.target.checked })}
                            inputProps={{ 'aria-label': `Enable ${actionLabel(p.actionType)}` }}
                          />
                        </span>
                      </Tooltip>
                    </TableCell>
                    <TableCell>
                      <TextField
                        size="small"
                        placeholder="all amounts"
                        value={d.thresholdAmount}
                        disabled={p.mandatory}
                        onChange={(e) => patch(p.actionType, { thresholdAmount: e.target.value })}
                        inputProps={{ inputMode: 'decimal', 'aria-label': 'Threshold amount' }}
                        sx={{ width: 140 }}
                      />
                    </TableCell>
                    <TableCell>
                      <FormGroup row>
                        {ROLE_CHOICES.map((role) => (
                          <FormControlLabel
                            key={role}
                            label={role}
                            control={
                              <Checkbox
                                size="small"
                                checked={d.approverRoles.includes(role)}
                                onChange={(e) => patch(p.actionType, {
                                  approverRoles: e.target.checked
                                    ? [...d.approverRoles, role]
                                    : d.approverRoles.filter((r) => r !== role),
                                })}
                              />
                            }
                          />
                        ))}
                      </FormGroup>
                    </TableCell>
                    <TableCell>
                      <TextField
                        size="small"
                        type="number"
                        value={d.requiredApprovals}
                        onChange={(e) => patch(p.actionType, { requiredApprovals: e.target.value })}
                        inputProps={{ min: 1, max: 5, 'aria-label': 'Required approvals' }}
                        sx={{ width: 80 }}
                      />
                    </TableCell>
                    <TableCell>
                      <TextField
                        size="small"
                        type="number"
                        value={d.expiryHours}
                        onChange={(e) => patch(p.actionType, { expiryHours: e.target.value })}
                        inputProps={{ min: 1, max: 720, 'aria-label': 'Expiry hours' }}
                        sx={{ width: 90 }}
                      />
                    </TableCell>
                    <TableCell>
                      <Stack direction="row">
                        <Button
                          size="small"
                          variant="contained"
                          disabled={saving === p.actionType || d.approverRoles.length === 0}
                          onClick={() => save(p)}
                        >
                          Save
                        </Button>
                      </Stack>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      </CardContent>
    </Card>
  );
};

export default PoliciesTab;
