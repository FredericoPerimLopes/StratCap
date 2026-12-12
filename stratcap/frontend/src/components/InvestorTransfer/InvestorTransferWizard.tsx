import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link as RouterLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  Grid,
  MenuItem,
  Step,
  StepLabel,
  Stepper,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { ArrowBack as BackIcon, Send as SendIcon } from '@mui/icons-material';
import { commitmentAPI, fundAPI, investorAPI, investorTransferAPI, InvestorTransferPayload } from '../../services/api';
import { apiErrorMessage, asList, asRecord, formatDateShort, formatMoney, todayISO, toNumber } from '../../utils/apiData';

const STEPS = ['Parties', 'Transfer Terms', 'Review & Submit'];

const STATUS_COLOR: Record<string, 'default' | 'info' | 'warning' | 'success' | 'error'> = {
  draft: 'default',
  submitted: 'info',
  under_review: 'warning',
  approved: 'success',
  completed: 'success',
  rejected: 'error',
  cancelled: 'default',
};

const EMPTY_FORM = {
  fundId: '',
  commitmentId: '',
  transfereeId: '',
  transferType: 'full' as 'full' | 'partial',
  transferAmount: '',
  transferDate: todayISO(),
  effectiveDate: todayISO(),
  pricePerUnit: '',
  totalConsideration: '',
  transferReason: '',
  notes: '',
};

type Form = typeof EMPTY_FORM;

const cleanAmount = (raw: string) => raw.replace(/[,\s$€£]/g, '');
const validAmount = (raw: string) => /^\d+(\.\d{1,2})?$/.test(cleanAmount(raw)) && Number(cleanAmount(raw)) > 0;

const statusLabel = (s?: string) => (s || '—').replace(/_/g, ' ');

/** Validate one wizard step; returns field → message. */
export const validateTransferStep = (step: number, form: Form, commitmentAmount: number, transferorId?: number): Record<string, string> => {
  const errors: Record<string, string> = {};
  if (step === 0) {
    if (!form.fundId) errors.fundId = 'Select the fund';
    if (!form.commitmentId) errors.commitmentId = 'Select the commitment being transferred';
    if (!form.transfereeId) errors.transfereeId = 'Select the transferee';
    else if (transferorId && Number(form.transfereeId) === transferorId) errors.transfereeId = 'Transferee must differ from the transferor';
  }
  if (step === 1) {
    if (form.transferType === 'partial') {
      if (!validAmount(form.transferAmount)) errors.transferAmount = 'Enter a positive amount (up to 2 decimals)';
      else if (commitmentAmount > 0 && Number(cleanAmount(form.transferAmount)) >= commitmentAmount)
        errors.transferAmount = 'A partial transfer must be less than the full commitment';
    }
    if (!form.transferDate) errors.transferDate = 'Required';
    if (!form.effectiveDate) errors.effectiveDate = 'Required';
    else if (form.transferDate && form.effectiveDate < form.transferDate) errors.effectiveDate = 'Cannot be before the transfer date';
    if (!form.transferReason.trim()) errors.transferReason = 'Give the reason for the transfer';
    else if (form.transferReason.length > 500) errors.transferReason = 'Keep it under 500 characters';
    if (form.pricePerUnit && !validAmount(form.pricePerUnit)) errors.pricePerUnit = 'Enter a positive amount';
    if (form.totalConsideration && !validAmount(form.totalConsideration)) errors.totalConsideration = 'Enter a positive amount';
  }
  return errors;
};

/** Read-only view of a saved transfer with its workflow actions. */
const TransferStatusView: React.FC<{ id: string }> = ({ id }) => {
  const [transfer, setTransfer] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await investorTransferAPI.getById(Number(id));
      setTransfer(asRecord(res.data));
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to load the transfer'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (name: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(name);
    setError(null);
    setMessage(null);
    try {
      await fn();
      setMessage(done);
      await load();
    } catch (err) {
      setError(apiErrorMessage(err, `Failed to ${name} the transfer`));
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
        <CircularProgress />
      </Box>
    );
  }
  if (!transfer) return <Alert severity="error">{error || 'Transfer not found.'}</Alert>;

  const currency = transfer.fund?.currency || 'USD';
  const status = transfer.status as string;
  const rows: Array<[string, React.ReactNode]> = [
    ['Fund', transfer.fund?.name || `Fund #${transfer.fundId}`],
    ['Transferor', transfer.transferor?.name || `Investor #${transfer.transferorId}`],
    ['Transferee', transfer.transferee?.name || (transfer.transfereeId ? `Investor #${transfer.transfereeId}` : '—')],
    ['Commitment', `#${transfer.commitmentId}`],
    ['Type', transfer.transferType === 'partial' ? 'Partial' : 'Full'],
    ['Amount', transfer.transferAmount ? formatMoney(transfer.transferAmount, currency) : '—'],
    ['Percentage', transfer.transferPercentage ? `${toNumber(transfer.transferPercentage).toFixed(2)}%` : '—'],
    ['Transfer date', formatDateShort(transfer.transferDate)],
    ['Effective date', formatDateShort(transfer.effectiveDate)],
    ['Consideration', transfer.totalConsideration ? formatMoney(transfer.totalConsideration, currency) : '—'],
    ['Reason', transfer.transferReason || '—'],
  ];

  return (
    <Card>
      <CardContent>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2, flexWrap: 'wrap', gap: 1 }}>
          <Typography variant="h6">Transfer #{transfer.id}</Typography>
          <Chip label={statusLabel(status)} color={STATUS_COLOR[status] || 'default'} sx={{ textTransform: 'capitalize' }} />
        </Box>
        {message && <Alert severity="success" sx={{ mb: 2 }}>{message}</Alert>}
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {status === 'rejected' && transfer.rejectionReason && (
          <Alert severity="warning" sx={{ mb: 2 }}>Rejected: {transfer.rejectionReason}</Alert>
        )}
        <Table size="small">
          <TableBody>
            {rows.map(([k, v]) => (
              <TableRow key={k}>
                <TableCell sx={{ width: 200, color: 'text.secondary' }}>{k}</TableCell>
                <TableCell>{v}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Box sx={{ display: 'flex', gap: 1, mt: 3, flexWrap: 'wrap' }}>
          {status === 'draft' && (
            <Button variant="contained" disabled={!!busy} onClick={() => act('submit', () => investorTransferAPI.submit(Number(id)), 'Submitted for review.')}>
              Submit for Review
            </Button>
          )}
          {(status === 'submitted' || status === 'under_review') && (
            <Button variant="contained" color="success" disabled={!!busy} onClick={() => act('approve', () => investorTransferAPI.approve(Number(id), {}), 'Transfer approved.')}>
              Approve
            </Button>
          )}
          {status === 'approved' && (
            <Button variant="contained" disabled={!!busy} onClick={() => act('complete', () => investorTransferAPI.complete(Number(id)), 'Transfer completed and the commitment re-registered.')}>
              Complete Transfer
            </Button>
          )}
          {busy && <CircularProgress size={24} />}
        </Box>
      </CardContent>
    </Card>
  );
};

const InvestorTransferWizard: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams<{ id: string }>();
  const flash = (location.state as { message?: string } | null)?.message;

  const [funds, setFunds] = useState<any[]>([]);
  const [investors, setInvestors] = useState<any[]>([]);
  const [commitments, setCommitments] = useState<any[]>([]);
  const [loading, setLoading] = useState(!id);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [step, setStep] = useState(0);
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [fundTransfers, setFundTransfers] = useState<any[]>([]);

  useEffect(() => {
    if (id) return;
    let cancelled = false;
    (async () => {
      try {
        const [fundRes, investorRes, commitmentRes] = await Promise.all([
          fundAPI.getAll({ limit: 100 }),
          investorAPI.getAll({ limit: 100 }),
          commitmentAPI.getAll({ limit: 100 }),
        ]);
        if (cancelled) return;
        setFunds(asList(fundRes.data));
        setInvestors(asList(investorRes.data));
        setCommitments(asList(commitmentRes.data));
      } catch (err) {
        if (!cancelled) setLoadError(apiErrorMessage(err, 'Failed to load funds, investors and commitments'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Show the fund's existing transfers so the user can spot duplicates.
  useEffect(() => {
    if (!form.fundId) {
      setFundTransfers([]);
      return;
    }
    let cancelled = false;
    investorTransferAPI
      .getByFund(Number(form.fundId), { limit: 10 })
      .then((res) => !cancelled && setFundTransfers(asList((res.data as any)?.data?.transfers ?? res.data)))
      .catch(() => !cancelled && setFundTransfers([]));
    return () => {
      cancelled = true;
    };
  }, [form.fundId]);

  const investorName = useMemo(() => {
    const map = new Map(investors.map((i) => [Number(i.id), i.name]));
    return (investorId: number) => map.get(investorId) || `Investor #${investorId}`;
  }, [investors]);

  const fund = funds.find((f) => String(f.id) === form.fundId);
  const currency = fund?.currency || 'USD';
  const fundCommitments = commitments.filter((c) => String(c.fundId) === form.fundId && c.status !== 'terminated');
  const commitment = commitments.find((c) => String(c.id) === form.commitmentId);
  const transferorId = commitment ? Number(commitment.investorEntityId ?? commitment.investorId) : undefined;
  const commitmentAmount = toNumber(commitment?.commitmentAmount);

  const transferAmount = form.transferType === 'full' ? commitmentAmount : toNumber(cleanAmount(form.transferAmount));
  const transferPct = commitmentAmount > 0 ? (transferAmount / commitmentAmount) * 100 : 0;

  const set = (field: keyof Form) => (value: string) => {
    setForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'fundId') {
        next.commitmentId = '';
        next.transfereeId = '';
      }
      return next;
    });
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const rest = { ...prev };
      delete rest[field];
      return rest;
    });
  };

  const next = () => {
    const stepErrors = validateTransferStep(step, form, commitmentAmount, transferorId);
    setErrors(stepErrors);
    if (Object.keys(stepErrors).length === 0) setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const submit = async () => {
    const allErrors = { ...validateTransferStep(0, form, commitmentAmount, transferorId), ...validateTransferStep(1, form, commitmentAmount, transferorId) };
    if (Object.keys(allErrors).length > 0 || !transferorId) {
      setErrors(allErrors);
      setStep(Object.keys(validateTransferStep(0, form, commitmentAmount, transferorId)).length ? 0 : 1);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    const payload: InvestorTransferPayload = {
      fundId: Number(form.fundId),
      commitmentId: Number(form.commitmentId),
      transferorId,
      transfereeId: Number(form.transfereeId),
      transferType: form.transferType,
      transferAmount: String(transferAmount),
      transferPercentage: transferPct.toFixed(4),
      transferDate: form.transferDate,
      effectiveDate: form.effectiveDate,
      transferReason: form.transferReason.trim(),
      ...(form.pricePerUnit ? { pricePerUnit: cleanAmount(form.pricePerUnit) } : {}),
      ...(form.totalConsideration ? { totalConsideration: cleanAmount(form.totalConsideration) } : {}),
      ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
    };
    try {
      const res = await investorTransferAPI.create(payload);
      const created: any = asRecord(res.data);
      const newId = created?.id ?? created?.transfer?.id;
      navigate(newId ? `/investors/transfer/${newId}/edit` : '/investors', {
        replace: true,
        state: { message: `Transfer created${newId ? ` (#${newId})` : ''}.` },
      });
    } catch (err) {
      setSubmitError(apiErrorMessage(err, 'The transfer could not be created'));
    } finally {
      setSubmitting(false);
    }
  };

  const header = (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
      <Button startIcon={<BackIcon />} onClick={() => navigate('/investors')}>
        Investors
      </Button>
      <Box>
        <Typography variant="h4">{id ? 'Investor Transfer' : 'New Investor Transfer'}</Typography>
        <Typography variant="body2" color="text.secondary">
          Move all or part of an LP&apos;s commitment to another investor.
        </Typography>
      </Box>
    </Box>
  );

  if (id) {
    return (
      <Box>
        {header}
        {flash && <Alert severity="success" sx={{ mb: 2 }}>{flash}</Alert>}
        <TransferStatusView id={id} />
      </Box>
    );
  }

  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
        <CircularProgress />
      </Box>
    );
  }

  const review: Array<[string, string]> = [
    ['Fund', fund?.name || '—'],
    ['Transferor', transferorId ? investorName(transferorId) : '—'],
    ['Transferee', form.transfereeId ? investorName(Number(form.transfereeId)) : '—'],
    ['Commitment', commitment ? formatMoney(commitmentAmount, currency) : '—'],
    ['Type', form.transferType === 'full' ? 'Full transfer' : 'Partial transfer'],
    ['Amount transferred', formatMoney(transferAmount, currency)],
    ['Share of commitment', `${transferPct.toFixed(2)}%`],
    ['Transfer date', formatDateShort(form.transferDate)],
    ['Effective date', formatDateShort(form.effectiveDate)],
    ['Price per unit', form.pricePerUnit ? formatMoney(cleanAmount(form.pricePerUnit), currency) : '—'],
    ['Total consideration', form.totalConsideration ? formatMoney(cleanAmount(form.totalConsideration), currency) : '—'],
    ['Reason', form.transferReason || '—'],
  ];

  return (
    <Box>
      {header}
      {loadError && <Alert severity="error" sx={{ mb: 2 }}>{loadError}</Alert>}

      <Card>
        <CardContent>
          <Stepper activeStep={step} sx={{ mb: 4 }}>
            {STEPS.map((s) => (
              <Step key={s}>
                <StepLabel>{s}</StepLabel>
              </Step>
            ))}
          </Stepper>

          {step === 0 && (
            <Grid container spacing={2}>
              <Grid size={12}>
                <TextField
                  select
                  fullWidth
                  label="Fund"
                  value={form.fundId}
                  onChange={(e) => set('fundId')(e.target.value)}
                  error={!!errors.fundId}
                  helperText={errors.fundId || (funds.length === 0 ? 'No funds exist yet' : ' ')}
                >
                  {funds.map((f) => (
                    <MenuItem key={f.id} value={String(f.id)}>
                      {f.name}
                    </MenuItem>
                  ))}
                </TextField>
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  select
                  fullWidth
                  label="Commitment (transferor)"
                  value={form.commitmentId}
                  onChange={(e) => set('commitmentId')(e.target.value)}
                  disabled={!form.fundId}
                  error={!!errors.commitmentId}
                  helperText={errors.commitmentId || (form.fundId && fundCommitments.length === 0 ? 'This fund has no active commitments' : ' ')}
                >
                  {fundCommitments.map((c) => (
                    <MenuItem key={c.id} value={String(c.id)}>
                      {c.investorEntity?.name || investorName(Number(c.investorEntityId))} — {formatMoney(c.commitmentAmount, currency)}
                    </MenuItem>
                  ))}
                </TextField>
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  select
                  fullWidth
                  label="Transferee"
                  value={form.transfereeId}
                  onChange={(e) => set('transfereeId')(e.target.value)}
                  disabled={!form.commitmentId}
                  error={!!errors.transfereeId}
                  helperText={errors.transfereeId || ' '}
                >
                  {investors
                    .filter((i) => Number(i.id) !== transferorId)
                    .map((i) => (
                      <MenuItem key={i.id} value={String(i.id)}>
                        {i.name}
                      </MenuItem>
                    ))}
                </TextField>
              </Grid>
              {fundTransfers.length > 0 && (
                <Grid size={12}>
                  <Divider sx={{ my: 1 }} />
                  <Typography variant="subtitle2" gutterBottom>
                    Existing transfers in {fund?.name}
                  </Typography>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>#</TableCell>
                        <TableCell>From</TableCell>
                        <TableCell>To</TableCell>
                        <TableCell>Effective</TableCell>
                        <TableCell>Status</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {fundTransfers.map((t) => (
                        <TableRow key={t.id} hover component={RouterLink} to={`/investors/transfer/${t.id}/edit`} sx={{ textDecoration: 'none' }}>
                          <TableCell>{t.id}</TableCell>
                          <TableCell>{t.transferor?.name || investorName(Number(t.transferorId))}</TableCell>
                          <TableCell>{t.transferee?.name || (t.transfereeId ? investorName(Number(t.transfereeId)) : '—')}</TableCell>
                          <TableCell>{formatDateShort(t.effectiveDate)}</TableCell>
                          <TableCell>
                            <Chip size="small" label={statusLabel(t.status)} color={STATUS_COLOR[t.status] || 'default'} />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Grid>
              )}
            </Grid>
          )}

          {step === 1 && (
            <Grid container spacing={2}>
              <Grid size={12}>
                <ToggleButtonGroup
                  exclusive
                  color="primary"
                  value={form.transferType}
                  onChange={(_, v) => v && set('transferType')(v)}
                  aria-label="Transfer type"
                >
                  <ToggleButton value="full">Full transfer</ToggleButton>
                  <ToggleButton value="partial">Partial transfer</ToggleButton>
                </ToggleButtonGroup>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  Commitment being transferred: {formatMoney(commitmentAmount, currency)}
                </Typography>
              </Grid>
              {form.transferType === 'partial' && (
                <Grid size={{ xs: 12, md: 6 }}>
                  <TextField
                    fullWidth
                    label={`Amount to transfer (${currency})`}
                    value={form.transferAmount}
                    onChange={(e) => set('transferAmount')(e.target.value)}
                    error={!!errors.transferAmount}
                    helperText={errors.transferAmount || (validAmount(form.transferAmount) ? `${transferPct.toFixed(2)}% of the commitment` : ' ')}
                  />
                </Grid>
              )}
              <Grid size={{ xs: 12, md: 3 }}>
                <TextField
                  fullWidth
                  type="date"
                  label="Transfer date"
                  value={form.transferDate}
                  onChange={(e) => set('transferDate')(e.target.value)}
                  InputLabelProps={{ shrink: true }}
                  error={!!errors.transferDate}
                  helperText={errors.transferDate || ' '}
                />
              </Grid>
              <Grid size={{ xs: 12, md: 3 }}>
                <TextField
                  fullWidth
                  type="date"
                  label="Effective date"
                  value={form.effectiveDate}
                  onChange={(e) => set('effectiveDate')(e.target.value)}
                  InputLabelProps={{ shrink: true }}
                  error={!!errors.effectiveDate}
                  helperText={errors.effectiveDate || ' '}
                />
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  fullWidth
                  label={`Price per unit (${currency}, optional)`}
                  value={form.pricePerUnit}
                  onChange={(e) => set('pricePerUnit')(e.target.value)}
                  error={!!errors.pricePerUnit}
                  helperText={errors.pricePerUnit || ' '}
                />
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  fullWidth
                  label={`Total consideration (${currency}, optional)`}
                  value={form.totalConsideration}
                  onChange={(e) => set('totalConsideration')(e.target.value)}
                  error={!!errors.totalConsideration}
                  helperText={errors.totalConsideration || 'Price the transferee pays the transferor'}
                />
              </Grid>
              <Grid size={12}>
                <TextField
                  fullWidth
                  multiline
                  minRows={2}
                  label="Reason for transfer"
                  value={form.transferReason}
                  onChange={(e) => set('transferReason')(e.target.value)}
                  error={!!errors.transferReason}
                  helperText={errors.transferReason || 'e.g. secondary sale, estate planning, affiliate restructuring'}
                  inputProps={{ maxLength: 500 }}
                />
              </Grid>
              <Grid size={12}>
                <TextField fullWidth multiline minRows={2} label="Internal notes (optional)" value={form.notes} onChange={(e) => set('notes')(e.target.value)} />
              </Grid>
            </Grid>
          )}

          {step === 2 && (
            <Box>
              {submitError && (
                <Alert severity="error" sx={{ mb: 2 }}>
                  {submitError}
                </Alert>
              )}
              <Table size="small">
                <TableBody>
                  {review.map(([k, v]) => (
                    <TableRow key={k}>
                      <TableCell sx={{ width: 220, color: 'text.secondary' }}>{k}</TableCell>
                      <TableCell>{v}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Alert severity="info" sx={{ mt: 2 }}>
                The transfer is saved as a draft. Submit it for review, approve it, then complete it to re-register the commitment.
              </Alert>
            </Box>
          )}

          <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 4 }}>
            <Button disabled={step === 0 || submitting} onClick={() => setStep((s) => s - 1)}>
              Back
            </Button>
            {step < STEPS.length - 1 ? (
              <Button variant="contained" onClick={next}>
                Next
              </Button>
            ) : (
              <Button variant="contained" onClick={submit} disabled={submitting} startIcon={submitting ? <CircularProgress size={16} /> : <SendIcon />}>
                {submitting ? 'Creating…' : 'Create Transfer'}
              </Button>
            )}
          </Box>
        </CardContent>
      </Card>
    </Box>
  );
};

export default InvestorTransferWizard;
