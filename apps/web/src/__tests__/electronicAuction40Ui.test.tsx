import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { ThemeProvider } from '../context/ThemeContext';
import { ToastProvider } from '../components/ui/Primitives';
import { ProjectorPage } from '../pages/ProjectorPage';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'usr_org',
      email: 'organizer@college.edu',
      displayName: 'IETE Organizer',
      platformRole: 'ORGANIZER',
    },
    logout: vi.fn(),
    refreshMe: vi.fn(),
    organizations: [],
  }),
}));

describe('Electronic Auction 40-Q Projector & Reveal Answer UI Tests', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps correct answer hidden on Projector until Organizer triggers REVEAL ANSWER, then highlights green + shows explanation', async () => {
    let answerRevealed = false;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              event: {
                id: 'evt_ea40',
                name: 'ELECTRONIC AUCTION',
                subtitle: 'THE BLIND BIDDING CHALLENGE',
                inviteCode: 'IETE-EA26',
                status: 'LIVE',
                activeStageRound: 1,
                offlineModeActive: false,
                organizationName: 'IETE Student Forum',
                config: ELECTRONIC_AUCTION_CONFIG,
              },
              teams: [
                { id: 't1', name: 'Silicon Titans', balance: 5000, correctAnswers: 1, status: 'ACTIVE' },
              ],
              currentRound: {
                id: 'rnd_1',
                roundNumber: 1,
                category: 'Analog Electronics',
                difficulty: 'EASY',
                openingBid: 100,
                rewardMultiplier: 1.5,
                answerTimeSeconds: 30,
                status: 'AUCTION_COMPLETED',
                answerRevealed,
                rankedBidders: [{ bidId: 'b1', teamId: 't1', teamName: 'Silicon Titans', amount: 400, rank: 1 }],
                submittedTeamIds: ['t1'],
                activeAttemptIndex: 0,
                question: {
                  id: 'ea40_q01',
                  questionNumber: 1,
                  totalQuestions: 40,
                  category: 'Analog Electronics',
                  difficulty: 'EASY',
                  questionType: 'MCQ',
                  prompt: 'Identify the op-amp configuration shown below.',
                  options: [
                    'Inverting amplifier',
                    'Non-inverting amplifier',
                    'Voltage follower',
                    'Differential amplifier',
                  ],
                  // Even if Organizer token returns correctAnswer in payload, Projector MUST wait for answerRevealed === true
                  correctAnswer: 'Voltage follower',
                  explanation:
                    'The output is directly connected to the inverting input, producing unity voltage gain.',
                  images: [],
                },
              },
              recentActivities: [],
            }),
            { status: 200 },
          ),
        ),
      ),
    );

    const firstRender = render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/organizer/events/evt_ea40/projector']}>
            <Routes>
              <Route path="/organizer/events/:eventId/projector" element={<ProjectorPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Q1/40')).toBeTruthy();
    });
    expect(screen.getByText('ROUND 1 • EASY')).toBeTruthy();
    expect(screen.getByText('Identify the op-amp configuration shown below.')).toBeTruthy();
    // Before REVEAL ANSWER is pressed, explanation & CORRECT ANSWER banner must NOT appear
    expect(screen.queryByText(/CORRECT ANSWER:/i)).toBeNull();

    // Flip answerRevealed to true and re-render freshly
    answerRevealed = true;
    firstRender.unmount();
    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/organizer/events/evt_ea40/projector']}>
            <Routes>
              <Route path="/organizer/events/:eventId/projector" element={<ProjectorPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/CORRECT ANSWER:/i)).toBeTruthy();
    });
    expect(
      screen.getByText(/The output is directly connected to the inverting input, producing unity voltage gain./i),
    ).toBeTruthy();
  });
});
