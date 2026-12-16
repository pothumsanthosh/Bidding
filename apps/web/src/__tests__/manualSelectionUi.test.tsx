import type React from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { ThemeProvider } from '../context/ThemeContext';
import { ToastProvider } from '../components/ui/Primitives';
import { LiveAuctionRoomPage } from '../pages/LiveAuctionRoomPage';
import { ProjectorPage } from '../pages/ProjectorPage';

let mockPlatformRole: 'ORGANIZER' | 'USER' = 'ORGANIZER';

vi.mock('../context/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    user: {
      id: 'usr_1',
      email: mockPlatformRole === 'ORGANIZER' ? 'organizer@college.edu' : 'user@college.edu',
      displayName: mockPlatformRole === 'ORGANIZER' ? 'Organizer' : 'Team Lead',
      avatarUrl: null,
      platformRole: mockPlatformRole,
      status: 'ACTIVE' as const,
      preferredTheme: 'dark' as const,
      reducedMotion: false,
      createdAt: '',
      updatedAt: '',
    },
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

describe('Manual Question Selection & Round Navigation UI Tests', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', MockWebSocket);
    mockPlatformRole = 'ORGANIZER';
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders Question Management, Diagram Preview, Round Management & Confirmation Dialogs for Organizer only', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        if (String(input).includes('/api/media/')) {
          return new Response(new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            event: {
              id: 'evt_1',
              name: 'ELECTRONIC AUCTION',
              status: 'LIVE',
              activeStageRound: 1,
              offlineModeActive: false,
              config: ELECTRONIC_AUCTION_CONFIG,
            },
            myRole: 'EVENT_ORGANIZER',
            myTeamId: null,
            myPermissions: { canOperateAuction: true },
            teams: [{ id: 't1', name: 'Silicon Titans', balance: 5000, correctAnswers: 0, incorrectAnswers: 0, recoveryUsed: 0, status: 'ACTIVE' }],
            currentRound: null,
            recoveryEligibility: { eligible: false },
            recentActivities: [],
            organizerQuestionConsole: {
              activeStageRound: 1,
              stages: [
                { stageNumber: 1, key: 'EASY', label: 'Round 1 – Easy', openingBid: 100, rewardMultiplier: 1.5, answerTimeSeconds: 30, totalQuestions: 2, completedCount: 1, skippedCount: 0, remainingCount: 1 },
                { stageNumber: 2, key: 'MEDIUM', label: 'Round 2 – Medium', openingBid: 200, rewardMultiplier: 2, answerTimeSeconds: 30, totalQuestions: 1, completedCount: 0, skippedCount: 0, remainingCount: 1 },
              ],
              questions: [
                { id: 'q1', questionNumber: 1, stageNumber: 1, category: 'Analog Electronics', difficulty: 'EASY', questionType: 'MCQ', prompt: 'Completed Q1', options: ['A'], correctAnswer: 'A', images: [], diagramCount: 0, usedInRoundId: 'r1', skippedAt: null, skippedInStage: null, status: 'COMPLETED' },
                { id: 'q2', questionNumber: 2, stageNumber: 1, category: 'Analog Electronics', difficulty: 'EASY', questionType: 'MCQ', prompt: 'Bode plot question Q2', options: ['B'], correctAnswer: 'B', images: [{ id: 'm1', url: '/api/media/m1' }], diagramCount: 1, usedInRoundId: null, skippedAt: null, skippedInStage: null, status: 'AVAILABLE' },
              ],
            },
          }),
          { status: 200 },
        );
      }),
    );
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:preview', revokeObjectURL: vi.fn() });

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/organizer/events/evt_1/live']}>
            <Routes>
              <Route path="/organizer/events/:eventId/live" element={<LiveAuctionRoomPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Question Management')).toBeTruthy();
      expect(screen.getByText('Round Management')).toBeTruthy();
      expect(screen.getByText('Bode plot question Q2')).toBeTruthy();
      expect(screen.getByText(/1 diagram/i)).toBeTruthy();
      expect(screen.getByText('Start Selected Question')).toBeTruthy();
    });

    // Already-used question option is disabled inside Select Question
    const usedOpt = screen.getByText(/Q1 • Analog Electronics \[USED\]/i) as HTMLOptionElement;
    expect(usedOpt.disabled).toBe(true);

    // Clicking Move to Round 2 opens confirmation dialog before switching rounds
    fireEvent.click(screen.getByText('Move to Round 2'));
    expect(screen.getByText('Switch to Round 2?')).toBeTruthy();
    expect(screen.getByText('Confirm Switch Round')).toBeTruthy();
  });

  it('hides organizer question selector and round management controls from teams/spectators and syncs projector stage badge', async () => {
    mockPlatformRole = 'USER';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              event: {
                id: 'evt_1',
                name: 'ELECTRONIC AUCTION',
                status: 'LIVE',
                activeStageRound: 2,
                offlineModeActive: false,
                config: ELECTRONIC_AUCTION_CONFIG,
              },
              myRole: 'TEAM_LEAD',
              myTeamId: 't1',
              myPermissions: {},
              teams: [{ id: 't1', name: 'Silicon Titans', balance: 5000, correctAnswers: 0, incorrectAnswers: 0, recoveryUsed: 0, status: 'ACTIVE' }],
              currentRound: null,
              recoveryEligibility: { eligible: false },
              recentActivities: [],
            }),
            { status: 200 },
          ),
        ),
      ),
    );

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/user/events/evt_1/live']}>
            <Routes>
              <Route path="/user/events/:eventId/live" element={<LiveAuctionRoomPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Round 2 – Medium')).toBeTruthy();
    });
    expect(screen.queryByText('Question Management')).toBeNull();
    expect(screen.queryByText('Round Management')).toBeNull();
    expect(screen.queryByText('Start Selected Question')).toBeNull();
    expect(screen.queryByText('Move to Round 2')).toBeNull();

    cleanup();

    // Projector displays synchronized Round 2 stage badge
    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/events/evt_1/projector']}>
            <Routes>
              <Route path="/events/:eventId/projector" element={<ProjectorPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Round 2 – Medium')).toBeTruthy();
    });
  });
});
