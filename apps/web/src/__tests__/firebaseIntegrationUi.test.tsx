import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../context/ThemeContext';
import { AuthProvider } from '../context/AuthContext';
import { ToastProvider } from '../components/ui/Primitives';
import { LoginPage } from '../pages/AuthPages';
import { getFirebaseProjectId, isFirebaseConfigured } from '../lib/firebase';
import { resolveApiUrl, resolveWsUrl, setAuthToken } from '../lib/api';

const { signInWithEmailAndPasswordMock } = vi.hoisted(() => ({
  signInWithEmailAndPasswordMock: vi.fn(),
}));

vi.mock('firebase/auth', async () => {
  const actual = await vi.importActual<typeof import('firebase/auth')>('firebase/auth');
  return {
    ...actual,
    signInWithEmailAndPassword: signInWithEmailAndPasswordMock,
  };
});

describe('Firebase Integration UI, Creator Email/Password Flow & Split-Hosting Helpers', () => {
  afterEach(() => {
    cleanup();
    signInWithEmailAndPasswordMock.mockReset();
    vi.restoreAllMocks();
    setAuthToken(null);
  });

  it('detects Firebase config from env (bidding-68450) and hides Google/signup on Creator login', () => {
    expect(isFirebaseConfigured()).toBe(true);
    expect(getFirebaseProjectId()).toBe('bidding-68450');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify({ platformName: 'AUCTION HUB' }),
      }),
    );

    render(
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <MemoryRouter>
              <LoginPage portal="ORGANIZER" />
            </MemoryRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>,
    );
    expect(screen.getByRole('button', { name: /Continue with Google \(Firebase\)/i })).toBeTruthy();

    cleanup();

    render(
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <MemoryRouter>
              <LoginPage portal="CREATOR" />
            </MemoryRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>,
    );
    expect(screen.queryByRole('button', { name: /Continue with Google/i })).toBeNull();
    expect(screen.queryByText(/Create an account/i)).toBeNull();
  });

  it('authenticates Creator portal login via Firebase signInWithEmailAndPassword and exchanges token on /api/auth/firebase', async () => {
    signInWithEmailAndPasswordMock.mockResolvedValue({
      user: {
        getIdToken: async () => 'mock-firebase-creator-id-token',
      },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/firebase')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              token: 'ah-creator-jwt',
              user: {
                id: 'usr_creator',
                email: 'pothumsanthosh@gmail.com',
                displayName: 'Santhosh Pothum',
                avatarUrl: null,
                platformRole: 'CREATOR',
                status: 'ACTIVE',
                preferredTheme: 'dark',
                reducedMotion: false,
                createdAt: '',
                updatedAt: '',
              },
            }),
        };
      }
      if (url.endsWith('/api/auth/me')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              user: {
                id: 'usr_creator',
                email: 'pothumsanthosh@gmail.com',
                displayName: 'Santhosh Pothum',
                avatarUrl: null,
                platformRole: 'CREATOR',
                status: 'ACTIVE',
                preferredTheme: 'dark',
                reducedMotion: false,
                createdAt: '',
                updatedAt: '',
              },
              organizations: [],
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ platformName: 'AUCTION HUB' }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <MemoryRouter>
              <LoginPage portal="CREATOR" />
            </MemoryRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText('you@organization.edu'), {
      target: { value: 'pothumsanthosh@gmail.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('••••••••'), {
      target: { value: 'CreatorTestPass!2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Sign In/i }));

    await waitFor(() => {
      expect(signInWithEmailAndPasswordMock).toHaveBeenCalledWith(
        expect.anything(),
        'pothumsanthosh@gmail.com',
        'CreatorTestPass!2026',
      );
    });

    await waitFor(() => {
      const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(calledUrls.some((u) => u.endsWith('/api/auth/firebase'))).toBe(true);
      expect(calledUrls.some((u) => u.endsWith('/api/auth/login'))).toBe(false);
    });
  });

  it('surfaces diagnostic error without bypassing Firebase when Creator auth/invalid-credential occurs', async () => {
    signInWithEmailAndPasswordMock.mockRejectedValue({
      code: 'auth/invalid-credential',
      message: 'Firebase: Error (auth/invalid-credential).',
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ platformName: 'AUCTION HUB' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <MemoryRouter>
              <LoginPage portal="CREATOR" />
            </MemoryRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText('you@organization.edu'), {
      target: { value: 'pothumsanthosh@gmail.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('••••••••'), {
      target: { value: 'WrongPassword123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Sign In/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Firebase rejected the Creator credentials \(auth\/invalid-credential\)/i),
      ).toBeTruthy();
    });

    const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.endsWith('/api/auth/login'))).toBe(false);
  });

  it('preserves relative /api and same-host /ws defaults when split-deploy base URLs are empty', () => {
    expect(resolveApiUrl('/api/auth/firebase')).toBe('/api/auth/firebase');
    expect(resolveWsUrl('/ws?eventId=evt_1')).toContain('/ws?eventId=evt_1');

    const store = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    setAuthToken('jwt-ws-token');
    expect(resolveWsUrl('/ws?eventId=evt_1')).toContain('token=jwt-ws-token');
    setAuthToken(null);
  });
});
