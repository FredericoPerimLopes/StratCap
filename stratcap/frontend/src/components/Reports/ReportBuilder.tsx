import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { fundAPI, reportAPI } from '../../services/api';
import { apiErrorMessage, rowsOf, todayISO } from '../../utils/apiData';

type ExportFormat = 'csv' | 'xlsx' | 'pdf';

/**
 * Builds a fund performance report from live data. The report is generated on demand
 * by the API, so "building" means choosing the fund and period, then previewing or exporting.
 */
const ReportBuilder: React.FC = () => {
  const navigate = useNavigate();
  const [funds, setFunds] = useState<any[]>([]);
  const [fundId, setFundId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState(todayISO());
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => {
        const list = rowsOf(res.data);
        setFunds(list);
        if (list.length > 0) setFundId(String(list[0].id));
      })
      .catch((err) => setError(apiErrorMessage(err, 'Failed to load funds')));
  }, []);

  const periodError = startDate && endDate && startDate > endDate ? 'Start date must be on or before the end date.' : null;
  const ready = Boolean(fundId) && !periodError;

  const query = () => {
    const params = new URLSearchParams({ fundId });
    // The API filters by period only when both dates are given.
    if (startDate && endDate) {
      params.set('startDate', startDate);
      params.set('endDate', endDate);
    }
    return params;
  };

  const handleExport = async (format: ExportFormat) => {
    setExporting(format);
    setError(null);
    try {
      const res = await reportAPI.exportReport('fund_performance', {
        format,
        fundId: Number(fundId),
        ...(startDate && endDate ? { startDate, endDate } : {}),
      });
      const url = window.URL.createObjectURL(res.data as Blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `fund-performance-${fundId}-${todayISO()}.${format}`;
      link.click();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError(apiErrorMessage(err, `Failed to export ${format.toUpperCase()}`));
    } finally {
      setExporting(null);
    }
  };

  return (
    <Box>
      <Typography variant="h4" gutterBottom>Build Report</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
        Fund performance: commitments, capital called, distributions, cash flow by month and investor positions.
      </Typography>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      <Card>
        <CardContent>
          {funds.length === 0 && !error ? (
            <Alert severity="info">No funds yet. Create a fund before building a report.</Alert>
          ) : (
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '2fr 1fr 1fr' }, gap: 3 }}>
              <TextField select label="Fund" value={fundId} onChange={(e) => setFundId(e.target.value)} fullWidth>
                {funds.map((fund) => (
                  <MenuItem key={fund.id} value={String(fund.id)}>{fund.name}</MenuItem>
                ))}
              </TextField>
              <TextField
                label="Start Date"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                InputLabelProps={{ shrink: true }}
                helperText="Blank = since inception"
              />
              <TextField
                label="End Date"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                InputLabelProps={{ shrink: true }}
                error={Boolean(periodError)}
                helperText={periodError || ' '}
              />
            </Box>
          )}

          <Box sx={{ display: 'flex', gap: 2, justifyContent: 'flex-end', flexWrap: 'wrap', mt: 3 }}>
            <Button variant="outlined" onClick={() => navigate('/reports')}>Cancel</Button>
            {(['csv', 'xlsx', 'pdf'] as ExportFormat[]).map((format) => (
              <Button key={format} variant="outlined" disabled={!ready || exporting !== null} onClick={() => handleExport(format)}>
                {exporting === format ? 'Exporting…' : `Export ${format.toUpperCase()}`}
              </Button>
            ))}
            <Button variant="contained" disabled={!ready} onClick={() => navigate(`/reports/preview?${query()}`)}>
              Preview Report
            </Button>
          </Box>
        </CardContent>
      </Card>
    </Box>
  );
};

export default ReportBuilder;
