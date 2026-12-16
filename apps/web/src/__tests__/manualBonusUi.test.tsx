import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { ThemeProvider } from '../context/ThemeContext';
import { ToastProvider } from '../components/ui/Primitives';
import { CreditManagementPage } from '../pages/CreditManagementPage';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'usr_org',
      email: 'organizer@college.edu',
      displayName: 'IETE Event Organizer',
      platformRole: 'ORGANIZER',
    },
    logout: vi.fn(),
    refreshMe: vi.fn(),
    organizations: [],
  }),
}));

describe('Manual Bonus UI Workflow Tests', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('previews updated balance, opens confirmation dialog, submits POST /manual-bonus, and shows Manual Bonus badge & Awarded By', async () => {
    let awarded = false;
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes('/credits/manual-bonus') && init?.method === 'POST') {
        awarded = true;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              transactionId: 'tx_mb_1',
              teamId: 't_alpha',
              amount: 500,
              previousBalance: 4500,
              newBalance: 5000,
              type: 'MANUAL_BONUS',
            }),
            { status: 201 },
          ),
        );
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            event: {
              id: 'evt_1',
              name: 'ELECTRONIC AUCTION',
              offlineModeActive: false,
              config: ELECTRONIC_AUCTION_CONFIG,
            },
            canAdjustCredits: true,
            canManageOffline: true,
            teams: [
              { id: 't_alpha', name: 'Team Alpha', balance: awarded ? 5000 : 4500, status: 'ACTIVE' },
            ],
            rounds: [],
            transactions: awarded
              ? [
                  {
                    id: 'tx_mb_1',
                    idempotencyKey: 'mbonus-1',
                    eventId: 'evt_1',
                    teamId: 't_alpha',
                    teamName: 'Team Alpha',
                    roundId: null,
                    previousBalance: 4500,
                    amount: 500,
                    newBalance: 5000,
                    type: 'MANUAL_BONUS',
                    reason: 'Outstanding performance',
                    adminUserId: 'usr_org',
                    adminName: 'IETE Event Organizer',
                    createdAt: new Date().toISOString(),
                  },
                ]
              : [],
            offlineBatches: [],
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/organizer/events/evt_1/credits']}>
            <Routes>
              <Route path="/organizer/events/:eventId/credits" element={<CreditManagementPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Award Manual Bonus')).toBeTruthy();
    });

    // Balance preview 4,500 -> 5,000 cr (default 500 amount)
    expect(screen.getByText('4,500 cr')).toBeTruthy();
    expect(screen.getByText('5,000 cr')).toBeTruthy();

    fireEvent.change(
      screen.getByPlaceholderText('e.g. Outstanding performance / Judges special prize'),
      { target: { value: 'Outstanding performance' } },
    );
    fireEvent.click(screen.getByText('Award Bonus'));

    await waitFor(() => {
      expect(screen.getByText('Confirm Manual Bonus Award')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Confirm & Award Bonus'));

    await waitFor(() => {
      expect(screen.getByText('Outstanding performance')).toBeTruthy();
    });

    expect(screen.getAllByText('IETE Event Organizer').length).toBeGreaterThanOrEqual(2);
    expect(
      fetchMock.mock.calls.some(
        ([u, init]) =>
          String(u).includes('/credits/manual-bonus') && (init as RequestInit)?.method === 'POST',
      ),
    ).toBe(true);
  });
});
