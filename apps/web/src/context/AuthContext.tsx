import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import type { Organization, PlatformRole, PlatformSettings, User } from '@auction-hub/shared';
import { apiRequest, ApiError, getAuthToken, setAuthToken } from '../lib/api';
import {
  createGoogleProvider,
  getFirebaseAuth,
  getFirebaseProjectId,
  initFirebaseAnalytics,
  trackAnalyticsEvent,
} from '../lib/firebase';
import { useTheme } from './ThemeContext';

interface AuthContextValue {
  user: User | null;
  organizations: Organization[];
  loading: boolean;
  login: (email: string, password: string, expectedPortal?: PlatformRole) => Promise<User>;
  loginWithGoogle?: (expectedPortal?: PlatformRole) => Promise<User>;
  signup: (input: {
    email: string;
    password: string;
    displayName: string;
    portalRole: PlatformRole;
    organizationName?: string;
    organizationType?: Organization['type'];
  }) => Promise<User>;
  logout: () => void;
  refreshMe: () => Promise<void>;
  updateProfile: (input: {
    displayName?: string;
    avatarUrl?: string | null;
    preferredTheme?: 'dark' | 'light';
    reducedMotion?: boolean;
    currentPassword?: string;
    newPassword?: string;
  }) => Promise<User>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const { setBranding, setTheme, setReducedMotion } = useTheme();

  const refreshMe = useCallback(async () => {
    try {
      const settings = await apiRequest<PlatformSettings>('/api/platform/settings');
      setBranding((prev) =>
        prev.updatedAt === settings.updatedAt && prev.platformName === settings.platformName
          ? prev
          : settings,
      );
    } catch {
      // keep default branding if offline during startup
    }

    const token = getAuthToken();
    if (!token) {
      setUser(null);
      setOrganizations([]);
      setLoading(false);
      return;
    }

    try {
      const data = await apiRequest<{ user: User; organizations: Organization[] }>('/api/auth/me');
      setUser(data.user);
      setOrganizations(data.organizations);
      setTheme(data.user.preferredTheme);
      setReducedMotion(data.user.reducedMotion);
    } catch {
      setAuthToken(null);
      setUser(null);
      setOrganizations([]);
    } finally {
      setLoading(false);
    }
  }, [setBranding, setReducedMotion, setTheme]);

  useEffect(() => {
    void refreshMe();
    void initFirebaseAnalytics();
  }, [refreshMe]);

  const establishSession = async (res: {
    token: string;
    user: User;
    firebaseCustomToken?: string;
  }) => {
    if (res.firebaseCustomToken) {
      const fbAuth = getFirebaseAuth();
      if (fbAuth && !fbAuth.currentUser) {
        await signInWithCustomToken(fbAuth, res.firebaseCustomToken).catch(() => {});
      }
    }
    setAuthToken(res.token);
    setUser(res.user);
    setTheme(res.user.preferredTheme);
    setReducedMotion(res.user.reducedMotion);
    await refreshMe();
    return res.user;
  };

  const login = async (email: string, password: string, expectedPortal?: PlatformRole) => {
    const normalizedEmail = email.trim().toLowerCase();
    const fbAuth = getFirebaseAuth();

    // Creator login uses Firebase Email/Password authentication directly
    if (expectedPortal === 'CREATOR' && fbAuth) {
      const projectId = getFirebaseProjectId();
      try {
        console.info('[AUCTION HUB][Auth] Creator sign-in via Firebase Email/Password', {
          projectId,
          portal: expectedPortal,
        });
        const cred = await signInWithEmailAndPassword(fbAuth, normalizedEmail, password);
        const idToken = await cred.user.getIdToken();
        const res = await apiRequest<{ token: string; user: User }>('/api/auth/firebase', {
          method: 'POST',
          body: JSON.stringify({ idToken, expectedPortal: 'CREATOR' }),
        });
        trackAnalyticsEvent('login', { method: 'firebase_password', role: res.user.platformRole });
        return establishSession(res);
      } catch (err) {
        const fbCode = (err as { code?: string })?.code;
        console.warn('[AUCTION HUB][Auth] Creator Firebase login failed', {
          projectId,
          errorCode: fbCode ?? (err instanceof ApiError ? `HTTP_${err.status}` : 'unknown'),
        });

        // Allow local unlinked dev seed demo login ONLY if Firebase Email/Password provider is not enabled yet
        // or the unlinked seed placeholder email is used in non-production development.
        if (
          import.meta.env.DEV &&
          (fbCode === 'auth/operation-not-allowed' || normalizedEmail === 'creator@auctionhub.io')
        ) {
          const res = await apiRequest<{
        token: string;
        user: User;
        firebaseCustomToken?: string;
      }>('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ email: normalizedEmail, password, expectedPortal }),
          });
          trackAnalyticsEvent('login', { method: 'password', role: res.user.platformRole });
          return establishSession(res);
        }

        if (fbCode === 'auth/invalid-credential' || fbCode === 'auth/wrong-password' || fbCode === 'auth/user-not-found') {
          throw new Error(
            `Firebase rejected the Creator credentials (${fbCode}) for project "${projectId}". Re-run "npm run init:creator -- --reset-password" and sign in with that exact password.`,
          );
        }
        throw err;
      }
    }

    try {
      const res = await apiRequest<{
        token: string;
        user: User;
        firebaseCustomToken?: string;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: normalizedEmail, password, expectedPortal }),
      });
      trackAnalyticsEvent('login', { method: 'password', role: res.user.platformRole });
      return establishSession(res);
    } catch (err) {
      // Fall back to Firebase Email/Password for accounts created via Firebase Auth
      if (fbAuth && err instanceof ApiError && err.status === 401) {
        const cred = await signInWithEmailAndPassword(fbAuth, normalizedEmail, password);
        const idToken = await cred.user.getIdToken();
        const res = await apiRequest<{ token: string; user: User }>('/api/auth/firebase', {
          method: 'POST',
          body: JSON.stringify({ idToken, expectedPortal }),
        });
        trackAnalyticsEvent('login', { method: 'firebase_password', role: res.user.platformRole });
        return establishSession(res);
      }
      throw err;
    }
  };

  const loginWithGoogle = async (expectedPortal?: PlatformRole) => {
    const fbAuth = getFirebaseAuth();
    if (!fbAuth) {
      throw new Error('Firebase Authentication is not configured.');
    }
    const cred = await signInWithPopup(fbAuth, createGoogleProvider());
    const idToken = await cred.user.getIdToken();
    const res = await apiRequest<{ token: string; user: User }>('/api/auth/firebase', {
      method: 'POST',
      body: JSON.stringify({ idToken, expectedPortal }),
    });
    trackAnalyticsEvent('login', { method: 'google', role: res.user.platformRole });
    return establishSession(res);
  };

  const signup = async (input: {
    email: string;
    password: string;
    displayName: string;
    portalRole: PlatformRole;
    organizationName?: string;
    organizationType?: Organization['type'];
  }) => {
    const fbAuth = getFirebaseAuth();
    if (fbAuth && input.portalRole !== 'CREATOR') {
      try {
        const cred = await createUserWithEmailAndPassword(fbAuth, input.email, input.password);
        const idToken = await cred.user.getIdToken();
        const res = await apiRequest<{ token: string; user: User }>('/api/auth/firebase', {
          method: 'POST',
          body: JSON.stringify({
            idToken,
            portalRole: input.portalRole,
            displayName: input.displayName,
            organizationName: input.organizationName,
            organizationType: input.organizationType,
          }),
        });
        trackAnalyticsEvent('sign_up', { method: 'firebase', role: res.user.platformRole });
        return establishSession(res);
      } catch (err) {
        const code = (err as { code?: string })?.code;
        // If Email/Password provider isn't enabled yet in Firebase Console, fall back to server signup
        if (code !== 'auth/operation-not-allowed') {
          throw err;
        }
      }
    }

    const res = await apiRequest<{
      token: string;
      user: User;
      firebaseCustomToken?: string;
    }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    trackAnalyticsEvent('sign_up', { method: 'password', role: res.user.platformRole });
    return establishSession(res);
  };

  const logout = () => {
    const fbAuth = getFirebaseAuth();
    if (fbAuth) {
      void signOut(fbAuth).catch(() => {});
    }
    setAuthToken(null);
    setUser(null);
    setOrganizations([]);
  };

  const updateProfile = async (input: {
    displayName?: string;
    avatarUrl?: string | null;
    preferredTheme?: 'dark' | 'light';
    reducedMotion?: boolean;
    currentPassword?: string;
    newPassword?: string;
  }) => {
    const res = await apiRequest<{ user: User }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
    setUser(res.user);
    setTheme(res.user.preferredTheme);
    setReducedMotion(res.user.reducedMotion);
    return res.user;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        organizations,
        loading,
        login,
        loginWithGoogle,
        signup,
        logout,
        refreshMe,
        updateProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
