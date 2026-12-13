import React from 'react';
import { Grid, MenuItem, TextField } from '@mui/material';
import type { BankDetailsInput, PaymentRail } from '../../services/bankingApi';

export const RAIL_LABELS: Record<PaymentRail, string> = {
  ach: 'ACH (US, USD)',
  wire: 'Domestic wire (Fedwire, USD)',
  sepa: 'SEPA credit transfer (EUR)',
  swift: 'International wire (SWIFT)',
};

export const emptyBankDetails = (): BankDetailsInput => ({
  currency: 'USD',
  paymentRail: 'ach',
  accountHolderName: '',
  bankName: '',
  bankCountry: 'US',
  accountNumber: '',
  routingNumber: '',
  iban: '',
  swiftBic: '',
  accountType: 'checking',
  intermediaryBankName: '',
  intermediaryBic: '',
});

/** Drop the fields the chosen rail does not use, so stale values are never sent. */
export const bankDetailsPayload = (d: BankDetailsInput): BankDetailsInput => {
  const out: BankDetailsInput = {
    currency: d.currency.trim().toUpperCase(),
    paymentRail: d.paymentRail,
    accountHolderName: d.accountHolderName.trim(),
    bankName: d.bankName.trim(),
    bankCountry: d.bankCountry.trim().toUpperCase(),
  };
  const usesAccount = d.paymentRail !== 'sepa';
  const usesRouting = d.paymentRail === 'ach' || d.paymentRail === 'wire' || (d.paymentRail === 'swift' && Boolean(d.routingNumber));
  if (usesAccount && d.accountNumber) out.accountNumber = d.accountNumber.trim();
  if (usesRouting && d.routingNumber) out.routingNumber = d.routingNumber.trim();
  if ((d.paymentRail === 'sepa' || d.paymentRail === 'swift') && d.iban) out.iban = d.iban.trim();
  if (d.paymentRail !== 'ach' && d.swiftBic) out.swiftBic = d.swiftBic.trim();
  if (d.paymentRail === 'ach') out.accountType = d.accountType || 'checking';
  if (d.paymentRail === 'swift' && d.intermediaryBankName) out.intermediaryBankName = d.intermediaryBankName.trim();
  if (d.paymentRail === 'swift' && d.intermediaryBic) out.intermediaryBic = d.intermediaryBic.trim();
  return out;
};

interface Props {
  value: BankDetailsInput;
  onChange: (next: BankDetailsInput) => void;
  disabled?: boolean;
}

const BankDetailsFields: React.FC<Props> = ({ value, onChange, disabled }) => {
  const set = (key: keyof BankDetailsInput) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [key]: e.target.value });
  const setRail = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rail = e.target.value as PaymentRail;
    const currency = rail === 'sepa' ? 'EUR' : rail === 'ach' || rail === 'wire' ? 'USD' : value.currency;
    const bankCountry = rail === 'ach' || rail === 'wire' ? 'US' : value.bankCountry;
    onChange({ ...value, paymentRail: rail, currency, bankCountry });
  };
  const rail = value.paymentRail;
  const secret = { autoComplete: 'off', spellCheck: false } as const;
  return (
    <Grid container spacing={2}>
      <Grid size={{ xs: 12, sm: 6 }}>
        <TextField select fullWidth label="Payment method" value={rail} onChange={setRail} disabled={disabled}>
          {(Object.keys(RAIL_LABELS) as PaymentRail[]).map((r) => <MenuItem key={r} value={r}>{RAIL_LABELS[r]}</MenuItem>)}
        </TextField>
      </Grid>
      <Grid size={{ xs: 6, sm: 3 }}>
        <TextField fullWidth label="Currency" value={value.currency} onChange={set('currency')} disabled={disabled || rail !== 'swift'} inputProps={{ maxLength: 3 }} />
      </Grid>
      <Grid size={{ xs: 6, sm: 3 }}>
        <TextField fullWidth label="Bank country" value={value.bankCountry} onChange={set('bankCountry')} disabled={disabled || rail === 'ach' || rail === 'wire'} inputProps={{ maxLength: 2 }} />
      </Grid>
      <Grid size={{ xs: 12, sm: 6 }}>
        <TextField fullWidth required label="Account holder name" value={value.accountHolderName} onChange={set('accountHolderName')} disabled={disabled} />
      </Grid>
      <Grid size={{ xs: 12, sm: 6 }}>
        <TextField fullWidth required label="Bank name" value={value.bankName} onChange={set('bankName')} disabled={disabled} />
      </Grid>
      {(rail === 'ach' || rail === 'wire') && (
        <Grid size={{ xs: 12, sm: 6 }}>
          <TextField fullWidth required label="ABA routing number" value={value.routingNumber} onChange={set('routingNumber')} disabled={disabled} inputProps={{ ...secret, inputMode: 'numeric', maxLength: 9 }} />
        </Grid>
      )}
      {rail !== 'sepa' && (
        <Grid size={{ xs: 12, sm: 6 }}>
          <TextField fullWidth required={rail !== 'swift'} label="Account number" value={value.accountNumber} onChange={set('accountNumber')} disabled={disabled} inputProps={secret} />
        </Grid>
      )}
      {rail === 'ach' && (
        <Grid size={{ xs: 12, sm: 6 }}>
          <TextField select fullWidth label="Account type" value={value.accountType || 'checking'} onChange={set('accountType')} disabled={disabled}>
            <MenuItem value="checking">Checking</MenuItem>
            <MenuItem value="savings">Savings</MenuItem>
          </TextField>
        </Grid>
      )}
      {(rail === 'sepa' || rail === 'swift') && (
        <Grid size={{ xs: 12, sm: 6 }}>
          <TextField fullWidth required={rail === 'sepa'} label="IBAN" value={value.iban} onChange={set('iban')} disabled={disabled} inputProps={secret} />
        </Grid>
      )}
      {rail !== 'ach' && (
        <Grid size={{ xs: 12, sm: 6 }}>
          <TextField fullWidth required={rail === 'swift'} label="SWIFT / BIC" value={value.swiftBic} onChange={set('swiftBic')} disabled={disabled} inputProps={{ maxLength: 11 }} />
        </Grid>
      )}
      {rail === 'swift' && (
        <>
          <Grid size={{ xs: 12, sm: 6 }}>
            <TextField fullWidth label="Intermediary bank (optional)" value={value.intermediaryBankName} onChange={set('intermediaryBankName')} disabled={disabled} />
          </Grid>
          <Grid size={{ xs: 12, sm: 6 }}>
            <TextField fullWidth label="Intermediary BIC (optional)" value={value.intermediaryBic} onChange={set('intermediaryBic')} disabled={disabled} inputProps={{ maxLength: 11 }} />
          </Grid>
        </>
      )}
    </Grid>
  );
};

export default BankDetailsFields;
