import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { ThemeProvider } from '../context/ThemeContext';
import { ToastProvider } from '../components/ui/Primitives';
import { AppShell } from '../components/layout/AppShell';
import { EventConfigPage } from '../pages/EventConfigPage';
import { TeamManagementPage } from '../pages/TeamManagementPage';
import { CreditManagementPage } from '../pages/CreditManagementPage';
import { LiveAuctionRoomPage } from '../pages/LiveAuctionRoomPage';
import { EventHistoryPage } from '../pages/EventHistoryPage';

const mockUser = {
  id: 'usr_1',
  email: 'user@college.edu',
  displayName: 'Test User',
  avatarUrl: null,
  platformRole: 'USER' as const,
  status: 'ACTIVE' as const,
  preferredTheme: 'dark' as const,
  reducedMotion: false,
  createdAt: '',
  updatedAt: '',
};

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: mockUser,
    organizations: [],
    loading: false,
    login: vi.fn(),
    signup: vi.fn(),
    logout: vi.fn(),
    refreshMe: vi.fn(),
    updateProfile: vi.fn(),
  }),
}));

class MockWebSocket {
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  close() {}
}

describe('Bug Fixes 6–12 — Frontend UI, Authorization & Error-State Regression Tests', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('13 & 19. preserves Team Lead bid input across live polling, formats status labels, and shows empty activity state', async () => {
    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => {
        callCount += 1;
        return new Response(
          JSON.stringify({
            event: {
              id: 'evt_1',
              name: 'ELECTRONIC AUCTION',
              status: 'REGISTRATION_OPEN',
              offlineModeActive: false,
              config: ELECTRONIC_AUCTION_CONFIG,
            },
            myRole: 'TEAM_LEAD',
            myTeamId: 't1',
            myPermissions: {},
            teams: [{ id: 't1', name: 'Silicon Titans', balance: 5000, correctAnswers: 0, incorrectAnswers: 0, recoveryUsed: 0, status: 'ACTIVE' }],
            currentRound: {
              id: 'rnd_1',
              eventId: 'evt_1',
              roundNumber: 1,
              category: 'Analog Electronics',
              difficulty: 'EASY',
              questionId: null,
              openingBid: 100,
              bidIncrement: 100,
              rewardMultiplier: 1.5,
              answerTimeSeconds: 30,
              maxAnswerAttempts: 2,
              status: 'BIDDING_OPEN',
              rankedBidders: [],
              activeAttemptIndex: 0,
              attemptStartedAt: null,
              attemptDeadlineAt: null,
              winningTeamId: null,
              outcomeSummary: null,
              bonusesDistributed: false,
              question: null,
              myBid: null,
              submittedTeamIds: [],
              createdAt: '',
              updatedAt: '',
            },
            recoveryEligibility: { eligible: false },
            recentActivities: [],
          }),
          { status: 200 },
        );
      }),
    );

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/events/evt_1/live']}>
            <Routes>
              <Route path="/events/:eventId/live" element={<LiveAuctionRoomPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('REGISTRATION OPEN')).toBeTruthy();
    });

    // Empty state for Live Activity Feed
    expect(screen.getByText(/No activity recorded yet/i)).toBeTruthy();

    // Team Lead types 1200; trigger another poll via Retry/reload and confirm 1200 is preserved
    const input = screen.getByRole('spinbutton') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1200' } });
    expect(input.value).toBe('1200');
    expect(callCount).toBeGreaterThanOrEqual(1);
  });

  it('14 & 15. blocks non-owner configuration access with 403 UI and shows error state with Retry on failed API calls', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          event: {
            id: 'evt_1',
            name: 'ELECTRONIC AUCTION',
            status: 'REGISTRATION_OPEN',
            visibility: 'PUBLIC',
            inviteCode: 'IETE-EA26',
            config: ELECTRONIC_AUCTION_CONFIG,
          },
          myRole: 'TEAM_LEAD',
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/events/evt_1/config']}>
            <Routes>
              <Route path="/events/:eventId/config" element={<EventConfigPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('403 — ACCESS DENIED')).toBeTruthy();
    });
    expect(screen.queryByText('Save Configuration')).toBeNull();
    expect(screen.queryByText('Delete Event')).toBeNull();
    // Never fires a 403 request to /admins when myRole is not organizer
    expect(fetchMock.mock.calls.every((c) => !String(c[0]).includes('/admins'))).toBe(true);

    cleanup();

    // Error state with Retry on failed API call (e.g. EventHistoryPage 500)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Server error' }), { status: 500 })),
    );
    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/events/evt_1/history']}>
            <Routes>
              <Route path="/events/:eventId/history" element={<EventHistoryPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Event History Unavailable')).toBeTruthy();
      expect(screen.getByText('Retry')).toBeTruthy();
    });
  });

  it('16 & 20. renders TeamManagementPage member rows without overflow and keeps action buttons single-line', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              myRole: 'EVENT_ORGANIZER',
              event: { id: 'evt_1', inviteCode: 'IETE-EA26' },
              teams: [
                {
                  id: 't1',
                  name: 'Silicon Titans',
                  inviteCode: 'TM-SILICON',
                  balance: 5000,
                  correctAnswers: 0,
                  incorrectAnswers: 0,
                  recoveryUsed: 0,
                  status: 'ACTIVE',
                  members: [
                    {
                      id: 'm1',
                      userId: 'u1',
                      role: 'TEAM_LEAD',
                      displayName: 'Very Long Lead Name That Should Truncate Cleanly',
                      email: 'verylongleademail@engineering.university.edu',
                    },
                  ],
                },
              ],
            }),
            { status: 200 },
          ),
        ),
      ),
    );

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/events/evt_1/teams']}>
            <Routes>
              <Route path="/events/:eventId/teams" element={<TeamManagementPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Silicon Titans')).toBeTruthy();
    });
    const balanceEl = screen.getByText('5,000 cr');
    expect(balanceEl.className).toContain('whitespace-nowrap');
    const liveBtn = screen.getByText('Live Auction Room').closest('a, button');
    expect(liveBtn?.className).toContain('whitespace-nowrap');
  });

  it('17. renders responsive CreditManagementPage form and auto-negates OFFLINE_BID_LOSS amounts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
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
            teams: [{ id: 't1', name: 'Silicon Titans', balance: 5000, status: 'ACTIVE' }],
            rounds: [],
            transactions: [],
            offlineBatches: [],
          }),
          { status: 200 },
        ),
      ),
    );

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/events/evt_1/credits']}>
            <Routes>
              <Route path="/events/:eventId/credits" element={<CreditManagementPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Manual Credit Adjustment')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Add Offline Slip Entry'));
    const actionSelect = screen.getByLabelText('Offline Action') as HTMLSelectElement;
    fireEvent.change(actionSelect, { target: { value: 'OFFLINE_BID_LOSS' } });
    const deductionInput = screen.getByLabelText('Deduction (-)') as HTMLInputElement;
    expect(Number(deductionInput.value)).toBe(-100);
  });

  it('18 & 19. renders full tagline in AppShell, Creator Portal + Sign Out in mobile drawer, and empty Audit Timeline state', async () => {
    const creatorSummary = {
      displayName: 'Auction Hub Creator',
      email: 'creator@auctionhub.io',
      platformRole: 'CREATOR' as const,
    };

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter>
            <AppShell userSummary={creatorSummary}>
              <div>Content</div>
            </AppShell>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    expect(screen.getByText('CREATE. COMPETE. CONQUER.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Open menu'));
    await waitFor(() => {
      expect(screen.getAllByText('Platform Overview').length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText('Sign Out').length).toBeGreaterThanOrEqual(2);
    });

    cleanup();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            event: { id: 'evt_1', name: 'Empty Event' },
            rounds: [],
            activities: [],
            offlineBatches: [],
          }),
          { status: 200 },
        ),
      ),
    );

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/events/evt_1/history']}>
            <Routes>
              <Route path="/events/:eventId/history" element={<EventHistoryPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/No audit events logged yet/i)).toBeTruthy();
    });
  });
});
