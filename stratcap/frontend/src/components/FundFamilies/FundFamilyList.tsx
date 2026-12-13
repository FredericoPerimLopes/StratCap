import React, { useEffect, useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import {
  Box,
  IconButton,
  Chip,
  Typography,
  Button,
  Stack
} from '@mui/material';
import {
  Edit as EditIcon,
  Visibility as ViewIcon,
  Delete as DeleteIcon,
  Add as AddIcon
} from '@mui/icons-material';

import { AppDispatch, RootState } from '../../store';
import { fetchFundFamilies, deleteFundFamily, FundFamily } from '../../store/slices/fundFamilySlice';
import { ListTemplate, TableColumn, ActionButton } from '../common/PageTemplate/ListTemplate';
import { DashboardTemplate, MetricCard } from '../common/PageTemplate/DashboardTemplate';
import { commitmentAPI, fundAPI } from '../../services/api';
import { asList, toNumber } from '../../utils/apiData';


const FundFamilyList: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const { fundFamilies, isLoading, error } = useSelector((state: RootState) => state.fundFamily);

  useEffect(() => {
    dispatch(fetchFundFamilies());
  }, [dispatch]);

  // Live funds and commitments drive the per-family and portfolio metrics.
  const [funds, setFunds] = useState<any[]>([]);
  const [commitments, setCommitments] = useState<any[]>([]);
  const [metricsLoading, setMetricsLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fundAPI.getAll({ limit: 100 }).then((r) => asList(r.data)).catch(() => []),
      commitmentAPI.getAll({ limit: 100 }).then((r) => asList(r.data)).catch(() => []),
    ]).then(([f, c]) => {
      if (cancelled) return;
      setFunds(f);
      setCommitments(c);
      setMetricsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const rows: FundFamily[] = useMemo(() => {
    return fundFamilies.map((family) => {
      const familyFunds = funds.length
        ? funds.filter((f) => Number(f.fundFamilyId) === Number(family.id))
        : family.funds || [];
      const fundIds = new Set(familyFunds.map((f: any) => Number(f.id)));
      const familyCommitments = commitments.filter(
        (c) => fundIds.has(Number(c.fundId)) && c.status !== 'terminated'
      );
      return {
        ...family,
        fundCount: familyFunds.length,
        totalAUM: familyFunds.reduce((sum: number, f: any) => sum + toNumber(f.targetSize), 0),
        investorCount: new Set(familyCommitments.map((c) => c.investorEntityId)).size,
      };
    });
  }, [fundFamilies, funds, commitments]);

  const totalTarget = rows.reduce((sum, r) => sum + (r.totalAUM || 0), 0);
  const totalFunds = rows.reduce((sum, r) => sum + (r.fundCount || 0), 0);
  const totalInvestors = new Set(commitments.filter((c) => c.status !== 'terminated').map((c) => c.investorEntityId)).size;
  const totalCommitted = commitments
    .filter((c) => c.status !== 'terminated')
    .reduce((sum, c) => sum + toNumber(c.commitmentAmount), 0);

  const metrics: MetricCard[] = [
    {
      title: 'Total Target Size',
      value: formatCompactCurrency(totalTarget),
      subtitle: 'Sum of fund target sizes',
      loading: metricsLoading,
    },
    {
      title: 'Total Funds',
      value: totalFunds.toLocaleString(),
      subtitle: `Across ${rows.length} famil${rows.length === 1 ? 'y' : 'ies'}`,
      loading: metricsLoading,
    },
    {
      title: 'Investors',
      value: totalInvestors.toLocaleString(),
      subtitle: 'With a live commitment',
      loading: metricsLoading,
    },
    {
      title: 'Total Commitments',
      value: formatCompactCurrency(totalCommitted),
      subtitle: 'Committed capital',
      loading: metricsLoading,
    },
  ];

  function formatCompactCurrency(amount: number) {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(amount);
  }

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
      notation: amount >= 1e9 ? 'compact' : 'standard'
    }).format(amount);
  };

  const getStatusColor = (status: string): 'success' | 'warning' | 'error' | 'default' => {
    switch (status) {
      case 'active': return 'success';
      case 'inactive': return 'warning';
      case 'archived': return 'error';
      default: return 'default';
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await dispatch(deleteFundFamily(id)).unwrap();
    } catch (error: any) {
      window.alert(error?.message || 'Failed to delete fund family');
    }
  };

  const handleView = (fundFamily: FundFamily) => {
    navigate(`/fund-families/${fundFamily.id}`);
  };

  const handleEdit = (fundFamily: FundFamily) => {
    navigate(`/fund-families/${fundFamily.id}/edit`);
  };

  const handleCreate = () => {
    navigate('/fund-families/new');
  };

  // Table columns configuration
  const columns: TableColumn[] = [
    {
      id: 'name',
      label: 'Fund Family',
      sortable: true,
      format: (value: any) => (
        <Box>
          <Typography variant="body2" fontWeight={600} color="text.primary">
            {value}
          </Typography>
        </Box>
      )
    },
    {
      id: 'managementCompany',
      label: 'Management Company',
      sortable: true,
      format: (value) => (
        <Typography variant="body2" color="text.primary">
          {value || '-'}
        </Typography>
      )
    },
    {
      id: 'totalAUM',
      label: 'Target Size',
      align: 'right',
      sortable: true,
      format: (value) => (
        <Typography variant="body2" fontWeight={600} color="text.primary">
          {value ? formatCurrency(value) : '-'}
        </Typography>
      )
    },
    {
      id: 'fundCount',
      label: 'Funds',
      align: 'center',
      sortable: true,
      format: (value) => (
        <Chip 
          label={value || 0} 
          size="small" 
          variant="outlined"
          color="primary"
        />
      )
    },
    {
      id: 'investorCount',
      label: 'Investors',
      align: 'center',
      sortable: true,
      format: (value) => (
        <Typography variant="body2" color="text.primary">
          {value?.toLocaleString() || 0}
        </Typography>
      )
    },
    {
      id: 'status',
      label: 'Status',
      align: 'center',
      format: (value) => (
        <Chip 
          label={value} 
          size="small" 
          color={getStatusColor(value)}
          variant="outlined"
        />
      )
    }
  ];

  // Action buttons for the page header
  const actions: ActionButton[] = [
    {
      label: 'New Fund Family',
      onClick: handleCreate,
      variant: 'contained',
      startIcon: <AddIcon />,
      color: 'primary'
    }
  ];

  // Row actions
  const renderRowActions = (row: FundFamily) => (
    <Stack direction="row" spacing={1}>
      <IconButton
        size="small"
        onClick={() => handleView(row)}
        sx={{ color: 'primary.main' }}
      >
        <ViewIcon fontSize="small" />
      </IconButton>
      <IconButton
        size="small"
        onClick={() => handleEdit(row)}
        sx={{ color: 'info.main' }}
      >
        <EditIcon fontSize="small" />
      </IconButton>
      <IconButton
        size="small"
        onClick={() => handleDelete(row.id)}
        sx={{ color: 'error.main' }}
      >
        <DeleteIcon fontSize="small" />
      </IconButton>
    </Stack>
  );

  if (error) {
    return (
      <Box sx={{ p: 3 }}>
        <Typography color="error">
          Error loading fund families: {error}
        </Typography>
      </Box>
    );
  }

  return (
    <DashboardTemplate
      title="Fund Family Management"
      subtitle="Manage and monitor your fund family portfolio"
      metrics={metrics}
      actions={
        <Button
          variant="contained"
          startIcon={<AddIcon />}
          onClick={handleCreate}
          size="large"
        >
          New Fund Family
        </Button>
      }
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        {/* Fund Families Table */}
        <Box>
          <ListTemplate
            title="Fund Families"
            subtitle={`${rows.length} fund ${rows.length === 1 ? 'family' : 'families'} in your portfolio`}
            data={rows}
            columns={columns}
            actions={actions}
            loading={isLoading}
            emptyMessage="No fund families found. Create your first fund family to get started."
            onRowClick={handleView}
            renderRowActions={renderRowActions}
            searchable
            filterable
          />
        </Box>
      </Box>
    </DashboardTemplate>
  );
};

export default FundFamilyList;