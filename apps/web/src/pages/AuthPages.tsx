import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Gavel, Lock, User as UserIcon } from 'lucide-react';
import type { Organization, PlatformRole } from '@auction-hub/shared';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { isFirebaseConfigured } from '../lib/firebase';
import { getPortalHome, getPortalLabel } from '../lib/portal';
import { Badge, Button, Card, Input, Select, useToast } from '../components/ui/Primitives';

const DEMO_ACCOUNTS_ENABLED =
  import.meta.env.DEV &&
  !import.meta.env.PROD &&
  import.meta.env.MODE !== 'production' &&
  import.meta.env.VITE_DISABLE_DEMO_ACCOUNTS !== 'true';

export function LoginPage({ portal }: { portal?: PlatformRole }) {
  const { login, loginWithGoogle } = useAuth();
  const { branding } = useTheme();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleGoogleLogin = async () => {
    if (!loginWithGoogle) return;
    setError(null);
    setSubmitting(true);
    try {
      const loggedIn = await loginWithGoogle(portal);
      pushToast({ tone: 'success', title: `Signed in to ${getPortalLabel(loggedIn.platformRole)}` });
      navigate(getPortalHome(loggedIn.platformRole));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const loggedIn = await login(email, password, portal);
      pushToast({ tone: 'success', title: `Signed in to ${getPortalLabel(loggedIn.platformRole)}` });
      navigate(getPortalHome(loggedIn.platformRole));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-bg grid-backdrop flex items-center justify-center p-4">
      <Card highlighted className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <Link to="/" className="inline-flex items-center gap-2 text-accent font-display font-bold">
            <Gavel className="h-5 w-5" />
            <span>{branding.platformName}</span>
          </Link>
          {portal && (
            <div className="flex justify-center">
              <Badge tone="accent">{getPortalLabel(portal)}</Badge>
            </div>
          )}
          <h1 className="font-display text-2xl font-bold">
            {portal ? `Sign in to ${getPortalLabel(portal)}` : 'Sign in to your portal'}
          </h1>
          <p className="text-xs text-text-secondary">
            {portal === 'CREATOR'
              ? 'Platform Owner oversight: monitor accounts, events, and platform logs.'
              : portal === 'ORGANIZER'
                ? 'Create, configure, publish, and operate your auction events.'
                : portal === 'USER'
                  ? 'Join published events via QR or code, manage your team, and bid live.'
                  : 'Creator (Platform Owner), Organizer, and User portals open strictly to their authorized workspace.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <Input
            label="Email Address"
            type="email"
            required
            placeholder="you@organization.edu"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Input
            label="Password"
            type="password"
            required
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {error && (
            <p className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-xl px-3 py-2">
              {error}
            </p>
          )}
          <Button type="submit" className="w-full" loading={submitting}>
            <Lock className="h-4 w-4" />
            Sign In
          </Button>
          {isFirebaseConfigured() && portal !== 'CREATOR' && loginWithGoogle && (
            <Button
              type="button"
              variant="secondary"
              className="w-full"
              disabled={submitting}
              onClick={handleGoogleLogin}
            >
              Continue with Google (Firebase)
            </Button>
          )}
        </form>

        {DEMO_ACCOUNTS_ENABLED && (
          <div className="border-t border-border pt-4 space-y-2">
            <p className="text-[11px] text-text-secondary text-center">
              Quick Demo Accounts (Three Portals)
            </p>
            <div className="grid grid-cols-3 gap-2">
              {(!portal || portal === 'CREATOR') && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEmail('creator@auctionhub.io');
                    setPassword('CreatorPass123!');
                  }}
                >
                  Creator
                </Button>
              )}
              {(!portal || portal === 'ORGANIZER') && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEmail('organizer@college.edu');
                    setPassword('OrganizerPass123!');
                  }}
                >
                  Organizer
                </Button>
              )}
              {(!portal || portal === 'USER') && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEmail('user.alpha@college.edu');
                    setPassword('UserPass123!');
                  }}
                >
                  User
                </Button>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-wrap justify-center gap-3 text-[11px] text-text-secondary border-t border-border pt-3">
          <Link to="/creator/login" className="hover:text-accent">
            Creator Portal
          </Link>
          <span>•</span>
          <Link to="/organizer/login" className="hover:text-accent">
            Organizer Portal
          </Link>
          <span>•</span>
          <Link to="/user/login" className="hover:text-accent">
            User Portal
          </Link>
        </div>

        {portal !== 'CREATOR' && (
          <p className="text-xs text-center text-text-secondary">
            New to {branding.platformName}?{' '}
            <Link
              to={portal ? `/${portal.toLowerCase()}/signup` : '/signup'}
              className="text-accent font-semibold hover:underline"
            >
              Create an account
            </Link>
          </p>
        )}
      </Card>
    </div>
  );
}

export function SignUpPage({ defaultPortal = 'USER' }: { defaultPortal?: PlatformRole }) {
  const { signup } = useAuth();
  const { branding } = useTheme();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [portalRole, setPortalRole] = useState<PlatformRole>(defaultPortal);
  const [organizationName, setOrganizationName] = useState('');
  const [organizationType, setOrganizationType] = useState<Organization['type']>('CLUB');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const created = await signup({
        displayName,
        email,
        password,
        portalRole,
        organizationName: organizationName.trim() || undefined,
        organizationType,
      });
      pushToast({
        tone: 'success',
        title: `Welcome to ${getPortalLabel(created.platformRole)}!`,
      });
      navigate(getPortalHome(created.platformRole));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign up failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-bg grid-backdrop flex items-center justify-center p-4">
      <Card highlighted className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <Link to="/" className="inline-flex items-center gap-2 text-accent font-display font-bold">
            <Gavel className="h-5 w-5" />
            <span>{branding.platformName}</span>
          </Link>
          <h1 className="font-display text-2xl font-bold">Create your portal account</h1>
          <p className="text-xs text-text-secondary">
            Register independently as an Organizer to host events or as a User to join &amp; bid.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <Select
            label="Account Portal"
            value={portalRole}
            onChange={(e) => setPortalRole(e.target.value as PlatformRole)}
          >
            <option value="USER">User Portal (Join events, manage team & bid)</option>
            <option value="ORGANIZER">Organizer Portal (Create, publish & run events)</option>
          </Select>

          <Input
            label="Full Name"
            required
            placeholder="Aarav Sharma"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
          <Input
            label="Email Address"
            type="email"
            required
            placeholder="aarav@university.edu"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Input
            label="Password (min 8 characters)"
            type="password"
            minLength={8}
            required
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {portalRole === 'ORGANIZER' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Organization / Club"
                placeholder="IEEE / Coding Club"
                value={organizationName}
                onChange={(e) => setOrganizationName(e.target.value)}
              />
              <Select
                label="Organization Type"
                value={organizationType}
                onChange={(e) => setOrganizationType(e.target.value as Organization['type'])}
              >
                <option value="CLUB">Student Club</option>
                <option value="COLLEGE">College</option>
                <option value="UNIVERSITY">University</option>
                <option value="ASSOCIATION">Technical Association</option>
                <option value="COMPANY">Company</option>
                <option value="INDIVIDUAL">Individual</option>
              </Select>
            </div>
          )}
          {error && (
            <p className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-xl px-3 py-2">
              {error}
            </p>
          )}
          <Button type="submit" className="w-full" loading={submitting}>
            <UserIcon className="h-4 w-4" />
            Create {getPortalLabel(portalRole)} Account
          </Button>
        </form>

        <p className="text-xs text-center text-text-secondary">
          Already registered?{' '}
          <Link to="/login" className="text-accent font-semibold hover:underline">
            Sign in
          </Link>
        </p>
      </Card>
    </div>
  );
}
