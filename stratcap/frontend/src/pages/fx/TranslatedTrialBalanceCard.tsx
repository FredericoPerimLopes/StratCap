import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  CardContent,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { fxAPI } from '../../services/api';
import { apiErrorMessage, asRecord, formatMoney } from '../../utils/apiData';

interface Props {
  funds: { id: number; name: string; currency?: string }[];
}

/** Translation of a fund trial balance into a reporting currency (closing/average rates, CTA 3200). */
const TranslatedTrialBalanceCard: React.FC<Props> = ({ funds }) => {
  const [selectedFundId, setSelectedFundId] = useState<number | ''>('');
  const [targetCurrency, setTargetCurrency] = useState('EUR');
  const [translatedTb, setTranslatedTb] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedFundId((curr) => curr || funds[0]?.id || '');
  }, [funds]);

  const handleTranslateTb = async () => {
    if (!selectedFundId) return;
    setError(null);
    try {
      const res = await fxAPI.getTranslatedTrialBalance(Number(selectedFundId), { targetCurrency });
      setTranslatedTb(asRecord(res.data));
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to translate trial balance'));
    }
  };

  return (
    <Card>
      <CardContent>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }} sx={{ mb: 2 }}>
          <Typography variant="h6" sx={{ flexGrow: 1 }}>
            Translated Fund Trial Balance
          </Typography>
          <TextField
            select
            label="Fund"
            size="small"
            sx={{ minWidth: 240 }}
            value={selectedFundId}
            onChange={(e) => setSelectedFundId(Number(e.target.value))}
          >
            {funds.map((f) => (
              <MenuItem key={f.id} value={f.id}>
                {f.name} ({f.currency || 'USD'})
              </MenuItem>
            ))}
          </TextField>
          <TextField
            label="Reporting Currency"
            size="small"
            sx={{ width: 150 }}
            value={targetCurrency}
            onChange={(e) => setTargetCurrency(e.target.value.toUpperCase())}
          />
          <Button variant="contained" onClick={handleTranslateTb} disabled={!selectedFundId}>
            Translate TB
          </Button>
        </Stack>

        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

        {translatedTb && (
          <>
            <Alert severity={translatedTb.summary?.isBalanced ? 'success' : 'warning'} sx={{ mb: 2 }}>
              {translatedTb.fundName}: {translatedTb.sourceCurrency} -&gt; {translatedTb.targetCurrency} ·
              Closing Rate {translatedTb.closingRate} · Average Rate {translatedTb.averageRate} ·
              CTA Reserve: {formatMoney(translatedTb.summary?.ctaAmount || 0, translatedTb.targetCurrency)}
            </Alert>
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Account</TableCell>
                    <TableCell>Type</TableCell>
                    <TableCell>Rule</TableCell>
                    <TableCell align="right">Rate</TableCell>
                    <TableCell align="right">Translated Debit</TableCell>
                    <TableCell align="right">Translated Credit</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {(translatedTb.accounts || []).map((acc: any, idx: number) => (
                    <TableRow key={`${acc.accountNumber}-${idx}`}>
                      <TableCell>
                        {acc.accountNumber} — {acc.accountName}
                      </TableCell>
                      <TableCell>{acc.accountType}</TableCell>
                      <TableCell>{acc.rateRule}</TableCell>
                      <TableCell align="right">{acc.rateApplied}</TableCell>
                      <TableCell align="right">
                        {formatMoney(acc.translatedDebitBalance, translatedTb.targetCurrency)}
                      </TableCell>
                      <TableCell align="right">
                        {formatMoney(acc.translatedCreditBalance, translatedTb.targetCurrency)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default TranslatedTrialBalanceCard;
