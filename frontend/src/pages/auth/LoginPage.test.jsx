import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const authState = {
  user: null,
  loading: false,
  login: vi.fn(),
  logout: vi.fn(),
};

vi.mock('../../context/AuthContext.jsx', () => ({
  useAuth: () => authState,
}));

const { default: LoginPage } = await import('./LoginPage.jsx');

describe('LoginPage', () => {
  beforeEach(() => {
    authState.user = { id: 'u1', name: 'Asha' };
    authState.loading = false;
    authState.login = vi.fn();
    authState.logout = vi.fn().mockImplementation(async () => {
      authState.user = null;
    });
  });

  it('shows Continue and Sign in as someone else instead of auto-redirecting', () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/account" element={<div>Account Page</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText(/Signed in as/i)).toBeVisible();
    expect(screen.getByText('Asha')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sign in as someone else' })).toBeVisible();
    expect(screen.queryByText('Account Page')).not.toBeInTheDocument();
  });

  it('logs out and shows the login form when clicking Sign in as someone else', async () => {
    const { rerender } = render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sign in as someone else' }));

    await waitFor(() => {
      expect(authState.logout).toHaveBeenCalledTimes(1);
    });

    rerender(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByLabelText('Email or phone')).toBeVisible();
  });

  it('automatically logs out first when ?fresh=1 is present', async () => {
    render(
      <MemoryRouter initialEntries={['/login?fresh=1']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(authState.logout).toHaveBeenCalledTimes(1);
    });
  });

  it('toggles password visibility when clicking the eye icon', () => {
    authState.user = null;
    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const passwordInput = screen.getByLabelText('Password');
    expect(passwordInput).toHaveAttribute('type', 'password');

    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(passwordInput).toHaveAttribute('type', 'text');

    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(passwordInput).toHaveAttribute('type', 'password');
  });
});
