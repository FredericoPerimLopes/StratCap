import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { authAPI } from '../../services/api';
import { apiErrorMessage } from '../../utils/apiData';

export interface User {
  id: number;
  email: string;
  firstName: string;
  lastName: string;
  role: 'admin' | 'manager' | 'analyst' | 'viewer';
  isActive: boolean;
  mfaEnabled: boolean;
  lastLogin?: string;
  /** Set on investor (LP) logins: the one investor entity the account may see. */
  investorEntityId?: number | null;
}

interface AuthState {
  user: User | null;
  token: string | null;
  refreshToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
}

const initialState: AuthState = {
  user: null,
  token: localStorage.getItem('token'),
  refreshToken: localStorage.getItem('refreshToken'),
  isAuthenticated: false,
  isLoading: false,
  error: null,
};

// "401 Invalid email or password": status plus the server's own message.
const loginErrorMessage = (err: any): string => {
  const message = apiErrorMessage(err, 'Login failed');
  const status = err?.response?.status;
  return status ? `${status} ${message}` : message;
};

// Async thunks
export const login = createAsyncThunk<
  { user: User; token: string; refreshToken: string },
  { email: string; password: string; mfaToken?: string; rememberMe?: boolean },
  { rejectValue: string }
>('auth/login', async (credentials, { rejectWithValue }) => {
  try {
    const { email, password, mfaToken } = credentials;
    const response = await authAPI.login({ email, password, ...(mfaToken ? { mfaToken } : {}) });
    const { user, token, refreshToken } = response.data.data;
    localStorage.setItem('token', token);
    localStorage.setItem('refreshToken', refreshToken);
    return { user, token, refreshToken };
  } catch (err) {
    return rejectWithValue(loginErrorMessage(err));
  }
});

export const register = createAsyncThunk(
  'auth/register',
  async (userData: {
    email: string;
    password: string;
    firstName: string;
    lastName: string;
    role?: string;
  }) => {
    const response = await authAPI.register(userData);
    return response.data;
  }
);

export const logout = createAsyncThunk('auth/logout', async () => {
  await authAPI.logout();
  localStorage.removeItem('token');
  localStorage.removeItem('refreshToken');
});

export const checkAuth = createAsyncThunk('auth/checkAuth', async () => {
  const token = localStorage.getItem('token');
  if (!token) {
    throw new Error('No token found');
  }
  const response = await authAPI.getProfile();
  return response.data.data;
});

export const refreshTokens = createAsyncThunk(
  'auth/refreshToken',
  async (_, { getState }) => {
    const { auth } = getState() as { auth: AuthState };
    const refreshToken = auth.refreshToken || localStorage.getItem('refreshToken');
    
    if (!refreshToken) {
      throw new Error('No refresh token found');
    }
    
    const response = await authAPI.refreshToken(refreshToken);
    localStorage.setItem('token', response.data.data.token);
    localStorage.setItem('refreshToken', response.data.data.refreshToken);
    return response.data.data;
  }
);

export const updateProfile = createAsyncThunk(
  'auth/updateProfile',
  async (userData: { firstName?: string; lastName?: string }) => {
    const response = await authAPI.updateProfile(userData);
    return response.data.data;
  }
);

export const changePassword = createAsyncThunk(
  'auth/changePassword',
  async (passwordData: { currentPassword: string; newPassword: string }) => {
    // A password change revokes every earlier token; the API answers with a fresh pair.
    const response = await authAPI.changePassword(passwordData);
    const tokens = (response.data?.data ?? {}) as { token?: string; refreshToken?: string };
    if (tokens.token) localStorage.setItem('token', tokens.token);
    if (tokens.refreshToken) localStorage.setItem('refreshToken', tokens.refreshToken);
    return { token: tokens.token ?? null, refreshToken: tokens.refreshToken ?? null };
  }
);

/** Investor (LP) login: read-only role tied to one investor entity. */
export const isInvestorUser = (user: User | null | undefined): boolean =>
  !!user && user.role === 'viewer' && user.investorEntityId !== null && user.investorEntityId !== undefined;

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    clearError: (state) => {
      state.error = null;
    },
    setCredentials: (state, action: PayloadAction<{ user: User; token: string; refreshToken: string }>) => {
      const { user, token, refreshToken } = action.payload;
      state.user = user;
      state.token = token;
      state.refreshToken = refreshToken;
      state.isAuthenticated = true;
    },
    clearCredentials: (state) => {
      state.user = null;
      state.token = null;
      state.refreshToken = null;
      state.isAuthenticated = false;
    },
  },
  extraReducers: (builder) => {
    builder
      // Login
      .addCase(login.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(login.fulfilled, (state, action) => {
        state.isLoading = false;
        state.user = action.payload.user;
        state.token = action.payload.token;
        state.refreshToken = action.payload.refreshToken;
        state.isAuthenticated = true;
        state.error = null;
      })
      .addCase(login.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload || action.error.message || 'Login failed';
        state.isAuthenticated = false;
      })
      
      // Register
      .addCase(register.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(register.fulfilled, (state) => {
        state.isLoading = false;
        state.error = null;
      })
      .addCase(register.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.error.message || 'Registration failed';
      })
      
      // Logout
      .addCase(logout.fulfilled, (state) => {
        state.user = null;
        state.token = null;
        state.refreshToken = null;
        state.isAuthenticated = false;
        state.error = null;
      })
      
      // Check Auth
      .addCase(checkAuth.pending, (state) => {
        state.isLoading = true;
      })
      .addCase(checkAuth.fulfilled, (state, action) => {
        state.isLoading = false;
        state.user = action.payload;
        state.isAuthenticated = true;
      })
      .addCase(checkAuth.rejected, (state) => {
        state.isLoading = false;
        state.isAuthenticated = false;
        state.user = null;
        state.token = null;
        state.refreshToken = null;
        localStorage.removeItem('token');
        localStorage.removeItem('refreshToken');
      })
      
      // Refresh Token
      .addCase(refreshTokens.fulfilled, (state, action) => {
        state.user = action.payload.user;
        state.token = action.payload.token;
        state.refreshToken = action.payload.refreshToken;
        state.isAuthenticated = true;
      })
      .addCase(refreshTokens.rejected, (state) => {
        state.user = null;
        state.token = null;
        state.refreshToken = null;
        state.isAuthenticated = false;
        localStorage.removeItem('token');
        localStorage.removeItem('refreshToken');
      })
      
      // Update Profile
      .addCase(updateProfile.fulfilled, (state, action) => {
        if (state.user) {
          state.user = { ...state.user, ...action.payload };
        }
      })
      
      // Change Password
      .addCase(changePassword.fulfilled, (state, action) => {
        state.error = null;
        if (action.payload.token) state.token = action.payload.token;
        if (action.payload.refreshToken) state.refreshToken = action.payload.refreshToken;
      })
      .addCase(changePassword.rejected, (state, action) => {
        state.error = action.error.message || 'Password change failed';
      });
  },
});

export const { clearError, setCredentials, clearCredentials } = authSlice.actions;
export default authSlice.reducer;