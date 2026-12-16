import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

describe('Cross-Origin CSV Export URL Resolution (Analytics & Credits)', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it(
    'uses VITE_API_BASE_URL via resolveApiUrl for both Analytics and Credits CSV exports',
    async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://api.auctionhub.example');
    vi.resetModules();

    vi.doMock('../context/AuthContext', () => ({
      useAuth: () => ({
        user: {
          id: 'u_org',
          email: 'organizer@college.edu',
          displayName: 'Organizer',
          avatarUrl: null,
          platformRole: 'ORGANIZER',
          status: 'ACTIVE',
          preferredTheme: 'dark',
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

    vi.doMock('../components/layout/AppShell', () => ({
      AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    }));

    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    const createObjectURL = vi.fn(() => 'blob:mock-csv');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/analytics')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              event: {
                id: 'evt_csv_1',
                name: 'CSV Test Event',
                status: 'LIVE',
              },
              summary: {
                totalParticipants: 4,
                totalTeams: 1,
                completedRounds: 1,
                totalBids: 1,
                correctAnswers: 1,
                incorrectAnswers: 0,
                totalCreditsDistributed: 150,
                totalCreditsDeducted: 0,
              },
              teamPerformance: [],
              roundPerformance: [],
              timeline: [],
            }),
        };
      }
      if (url.includes('/credits?') || url.endsWith('/credits')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              event: { id: 'evt_csv_1', name: 'CSV Test Event', status: 'LIVE', offlineModeActive: false },
              canAdjustCredits: true,
              canManageOffline: true,
              teams: [{ id: 'tm_1', name: 'Team Alpha', balance: 5000, status: 'ACTIVE' }],
              rounds: [],
              transactions: [],
              offlineBatches: [],
            }),
        };
      }
      if (url.endsWith('/export.csv')) {
        return {
          ok: true,
          status: 200,
          blob: async () => new Blob(['col1,col2\n1,2\n'], { type: 'text/csv' }),
        };
      }
      return { ok: true, status: 200, text: async () => '{}' };
    });
    vi.stubGlobal('fetch', fetchMock);

    const { ToastProvider } = await import('../components/ui/Primitives');
    const { AnalyticsDashboardPage } = await import('../pages/AnalyticsDashboardPage');
    const { CreditManagementPage } = await import('../pages/CreditManagementPage');

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/organizer/events/evt_csv_1/analytics']}>
          <Routes>
            <Route path="/organizer/events/:eventId/analytics" element={<AnalyticsDashboardPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>,
    );

    const analyticsExportBtn = await screen.findByRole('button', { name: /Export CSV/i });
    fireEvent.click(analyticsExportBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.auctionhub.example/api/events/evt_csv_1/analytics/export.csv',
        expect.anything(),
      );
    });

    cleanup();

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/organizer/events/evt_csv_1/credits']}>
          <Routes>
            <Route path="/organizer/events/:eventId/credits" element={<CreditManagementPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>,
    );

    const creditsExportBtn = await screen.findByRole('button', { name: /Export CSV/i });
    fireEvent.click(creditsExportBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.auctionhub.example/api/events/evt_csv_1/credits/export.csv',
        expect.anything(),
      );
    });
  }, 15_000);
});
