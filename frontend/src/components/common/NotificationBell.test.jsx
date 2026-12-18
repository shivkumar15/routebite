import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
}));

const socketMocks = vi.hoisted(() => ({
  on: vi.fn(),
  off: vi.fn(),
}));

vi.mock('../../api/axios.js', () => ({
  default: apiMocks,
}));

vi.mock('../../socket/socket.js', () => ({
  socket: socketMocks,
}));

vi.mock('../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ user: { id: 'u1', name: 'Customer' } }),
}));

const { default: NotificationBell } = await import('./NotificationBell.jsx');

describe('NotificationBell', () => {
  beforeEach(() => {
    apiMocks.get.mockResolvedValue({
      data: {
        data: {
          unreadCount: 1,
          notifications: [
            {
              id: 'n1',
              orderId: 'ord1',
              title: 'Rider could not deliver your order',
              body: 'Your payment is safe.',
              readAt: null,
            },
          ],
        },
      },
    });
    apiMocks.patch.mockResolvedValue({ data: { success: true } });
  });

  it('shows unread count, opens list, and marks notification read on click', async () => {
    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('1')).toBeVisible();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(screen.getByText('Rider could not deliver your order')).toBeVisible();

    fireEvent.click(screen.getByText('Rider could not deliver your order'));
    await waitFor(() => {
      expect(apiMocks.patch).toHaveBeenCalledWith('/notifications/n1/read');
    });
  });
});
