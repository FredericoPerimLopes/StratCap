import React from 'react';
import { useParams, useSearchParams, Link } from 'react-router-dom';
import { Box, Button, Typography } from '@mui/material';
import { ArrowBack as BackIcon } from '@mui/icons-material';
import CapitalAccountStatement from './CapitalAccountStatement';
import ReportsList from './ReportsList';

const ReportViewer: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();

  const fundId = Number(searchParams.get('fundId') || 0);
  const investorId = Number(searchParams.get('investorId') || 0);
  const startDate = searchParams.get('startDate') || undefined;
  const endDate = searchParams.get('endDate') || undefined;

  if (id === 'capital-account' && fundId > 0 && investorId > 0) {
    return (
      <Box sx={{ p: 2 }}>
        <CapitalAccountStatement
          fundId={fundId}
          investorId={investorId}
          startDate={startDate}
          endDate={endDate}
        />
      </Box>
    );
  }

  return (
    <Box sx={{ p: 2 }}>
      <Box sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 2 }}>
        <Button component={Link} to="/reports" startIcon={<BackIcon />} variant="outlined" size="small">
          Back to Reports
        </Button>
        <Typography variant="h6">Live Reports Hub</Typography>
      </Box>
      <ReportsList defaultTab={id === 'capital-account' ? 'capital-accounts' : 'performance'} />
    </Box>
  );
};

export default ReportViewer;
