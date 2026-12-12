import { describe, expect, test } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import TermsDialogTrigger from './TermsDialogTrigger.jsx';

describe('TermsDialogTrigger', () => {
  test('opens scrollable dialog with original Terms & Conditions on click and closes cleanly', () => {
    render(<TermsDialogTrigger />);

    const trigger = screen.getByRole('button', {
      name: /Unregistered shop Terms & Conditions/i,
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(
      screen.getByText(/Important Notice Regarding Unregistered Food Vendors/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/No Quality or Taste Guarantee/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('closes dialog when pressing Escape', () => {
    render(<TermsDialogTrigger />);

    fireEvent.click(
      screen.getByRole('button', { name: /Unregistered shop Terms & Conditions/i }),
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
