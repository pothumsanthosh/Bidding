import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { ThemeProvider } from '../context/ThemeContext';
import { ToastProvider } from '../components/ui/Primitives';
import { LiveAuctionRoomPage } from '../pages/LiveAuctionRoomPage';
import { ProjectorPage } from '../pages/ProjectorPage';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'usr_alpha',
      email: 'user.alpha@college.edu',
      displayName: 'Arjun Mehta',
      platformRole: 'USER',
    },
    logout: vi.fn(),
    refreshMe: vi.fn(),
    organizations: [],
  }),
}));

describe('Synchronized Bidding Countdown UI Tests', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('displays identical server-derived bidding countdown across Team Portal and Projector without resetting on reload', async () => {
    const deadlineIso = new Date(Date.now() + 18_500).toISOString();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              event: {
                id: 'evt_timer_ui',
                name: 'ELECTRONIC AUCTION',
                status: 'LIVE',
                activeStageRound: 1,
                offlineModeActive: false,
                inviteCode: 'IETE-EA26',
                config: ELECTRONIC_AUCTION_CONFIG,
              },
              myRole: 'TEAM_LEAD',
              myTeamId: 't1',
              myPermissions: {},
              teams: [
                { id: 't1', name: 'Silicon Titans', balance: 5000, correctAnswers: 0, incorrectAnswers: 0, recoveryUsed: 0, status: 'ACTIVE' },
              ],
              currentRound: {
                id: 'rnd_timer_1',
                roundNumber: 1,
                category: 'Analog Electronics',
                difficulty: 'EASY',
                openingBid: 100,
                bidIncrement: 100,
                rewardMultiplier: 1.5,
                answerTimeSeconds: 30,
                biddingTimeSeconds: 45,
                biddingDeadlineAt: deadlineIso,
                maxAnswerAttempts: 2,
                status: 'BIDDING_OPEN',
                rankedBidders: [],
                submittedTeamIds: [],
                activeAttemptIndex: 0,
                question: null,
                myBid: null,
              },
              recoveryEligibility: { eligible: false },
              recentActivities: [],
            }),
            { status: 200 },
          ),
        ),
      ),
    );

    const teamRender = render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/user/events/evt_timer_ui/live']}>
            <Routes>
              <Route path="/user/events/:eventId/live" element={<LiveAuctionRoomPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      // Should display ~18-19s remaining, NOT full 45s
      expect(screen.getByText(/Bidding: (18|19)s/)).toBeTruthy();
    });
    teamRender.unmount();

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/events/evt_timer_ui/projector']}>
            <Routes>
              <Route path="/events/:eventId/projector" element={<ProjectorPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Bidding: (18|19)s/)).toBeTruthy();
    });
  });
});
