import type React from 'react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { User } from '@auction-hub/shared';
import { ThemeProvider } from '../context/ThemeContext';
import { ToastProvider } from '../components/ui/Primitives';
import { AppShell } from '../components/layout/AppShell';
import { LoginPage } from '../pages/AuthPages';
import { App } from '../App';

let mockedUser: User | null = null;

vi.mock('../context/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    user: mockedUser,
    organizations: [],
    loading: false,
    login: vi.fn(),
    signup: vi.fn(),
    logout: vi.fn(),
    refreshMe: vi.fn(),
    updateProfile: vi.fn(),
  }),
}));

describe('Final Three-Portal UI Separation & Zero Captain References', () => {
  afterEach(() => {
    cleanup();
    mockedUser = null;
    vi.restoreAllMocks();
  });

  it('renders Quick Demo Accounts for Creator, Organizer, and User with zero Captain references', () => {
    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter>
            <LoginPage />
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );

    expect(screen.getByText('Creator')).toBeTruthy();
    expect(screen.getByText('Organizer')).toBeTruthy();
    expect(screen.getByText('User')).toBeTruthy();
    expect(screen.queryByText(/captain/i)).toBeNull();
  });

  it('renders strictly isolated sidebars: Creator oversight only, Organizer event builder & operations, User participant', () => {
    // 1. Creator sidebar — Oversight only (NO Create Event, Templates, Organizer Dashboard, Join Event)
    mockedUser = {
      id: 'u_c',
      email: 'creator@auctionhub.io',
      displayName: 'Platform Owner',
      avatarUrl: null,
      platformRole: 'CREATOR',
      status: 'ACTIVE',
      preferredTheme: 'dark',
      reducedMotion: false,
      createdAt: '',
      updatedAt: '',
    };
    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/creator']}>
            <AppShell userSummary={mockedUser}>
              <div>Creator Oversight</div>
            </AppShell>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );
    expect(screen.getAllByText('Platform Overview').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Platform Settings').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Create Event')).toBeNull();
    expect(screen.queryByText('Organizer Dashboard')).toBeNull();
    expect(screen.queryByText('Join Event')).toBeNull();
    cleanup();

    // 2. Organizer sidebar — Independent event creation & templates + dashboard
    mockedUser = { ...mockedUser, id: 'u_o', email: 'organizer@college.edu', platformRole: 'ORGANIZER' };
    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/organizer']}>
            <AppShell userSummary={mockedUser}>
              <div>Organizer Portal</div>
            </AppShell>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );
    expect(screen.getAllByText('Organizer Dashboard').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Create Event').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Templates & Rules').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Platform Overview')).toBeNull();
    expect(screen.queryByText('Join Event')).toBeNull();
    cleanup();

    // 3. User sidebar — Discover & Join only
    mockedUser = { ...mockedUser, id: 'u_u', email: 'user.alpha@college.edu', platformRole: 'USER' };
    render(
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/user']}>
            <AppShell userSummary={mockedUser}>
              <div>User Portal</div>
            </AppShell>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>,
    );
    expect(screen.getAllByText('User Dashboard').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Join Event').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Platform Overview')).toBeNull();
    expect(screen.queryByText('Organizer Dashboard')).toBeNull();
    expect(screen.queryByText('Create Event')).toBeNull();
  });

  it('blocks direct cross-portal URL access cleanly (Creator cannot enter /organizer/events/new, User cannot enter /creator)', async () => {
    mockedUser = {
      id: 'u_c',
      email: 'creator@auctionhub.io',
      displayName: 'Platform Owner',
      avatarUrl: null,
      platformRole: 'CREATOR',
      status: 'ACTIVE',
      preferredTheme: 'dark',
      reducedMotion: false,
      createdAt: '',
      updatedAt: '',
    };
    window.history.pushState({}, '', '/organizer/events/new');
    render(<App />);
    expect(await screen.findByText('403 — ACCESS DENIED')).toBeTruthy();
    expect(screen.getByText('Portal Access Denied')).toBeTruthy();
    cleanup();

    mockedUser = { ...mockedUser, id: 'u_u', email: 'user.alpha@college.edu', platformRole: 'USER' };
    window.history.pushState({}, '', '/creator');
    render(<App />);
    expect(await screen.findByText('403 — ACCESS DENIED')).toBeTruthy();
    window.history.pushState({}, '', '/');
  });
});
