import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TermsPage from './TermsPage.jsx';

describe('TermsPage', () => {
  test('renders unregistered vendor food quality and liability disclosures', () => {
    render(
      <MemoryRouter>
        <TermsPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Terms and Conditions' })).toBeInTheDocument();
    expect(
      screen.getByText(/Important Notice Regarding Unregistered Food Vendors/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/No Quality or Taste Guarantee/i)).toBeInTheDocument();
    expect(screen.getByText(/Limitation of Liability/i)).toBeInTheDocument();
  });
});
