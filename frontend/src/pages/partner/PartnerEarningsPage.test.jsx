import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import api from '../../api/axios.js';
import PartnerEarningsPage from './PartnerEarningsPage.jsx';

vi.mock('../../api/axios.js', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  },
}));

describe('PartnerEarningsPage bank details form', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the bank detail filing form when no bank details are saved', async () => {
    api.get.mockImplementation((url) => {
      if (url === '/partner/payouts/summary') {
        return Promise.resolve({
          data: {
            data: {
              summary: {
                allTime: { foodReimbursementPaise: 0, earningsTotalPaise: 0 },
                byStatus: { paidPaise: 0, pendingPaise: 0, onHoldPaise: 0 },
              },
            },
          },
        });
      }
      if (url === '/partner/payouts') {
        return Promise.resolve({ data: { data: { payouts: [] } } });
      }
      if (url === '/partner/operational-state') {
        return Promise.resolve({
          data: { data: { partner: { ratingAverage: 0, ratingCount: 0 } } },
        });
      }
      if (url === '/partner/bank-details') {
        return Promise.resolve({ data: { data: { bankDetails: { hasBankDetails: false } } } });
      }
      return Promise.reject(new Error(`Unexpected URL ${url}`));
    });

    render(
      <MemoryRouter>
        <PartnerEarningsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Payout bank account')).toBeInTheDocument();
    expect(screen.getByLabelText(/Account holder name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Account number$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Confirm account number/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/IFSC code/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save bank details/i })).toBeInTheDocument();
  });
});
