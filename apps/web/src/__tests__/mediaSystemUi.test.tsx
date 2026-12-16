import type React from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { ThemeProvider } from '../context/ThemeContext';
import { ToastProvider } from '../components/ui/Primitives';
import { AuthorizedImage } from '../components/media/AuthorizedImage';
import { ImageUploader } from '../components/media/ImageUploader';
import { ProjectorPage } from '../pages/ProjectorPage';

vi.mock('../context/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    user: {
      id: 'usr_org',
      email: 'organizer@college.edu',
      displayName: 'Organizer',
      avatarUrl: null,
      platformRole: 'ORGANIZER' as const,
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
  onmessage: (() => void) | null = null;
  close() {}
}

describe('Complete Image & Media Management UI Tests', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects unsupported file extensions (SVG) cleanly inside ImageUploader', async () => {
    const onChange = vi.fn();
    render(
      <ThemeProvider>
        <ToastProvider>
          <ImageUploader label="Event Cover" kind="EVENT_COVER" value={null} onChange={onChange} />
        </ToastProvider>
      </ThemeProvider>,
    );

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const svgFile = new File(['<svg></svg>'], 'malicious.svg', { type: 'image/svg+xml' });
    fireEvent.change(fileInput, { target: { files: [svgFile] } });

    await waitFor(() => {
      expect(screen.getAllByText(/Unsupported file type/i).length).toBeGreaterThanOrEqual(1);
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('recovers cleanly from broken image fetches with Retry button and opens Zoom lightbox on diagrams', async () => {
    let failNext = true;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => {
      if (failNext) {
        return new Response(JSON.stringify({ error: 'Temporary CDN error' }), { status: 500 });
      }
      return new Response(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }), {
        status: 200,
      });
    }));
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:mock-diagram',
      revokeObjectURL: vi.fn(),
    });

    render(
      <AuthorizedImage
        src="/api/media/med_circuit_1"
        alt="Op-Amp Schematic"
        enableZoom
        caption="RLC Circuit"
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
      expect(screen.getByText('Temporary CDN error')).toBeTruthy();
    });

    failNext = false;
    fireEvent.click(screen.getByText('Retry Image'));

    await waitFor(() => {
      expect(screen.getByAltText('Op-Amp Schematic')).toBeTruthy();
    });

    fireEvent.click(screen.getByLabelText('Zoom Op-Amp Schematic'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('1x')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Zoom in'));
    expect(screen.getByText('1.5x')).toBeTruthy();
  });

  it('renders high-resolution question diagrams on ProjectorPage only after reveal without leaking answers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/media/')) {
          return new Response(new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            event: {
              id: 'evt_1',
              name: 'ELECTRONIC AUCTION',
              subtitle: 'LIVE STAGE',
              inviteCode: 'IETE-EA26',
              organizationName: 'IETE',
              status: 'LIVE',
              config: ELECTRONIC_AUCTION_CONFIG,
            },
            teams: [{ id: 't1', name: 'Silicon Titans', logoUrl: '/api/media/med_team_1', balance: 5000, correctAnswers: 1, status: 'ACTIVE' }],
            currentRound: {
              id: 'rnd_1',
              roundNumber: 2,
              category: 'VLSI',
              difficulty: 'HARD',
              openingBid: 300,
              rewardMultiplier: 3,
              status: 'FIRST_BIDDER_ANSWERING',
              rankedBidders: [],
              activeAttemptIndex: 0,
              question: {
                id: 'q_1',
                category: 'VLSI',
                difficulty: 'HARD',
                questionType: 'NUMERICAL',
                prompt: 'Compute propagation delay from the waveform.',
                options: [],
                correctAnswer: '42 ps',
                images: [{ id: 'med_q_1', url: '/api/media/med_q_1', caption: 'Clock Waveform' }],
              },
              submittedTeamIds: ['t1'],
            },
            recentActivities: [],
          }),
          { status: 200 },
        );
      }),
    );
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:mock-projector',
      revokeObjectURL: vi.fn(),
    });

    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/organizer/events/evt_1/projector']}>
            <Routes>
              <Route path="/organizer/events/:eventId/projector" element={<ProjectorPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Compute propagation delay from the waveform.')).toBeTruthy();
      expect(screen.getByText('Clock Waveform')).toBeTruthy();
    });
    // Answer key stays hidden during FIRST_BIDDER_ANSWERING
    expect(screen.queryByText('42 ps')).toBeNull();
  });
});
