import React from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import type { PlatformRole } from '@auction-hub/shared';
import { ThemeProvider } from './context/ThemeContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { getPortalHome, getPortalLabel } from './lib/portal';
import { AppShell } from './components/layout/AppShell';
import { Badge, Button, Card, Skeleton, ToastProvider } from './components/ui/Primitives';
import { LandingPage } from './pages/LandingPage';
import { LoginPage, SignUpPage } from './pages/AuthPages';
import { SettingsPage } from './pages/SettingsPage';
import { CreatorDashboardPage } from './pages/CreatorDashboardPage';
import { UserDashboardPage } from './pages/UserDashboardPage';
import { OrganizerDashboardPage } from './pages/OrganizerDashboardPage';
import { OrganizerTemplatesPage } from './pages/OrganizerTemplatesPage';
import { CreateEventPage } from './pages/CreateEventPage';
import { EventConfigPage } from './pages/EventConfigPage';
import { JoinEventPage } from './pages/JoinEventPage';
import { TeamManagementPage } from './pages/TeamManagementPage';
import { TeamDashboardPage } from './pages/TeamDashboardPage';
import { QuestionBankPage } from './pages/QuestionBankPage';
import { LiveAuctionRoomPage } from './pages/LiveAuctionRoomPage';
import { ProjectorPage } from './pages/ProjectorPage';
import { CreditManagementPage } from './pages/CreditManagementPage';
import { LiveLeaderboardPage } from './pages/LiveLeaderboardPage';
import { EventHistoryPage } from './pages/EventHistoryPage';
import { AnalyticsDashboardPage } from './pages/AnalyticsDashboardPage';

function PortalAccessDenied({ required }: { required: PlatformRole[] }) {
  const { user } = useAuth();
  const requiredNames = required.map((r) => getPortalLabel(r)).join(' or ');

  return (
    <AppShell userSummary={user}>
      <Card className="max-w-lg mx-auto p-8 text-center space-y-4">
        <ShieldAlert className="h-10 w-10 text-danger mx-auto" />
        <Badge tone="danger">403 — ACCESS DENIED</Badge>
        <h1 className="font-display text-2xl font-bold">Portal Access Denied</h1>
        <p className="text-sm text-text-secondary">
          This area belongs strictly to the <strong>{requiredNames}</strong>. Your account is
          signed in to the <strong>{getPortalLabel(user?.platformRole)}</strong>.
        </p>
        <div className="pt-2">
          <Link to={getPortalHome(user?.platformRole)}>
            <Button>Return to {getPortalLabel(user?.platformRole)}</Button>
          </Link>
        </div>
      </Card>
    </AppShell>
  );
}

function PortalRoute({
  children,
  allowed,
  loginPath = '/login',
}: {
  children: React.ReactNode;
  allowed: PlatformRole[];
  loginPath?: string;
}) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-bg-primary flex items-center justify-center p-8">
        <div className="w-full max-w-md space-y-3">
          <Skeleton className="h-10 w-48" />
          <Skeleton className="h-32 w-full" />
        </div>
      </div>
    );
  }
  if (!user) return <Navigate to={loginPath} replace />;
  if (!allowed.includes(user.platformRole)) {
    return <PortalAccessDenied required={allowed} />;
  }
  return <>{children}</>;
}

function PortalRedirectHome() {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={getPortalHome(user.platformRole)} replace />;
}

export function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <BrowserRouter>
            <Routes>
              {/* Public Landing & Auth Entry Points */}
              <Route path="/" element={<LandingPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/creator/login" element={<LoginPage portal="CREATOR" />} />
              <Route path="/organizer/login" element={<LoginPage portal="ORGANIZER" />} />
              <Route path="/user/login" element={<LoginPage portal="USER" />} />

              {/* Public signup supports Organizer and User independently; Creator is Platform Owner only */}
              <Route path="/signup" element={<SignUpPage />} />
              <Route path="/organizer/signup" element={<SignUpPage defaultPortal="ORGANIZER" />} />
              <Route path="/user/signup" element={<SignUpPage defaultPortal="USER" />} />

              {/* Public Event Discovery / Leaderboard / Projector Display */}
              <Route path="/join" element={<JoinEventPage />} />
              <Route path="/join/:inviteCode" element={<JoinEventPage />} />
              <Route path="/events/:eventId/leaderboard" element={<LiveLeaderboardPage />} />
              <Route path="/events/:eventId/projector" element={<ProjectorPage />} />

              {/* Legacy /dashboard redirect strictly to own portal */}
              <Route path="/dashboard" element={<PortalRedirectHome />} />

              {/* ================= CREATOR (PLATFORM OWNER OVERSIGHT) PORTAL ================= */}
              <Route
                path="/creator"
                element={
                  <PortalRoute allowed={['CREATOR']} loginPath="/creator/login">
                    <CreatorDashboardPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/creator/settings"
                element={
                  <PortalRoute allowed={['CREATOR']} loginPath="/creator/login">
                    <SettingsPage />
                  </PortalRoute>
                }
              />

              {/* ================= ORGANIZER PORTAL (INDEPENDENT EVENT CREATION & OPERATIONS) ================= */}
              <Route
                path="/organizer"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <OrganizerDashboardPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/templates"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <OrganizerTemplatesPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/events/new"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <CreateEventPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/events/:eventId/config"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <EventConfigPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/events/:eventId/questions"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <QuestionBankPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/events/:eventId/teams"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <TeamManagementPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/events/:eventId/live"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <LiveAuctionRoomPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/events/:eventId/projector"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <ProjectorPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/events/:eventId/credits"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <CreditManagementPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/events/:eventId/leaderboard"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <LiveLeaderboardPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/events/:eventId/history"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <EventHistoryPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/events/:eventId/analytics"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <AnalyticsDashboardPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/organizer/settings"
                element={
                  <PortalRoute allowed={['ORGANIZER']} loginPath="/organizer/login">
                    <SettingsPage />
                  </PortalRoute>
                }
              />

              {/* ================= USER PORTAL ================= */}
              <Route
                path="/user"
                element={
                  <PortalRoute allowed={['USER']} loginPath="/user/login">
                    <UserDashboardPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/user/join"
                element={
                  <PortalRoute allowed={['USER']} loginPath="/user/login">
                    <JoinEventPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/user/join/:inviteCode"
                element={
                  <PortalRoute allowed={['USER']} loginPath="/user/login">
                    <JoinEventPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/user/events/:eventId/team"
                element={
                  <PortalRoute allowed={['USER']} loginPath="/user/login">
                    <TeamDashboardPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/user/events/:eventId/live"
                element={
                  <PortalRoute allowed={['USER']} loginPath="/user/login">
                    <LiveAuctionRoomPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/user/events/:eventId/leaderboard"
                element={
                  <PortalRoute allowed={['USER']} loginPath="/user/login">
                    <LiveLeaderboardPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/user/events/:eventId/history"
                element={
                  <PortalRoute allowed={['USER']} loginPath="/user/login">
                    <EventHistoryPage />
                  </PortalRoute>
                }
              />
              <Route
                path="/user/settings"
                element={
                  <PortalRoute allowed={['USER']} loginPath="/user/login">
                    <SettingsPage />
                  </PortalRoute>
                }
              />

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </BrowserRouter>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
