// Adds a commitment to a fund, or changes the amount, status, and side-letter/fee overrides of one.
import React, { useEffect, useState } from 'react';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Autocomplete,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Grid,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { ExpandMore as ExpandMoreIcon } from '@mui/icons-material';
import api, { commitmentAPI } from '../../services/api';
import { CommitmentFeeOverrides, CommitmentSideLetterTerms } from '../../services/termsApi';
import { fractionToPercent, percentToFraction } from '../../utils/rates';
import { errorText, today } from '../CreditFacility/creditShared';
import { CommitmentRow, CommitmentStatus, STATUSES, money } from './commitmentShared';

interface InvestorOption {
  id: number;
  name: string;
  legalName?: string;
}

interface InvestorClassOption {
  id: number;
  name: string;
  isDefault?: boolean;
  minCommitment?: string | null;
  maxCommitment?: string | null;
}

export type CommitmentWithTerms = CommitmentRow & {
  feeOverrides?: CommitmentFeeOverrides | null;
  sideLetterTerms?: CommitmentSideLetterTerms | null;
};

interface Props {
  fund: { id: number; name: string; currency?: string };
  /** Given, the dialog edits this commitment. Left out, it adds one. */
  commitment?: CommitmentWithTerms;
  onClose: () => void;
  onSaved: () => void;
}

// "2,500,000" and "$2,500,000.00" are what people type. The API takes plain digits.
const plainAmount = (text: string) => text.replace(/[,$\s]/g, '');
const isAmount = (text: string) => /^\d+(\.\d{1,2})?$/.test(plainAmount(text)) && Number(plainAmount(text)) > 0;
const toPctInput = (fraction?: string | null): string =>
  fraction !== undefined && fraction !== null && String(fraction).trim() !== '' ? fractionToPercent(fraction) : '';
const toFractionOrNull = (pct: string): string | null =>
  pct.trim() !== '' ? percentToFraction(pct.trim()) : null;

const hasAnyOverride = (
  fo?: CommitmentFeeOverrides | null,
  sl?: CommitmentSideLetterTerms | null,
): boolean => Boolean(
  fo?.managementFeeRate ||
  fo?.postPeriodFeeRate ||
  fo?.feeDiscount ||
  fo?.feeWaived ||
  sl?.carriedInterestRate ||
  sl?.preferredReturnRate ||
  sl?.catchUpRate ||
  sl?.notes,
);

const CommitmentDialog: React.FC<Props> = ({ fund, commitment, onClose, onSaved }) => {
  const [investor, setInvestor] = useState<InvestorOption | null>(null);
  const [search, setSearch] = useState('');
  const [investors, setInvestors] = useState<InvestorOption[]>([]);
  const [classes, setClasses] = useState<InvestorClassOption[]>();
  const [classId, setClassId] = useState('');
  const [amount, setAmount] = useState(commitment ? Number(commitment.commitmentAmount).toFixed(2) : '');
  const [date, setDate] = useState(today());
  const [status, setStatus] = useState<CommitmentStatus>(commitment?.status || 'active');
  const [reason, setReason] = useState('');

  // Side-letter & fee-override fields (edited in %, sent as fractions).
  const initialFeeOverrides = commitment?.feeOverrides || null;
  const initialSideLetter = commitment?.sideLetterTerms || null;
  const [feeRatePct, setFeeRatePct] = useState(toPctInput(initialFeeOverrides?.managementFeeRate));
  const [postFeeRatePct, setPostFeeRatePct] = useState(toPctInput(initialFeeOverrides?.postPeriodFeeRate));
  const [feeDiscountPct, setFeeDiscountPct] = useState(toPctInput(initialFeeOverrides?.feeDiscount));
  const [feeWaived, setFeeWaived] = useState(Boolean(initialFeeOverrides?.feeWaived));
  const [carryPct, setCarryPct] = useState(toPctInput(initialSideLetter?.carriedInterestRate));
  const [prefPct, setPrefPct] = useState(toPctInput(initialSideLetter?.preferredReturnRate));
  const [catchUpPct, setCatchUpPct] = useState(toPctInput(initialSideLetter?.catchUpRate));
  const [sideLetterNotes, setSideLetterNotes] = useState(initialSideLetter?.notes || '');

  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const adding = !commitment;

  // The investor list is searched on the server, so a long list does not have to be loaded whole.
  useEffect(() => {
    if (!adding) {
      return undefined;
    }
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const response = await api.get('/investors', { params: { search, limit: 50, sort: 'name', order: 'asc' } });
        if (!stale) {
          setInvestors(response.data.data.investors);
        }
      } catch (e) {
        if (!stale) {
          setError(errorText(e));
        }
      }
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [adding, search]);

  useEffect(() => {
    if (!adding) {
      return;
    }
    api
      .get(`/funds/${fund.id}/investor-classes`)
      .then((response) => setClasses(response.data.data))
      .catch((e) => setError(errorText(e)));
  }, [adding, fund.id]);

  const buildFeeOverrides = (): CommitmentFeeOverrides | null => {
    const obj: CommitmentFeeOverrides = {
      managementFeeRate: toFractionOrNull(feeRatePct),
      postPeriodFeeRate: toFractionOrNull(postFeeRatePct),
      feeDiscount: toFractionOrNull(feeDiscountPct),
      feeWaived,
    };
    const empty = !obj.managementFeeRate && !obj.postPeriodFeeRate && !obj.feeDiscount && !obj.feeWaived;
    return empty ? null : obj;
  };

  const buildSideLetterTerms = (): CommitmentSideLetterTerms | null => {
    const obj: CommitmentSideLetterTerms = {
      carriedInterestRate: toFractionOrNull(carryPct),
      preferredReturnRate: toFractionOrNull(prefPct),
      catchUpRate: toFractionOrNull(catchUpPct),
      notes: sideLetterNotes.trim() || null,
    };
    const empty = !obj.carriedInterestRate && !obj.preferredReturnRate && !obj.catchUpRate && !obj.notes;
    return empty ? null : obj;
  };

  const feeOverridesChanged =
    feeRatePct !== toPctInput(initialFeeOverrides?.managementFeeRate) ||
    postFeeRatePct !== toPctInput(initialFeeOverrides?.postPeriodFeeRate) ||
    feeDiscountPct !== toPctInput(initialFeeOverrides?.feeDiscount) ||
    feeWaived !== Boolean(initialFeeOverrides?.feeWaived);

  const sideLetterChanged =
    carryPct !== toPctInput(initialSideLetter?.carriedInterestRate) ||
    prefPct !== toPctInput(initialSideLetter?.preferredReturnRate) ||
    catchUpPct !== toPctInput(initialSideLetter?.catchUpRate) ||
    sideLetterNotes !== (initialSideLetter?.notes || '');

  const amountChanged = !commitment || Number(plainAmount(amount)) !== Number(commitment.commitmentAmount);
  const statusChanged = !!commitment && status !== commitment.status;
  const ready =
    isAmount(amount) &&
    (adding ? !!investor && !!date : amountChanged || statusChanged || feeOverridesChanged || sideLetterChanged);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const nextFeeOverrides = buildFeeOverrides();
      const nextSideLetter = buildSideLetterTerms();
      if (commitment) {
        await commitmentAPI.update(commitment.id, {
          ...(amountChanged ? { commitmentAmount: plainAmount(amount) } : {}),
          ...(statusChanged ? { status, reason } : {}),
          ...(feeOverridesChanged ? { feeOverrides: nextFeeOverrides } : {}),
          ...(sideLetterChanged ? { sideLetterTerms: nextSideLetter } : {}),
        });
      } else {
        await commitmentAPI.create({
          fundId: fund.id,
          investorEntityId: investor!.id,
          investorClassId: classId ? Number(classId) : undefined,
          commitmentAmount: plainAmount(amount),
          commitmentDate: date,
          ...(nextFeeOverrides ? { feeOverrides: nextFeeOverrides } : {}),
          ...(nextSideLetter ? { sideLetterTerms: nextSideLetter } : {}),
        });
      }
      onSaved();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const classLabel = (c: InvestorClassOption) => {
    const limits = [
      c.minCommitment ? `min ${money(c.minCommitment, fund.currency)}` : '',
      c.maxCommitment ? `max ${money(c.maxCommitment, fund.currency)}` : '',
    ].filter(Boolean).join(', ');
    return `${c.name}${c.isDefault ? ' (default)' : ''}${limits ? ` - ${limits}` : ''}`;
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <form onSubmit={submit} noValidate>
        <DialogTitle>{adding ? `Add commitment to ${fund.name}` : 'Edit commitment'}</DialogTitle>
        <DialogContent>
          {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
          {commitment ? (
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              {commitment.investorEntity?.name}
              {commitment.investorClass ? `, class ${commitment.investorClass.name}` : ''}
              {`. ${money(commitment.calledAmount, fund.currency)} called, ${money(commitment.capitalCalled, fund.currency)} paid in.`}
            </Typography>
          ) : (
            <Autocomplete
              id="commitment-investor"
              options={investors}
              value={investor}
              onChange={(_, value) => setInvestor(value)}
              onInputChange={(_, text, cause) => cause === 'input' && setSearch(text)}
              getOptionLabel={(option) => option.name}
              isOptionEqualToValue={(option, value) => option.id === value.id}
              filterOptions={(options) => options}
              noOptionsText="No investor matches"
              renderOption={(props, option) => (
                <li {...props} key={option.id}>
                  {option.name}
                  {option.legalName && option.legalName !== option.name ? ` (${option.legalName})` : ''}
                </li>
              )}
              renderInput={(params) => (
                <TextField {...params} label="Investor" required margin="dense" placeholder="Type to search" />
              )}
            />
          )}
          <TextField
            id="commitment-amount"
            label={`Commitment amount${fund.currency ? ` (${fund.currency})` : ''}`}
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            error={amount !== '' && !isAmount(amount)}
            helperText={amount !== '' && !isAmount(amount) ? 'Enter an amount above zero, such as 2,500,000.00' : ' '}
            inputProps={{ inputMode: 'decimal' }}
            fullWidth
            margin="dense"
          />
          {adding ? (
            <>
              <TextField
                id="commitment-class"
                select
                label="Investor class"
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                helperText={
                  classes?.length === 0
                    ? 'This fund has no classes yet. A Standard class carrying the fund\'s terms is created with the commitment.'
                    : 'Optional. Left as it is, the fund\'s default class is used.'
                }
                SelectProps={{ displayEmpty: true }}
                InputLabelProps={{ shrink: true }}
                fullWidth
                margin="dense"
              >
                <MenuItem value="">Fund default</MenuItem>
                {(classes || []).map((c) => (
                  <MenuItem key={c.id} value={String(c.id)}>{classLabel(c)}</MenuItem>
                ))}
              </TextField>
              <TextField
                id="commitment-date"
                label="Commitment date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                InputLabelProps={{ shrink: true }}
                fullWidth
                margin="dense"
              />
            </>
          ) : (
            <>
              <TextField
                id="commitment-status"
                select
                label="Status"
                value={status}
                onChange={(e) => setStatus(e.target.value as CommitmentStatus)}
                helperText={
                  status === 'terminated' && statusChanged
                    ? 'A terminated commitment stops counting towards the fund and is left out of new capital calls and distributions.'
                    : ' '
                }
                fullWidth
                margin="dense"
              >
                {STATUSES.map((s) => (
                  <MenuItem key={s} value={s}>{s}</MenuItem>
                ))}
              </TextField>
              {statusChanged && (
                <TextField
                  id="commitment-reason"
                  label="Reason for the status change"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  helperText="Optional. Added to the commitment's notes."
                  fullWidth
                  margin="dense"
                />
              )}
            </>
          )}

          {/* Side Letter & Fee Overrides */}
          <Accordion
            defaultExpanded={hasAnyOverride(initialFeeOverrides, initialSideLetter)}
            variant="outlined"
            sx={{ mt: 2 }}
          >
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Typography variant="subtitle2">Side letter &amp; fee overrides</Typography>
            </AccordionSummary>
            <AccordionDetails>
              <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1.5 }}>
                Leave any field blank to inherit from the investor class or fund defaults. Enter rates in percent (e.g. 1.5 for 1.5%).
              </Typography>

              <Typography variant="caption" fontWeight={600} display="block" sx={{ mb: 1 }}>
                Management fee overrides
              </Typography>
              <Grid container spacing={1.5} sx={{ mb: 2 }}>
                <Grid size={{ xs: 12, md: 4 }}>
                  <TextField
                    id="commitment-fee-rate"
                    label="Fee rate (%)"
                    size="small"
                    type="number"
                    inputProps={{ step: '0.05', min: '0', max: '100' }}
                    value={feeRatePct}
                    onChange={(e) => setFeeRatePct(e.target.value)}
                    disabled={feeWaived}
                    fullWidth
                  />
                </Grid>
                <Grid size={{ xs: 12, md: 4 }}>
                  <TextField
                    id="commitment-post-fee-rate"
                    label="Post-period rate (%)"
                    size="small"
                    type="number"
                    inputProps={{ step: '0.05', min: '0', max: '100' }}
                    value={postFeeRatePct}
                    onChange={(e) => setPostFeeRatePct(e.target.value)}
                    disabled={feeWaived}
                    fullWidth
                  />
                </Grid>
                <Grid size={{ xs: 12, md: 4 }}>
                  <TextField
                    id="commitment-fee-discount"
                    label="Fee discount (%)"
                    size="small"
                    type="number"
                    inputProps={{ step: '1', min: '0', max: '100' }}
                    value={feeDiscountPct}
                    onChange={(e) => setFeeDiscountPct(e.target.value)}
                    disabled={feeWaived}
                    fullWidth
                  />
                </Grid>
                <Grid size={{ xs: 12 }}>
                  <FormControlLabel
                    control={
                      <Checkbox
                        id="commitment-fee-waived"
                        size="small"
                        checked={feeWaived}
                        onChange={(e) => setFeeWaived(e.target.checked)}
                      />
                    }
                    label="Waive management fees (100%)"
                  />
                </Grid>
              </Grid>

              <Typography variant="caption" fontWeight={600} display="block" sx={{ mb: 1 }}>
                Waterfall side-letter terms
              </Typography>
              <Grid container spacing={1.5}>
                <Grid size={{ xs: 12, md: 4 }}>
                  <TextField
                    id="commitment-sl-carry"
                    label="Carry (%)"
                    size="small"
                    type="number"
                    inputProps={{ step: '0.5', min: '0', max: '99.99' }}
                    value={carryPct}
                    onChange={(e) => setCarryPct(e.target.value)}
                    fullWidth
                  />
                </Grid>
                <Grid size={{ xs: 12, md: 4 }}>
                  <TextField
                    id="commitment-sl-pref"
                    label="Pref return (%)"
                    size="small"
                    type="number"
                    inputProps={{ step: '0.25', min: '0', max: '100' }}
                    value={prefPct}
                    onChange={(e) => setPrefPct(e.target.value)}
                    fullWidth
                  />
                </Grid>
                <Grid size={{ xs: 12, md: 4 }}>
                  <TextField
                    id="commitment-sl-catchup"
                    label="Catch-up (%)"
                    size="small"
                    type="number"
                    inputProps={{ step: '1', min: '0', max: '100' }}
                    value={catchUpPct}
                    onChange={(e) => setCatchUpPct(e.target.value)}
                    fullWidth
                  />
                </Grid>
                <Grid size={{ xs: 12 }}>
                  <TextField
                    id="commitment-sl-notes"
                    label="Side-letter notes"
                    size="small"
                    multiline
                    rows={2}
                    value={sideLetterNotes}
                    onChange={(e) => setSideLetterNotes(e.target.value)}
                    fullWidth
                  />
                </Grid>
              </Grid>
            </AccordionDetails>
          </Accordion>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="contained" disabled={busy || !ready}>
            {adding ? 'Add commitment' : 'Save'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
};

export default CommitmentDialog;
