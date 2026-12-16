import { createSlice, createAsyncThunk } from '@reduxjs/toolkit';
import { fundFamilyAPI } from '../../services/api';
import { apiErrorMessage, rowsOf } from '../../utils/apiData';
import type { Pagination } from '../../types/api';

export interface FundFamily {
  id: number;
  name: string;
  code: string;
  description?: string;
  managementCompany: string;
  primaryCurrency: string;
  fiscalYearEnd: string;
  status: 'active' | 'inactive' | 'archived';
  settings?: Record<string, any>;
  createdAt?: string;
  updatedAt?: string;
  funds?: any[];
  users?: any[];
  // Additional properties used in FundFamilyList component
  totalAUM?: number;
  fundCount?: number;
  investorCount?: number;
  averageIRR?: number;
}

interface FundFamilyState {
  fundFamilies: FundFamily[];
  currentFundFamily: FundFamily | null;
  summary: any | null;
  loading: boolean;
  isLoading: boolean;
  error: string | null;
  pagination: Pagination | null;
}

const initialState: FundFamilyState = {
  fundFamilies: [],
  currentFundFamily: null,
  summary: null,
  loading: false,
  isLoading: false,
  error: null,
  pagination: null,
};

// Async thunks
export const fetchFundFamilies = createAsyncThunk(
  'fundFamily/fetchFundFamilies',
  async (params?: { page?: number; limit?: number; search?: string; status?: string }) => {
    const response = await fundFamilyAPI.getAll(params);
    return { rows: rowsOf<FundFamily>(response.data), pagination: response.data.pagination ?? null };
  }
);

export const fetchFundFamilyById = createAsyncThunk(
  'fundFamily/fetchFundFamilyById',
  async (id: number) => {
    const response = await fundFamilyAPI.getById(id);
    return response.data;
  }
);

export const createFundFamily = createAsyncThunk(
  'fundFamily/createFundFamily',
  async (data: Partial<FundFamily>) => {
    try {
      const response = await fundFamilyAPI.create(data);
      return response.data;
    } catch (error) {
      throw new Error(apiErrorMessage(error, 'Failed to create fund family'));
    }
  }
);

export const updateFundFamily = createAsyncThunk(
  'fundFamily/updateFundFamily',
  async ({ id, data }: { id: number; data: Partial<FundFamily> }) => {
    try {
      const response = await fundFamilyAPI.update(id, data);
      return response.data;
    } catch (error) {
      throw new Error(apiErrorMessage(error, 'Failed to update fund family'));
    }
  }
);

export const deleteFundFamily = createAsyncThunk(
  'fundFamily/deleteFundFamily',
  async (id: number) => {
    try {
      await fundFamilyAPI.delete(id);
      return id;
    } catch (error) {
      throw new Error(apiErrorMessage(error, 'Failed to delete fund family'));
    }
  }
);

export const fetchFundFamilySummary = createAsyncThunk(
  'fundFamily/fetchFundFamilySummary',
  async (id: number) => {
    const response = await fundFamilyAPI.getSummary(id);
    return response.data;
  }
);

const fundFamilySlice = createSlice({
  name: 'fundFamily',
  initialState,
  reducers: {
    clearError: (state) => {
      state.error = null;
    },
    clearCurrentFundFamily: (state) => {
      state.currentFundFamily = null;
    },
  },
  extraReducers: (builder) => {
    builder
      // Fetch Fund Families
      .addCase(fetchFundFamilies.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(fetchFundFamilies.fulfilled, (state, action) => {
        state.isLoading = false;
        state.fundFamilies = action.payload.rows;
        state.pagination = action.payload.pagination;
      })
      .addCase(fetchFundFamilies.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.error.message || 'Failed to fetch fund families';
      })
      
      // Fetch Fund Family by ID
      .addCase(fetchFundFamilyById.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(fetchFundFamilyById.fulfilled, (state, action) => {
        state.isLoading = false;
        state.currentFundFamily = action.payload.data;
      })
      .addCase(fetchFundFamilyById.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.error.message || 'Failed to fetch fund family';
      })
      
      // Create Fund Family
      .addCase(createFundFamily.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(createFundFamily.fulfilled, (state, action) => {
        state.isLoading = false;
        state.fundFamilies.unshift(action.payload.data);
      })
      .addCase(createFundFamily.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.error.message || 'Failed to create fund family';
      })
      
      // Update Fund Family
      .addCase(updateFundFamily.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(updateFundFamily.fulfilled, (state, action) => {
        state.isLoading = false;
        const index = state.fundFamilies.findIndex(
          (ff) => ff.id === action.payload.data.id
        );
        if (index !== -1) {
          state.fundFamilies[index] = action.payload.data;
        }
        if (state.currentFundFamily?.id === action.payload.data.id) {
          state.currentFundFamily = action.payload.data;
        }
      })
      .addCase(updateFundFamily.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.error.message || 'Failed to update fund family';
      })
      
      // Delete Fund Family
      .addCase(deleteFundFamily.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(deleteFundFamily.fulfilled, (state, action) => {
        state.isLoading = false;
        state.fundFamilies = state.fundFamilies.filter(
          (ff) => ff.id !== action.payload
        );
        if (state.currentFundFamily?.id === action.payload) {
          state.currentFundFamily = null;
        }
      })
      .addCase(deleteFundFamily.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.error.message || 'Failed to delete fund family';
      })
      
      // Fetch Fund Family Summary
      .addCase(fetchFundFamilySummary.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchFundFamilySummary.fulfilled, (state, action) => {
        state.loading = false;
        state.summary = action.payload;
      })
      .addCase(fetchFundFamilySummary.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || 'Failed to fetch fund family summary';
      });
  },
});

export const { clearError, clearCurrentFundFamily } = fundFamilySlice.actions;
export default fundFamilySlice.reducer;