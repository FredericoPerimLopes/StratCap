import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Chip,
  CircularProgress,
  IconButton,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import { Download as DownloadIcon } from '@mui/icons-material';
import { documentAPI, lpPortalAPI } from '../../services/api';
import { apiErrorMessage, formatDateShort, formatMoney, toNumber } from '../../utils/apiData';
import { pick } from '../../utils/strategy';
import { blobErrorMessage, fundCurrency, fundName, hasValue, listFrom, recordFrom, saveBlob, section, text } from './lpPortalUtils';

type Row = Record<string, unknown>;
type ChipColor = 'success' | 'warning' | 'info' | 'primary' | 'error' | 'default';

const STATUS_COLORS: Record<string, ChipColor> = {
  paid: 'success',
  settled: 'success',
  approved: 'primary',
  completed: 'success',
  notified: 'info',
  pending: 'warning',
  processing: 'info',
  gated: 'warning',
  defaulted: 'error',
  rejected: 'error',
  cancelled: 'default',
  waived: 'default',
  archived: 'default',
};

const StatusChip: React.FC<{ status: unknown }> = ({ status }) => {
  const s = text(status, '');
  if (!s) return <>—</>;
  return <Chip size="small" label={s.replace(/_/g, ' ')} color={STATUS_COLORS[s.toLowerCase()] || 'default'} />;
};

/** Load one LP-scoped resource whenever the investor scope changes. */
const useScoped = (fetcher: (id?: number) => Promise<{ data: unknown }>, investorEntityId: number | undefined, fallback: string) => {
  const [data, setData] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetcher(investorEntityId)
      .then((res) => !cancelled && setData(res.data))
      .catch((err) => {
        if (cancelled) return;
        setData(null);
        setError(apiErrorMessage(err, fallback));
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [fetcher, investorEntityId, fallback]);
  return { data, loading, error };
};

const StateRow: React.FC<{ colSpan: number; loading: boolean; empty: string }> = ({ colSpan, loading, empty }) => (
  <TableRow>
    <TableCell colSpan={colSpan} align="center" sx={{ py: 4 }}>
      {loading ? <CircularProgress size={28} /> : <Typography color="text.secondary">{empty}</Typography>}
    </TableCell>
  </TableRow>
);

interface TabProps {
  investorEntityId?: number;
  currency: string;
}

// ---------------------------------------------------------------- Capital notices

const isDistribution = (n: Row) => {
  const kind = String(pick(n, 'noticeType', 'type', 'activityType', 'eventType') ?? '').toLowerCase();
  if (kind) return kind.includes('distribution');
  return hasValue(pick(n, 'totalDistribution', 'netDistribution'));
};

/** Capital calls and distributions, whether the API sends one list or `{ capitalCalls, distributions }`. */
const noticesFrom = (payload: unknown): Row[] => {
  const record = recordFrom(payload);
  const calls = listFrom(record, 'capitalCalls', 'calls').map((n) => ({ ...n, noticeType: pick(n, 'noticeType', 'type') ?? 'capital_call' }));
  const dists = listFrom(record, 'distributions').map((n) => ({ ...n, noticeType: pick(n, 'noticeType', 'type') ?? 'distribution' }));
  const merged = calls.length || dists.length ? [...calls, ...dists] : listFrom(payload, 'notices', 'items');
  const when = (n: Row) => String(pick(n, 'noticeDate', 'allocationDate', 'distributionDate', 'eventDate', 'createdAt') ?? '');
  return merged.sort((a, b) => when(b).localeCompare(when(a)));
};

export const CapitalNoticesTab: React.FC<TabProps> = ({ investorEntityId, currency }) => {
  const { data, loading, error } = useScoped(lpPortalAPI.getCapitalNotices, investorEntityId, 'Failed to load capital notices');
  const notices = noticesFrom(data);
  return (
    <Box>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      <TableContainer component={Paper} variant="outlined">
        <Table size="small" aria-label="Capital notices">
          <TableHead>
            <TableRow>
              <TableCell>Notice</TableCell>
              <TableCell>Fund</TableCell>
              <TableCell>Type</TableCell>
              <TableCell>Notice Date</TableCell>
              <TableCell>Due / Payment Date</TableCell>
              <TableCell align="right">Amount</TableCell>
              <TableCell align="right">Paid</TableCell>
              <TableCell>Status</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading || notices.length === 0 ? (
              <StateRow colSpan={8} loading={loading} empty="No capital calls or distributions allocated to this investor yet." />
            ) : (
              notices.map((n, i) => {
                const dist = isDistribution(n);
                const activity = section(n, 'capitalActivity', 'activity', 'distributionEvent');
                const cur = fundCurrency(n, currency);
                const status = pick(n, 'status', 'paymentStatus');
                const paid = String(status ?? '').toLowerCase() === 'paid' || pick(n, 'isPaid') === true;
                return (
                  <TableRow key={`${text(pick(n, 'noticeType'), '')}-${text(pick(n, 'id'), String(i))}`} hover>
                    <TableCell>
                      {text(pick(n, 'eventNumber', 'noticeNumber') ?? pick(activity, 'eventNumber'))}
                      {hasValue(pick(n, 'description') ?? pick(activity, 'description')) && (
                        <Typography variant="caption" color="text.secondary" display="block">
                          {text(pick(n, 'description') ?? pick(activity, 'description'))}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell>{fundName(n)}</TableCell>
                    <TableCell>
                      <Chip size="small" variant="outlined" color={dist ? 'success' : 'primary'} label={dist ? 'Distribution' : 'Capital Call'} />
                    </TableCell>
                    <TableCell>{formatDateShort(text(pick(n, 'noticeDate', 'allocationDate', 'distributionDate', 'eventDate'), '') || null)}</TableCell>
                    <TableCell>{formatDateShort(text(pick(n, 'dueDate', 'paymentDate'), '') || null)}</TableCell>
                    <TableCell align="right">{formatMoney(pick(n, 'amount', 'allocationAmount', 'netDistribution', 'totalDistribution'), cur)}</TableCell>
                    <TableCell align="right">
                      {hasValue(pick(n, 'paidAmount')) ? formatMoney(pick(n, 'paidAmount'), cur) : paid ? 'In full' : '—'}
                      {hasValue(pick(n, 'paidDate')) && (
                        <Typography variant="caption" color="text.secondary" display="block">
                          {formatDateShort(text(pick(n, 'paidDate')))}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell><StatusChip status={status} /></TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
};

// ---------------------------------------------------------------- Hedge fund positions

const shareFmt = (v: unknown) => toNumber(v).toLocaleString('en-US', { maximumFractionDigits: 4 });

export const HedgePositionsTab: React.FC<TabProps> = ({ investorEntityId, currency }) => {
  const { data, loading, error } = useScoped(lpPortalAPI.getHedgePositions, investorEntityId, 'Failed to load hedge fund positions');
  const positions = listFrom(data, 'positions', 'holdings', 'highWaterMarks');
  const orders = listFrom(recordFrom(data), 'recentOrders', 'orders');
  return (
    <Box>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      <Typography variant="h6" gutterBottom>Share Class Holdings &amp; High-Water Marks</Typography>
      <TableContainer component={Paper} variant="outlined" sx={{ mb: 3 }}>
        <Table size="small" aria-label="Hedge fund positions">
          <TableHead>
            <TableRow>
              <TableCell>Fund</TableCell>
              <TableCell>Class / Series</TableCell>
              <TableCell align="right">Current Shares</TableCell>
              <TableCell align="right">NAV / Share</TableCell>
              <TableCell align="right">Position NAV</TableCell>
              <TableCell align="right">HWM NAV</TableCell>
              <TableCell align="right">Side Pocket</TableCell>
              <TableCell align="right">Crystallized Perf. Fee</TableCell>
              <TableCell>Lock-Up Expiry</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading || positions.length === 0 ? (
              <StateRow colSpan={9} loading={loading} empty="No hedge fund holdings for this investor." />
            ) : (
              positions.map((p, i) => {
                const cls = section(p, 'shareClass');
                const cur = text(pick(cls, 'currency'), '') || fundCurrency(p, currency);
                const navPerShare = pick(p, 'navPerShare', 'currentNavPerShare') ?? pick(cls, 'currentNavPerShare');
                const positionNav = pick(p, 'positionNav', 'currentValue', 'nav', 'positionValue');
                const value = hasValue(positionNav) ? toNumber(positionNav) : toNumber(p.currentShares) * toNumber(navPerShare);
                const aboveHwm = toNumber(navPerShare) > toNumber(p.highWaterMarkNav) && toNumber(p.currentShares) > 0;
                return (
                  <TableRow key={text(pick(p, 'id'), String(i))} hover>
                    <TableCell>{fundName(p)}</TableCell>
                    <TableCell>{text(pick(cls, 'code', 'name') ?? pick(p, 'shareClassCode', 'shareClassId'))} · {text(pick(p, 'seriesCode'), 'MAIN')}</TableCell>
                    <TableCell align="right">{shareFmt(p.currentShares)}</TableCell>
                    <TableCell align="right">{hasValue(navPerShare) ? toNumber(navPerShare).toFixed(4) : '—'}</TableCell>
                    <TableCell align="right">{formatMoney(value, cur)}</TableCell>
                    <TableCell align="right" sx={{ color: aboveHwm ? 'success.main' : undefined }}>
                      {hasValue(p.highWaterMarkNav) ? toNumber(p.highWaterMarkNav).toFixed(4) : '—'}
                    </TableCell>
                    <TableCell align="right">{formatMoney(p.sidePocketBalance, cur)}</TableCell>
                    <TableCell align="right">{formatMoney(p.crystallizedPerformanceFee, cur)}</TableCell>
                    <TableCell>{formatDateShort(text(pick(p, 'lockUpExpiryDate'), '') || null)}</TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableContainer>

      <Typography variant="h6" gutterBottom>Recent Subscriptions &amp; Redemptions</Typography>
      <TableContainer component={Paper} variant="outlined">
        <Table size="small" aria-label="Recent hedge fund orders">
          <TableHead>
            <TableRow>
              <TableCell>Request / Settle</TableCell>
              <TableCell>Fund</TableCell>
              <TableCell>Type</TableCell>
              <TableCell align="right">Requested</TableCell>
              <TableCell align="right">Approved</TableCell>
              <TableCell align="right">Gated</TableCell>
              <TableCell align="right">Shares</TableCell>
              <TableCell>Status</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading || orders.length === 0 ? (
              <StateRow colSpan={8} loading={loading} empty="No recent orders." />
            ) : (
              orders.map((o, i) => {
                const cur = fundCurrency(o, currency);
                return (
                  <TableRow key={text(pick(o, 'id'), String(i))} hover>
                    <TableCell>
                      {formatDateShort(text(pick(o, 'requestDate'), '') || null)}
                      <Typography variant="caption" color="text.secondary" display="block">→ {formatDateShort(text(pick(o, 'settlementDate'), '') || null)}</Typography>
                    </TableCell>
                    <TableCell>{fundName(o)}</TableCell>
                    <TableCell sx={{ textTransform: 'capitalize' }}>{text(pick(o, 'orderType')).replace(/_/g, ' ')}</TableCell>
                    <TableCell align="right">{formatMoney(o.requestedAmount, cur)}</TableCell>
                    <TableCell align="right">{formatMoney(o.approvedAmount, cur)}</TableCell>
                    <TableCell align="right" sx={{ color: toNumber(o.gatedAmount) > 0 ? 'warning.main' : undefined }}>{formatMoney(o.gatedAmount, cur)}</TableCell>
                    <TableCell align="right">{shareFmt(o.shares)}</TableCell>
                    <TableCell><StatusChip status={o.status} /></TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
};

// ---------------------------------------------------------------- Documents

const formatSize = (bytes: unknown) => {
  const n = toNumber(bytes);
  if (!n) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

export const InvestorDocumentsTab: React.FC<{ investorEntityId?: number }> = ({ investorEntityId }) => {
  const { data, loading, error } = useScoped(lpPortalAPI.getDocuments, investorEntityId, 'Failed to load documents');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const docs = listFrom(data, 'documents', 'items', 'rows');

  const download = async (doc: Row) => {
    const id = String(doc.id);
    setBusyId(id);
    setDownloadError(null);
    try {
      const res = await documentAPI.download(id);
      saveBlob(res.data, text(pick(doc, 'originalName', 'fileName', 'name'), `document-${id}`));
    } catch (err) {
      setDownloadError(await blobErrorMessage(err, 'Download failed'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Box>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {downloadError && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setDownloadError(null)}>{downloadError}</Alert>}
      <TableContainer component={Paper} variant="outlined">
        <Table size="small" aria-label="Investor documents">
          <TableHead>
            <TableRow>
              <TableCell>Document</TableCell>
              <TableCell>Category</TableCell>
              <TableCell>Scope</TableCell>
              <TableCell>Status</TableCell>
              <TableCell align="right">Size</TableCell>
              <TableCell>Uploaded</TableCell>
              <TableCell align="right">Download</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading || docs.length === 0 ? (
              <StateRow colSpan={7} loading={loading} empty="No documents shared with this investor yet." />
            ) : (
              docs.map((d, i) => {
                const name = text(pick(d, 'originalName', 'fileName', 'name'), `Document #${text(d.id)}`);
                const scope = pick(d, 'entityType')
                  ? `${text(d.entityType)}${pick(d, 'entityName') ? `: ${text(d.entityName)}` : hasValue(d.entityId) ? ` #${text(d.entityId)}` : ''}`
                  : fundName(d);
                return (
                  <TableRow key={text(d.id, String(i))} hover>
                    <TableCell>
                      {name}
                      {hasValue(pick(d, 'description')) && (
                        <Typography variant="caption" color="text.secondary" display="block">{text(d.description)}</Typography>
                      )}
                    </TableCell>
                    <TableCell sx={{ textTransform: 'capitalize' }}>{text(pick(d, 'category'))}</TableCell>
                    <TableCell sx={{ textTransform: 'capitalize' }}>{scope}</TableCell>
                    <TableCell><StatusChip status={pick(d, 'status')} /></TableCell>
                    <TableCell align="right">{formatSize(pick(d, 'fileSize', 'size'))}</TableCell>
                    <TableCell>{formatDateShort(text(pick(d, 'createdAt', 'uploadedAt'), '') || null)}</TableCell>
                    <TableCell align="right">
                      <Tooltip title={`Download ${name}`}>
                        <span>
                          <IconButton size="small" aria-label={`Download ${name}`} onClick={() => download(d)} disabled={!hasValue(d.id) || busyId === String(d.id)}>
                            {busyId === String(d.id) ? <CircularProgress size={18} /> : <DownloadIcon fontSize="small" />}
                          </IconButton>
                        </span>
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
};
