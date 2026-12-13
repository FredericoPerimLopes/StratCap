import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import {
  ArrowBack as ArrowBackIcon,
  Edit as EditIcon,
  CheckCircle as ApproveIcon,
  Cancel as RejectIcon,
} from '@mui/icons-material';
import { investorAPI } from '../../services/api';
import { apiErrorMessage, asRecord, formatDateShort, formatMoney, toNumber } from '../../utils/apiData';

type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'expired';

const statusColor = (status?: string): 'success' | 'warning' | 'error' | 'default' => {
  switch (status) {
    case 'approved':
      return 'success';
    case 'pending':
      return 'warning';
    case 'rejected':
    case 'expired':
      return 'error';
    default:
      return 'default';
  }
};

const Field: React.FC<{ label: string; value?: React.ReactNode }> = ({ label, value }) => (
  <Box sx={{ minWidth: 180, flex: '1 1 200px' }}>
    <Typography variant="caption" color="text.secondary">
      {label}
    </Typography>
    <Typography variant="body2">{value === undefined || value === null || value === '' ? '—' : value}</Typography>
  </Box>
);

const InvestorDetails: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const investorId = Number(id);

  const [investor, setInvestor] = useState<any>(null);
  const [portfolio, setPortfolio] = useState<any>(null);
  const [dueDiligence, setDueDiligence] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [updating, setUpdating] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!investorId) return;
    setLoading(true);
    setError(null);
    try {
      const [investorRes, portfolioRes, ddRes] = await Promise.all([
        investorAPI.getById(investorId),
        investorAPI.getPortfolio(investorId).catch(() => null),
        investorAPI.getDueDiligence(investorId).catch(() => null),
      ]);
      setInvestor(asRecord(investorRes.data));
      setPortfolio(portfolioRes ? asRecord(portfolioRes.data) : null);
      setDueDiligence(ddRes ? asRecord(ddRes.data) : null);
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to load investor'));
    } finally {
      setLoading(false);
    }
  }, [investorId]);

  useEffect(() => {
    load();
  }, [load]);

  const updateReview = async (kind: 'kyc' | 'aml', status: ReviewStatus) => {
    setUpdating(`${kind}-${status}`);
    setActionError(null);
    try {
      if (kind === 'kyc') {
        await investorAPI.updateKycStatus(investorId, status);
      } else {
        await investorAPI.updateAmlStatus(investorId, status);
      }
      await load();
    } catch (err) {
      setActionError(apiErrorMessage(err, `Failed to update ${kind.toUpperCase()} status`));
    } finally {
      setUpdating(null);
    }
  };

  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 400 }}>
        <CircularProgress />
      </Box>
    );
  }

  if (error || !investor) {
    return (
      <Box sx={{ p: 3 }}>
        <Alert severity="error">{error || 'Investor not found'}</Alert>
        <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/investors')} sx={{ mt: 2 }}>
          Back to Investors
        </Button>
      </Box>
    );
  }

  const commitments: any[] = Array.isArray(investor.commitments)
    ? investor.commitments
    : Array.isArray(portfolio?.commitments)
      ? portfolio.commitments
      : [];
  const metrics = portfolio?.portfolioMetrics;

  const reviewCard = (kind: 'kyc' | 'aml') => {
    const status: string = investor[`${kind}Status`] || 'pending';
    const date = investor[`${kind}Date`];
    const label = kind.toUpperCase();
    const valid = dueDiligence?.[kind]?.isValid;
    return (
      <Card variant="outlined" sx={{ flex: '1 1 260px' }}>
        <CardContent>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <Typography variant="subtitle1" fontWeight={600}>
              {label} Review
            </Typography>
            <Chip label={status} color={statusColor(status)} size="small" />
          </Stack>
          <Typography variant="body2" color="text.secondary">
            Reviewed: {formatDateShort(date)}
            {valid !== undefined && ` · ${valid ? 'valid' : 'not valid'}`}
          </Typography>
          <Stack direction="row" spacing={1} sx={{ mt: 2 }}>
            <Button
              size="small"
              variant="contained"
              color="success"
              startIcon={<ApproveIcon />}
              disabled={status === 'approved' || Boolean(updating)}
              onClick={() => updateReview(kind, 'approved')}
            >
              {updating === `${kind}-approved` ? 'Approving…' : 'Approve'}
            </Button>
            <Button
              size="small"
              variant="outlined"
              color="error"
              startIcon={<RejectIcon />}
              disabled={status === 'rejected' || Boolean(updating)}
              onClick={() => updateReview(kind, 'rejected')}
            >
              {updating === `${kind}-rejected` ? 'Rejecting…' : 'Reject'}
            </Button>
          </Stack>
        </CardContent>
      </Card>
    );
  };

  return (
    <Box sx={{ p: 3 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={2} sx={{ mb: 3 }}>
        <Box>
          <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/investors')} sx={{ mb: 1 }}>
            Investors
          </Button>
          <Typography variant="h4" fontWeight={700}>
            {investor.name}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {investor.legalName} · {investor.type}
            {investor.entityType ? ` (${investor.entityType})` : ''}
          </Typography>
        </Box>
        <Stack direction="row" spacing={1} alignItems="center">
          {dueDiligence?.overallStatus && (
            <Chip
              label={dueDiligence.overallStatus === 'compliant' ? 'Compliant' : 'Not compliant'}
              color={dueDiligence.overallStatus === 'compliant' ? 'success' : 'warning'}
            />
          )}
          <Button variant="outlined" startIcon={<EditIcon />} onClick={() => navigate(`/investors/${investorId}/edit`)}>
            Edit
          </Button>
        </Stack>
      </Stack>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="h6" gutterBottom>
            Investor Information
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
            <Field label="Domicile" value={investor.domicile} />
            <Field label="Tax Residence" value={investor.taxResidence} />
            <Field label="Tax ID" value={investor.taxId} />
            <Field label="Registration Number" value={investor.registrationNumber} />
            <Field label="Accredited Investor" value={investor.accreditedInvestor ? 'Yes' : 'No'} />
            <Field label="Qualified Purchaser" value={investor.qualifiedPurchaser ? 'Yes' : 'No'} />
          </Box>
          <Divider sx={{ my: 2 }} />
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
            <Field label="Primary Contact" value={investor.primaryContact} />
            <Field label="Email" value={investor.primaryEmail} />
            <Field label="Phone" value={investor.primaryPhone} />
            <Field
              label="Address"
              value={[investor.address, investor.city, investor.state, investor.postalCode, investor.country]
                .filter(Boolean)
                .join(', ')}
            />
          </Box>
          {investor.notes && (
            <>
              <Divider sx={{ my: 2 }} />
              <Field label="Notes" value={investor.notes} />
            </>
          )}
        </CardContent>
      </Card>

      <Typography variant="h6" gutterBottom>
        Due Diligence
      </Typography>
      {actionError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {actionError}
        </Alert>
      )}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, mb: 3 }}>
        {reviewCard('kyc')}
        {reviewCard('aml')}
      </Box>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="h6" gutterBottom>
            Portfolio (active commitments)
          </Typography>
          {metrics ? (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
              <Field label="Funds" value={metrics.fundCount} />
              <Field label="Committed" value={formatMoney(metrics.totalCommitments)} />
              <Field label="Called" value={formatMoney(metrics.totalCalled)} />
              <Field label="Returned" value={formatMoney(metrics.totalReturned)} />
              <Field label="Unfunded" value={formatMoney(metrics.totalUnfunded)} />
              <Field label="Call Rate" value={`${(toNumber(metrics.callRate) * 100).toFixed(1)}%`} />
            </Box>
          ) : (
            <Typography variant="body2" color="text.secondary">
              Portfolio metrics are unavailable.
            </Typography>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <Typography variant="h6">Commitments</Typography>
            <Button size="small" onClick={() => navigate('/commitments')}>
              Manage commitments
            </Button>
          </Stack>
          {commitments.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              This investor has no commitments yet.
            </Typography>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Fund</TableCell>
                  <TableCell>Date</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell align="right">Commitment</TableCell>
                  <TableCell align="right">Called</TableCell>
                  <TableCell align="right">Unfunded</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {commitments.map((c) => {
                  const currency = c.fund?.currency || 'USD';
                  return (
                    <TableRow key={c.id} hover>
                      <TableCell>
                        {c.fund ? (
                          <Button size="small" onClick={() => navigate(`/funds/${c.fund.id}`)}>
                            {c.fund.name}
                          </Button>
                        ) : (
                          `Fund #${c.fundId}`
                        )}
                      </TableCell>
                      <TableCell>{formatDateShort(c.commitmentDate)}</TableCell>
                      <TableCell>
                        <Chip label={c.status} size="small" color={c.status === 'active' ? 'success' : 'default'} />
                      </TableCell>
                      <TableCell align="right">{formatMoney(c.commitmentAmount, currency)}</TableCell>
                      <TableCell align="right">{formatMoney(c.capitalCalled, currency)}</TableCell>
                      <TableCell align="right">
                        {formatMoney(
                          c.unfundedCommitment ?? toNumber(c.commitmentAmount) - toNumber(c.capitalCalled),
                          currency
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </Box>
  );
};

export default InvestorDetails;
