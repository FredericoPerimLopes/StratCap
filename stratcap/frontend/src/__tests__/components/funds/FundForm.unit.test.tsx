import React from 'react';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  apiError,
  apiResponse,
  createMockFund,
  createMockFundFamily,
  deferred,
  renderWithRouter,
} from '../../setup/mocks';
import FundForm from '../../../components/Funds/FundForm';
import { fundAPI, fundFamilyAPI } from '../../../services/api';

jest.mock('../../../services/api', () => jest.requireActual('../../setup/mocks').createApiModuleMock());

const mockFund = createMockFund();
const fundFamilies = [createMockFundFamily(), createMockFundFamily({ id: 2, name: 'Another Fund Family', code: 'AFF' })];

const api = {
  create: fundAPI.create as jest.Mock,
  update: fundAPI.update as jest.Mock,
  getById: fundAPI.getById as jest.Mock,
  families: fundFamilyAPI.getAll as jest.Mock,
};

/** Render, then wait for the fund-family request so its state update lands inside act(). */
const renderForm = async (ui: React.ReactElement) => {
  const result = renderWithRouter(ui);
  await waitFor(() => expect(api.families).toHaveBeenCalled());
  await screen.findByRole('option', { name: /test fund family/i });
  return result;
};

/** Fill every required field with valid values. */
const fillRequired = async (user: ReturnType<typeof userEvent.setup>, overrides: { name?: string; targetSize?: string } = {}) => {
  // Wait for the fund families request so the select has its options.
  await screen.findByRole('option', { name: /another fund family/i });
  await user.selectOptions(await screen.findByLabelText(/fund family/i), '1');
  await user.type(screen.getByLabelText(/fund name/i), overrides.name ?? 'New Test Fund');
  await user.type(screen.getByLabelText(/fund code/i), 'NTF1');
  await user.type(screen.getByLabelText(/target size/i), overrides.targetSize ?? '100000000');
};

describe('FundForm Component', () => {
  const defaultProps = {
    onSubmit: jest.fn(),
    onCancel: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    api.families.mockResolvedValue(apiResponse(fundFamilies));
    api.create.mockImplementation((payload: any) => Promise.resolve(apiResponse({ id: 99, ...payload })));
    api.update.mockImplementation((id: number, payload: any) => Promise.resolve(apiResponse({ ...mockFund, ...payload, id })));
  });

  describe('Rendering', () => {
    it('renders create fund form correctly', async () => {
      renderWithRouter(<FundForm {...defaultProps} />);

      expect(screen.getByRole('heading', { name: /create new fund/i })).toBeInTheDocument();
      expect(screen.getByLabelText(/fund family/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/fund name/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/fund type/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/target size/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/vintage year/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/management fee rate/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/carried interest rate/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/preferred return rate/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /create fund/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
      expect(await screen.findByRole('option', { name: /another fund family/i })).toBeInTheDocument();
    });

    it('renders edit fund form correctly when fund is provided', async () => {
      await renderForm(<FundForm {...defaultProps} fund={mockFund as any} />);

      expect(screen.getByRole('heading', { name: /edit fund/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /update fund/i })).toBeInTheDocument();
      expect(screen.getByLabelText(/status/i)).toBeInTheDocument();
    });

    it('pre-fills form fields from the stored decimals when editing', async () => {
      await renderForm(<FundForm {...defaultProps} fund={mockFund as any} />);

      expect(screen.getByLabelText(/fund name/i)).toHaveValue(mockFund.name);
      expect(screen.getByLabelText(/fund type/i)).toHaveValue(mockFund.type);
      expect(screen.getByLabelText(/target size/i)).toHaveValue('500000000');
      expect(screen.getByLabelText(/vintage year/i)).toHaveValue(2024);
      // Rates are stored as decimals and edited as percents.
      expect(screen.getByLabelText(/management fee rate/i)).toHaveValue(2);
      expect(screen.getByLabelText(/carried interest rate/i)).toHaveValue(20);
      expect(screen.getByLabelText(/preferred return rate/i)).toHaveValue(8);
    });

    it('loads the fund from the API when mounted on an edit route', async () => {
      (api.getById as jest.Mock).mockResolvedValue(apiResponse(mockFund));
      renderWithRouter(<FundForm />, { route: '/funds/7/edit', path: '/funds/:id/edit' });

      expect(await screen.findByDisplayValue(mockFund.name)).toBeInTheDocument();
      await screen.findByRole('option', { name: /test fund family/i });
      expect(api.getById).toHaveBeenCalledWith(7);
    });
  });

  describe('Form Validation', () => {
    it('displays validation errors for required fields', async () => {
      const user = userEvent.setup();
      await renderForm(<FundForm {...defaultProps} />);

      await user.click(screen.getByRole('button', { name: /create fund/i }));

      expect(await screen.findByText(/fund family is required/i)).toBeInTheDocument();
      expect(screen.getByText(/fund name is required/i)).toBeInTheDocument();
      expect(screen.getByText(/fund code is required/i)).toBeInTheDocument();
      expect(screen.getByText(/target size must be a positive number/i)).toBeInTheDocument();
      expect(api.create).not.toHaveBeenCalled();
      expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    });

    it('validates target size is a positive number', async () => {
      const user = userEvent.setup();
      renderWithRouter(<FundForm {...defaultProps} />);

      await fillRequired(user, { targetSize: '-1000000' });
      await user.click(screen.getByRole('button', { name: /create fund/i }));

      expect(await screen.findByText(/target size must be a positive number/i)).toBeInTheDocument();
      expect(api.create).not.toHaveBeenCalled();
    });

    it('validates vintage year is valid', async () => {
      const user = userEvent.setup();
      renderWithRouter(<FundForm {...defaultProps} />);

      await fillRequired(user);
      const vintage = screen.getByLabelText(/vintage year/i);
      await user.clear(vintage);
      await user.type(vintage, '1800');
      await user.click(screen.getByRole('button', { name: /create fund/i }));

      expect(await screen.findByText(/vintage must be a year between 1900 and 2100/i)).toBeInTheDocument();
    });

    it('validates management fee rate is within valid range', async () => {
      const user = userEvent.setup();
      renderWithRouter(<FundForm {...defaultProps} />);

      await fillRequired(user);
      const fee = screen.getByLabelText(/management fee rate/i);
      await user.clear(fee);
      await user.type(fee, '15');
      await user.click(screen.getByRole('button', { name: /create fund/i }));

      expect(await screen.findByText(/management fee must be a percentage between 0 and 10/i)).toBeInTheDocument();
    });

    it('validates carried interest rate is within valid range', async () => {
      const user = userEvent.setup();
      renderWithRouter(<FundForm {...defaultProps} />);

      await fillRequired(user);
      const carry = screen.getByLabelText(/carried interest rate/i);
      await user.clear(carry);
      await user.type(carry, '60');
      await user.click(screen.getByRole('button', { name: /create fund/i }));

      expect(await screen.findByText(/carried interest must be a percentage between 0 and 50/i)).toBeInTheDocument();
    });

    it('rejects a hard cap below the target size', async () => {
      const user = userEvent.setup();
      renderWithRouter(<FundForm {...defaultProps} />);

      await fillRequired(user);
      await user.type(screen.getByLabelText(/hard cap/i), '50000000');
      await user.click(screen.getByRole('button', { name: /create fund/i }));

      expect(await screen.findByText(/hard cap cannot be below the target size/i)).toBeInTheDocument();
    });
  });

  describe('Form Submission', () => {
    it('submits form with valid data for new fund, sending rates as decimals', async () => {
      const user = userEvent.setup();
      renderWithRouter(<FundForm {...defaultProps} />);

      await fillRequired(user);
      await user.selectOptions(screen.getByLabelText(/fund type/i), 'feeder');
      await user.click(screen.getByRole('button', { name: /create fund/i }));

      await waitFor(() => expect(defaultProps.onSubmit).toHaveBeenCalled());
      expect(api.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fundFamilyId: 1,
          name: 'New Test Fund',
          code: 'NTF1',
          type: 'feeder',
          vintage: new Date().getFullYear(),
          targetSize: '100000000',
          managementFeeRate: '0.02',
          carriedInterestRate: '0.2',
          preferredReturnRate: '0.08',
          currency: 'USD',
        })
      );
      expect(api.create.mock.calls[0][0]).not.toHaveProperty('status');
      expect(defaultProps.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ id: 99, name: 'New Test Fund' }));
    });

    it('submits form with updated data for existing fund', async () => {
      const user = userEvent.setup();
      renderWithRouter(<FundForm {...defaultProps} fund={mockFund as any} />);

      const nameInput = screen.getByLabelText(/fund name/i);
      await user.clear(nameInput);
      await user.type(nameInput, 'Updated Fund Name');
      await user.click(screen.getByRole('button', { name: /update fund/i }));

      await waitFor(() => expect(defaultProps.onSubmit).toHaveBeenCalled());
      expect(api.update).toHaveBeenCalledWith(
        mockFund.id,
        expect.objectContaining({ name: 'Updated Fund Name', status: 'investing', hardCap: '600000000' })
      );
      expect(defaultProps.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ id: mockFund.id, name: 'Updated Fund Name' }));
    });

    it('shows loading state during submission', async () => {
      const user = userEvent.setup();
      const pending = deferred<any>();
      api.create.mockReturnValue(pending.promise);
      renderWithRouter(<FundForm {...defaultProps} />);

      await fillRequired(user);
      await user.click(screen.getByRole('button', { name: /create fund/i }));

      const busy = await screen.findByRole('button', { name: /saving/i });
      expect(busy).toBeDisabled();

      pending.resolve(apiResponse(mockFund));
      await waitFor(() => expect(defaultProps.onSubmit).toHaveBeenCalled());
      expect(screen.getByRole('button', { name: /create fund/i })).not.toBeDisabled();
    });

    it('handles API errors gracefully', async () => {
      const user = userEvent.setup();
      api.create.mockRejectedValue(apiError(400, { success: false, message: 'Fund code already exists' }));
      renderWithRouter(<FundForm {...defaultProps} />);

      await fillRequired(user);
      await user.click(screen.getByRole('button', { name: /create fund/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent(/fund code already exists/i);
      expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    });
  });

  describe('Form Interactions', () => {
    it('calls onCancel when cancel button is clicked', async () => {
      const user = userEvent.setup();
      await renderForm(<FundForm {...defaultProps} />);

      await user.click(screen.getByRole('button', { name: /cancel/i }));

      expect(defaultProps.onCancel).toHaveBeenCalled();
    });

    it('strips thousands separators from amounts before sending', async () => {
      const user = userEvent.setup();
      renderWithRouter(<FundForm {...defaultProps} />);

      await fillRequired(user, { targetSize: '250,000,000' });
      await user.click(screen.getByRole('button', { name: /create fund/i }));

      await waitFor(() => expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ targetSize: '250000000' })));
    });

    it('pre-selects the fund family when only one exists', async () => {
      api.families.mockResolvedValue(apiResponse([createMockFundFamily()]));
      renderWithRouter(<FundForm {...defaultProps} />);

      await waitFor(() => expect(screen.getByLabelText(/fund family/i)).toHaveValue('1'));
    });

    it('labels amount fields with the chosen currency', async () => {
      const user = userEvent.setup();
      await renderForm(<FundForm {...defaultProps} />);

      await user.selectOptions(screen.getByLabelText(/currency/i), 'EUR');

      expect(screen.getByLabelText(/target size \(EUR\)/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/hard cap \(EUR\)/i)).toBeInTheDocument();
    });
  });

  describe('Accessibility', () => {
    it('marks required inputs as required', async () => {
      await renderForm(<FundForm {...defaultProps} />);

      expect(screen.getByLabelText(/fund name/i)).toBeRequired();
      expect(screen.getByLabelText(/fund code/i)).toBeRequired();
      expect(screen.getByLabelText(/fund type/i)).toBeRequired();
      expect(screen.getByLabelText(/target size/i)).toBeRequired();
      expect(screen.getByLabelText(/hard cap/i)).not.toBeRequired();
    });

    it('moves focus through the fields in reading order', async () => {
      const user = userEvent.setup();
      await renderForm(<FundForm {...defaultProps} />);

      await user.click(screen.getByLabelText(/fund name/i));
      expect(screen.getByLabelText(/fund name/i)).toHaveFocus();

      await user.tab();
      expect(screen.getByLabelText(/fund code/i)).toHaveFocus();
      await user.tab();
      expect(screen.getByLabelText(/fund type/i)).toHaveFocus();
    });
  });
});
