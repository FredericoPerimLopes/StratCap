// Drafts a transfer of a commitment, or a part of one, from one investor to another.
// The draft is then approved and completed from the Transfers list on either investor's page.
import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Alert, Box, Button, Card, CardContent, FormControlLabel, MenuItem, Radio, RadioGroup, Step, StepLabel, Stepper,
  Table, TableBody, TableCell, TableRow, TextField, Typography,
} from '@mui/material';
import { fundAPI } from '../../services/api';
import { NewTransferee, TransferPreview, TransferTerms, transferApi } from '../../services/closesApi';
import { CommitmentRow, useCommitments } from '../Commitments/commitmentShared';
import { errorText, formatDay, today } from '../CreditFacility/creditShared';
import InvestorPicker, { InvestorOption } from '../closings/InvestorPicker';
import { isAmount, isPercent, money, plainAmount } from '../closings/closingShared';

interface FundOption {
  id: number;
  name: string;
  code: string;
  currency?: string;
}

const STEPS = ['Fund and commitment', 'Transferee', 'Amount and date', 'Review'];
const TYPES: NewTransferee['type'][] = ['institution', 'individual', 'fund', 'trust', 'other'];

/** The commitments that can be transferred out of one fund, for one investor when the wizard was opened from theirs. */
const CommitmentSelect: React.FC<{
  fundId: number;
  investorId?: number;
  value?: CommitmentRow;
  onChange: (row?: CommitmentRow) => void;
}> = ({ fundId, investorId, value, onChange }) => {
  const { rows, error } = useCommitments(investorId ? { investorEntityId: investorId } : { fundId });
  const options = (rows || []).filter((row) => row.fundId === fundId && (row.status === 'active' || row.status === 'suspended'));

  if (error) {
    return <Alert severity="error">{error}</Alert>;
  }
  if (rows && options.length === 0) {
    return (
      <Alert severity="info" sx={{ mt: 1 }}>
        {investorId ? 'This investor holds no open commitment in this fund.' : 'This fund has no open commitment to transfer.'}
      </Alert>
    );
  }
  return (
    <TextField
      id="transfer-commitment"
      select
      label="Transferor's commitment"
      required
      value={value && options.some((row) => row.id === value.id) ? String(value.id) : ''}
      onChange={(e) => onChange(options.find((row) => row.id === Number(e.target.value)))}
      helperText="The commitment the transfer comes out of."
      fullWidth
      margin="dense"
    >
      {options.map((row) => (
        <MenuItem key={row.id} value={String(row.id)}>
          {`${row.investorEntity?.name || `Investor ${row.investorEntityId}`} - ${row.investorClass?.name || 'class'} - ${money(row.commitmentAmount, row.fund?.currency)}`}
        </MenuItem>
      ))}
    </TextField>
  );
};

const TransferWizard: React.FC = () => {
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const investorId = Number(query.get('investorId')) || undefined;

  const [step, setStep] = useState(0);
  const [funds, setFunds] = useState<FundOption[]>();
  const [fundId, setFundId] = useState('');
  const [commitment, setCommitment] = useState<CommitmentRow>();
  const [party, setParty] = useState<'existing' | 'new'>('existing');
  const [transferee, setTransferee] = useState<InvestorOption | null>(null);
  const [created, setCreated] = useState<NewTransferee>({ name: '', legalName: '', type: 'institution', domicile: 'US' });
  const [basis, setBasis] = useState<'amount' | 'percentage'>('amount');
  const [amount, setAmount] = useState('');
  const [percent, setPercent] = useState('');
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<TransferPreview>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((response) => setFunds(response.data.data || []))
      .catch((e) => setError(errorText(e)));
  }, []);

  const fund = funds?.find((option) => String(option.id) === fundId);
  const cash = (value: string | number) => money(value, fund?.currency);
  const transfereeName = party === 'existing' ? transferee?.name : created.name.trim();
  const terms = (): TransferTerms => ({
    commitmentId: commitment!.id,
    ...(party === 'existing' ? { transfereeId: transferee!.id } : {}),
    ...(basis === 'amount' ? { transferAmount: plainAmount(amount) } : { transferPercentage: percent.trim() }),
    effectiveDate: date,
  });

  const ready = [
    !!commitment,
    party === 'existing' ? !!transferee : !!created.name.trim() && !!created.domicile.trim(),
    !!date && (basis === 'amount' ? isAmount(amount) : isPercent(percent) && Number(percent) > 0),
    !!preview && !preview.refusal,
  ][step];

  const next = async () => {
    setError('');
    if (step < 2) {
      setStep(step + 1);
      return;
    }
    setBusy(true);
    try {
      if (step === 2) {
        setPreview(await transferApi.preview(terms()));
        setStep(3);
      } else {
        const transfer = await transferApi.create({
          ...terms(),
          ...(party === 'new'
            ? { newTransferee: { ...created, name: created.name.trim(), legalName: created.legalName?.trim() || undefined, domicile: created.domicile.trim() } }
            : {}),
          transferReason: reason,
        });
        navigate(`/investors/${transfer.transferorId}`);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const facts: Array<[string, string]> = preview && commitment ? [
    ['Fund', fund?.name || ''],
    ['From', `${commitment.investorEntity?.name || ''} (${commitment.investorClass?.name || 'class'})`],
    ['To', `${transfereeName}${party === 'new' ? ' (a new investor, put on file with the transfer)' : ''}`],
    ['Effective date', formatDay(date)],
    ['Commitment transferred', `${cash(preview.commitmentAmount)} (${Number(preview.percentage).toFixed(2)}% of ${cash(commitment.commitmentAmount)})`],
    ['Paid-in capital that moves with it', cash(preview.capitalCalled)],
    ['Distributions received that move with it', cash(preview.capitalReturned)],
    ['Unfunded commitment that moves with it', cash(preview.unfundedCommitment)],
    ['Commitment left with the transferor', Number(preview.remainingCommitment) === 0 ? `${cash(0)} (the commitment is closed)` : cash(preview.remainingCommitment)],
  ] : [];

  return (
    <Box sx={{ p: 2, maxWidth: 820 }}>
      <Typography variant="h4" component="h1" sx={{ fontWeight: 'bold', mb: 2 }}>Transfer a commitment</Typography>
      <Stepper activeStep={step} sx={{ mb: 2 }}>
        {STEPS.map((label) => (
          <Step key={label}><StepLabel>{label}</StepLabel></Step>
        ))}
      </Stepper>
      <Card>
        <CardContent>
          {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}

          {step === 0 && (
            <>
              <TextField
                id="transfer-fund"
                select
                label="Fund"
                required
                value={fundId}
                onChange={(e) => {
                  setFundId(e.target.value);
                  setCommitment(undefined);
                }}
                fullWidth
                margin="dense"
              >
                {(funds || []).map((option) => (
                  <MenuItem key={option.id} value={String(option.id)}>{`${option.name} (${option.code})`}</MenuItem>
                ))}
              </TextField>
              {fundId && (
                <CommitmentSelect fundId={Number(fundId)} investorId={investorId} value={commitment} onChange={setCommitment} />
              )}
              {commitment && (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  {`${cash(commitment.commitmentAmount)} committed, ${cash(commitment.capitalCalled)} paid in, ${cash(commitment.unfundedCommitment)} unfunded.`}
                </Typography>
              )}
            </>
          )}

          {step === 1 && (
            <>
              <RadioGroup row value={party} onChange={(e) => setParty(e.target.value as 'existing' | 'new')}>
                <FormControlLabel value="existing" control={<Radio />} label="An investor already on file" />
                <FormControlLabel value="new" control={<Radio />} label="A new investor" />
              </RadioGroup>
              {party === 'existing' ? (
                <InvestorPicker
                  id="transfer-transferee"
                  label="Transferee"
                  value={transferee}
                  onChange={setTransferee}
                  excludeId={commitment?.investorEntityId}
                  onError={setError}
                  helperText="If they already hold a commitment in the same class of this fund, the transfer is added to it."
                />
              ) : (
                <>
                  <TextField
                    id="transferee-name" label="Name" required fullWidth margin="dense"
                    value={created.name} onChange={(e) => setCreated({ ...created, name: e.target.value })}
                  />
                  <TextField
                    id="transferee-legal-name" label="Legal name" fullWidth margin="dense" helperText="Left empty, the name is used."
                    value={created.legalName} onChange={(e) => setCreated({ ...created, legalName: e.target.value })}
                  />
                  <TextField
                    id="transferee-type" select label="Type" required fullWidth margin="dense"
                    value={created.type} onChange={(e) => setCreated({ ...created, type: e.target.value as NewTransferee['type'] })}
                  >
                    {TYPES.map((type) => <MenuItem key={type} value={type}>{type}</MenuItem>)}
                  </TextField>
                  <TextField
                    id="transferee-domicile" label="Domicile" required fullWidth margin="dense"
                    value={created.domicile} onChange={(e) => setCreated({ ...created, domicile: e.target.value })}
                  />
                </>
              )}
            </>
          )}

          {step === 2 && commitment && (
            <>
              <RadioGroup row value={basis} onChange={(e) => setBasis(e.target.value as 'amount' | 'percentage')}>
                <FormControlLabel value="amount" control={<Radio />} label="An amount of commitment" />
                <FormControlLabel value="percentage" control={<Radio />} label="A percentage of the commitment" />
              </RadioGroup>
              {basis === 'amount' ? (
                <TextField
                  id="transfer-amount"
                  label={`Commitment to transfer${fund?.currency ? ` (${fund.currency})` : ''}`}
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  error={amount !== '' && !isAmount(amount)}
                  helperText={`Up to ${cash(commitment.commitmentAmount)}. The whole amount closes the transferor's commitment.`}
                  inputProps={{ inputMode: 'decimal' }}
                  fullWidth
                  margin="dense"
                />
              ) : (
                <TextField
                  id="transfer-percentage"
                  label="Percentage of the commitment to transfer"
                  required
                  value={percent}
                  onChange={(e) => setPercent(e.target.value)}
                  error={percent !== '' && !(isPercent(percent) && Number(percent) > 0)}
                  helperText="Above 0 and at most 100. 100 closes the transferor's commitment."
                  inputProps={{ inputMode: 'decimal' }}
                  fullWidth
                  margin="dense"
                />
              )}
              <TextField
                id="transfer-date"
                label="Effective date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                helperText="On or after the latest completed capital call or distribution on the commitment."
                InputLabelProps={{ shrink: true }}
                fullWidth
                margin="dense"
              />
              <TextField
                id="transfer-reason" label="Reason" fullWidth margin="dense" helperText="Optional."
                value={reason} onChange={(e) => setReason(e.target.value)}
              />
            </>
          )}

          {step === 3 && preview && (
            <>
              {preview.refusal ? (
                <Alert severity="warning" sx={{ mb: 2 }}>{`This transfer would be refused. ${preview.refusal}`}</Alert>
              ) : (
                <Alert severity="info" sx={{ mb: 2 }}>
                  Nothing moves yet. The transfer is saved as a draft, then approved and completed from the Transfers list on
                  either investor's page. Paid-in capital, distributions and unfunded commitment move in the same proportion as
                  the commitment when it completes.
                </Alert>
              )}
              <Table size="small" aria-label="What the transfer moves">
                <TableBody>
                  {facts.map(([label, value]) => (
                    <TableRow key={label}>
                      <TableCell sx={{ fontWeight: 'bold', width: '45%' }}>{label}</TableCell>
                      <TableCell>{value}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}

          <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 3 }}>
            <Button onClick={() => (step === 0 ? navigate(-1) : setStep(step - 1))} disabled={busy}>
              {step === 0 ? 'Cancel' : 'Back'}
            </Button>
            <Button variant="contained" onClick={next} disabled={busy || !ready}>
              {step === 3 ? 'Save draft transfer' : step === 2 ? 'Review' : 'Next'}
            </Button>
          </Box>
        </CardContent>
      </Card>
    </Box>
  );
};

export default TransferWizard;
