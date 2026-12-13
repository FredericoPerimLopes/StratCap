import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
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
import { CurrencyExchange as FxIcon } from '@mui/icons-material';
import { fundAPI, fxAPI } from '../../services/api';
import { apiErrorMessage, asList, asRecord, formatMoney } from '../../utils/apiData';

const todayIso = () => new Date().toISOString().split('T')[0];

const FXManagementPage: React.FC = () => {
  const [rates, setRates] = useState<any[]>([]);
  const [funds, setFunds] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [rateForm, setRateForm] = useState({
    baseCurrency: 'EUR',
    quoteCurrency: 'USD',
    rate: '1.0850',
    rateType: 'spot' as 'spot' | 'closing' | 'average',
    effectiveDate: todayIso(),
    source: 'manual',
  });

  const [convertForm, setConvertForm] = useState({
    amount: '1000000',
    fromCurrency: 'EUR',
    toCurrency: 'USD',
    rateType: 'spot' as 'spot' | 'closing' | 'average',
  });
  const [convertResult, setConvertResult] = useState<any | null>(null);

  const [selectedFundId, setSelectedFundId] = useState<number | ''>('');
  const [targetCurrency, setTargetCurrency] = useState('EUR');
  const [translatedTb, setTranslatedTb] = useState<any | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [ratesRes, fundsRes] = await Promise.all([
        fxAPI.listRates(),
        fundAPI.getAll({ limit: 100 }),
      ]);
      setRates(asList(ratesRes.data));
      const fundList = asList(fundsRes.data);
      setFunds(fundList);
      setSelectedFundId((curr) => curr || fundList[0]?.id || '');
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to load FX rates'));
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleUpsertRate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    try {
      await fxAPI.upsertRate(rateForm);
      setStatusMsg(`Saved ${rateForm.baseCurrency}/${rateForm.quoteCurrency} (${rateForm.rateType}) rate.`);
      await loadData();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to save FX rate'));
    }
  };

  const handleConvert = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await fxAPI.convert(convertForm);
      setConvertResult(asRecord(res.data));
    } catch (err) {
      setError(apiErrorMessage(err, 'FX conversion failed'));
    }
  };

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
    <Box sx={{ p: 2 }}>
      <Box sx={{ mb: 3 }}>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 'bold' }}>
          Multi-Currency &amp; FX Translation
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Manage spot/closing/average FX rates, run cross-currency conversions, and translate fund trial balances with CTA.
        </Typography>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {statusMsg && <Alert severity="success" sx={{ mb: 2 }}>{statusMsg}</Alert>}

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 3, mb: 3 }}>
        <Card>
          <CardContent component="form" onSubmit={handleUpsertRate}>
            <Typography variant="h6" gutterBottom>
              Add / Update FX Rate
            </Typography>
            <Stack spacing={2}>
              <Stack direction="row" spacing={2}>
                <TextField
                  label="Base"
                  size="small"
                  fullWidth
                  value={rateForm.baseCurrency}
                  onChange={(e) => setRateForm({ ...rateForm, baseCurrency: e.target.value.toUpperCase() })}
                />
                <TextField
                  label="Quote"
                  size="small"
                  fullWidth
                  value={rateForm.quoteCurrency}
                  onChange={(e) => setRateForm({ ...rateForm, quoteCurrency: e.target.value.toUpperCase() })}
                />
                <TextField
                  select
                  label="Type"
                  size="small"
                  fullWidth
                  value={rateForm.rateType}
                  onChange={(e) => setRateForm({ ...rateForm, rateType: e.target.value as any })}
                >
                  <MenuItem value="spot">Spot</MenuItem>
                  <MenuItem value="closing">Closing</MenuItem>
                  <MenuItem value="average">Average</MenuItem>
                </TextField>
              </Stack>
              <Stack direction="row" spacing={2}>
                <TextField
                  label="Rate"
                  type="number"
                  size="small"
                  fullWidth
                  inputProps={{ step: 'any' }}
                  value={rateForm.rate}
                  onChange={(e) => setRateForm({ ...rateForm, rate: e.target.value })}
                />
                <TextField
                  label="Effective Date"
                  type="date"
                  size="small"
                  fullWidth
                  InputLabelProps={{ shrink: true }}
                  value={rateForm.effectiveDate}
                  onChange={(e) => setRateForm({ ...rateForm, effectiveDate: e.target.value })}
                />
              </Stack>
              <Button type="submit" variant="contained" startIcon={<FxIcon />}>
                Save Rate
              </Button>
            </Stack>
          </CardContent>
        </Card>

        <Card>
          <CardContent component="form" onSubmit={handleConvert}>
            <Typography variant="h6" gutterBottom>
              Currency Converter
            </Typography>
            <Stack spacing={2}>
              <Stack direction="row" spacing={2}>
                <TextField
                  label="Amount"
                  type="number"
                  size="small"
                  fullWidth
                  value={convertForm.amount}
                  onChange={(e) => setConvertForm({ ...convertForm, amount: e.target.value })}
                />
                <TextField
                  label="From"
                  size="small"
                  fullWidth
                  value={convertForm.fromCurrency}
                  onChange={(e) => setConvertForm({ ...convertForm, fromCurrency: e.target.value.toUpperCase() })}
                />
                <TextField
                  label="To"
                  size="small"
                  fullWidth
                  value={convertForm.toCurrency}
                  onChange={(e) => setConvertForm({ ...convertForm, toCurrency: e.target.value.toUpperCase() })}
                />
              </Stack>
              <Button type="submit" variant="outlined">
                Convert Amount
              </Button>
              {convertResult && (
                <Alert severity="info">
                  {formatMoney(convertResult.originalAmount, convertResult.fromCurrency)} ={' '}
                  <strong>{formatMoney(convertResult.convertedAmount, convertResult.toCurrency)}</strong>{' '}
                  @ {convertResult.exchangeRate} ({convertResult.rateType}
                  {convertResult.inverted ? ', inverted' : ''})
                </Alert>
              )}
            </Stack>
          </CardContent>
        </Card>
      </Box>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="h6" gutterBottom>
            Active FX Rate Table
          </Typography>
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Pair</TableCell>
                  <TableCell>Type</TableCell>
                  <TableCell align="right">Rate</TableCell>
                  <TableCell>Effective Date</TableCell>
                  <TableCell>Source</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rates.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell sx={{ fontWeight: 600 }}>
                      {r.baseCurrency}/{r.quoteCurrency}
                    </TableCell>
                    <TableCell>
                      <Chip size="small" label={r.rateType} variant="outlined" />
                    </TableCell>
                    <TableCell align="right">{r.rate}</TableCell>
                    <TableCell>{r.effectiveDate}</TableCell>
                    <TableCell>{r.source}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </CardContent>
      </Card>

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
    </Box>
  );
};

export default FXManagementPage;
