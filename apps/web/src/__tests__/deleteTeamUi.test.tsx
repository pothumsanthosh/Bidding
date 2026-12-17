import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { TeamManagementPage } from '../pages/TeamManagementPage';
import { ToastProvider } from '../components/ui/Primitives';

const mockApiRequest = vi.fn();

vi.mock('../lib/api', () => ({
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
  getAuthToken: () => 'test-token',
  resolveApiUrl: (p: string) => p,
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'usr_iete_organizer',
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
    logout: vi.fn(),
  }),
}));

vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({
    branding: {
      platformName: 'AUCTION HUB',
      tagline: 'CREATE. COMPETE. CONQUER.',
      logoUrl: null,
      primaryAccent: '#43D9C5',
    },
  }),
}));

describe('TeamManagementPage — Delete Team Confirmation & Error Handling', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  function renderPage() {
    return render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/organizer/events/evt_1/teams']}>
          <Routes>
            <Route path="/organizer/events/:eventId/teams" element={<TeamManagementPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>,
    );
  }

  it('opens confirmation dialog with Cancel and Delete, aborts cleanly on Cancel, and removes only the deleted team on Delete', async () => {
    let teamsList = [
      {
        id: 'team_1',
        name: 'Silicon Titans',
        inviteCode: 'TM-ALPHA',
        balance: 5500,
        correctAnswers: 1,
        incorrectAnswers: 0,
        recoveryUsed: 0,
        status: 'ACTIVE',
        members: [
          { id: 'm1', userId: 'u1', role: 'TEAM_LEAD', displayName: 'Arjun', email: 'arjun@edu.in' },
        ],
      },
      {
        id: 'team_2',
        name: 'Pulse Pioneers',
        inviteCode: 'TM-BETA',
        balance: 5000,
        correctAnswers: 0,
        incorrectAnswers: 0,
        recoveryUsed: 0,
        status: 'ACTIVE',
        members: [
          { id: 'm2', userId: 'u2', role: 'TEAM_LEAD', displayName: 'Priya', email: 'priya@edu.in' },
        ],
      },
    ];

    mockApiRequest.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (url === '/api/events/evt_1/teams' && (!opts?.method || opts.method === 'GET')) {
        return { teams: teamsList, myRole: 'EVENT_ORGANIZER' };
      }
      if (url === '/api/events/evt_1') {
        return { event: { inviteCode: 'AH-123' } };
      }
      if (url === '/api/events/evt_1/teams/team_2' && opts?.method === 'DELETE') {
        teamsList = teamsList.filter((t) => t.id !== 'team_2');
        return { ok: true, deletedTeamId: 'team_2', teamName: 'Pulse Pioneers' };
      }
      throw new Error(`Unexpected call: ${url}`);
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Silicon Titans')).toBeTruthy();
      expect(screen.getByText('Pulse Pioneers')).toBeTruthy();
    });

    // Click Delete Team beside Pulse Pioneers
    fireEvent.click(screen.getByRole('button', { name: 'Delete team Pulse Pioneers' }));

    await waitFor(() => {
      expect(screen.getByText('Are you sure you want to delete this team?')).toBeTruthy();
    });

    // Cancel aborts deletion and sends no DELETE call
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByText('Are you sure you want to delete this team?')).toBeNull();
    });
    expect(
      mockApiRequest.mock.calls.some(([, opts]) => (opts as { method?: string } | undefined)?.method === 'DELETE'),
    ).toBe(false);

    // Open Delete dialog again and confirm Delete
    fireEvent.click(screen.getByRole('button', { name: 'Delete team Pulse Pioneers' }));
    await waitFor(() => {
      expect(screen.getByText('Are you sure you want to delete this team?')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /^Delete$/i }));

    await waitFor(() => {
      expect(screen.queryByText('Pulse Pioneers')).toBeNull();
    });
    expect(screen.getByText('Silicon Titans')).toBeTruthy();
    expect(
      mockApiRequest.mock.calls.some(
        ([url, opts]) =>
          url === '/api/events/evt_1/teams/team_2' &&
          (opts as { method?: string } | undefined)?.method === 'DELETE',
      ),
    ).toBe(true);
  });
});
