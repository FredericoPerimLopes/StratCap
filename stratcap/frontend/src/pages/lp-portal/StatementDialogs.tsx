import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { Download as DownloadIcon, PictureAsPdf as PdfIcon } from '@mui/icons-material';
import { lpPortalAPI } from '../../services/api';
import { apiErrorMessage, formatDateShort, todayISO } from '../../utils/apiData';
import { multiple, pct, pick } from '../../utils/strategy';
import { KpiCard, ResultFields, ResultRowsTable } from '../../components/MultiStrategy/StrategyWidgets';
import { blobErrorMessage, filenameFrom, recordFrom, saveBlob, section, text } from './lpPortalUtils';

type Row = Record<string, unknown>;

interface StatementDialogProps {
  open: boolean;
  fundId: number | null;
  fundLabel: string;
  currency: string;
  investorEntityId?: number;
  onClose: () => void;
}

const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

const humanize = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

const SectionTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Typography variant="subtitle1" sx={{ fontWeight: 600, mt: 2, mb: 1 }}>
    {children}
  </Typography>
);

/** Renders whatever nested sections a statement carries: objects as key/value grids, arrays as tables. */
const NestedSections: React.FC<{ record: Row; currency: string; skip: string[] }> = ({ record, currency, skip }) => (
  <>
    {Object.entries(record)
      .filter(([k, v]) => !skip.includes(k) && (isRow(v) || (Array.isArray(v) && v.length > 0)))
      .map(([k, v]) => (
        <Box key={k}>
          <SectionTitle>{humanize(k)}</SectionTitle>
          {Array.isArray(v) ? (
            <ResultRowsTable rows={v} currency={currency} />
          ) : (
            <ResultFields result={v as Row} currency={currency} />
          )}
        </Box>
      ))}
  </>
);

const startOfYear = () => `${new Date().getUTCFullYear()}-01-01`;

/** ILPA quarterly capital account statement for one fund commitment, with CSV export. */
export const IlpaStatementDialog: React.FC<StatementDialogProps> = ({ open, fundId, fundLabel, currency, investorEntityId, onClose }) => {
  const [range, setRange] = useState({ startDate: startOfYear(), endDate: todayISO() });
  const [statement, setStatement] = useState<Row | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [csvBusy, setCsvBusy] = useState(false);

  const load = useCallback(
    async (startDate: string, endDate: string) => {
      if (!fundId) return;
      setLoading(true);
      setError(null);
      try {
        const res = await lpPortalAPI.getIlpaStatement(fundId, { investorEntityId, startDate, endDate, format: 'json' });
        setStatement(recordFrom(res.data));
      } catch (err) {
        setStatement(null);
        setError(apiErrorMessage(err, 'Failed to load the ILPA statement'));
      } finally {
        setLoading(false);
      }
    },
    [fundId, investorEntityId]
  );

  useEffect(() => {
    if (!open) return;
    const initial = { startDate: startOfYear(), endDate: todayISO() };
    setRange(initial);
    load(initial.startDate, initial.endDate);
  }, [open, load]);

  const downloadCsv = async () => {
    if (!fundId) return;
    setCsvBusy(true);
    try {
      const res = await lpPortalAPI.getIlpaStatement(fundId, { investorEntityId, ...range, format: 'csv' });
      const blob = res.data instanceof Blob ? res.data : new Blob([String(res.data)], { type: 'text/csv' });
      saveBlob(blob, filenameFrom(res.headers, `ilpa-statement-fund-${fundId}-${range.endDate}.csv`));
    } catch (err) {
      setError(await blobErrorMessage(err, 'CSV download failed'));
    } finally {
      setCsvBusy(false);
    }
  };

  const perf = section(statement, 'performance', 'performanceMetrics', 'metrics') ?? statement;
  const rollforward = section(statement, 'capitalAccount', 'capitalAccountRollforward', 'rollforward');
  const fees = section(statement, 'feesAndCarry', 'feeBreakdown', 'fees', 'feesAndExpenses');
  const carry = section(statement, 'carry', 'carriedInterest');
  const period = section(statement, 'period');
  const shown = [
    'performance', 'performanceMetrics', 'metrics', 'capitalAccount', 'capitalAccountRollforward', 'rollforward',
    'feesAndCarry', 'feeBreakdown', 'fees', 'feesAndExpenses', 'carry', 'carriedInterest', 'period', 'fund', 'investor',
  ];

  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth>
      <DialogTitle>ILPA Statement · {fundLabel}</DialogTitle>
      <DialogContent dividers>
        <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'center', mb: 2 }}>
          <TextField size="small" type="date" label="Period Start" InputLabelProps={{ shrink: true }} value={range.startDate} onChange={(e) => setRange({ ...range, startDate: e.target.value })} />
          <TextField size="small" type="date" label="Period End" InputLabelProps={{ shrink: true }} value={range.endDate} onChange={(e) => setRange({ ...range, endDate: e.target.value })} />
          <Button variant="outlined" onClick={() => load(range.startDate, range.endDate)} disabled={loading || range.endDate < range.startDate}>
            Update Period
          </Button>
          <Box sx={{ flexGrow: 1 }} />
          <Button variant="contained" startIcon={csvBusy ? <CircularProgress size={16} /> : <DownloadIcon />} onClick={downloadCsv} disabled={csvBusy || !statement}>
            Download CSV
          </Button>
        </Box>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {loading ? (
          <Box sx={{ py: 6, textAlign: 'center' }}><CircularProgress /></Box>
        ) : statement ? (
          <>
            <Typography variant="body2" color="text.secondary">
              Period {formatDateShort(text(pick(period, 'startDate') ?? pick(statement, 'startDate'), range.startDate))} –{' '}
              {formatDateShort(text(pick(period, 'endDate') ?? pick(statement, 'endDate'), range.endDate))}
              {pick(section(statement, 'investor'), 'name') ? ` · ${String(pick(section(statement, 'investor'), 'name'))}` : ''}
            </Typography>
            <SectionTitle>Performance</SectionTitle>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, 1fr)', md: 'repeat(6, 1fr)' }, gap: 1.5 }}>
              <KpiCard label="Net IRR" value={pct(pick(perf, 'netIrr', 'netIRR'))} />
              <KpiCard label="Gross IRR" value={pct(pick(perf, 'grossIrr', 'grossIRR'))} />
              <KpiCard label="TVPI" value={multiple(pick(perf, 'tvpi', 'TVPI'))} />
              <KpiCard label="DPI" value={multiple(pick(perf, 'dpi', 'DPI'))} />
              <KpiCard label="RVPI" value={multiple(pick(perf, 'rvpi', 'RVPI'))} />
              <KpiCard label="MOIC" value={multiple(pick(perf, 'moic', 'MOIC'))} />
            </Box>
            <SectionTitle>Capital Account Rollforward</SectionTitle>
            {rollforward ? <ResultFields result={rollforward} currency={currency} /> : <Typography color="text.secondary">Not provided for this period.</Typography>}
            <SectionTitle>Fees, Expenses &amp; Carried Interest</SectionTitle>
            {fees || carry ? (
              <>
                {fees && <ResultFields result={fees} currency={currency} />}
                {carry && (
                  <Box sx={{ mt: fees ? 1.5 : 0 }}>
                    <ResultFields result={carry} currency={currency} />
                  </Box>
                )}
              </>
            ) : (
              <Typography color="text.secondary">No fee or carry detail for this period.</Typography>
            )}
            <Divider sx={{ mt: 2 }} />
            <NestedSections record={statement} currency={currency} skip={shown} />
          </>
        ) : (
          !error && <Typography color="text.secondary">No statement returned.</Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
};

const lastTaxYear = () => new Date().getUTCFullYear() - 1;

/** Schedule K-1 package preview for one fund, with the PDF download. */
export const K1PackageDialog: React.FC<StatementDialogProps> = ({ open, fundId, fundLabel, currency, investorEntityId, onClose }) => {
  const [taxYear, setTaxYear] = useState(lastTaxYear());
  const [pkg, setPkg] = useState<Row | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);

  useEffect(() => {
    if (open) setTaxYear(lastTaxYear());
  }, [open]);

  useEffect(() => {
    if (!open || !fundId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    lpPortalAPI
      .getK1Package(fundId, { investorEntityId, taxYear })
      .then((res) => !cancelled && setPkg(recordFrom(res.data)))
      .catch((err) => {
        if (cancelled) return;
        setPkg(null);
        setError(apiErrorMessage(err, 'Failed to load the K-1 package'));
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [open, fundId, investorEntityId, taxYear]);

  const downloadPdf = async () => {
    if (!fundId) return;
    setPdfBusy(true);
    try {
      const res = await lpPortalAPI.downloadK1Pdf(fundId, { investorEntityId, taxYear });
      saveBlob(res.data, filenameFrom(res.headers, `schedule-k1-fund-${fundId}-${taxYear}.pdf`));
    } catch (err) {
      setError(await blobErrorMessage(err, 'K-1 PDF download failed'));
    } finally {
      setPdfBusy(false);
    }
  };

  const years = Array.from({ length: 6 }, (_, i) => new Date().getUTCFullYear() - i);

  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth>
      <DialogTitle>Schedule K-1 Package · {fundLabel}</DialogTitle>
      <DialogContent dividers>
        <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', mb: 2 }}>
          <TextField select size="small" label="Tax Year" value={taxYear} onChange={(e) => setTaxYear(Number(e.target.value))} sx={{ minWidth: 140 }}>
            {years.map((y) => <MenuItem key={y} value={y}>{y}</MenuItem>)}
          </TextField>
          <Box sx={{ flexGrow: 1 }} />
          <Button variant="contained" color="secondary" startIcon={pdfBusy ? <CircularProgress size={16} /> : <PdfIcon />} onClick={downloadPdf} disabled={pdfBusy || !pkg}>
            Download K-1 PDF
          </Button>
        </Box>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {loading ? (
          <Box sx={{ py: 6, textAlign: 'center' }}><CircularProgress /></Box>
        ) : pkg ? (
          <>
            <ResultFields result={pkg} currency={currency} />
            <NestedSections record={pkg} currency={currency} skip={['fund', 'investor']} />
          </>
        ) : (
          !error && <Typography color="text.secondary">No K-1 package for {taxYear}.</Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
};
