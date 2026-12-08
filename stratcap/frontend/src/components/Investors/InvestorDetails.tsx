import React, { useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Typography } from '@mui/material';
import { ArrowBack as ArrowLeftIcon, Edit as PencilIcon } from '@mui/icons-material';
import { AppDispatch, RootState } from '../../store/store';
import { fetchInvestorById } from '../../store/slices/investorSlice';

const InvestorDetails: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const dispatch = useDispatch<AppDispatch>();
  const { currentInvestor, isLoading, error } = useSelector((state: RootState) => state.investor);
  const investor = currentInvestor?.id === Number(id) ? currentInvestor : null;

  useEffect(() => {
    if (id) {
      dispatch(fetchInvestorById(Number(id)));
    }
  }, [dispatch, id]);

  if (error) {
    return (
      <Box sx={{ p: 2 }}>
        <Alert severity="error">{error}</Alert>
      </Box>
    );
  }

  if (isLoading || !investor) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 400 }}>
        <CircularProgress size={48} />
      </Box>
    );
  }

  const fields: Array<{ label: string; value: React.ReactNode }> = [
    { label: 'Legal Name', value: investor.legalName },
    { label: 'Type', value: <Chip label={investor.type} size="small" color="primary" variant="outlined" /> },
    { label: 'Domicile', value: investor.domicile },
    { label: 'Tax Residence', value: investor.taxResidence || '—' },
    { label: 'Accredited Investor', value: investor.accreditedInvestor ? 'Yes' : 'No' },
    { label: 'Qualified Purchaser', value: investor.qualifiedPurchaser ? 'Yes' : 'No' },
    { label: 'Created', value: investor.createdAt ? new Date(investor.createdAt).toLocaleDateString() : '—' },
  ];

  return (
    <Box sx={{ p: 2 }}>
      <Card>
        <CardContent>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
            <Box sx={{ display: 'flex', alignItems: 'center' }}>
              <Button startIcon={<ArrowLeftIcon />} onClick={() => navigate('/investors')} sx={{ mr: 2 }}>
                Back
              </Button>
              <Typography variant="h4" component="h1" sx={{ fontWeight: 'bold' }}>
                {investor.name}
              </Typography>
            </Box>
            <Button component={Link} to={`/investors/${investor.id}/edit`} variant="outlined" startIcon={<PencilIcon />}>
              Edit
            </Button>
          </Box>

          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(4, 1fr)' }, gap: 3, mt: 2 }}>
            {fields.map(({ label, value }) => (
              <Box key={label} sx={{ borderLeft: 4, borderColor: 'primary.main', pl: 2 }}>
                <Typography variant="body2" color="text.secondary">{label}</Typography>
                <Typography variant="body2" component="div" sx={{ fontWeight: 600 }}>
                  {value}
                </Typography>
              </Box>
            ))}
          </Box>
        </CardContent>
      </Card>
    </Box>
  );
};

export default InvestorDetails;
