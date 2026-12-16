import { describe, expect, it } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ThemeProvider, useTheme } from '../context/ThemeContext';

function ThemeProbe() {
  const { theme, toggleTheme, branding } = useTheme();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="brand">{branding.platformName}</span>
      <button type="button" onClick={toggleTheme}>
        Toggle
      </button>
    </div>
  );
}

describe('Phase 1 — Theme & Branding Context', () => {
  it('defaults to dark theme with AUCTION HUB branding and toggles cleanly', () => {
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('theme').textContent).toBe('dark');
    expect(screen.getByTestId('brand').textContent).toBe('AUCTION HUB');
    fireEvent.click(screen.getByText('Toggle'));
    expect(screen.getByTestId('theme').textContent).toBe('light');
  });
});
