import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiError, apiResponse, createMockInvestor, deferred, renderWithRouter } from '../../setup/mocks';
import InvestorForm from '../../../components/Investors/InvestorForm';
import { investorAPI } from '../../../services/api';

jest.mock('../../../services/api', () => jest.requireActual('../../setup/mocks').createApiModuleMock());

const mockInvestor = createMockInvestor();

const api = {
  create: investorAPI.create as jest.Mock,
  update: investorAPI.update as jest.Mock,
  getById: investorAPI.getById as jest.Mock,
};

const field = (name: RegExp) => screen.getByRole('textbox', { name });

const fillRequired = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(field(/^name/i), 'Acme Endowment');
  await user.type(field(/^legal name/i), 'Acme University Endowment Trust');
};

describe('InvestorForm Component', () => {
  const defaultProps = {
    onSubmit: jest.fn(),
    onCancel: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    api.create.mockImplementation((payload: any) => Promise.resolve(apiResponse({ id: 42, ...payload })));
    api.update.mockImplementation((id: number, payload: any) => Promise.resolve(apiResponse({ ...mockInvestor, ...payload, id })));
  });

  describe('Rendering', () => {
    it('renders create investor form correctly', () => {
      renderWithRouter(<InvestorForm {...defaultProps} />);

      expect(screen.getByRole('heading', { name: /create new investor/i })).toBeInTheDocument();
      expect(field(/^name/i)).toBeInTheDocument();
      expect(field(/^legal name/i)).toBeInTheDocument();
      expect(screen.getByRole('combobox')).toHaveTextContent(/institution/i);
      expect(field(/primary email/i)).toBeInTheDocument();
      expect(field(/primary phone/i)).toBeInTheDocument();
      expect(field(/tax id/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /create investor/i })).toBeInTheDocument();
    });

    it('renders edit investor form when investor is provided', () => {
      renderWithRouter(<InvestorForm {...defaultProps} investor={mockInvestor as any} />);

      expect(screen.getByRole('heading', { name: /edit investor/i })).toBeInTheDocument();
      expect(field(/^name/i)).toHaveValue(mockInvestor.name);
      expect(field(/primary email/i)).toHaveValue(mockInvestor.primaryEmail);
      expect(screen.getByRole('checkbox', { name: /accredited investor/i })).toBeChecked();
      expect(screen.getByText(/kyc and aml statuses are reviewed/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /update investor/i })).toBeInTheDocument();
    });

    it('renders address fields correctly', () => {
      renderWithRouter(<InvestorForm {...defaultProps} />);

      expect(field(/^address/i)).toBeInTheDocument();
      expect(field(/^city/i)).toBeInTheDocument();
      expect(field(/^state/i)).toBeInTheDocument();
      expect(field(/postal code/i)).toBeInTheDocument();
      expect(field(/^country$/i)).toBeInTheDocument();
      expect(field(/domicile/i)).toHaveValue('US');
    });

    it('loads the investor from the API when mounted on an edit route', async () => {
      api.getById.mockResolvedValue(apiResponse(mockInvestor));
      renderWithRouter(<InvestorForm />, { route: '/investors/11/edit', path: '/investors/:id/edit' });

      expect(await screen.findByDisplayValue(mockInvestor.legalName)).toBeInTheDocument();
      expect(api.getById).toHaveBeenCalledWith(11);
    });
  });

  describe('Form Validation', () => {
    it('validates required fields', async () => {
      const user = userEvent.setup();
      renderWithRouter(<InvestorForm {...defaultProps} />);

      await user.click(screen.getByRole('button', { name: /create investor/i }));

      expect(await screen.findByText(/^name is required/i)).toBeInTheDocument();
      expect(screen.getByText(/legal name is required/i)).toBeInTheDocument();
      expect(api.create).not.toHaveBeenCalled();
    });

    it('validates email format', async () => {
      const user = userEvent.setup();
      renderWithRouter(<InvestorForm {...defaultProps} />);

      await fillRequired(user);
      await user.type(field(/primary email/i), 'not-an-email');
      await user.click(screen.getByRole('button', { name: /create investor/i }));

      expect(await screen.findByText(/invalid email format/i)).toBeInTheDocument();
      expect(api.create).not.toHaveBeenCalled();
    });

    it('requires a 2-letter domicile code', async () => {
      const user = userEvent.setup();
      renderWithRouter(<InvestorForm {...defaultProps} />);

      await fillRequired(user);
      await user.clear(field(/domicile/i));
      await user.type(field(/domicile/i), 'U');
      await user.click(screen.getByRole('button', { name: /create investor/i }));

      expect(await screen.findByText(/domicile must be a 2-letter country code/i)).toBeInTheDocument();
    });

    it('only validates tax residence when one is entered', async () => {
      const user = userEvent.setup();
      renderWithRouter(<InvestorForm {...defaultProps} />);

      await fillRequired(user);
      await user.type(field(/tax residence/i), '1');
      await user.click(screen.getByRole('button', { name: /create investor/i }));

      expect(await screen.findByText(/tax residence must be a 2-letter country code/i)).toBeInTheDocument();

      await user.clear(field(/tax residence/i));
      await user.click(screen.getByRole('button', { name: /create investor/i }));

      await waitFor(() => expect(api.create).toHaveBeenCalled());
    });

    it('clears a field error once the field is edited', async () => {
      const user = userEvent.setup();
      renderWithRouter(<InvestorForm {...defaultProps} />);

      await user.click(screen.getByRole('button', { name: /create investor/i }));
      expect(await screen.findByText(/^name is required/i)).toBeInTheDocument();

      await user.type(field(/^name/i), 'A');

      expect(screen.queryByText(/^name is required/i)).not.toBeInTheDocument();
    });
  });

  describe('Form Submission', () => {
    it('submits form with complete investor data', async () => {
      const user = userEvent.setup();
      renderWithRouter(<InvestorForm {...defaultProps} />);

      await fillRequired(user);
      await user.click(screen.getByRole('combobox'));
      await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: /trust/i }));
      await user.type(field(/tax id/i), '12-3456789');
      await user.clear(field(/domicile/i));
      await user.type(field(/domicile/i), 'ky');
      await user.type(field(/primary email/i), 'ir@acme.example');
      await user.click(screen.getByRole('checkbox', { name: /accredited investor/i }));
      await user.click(screen.getByRole('button', { name: /create investor/i }));

      await waitFor(() => expect(defaultProps.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ id: 42 })));
      const payload = api.create.mock.calls[0][0];
      expect(payload).toEqual(
        expect.objectContaining({
          name: 'Acme Endowment',
          legalName: 'Acme University Endowment Trust',
          type: 'trust',
          taxId: '12-3456789',
          domicile: 'KY',
          primaryEmail: 'ir@acme.example',
          accreditedInvestor: true,
          qualifiedPurchaser: false,
        })
      );
      // Blank optional fields are dropped (the API rejects empty strings) and KYC/AML are never sent.
      expect(payload).not.toHaveProperty('city');
      expect(payload).not.toHaveProperty('taxResidence');
      expect(payload).not.toHaveProperty('kycStatus');
      expect(payload).not.toHaveProperty('amlStatus');
    });

    it('updates an existing investor', async () => {
      const user = userEvent.setup();
      renderWithRouter(<InvestorForm {...defaultProps} investor={mockInvestor as any} />);

      await user.clear(field(/^name/i));
      await user.type(field(/^name/i), 'Northwind Pension (Renamed)');
      await user.click(screen.getByRole('button', { name: /update investor/i }));

      await waitFor(() => expect(defaultProps.onSubmit).toHaveBeenCalled());
      expect(api.update).toHaveBeenCalledWith(mockInvestor.id, expect.objectContaining({ name: 'Northwind Pension (Renamed)' }));
      expect(api.create).not.toHaveBeenCalled();
    });

    it('shows loading state during submission', async () => {
      const user = userEvent.setup();
      const pending = deferred<any>();
      api.create.mockReturnValue(pending.promise);
      renderWithRouter(<InvestorForm {...defaultProps} />);

      await fillRequired(user);
      await user.click(screen.getByRole('button', { name: /create investor/i }));

      expect(await screen.findByRole('button', { name: /saving/i })).toBeDisabled();

      pending.resolve(apiResponse({ ...mockInvestor, id: 43 }));
      await waitFor(() => expect(defaultProps.onSubmit).toHaveBeenCalled());
    });

    it('handles API validation errors', async () => {
      const user = userEvent.setup();
      api.create.mockRejectedValue(
        apiError(400, { success: false, errors: [{ msg: 'Tax ID already registered' }] })
      );
      renderWithRouter(<InvestorForm {...defaultProps} />);

      await fillRequired(user);
      await user.click(screen.getByRole('button', { name: /create investor/i }));

      expect(await screen.findByText(/tax id already registered/i)).toBeInTheDocument();
      expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    });
  });

  describe('Form Interactions', () => {
    it('calls onCancel when cancel button is clicked', async () => {
      const user = userEvent.setup();
      renderWithRouter(<InvestorForm {...defaultProps} />);

      await user.click(screen.getByRole('button', { name: /cancel/i }));

      expect(defaultProps.onCancel).toHaveBeenCalled();
    });
  });

  describe('Accessibility', () => {
    it('marks required inputs as required', () => {
      renderWithRouter(<InvestorForm {...defaultProps} />);

      expect(field(/^name/i)).toBeRequired();
      expect(field(/^legal name/i)).toBeRequired();
      expect(field(/domicile/i)).toBeRequired();
      expect(field(/tax residence/i)).not.toBeRequired();
    });

    it('announces field errors through the input description', async () => {
      const user = userEvent.setup();
      renderWithRouter(<InvestorForm {...defaultProps} />);

      await user.click(screen.getByRole('button', { name: /create investor/i }));

      const nameInput = field(/^name/i);
      await waitFor(() => expect(nameInput).toHaveAccessibleDescription(/name is required/i));
      expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    });
  });
});
