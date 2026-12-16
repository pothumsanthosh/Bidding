import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { Organization, PlatformRole, PlatformSettings, User } from '@auction-hub/shared';
import { apiRequest, getAuthToken, setAuthToken } from '../lib/api';
import { useTheme } from './ThemeContext';

interface AuthContextValue {
  user: User | null;
  organizations: Organization[];
  loading: boolean;
  login: (email: string, password: string, expectedPortal?: PlatformRole) => Promise<User>;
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
  }, [refreshMe]);

  const login = async (email: string, password: string, expectedPortal?: PlatformRole) => {
    const res = await apiRequest<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, expectedPortal }),
    });
    setAuthToken(res.token);
    setUser(res.user);
    setTheme(res.user.preferredTheme);
    setReducedMotion(res.user.reducedMotion);
    await refreshMe();
    return res.user;
  };

  const signup = async (input: {
    email: string;
    password: string;
    displayName: string;
    portalRole: PlatformRole;
    organizationName?: string;
    organizationType?: Organization['type'];
  }) => {
    const res = await apiRequest<{ token: string; user: User }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setAuthToken(res.token);
    setUser(res.user);
    await refreshMe();
    return res.user;
  };

  const logout = () => {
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
      value={{ user, organizations, loading, login, signup, logout, refreshMe, updateProfile }}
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
