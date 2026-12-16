import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import {
  AnimatedCounter,
  Badge,
  Button,
  Card,
  EmptyState,
  Skeleton,
  StatusPulse,
  useToast,
} from '../components/ui/Primitives';
import { Activity, AlertTriangle, Calendar, RefreshCw, Shield, Users } from 'lucide-react';

interface PlatformOverview {
  analytics: {
    totalUsers: number;
    totalOrganizers: number;
    totalRegularUsers: number;
    activeUsers: number;
    totalOrganizations: number;
    totalEvents: number;
    activeEvents: number;
    liveEvents: number;
    completedEvents: number;
    upcomingEvents: number;
    totalTeams: number;
    totalTransactions: number;
  };
  users: Array<{
    id: string;
    email: string;
    displayName: string;
    platformRole: string;
    status: string;
    eventsOwned: number;
    createdAt: string;
  }>;
  events: Array<{
    id: string;
    name: string;
    status: string;
    visibility: string;
    category: string;
    mode: string;
    startsAt: string;
    createdAt: string;
    organizationName: string;
    ownerName: string;
    ownerEmail: string;
    teamCount: number;
    participantCount: number;
  }>;
  activityLogs: Array<{
    id: string;
    eventId: string;
    eventName: string;
    organizerName: string;
    actorRole: string;
    type: string;
    message: string;
    createdAt: string;
  }>;
}

export function CreatorDashboardPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const [data, setData] = useState<PlatformOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'ORGANIZER' | 'USER'>('ALL');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<PlatformOverview>('/api/platform/admin/overview');
      setLoadError(null);
      setData(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load Creator oversight console.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleAccountStatus = async (targetUserId: string, currentStatus: string) => {
    const nextStatus = currentStatus === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      await apiRequest(`/api/platform/admin/users/${targetUserId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      pushToast({ tone: 'success', title: `Account marked ${nextStatus}` });
      void load();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Status update failed',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  if (loadError && !data) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-4">
          <AlertTriangle className="h-8 w-8 text-danger mx-auto" />
          <h1 className="font-display text-xl font-bold">Creator Portal Unavailable</h1>
          <p className="text-sm text-text-secondary">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </Button>
        </Card>
      </AppShell>
    );
  }

  const filteredUsers = (data?.users ?? []).filter((u) => {
    if (roleFilter === 'ALL') return true;
    return u.platformRole === roleFilter;
  });

  const statusTone = (status: string) => {
    if (status === 'LIVE') return 'success';
    if (status === 'REGISTRATION_OPEN' || status === 'UPCOMING') return 'accent';
    if (status === 'PAUSED') return 'warning';
    if (status === 'CANCELLED') return 'danger';
    return 'neutral';
  };

  return (
    <AppShell userSummary={user}>
      <div className="space-y-8">
        <div>
          <Badge tone="violet">CREATOR — PLATFORM OWNER OVERSIGHT</Badge>
          <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
            Platform Oversight Console
          </h1>
          <p className="text-sm text-text-secondary">
            Monitor platform-wide organizers, participant growth, event activity logs, and account
            moderation. Organizers independently create and run their own events.
          </p>
        </div>

        {loading || !data ? (
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
        ) : (
          <>
            {/* Platform-wide KPIs */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
              {[
                { label: 'Organizers', val: data.analytics.totalOrganizers },
                { label: 'Users', val: data.analytics.totalRegularUsers },
                { label: 'Total Events', val: data.analytics.totalEvents },
                { label: 'Live Events', val: data.analytics.liveEvents },
                { label: 'Completed Events', val: data.analytics.completedEvents },
                { label: 'Teams Registered', val: data.analytics.totalTeams },
              ].map((kpi) => (
                <Card key={kpi.label} className="p-4">
                  <p className="text-xs text-text-secondary">{kpi.label}</p>
                  <p className="text-2xl font-display font-bold mt-1">
                    <AnimatedCounter value={kpi.val} />
                  </p>
                </Card>
              ))}
            </div>

            {/* Platform Events Monitor + Safe Activity Feed */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-7 space-y-4">
                <h2 className="font-display text-xl font-bold flex items-center gap-2">
                  <Calendar className="h-5 w-5 text-accent" />
                  Platform Event Monitor (Metadata Only)
                </h2>
                {data.events.length > 0 ? (
                  <div className="space-y-3">
                    {data.events.map((evt) => (
                      <Card key={evt.id} className="space-y-2.5 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge tone={statusTone(evt.status)}>
                              {evt.status === 'LIVE' ? (
                                <StatusPulse label="LIVE" />
                              ) : (
                                evt.status.replace(/_/g, ' ')
                              )}
                            </Badge>
                            <Badge tone="neutral">{evt.visibility}</Badge>
                            <span className="text-xs text-text-secondary">{evt.category}</span>
                          </div>
                          <span className="text-xs text-text-secondary">
                            Starts {new Date(evt.startsAt).toLocaleDateString()}
                          </span>
                        </div>
                        <div>
                          <h3 className="font-display text-lg font-bold">{evt.name}</h3>
                          <p className="text-xs text-text-secondary">
                            Organizer: <strong className="text-text-primary">{evt.ownerName}</strong> ({evt.ownerEmail}) • {evt.organizationName}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-4 text-xs text-text-secondary pt-1 border-t border-border">
                          <span>Teams: <strong className="text-text-primary">{evt.teamCount}</strong></span>
                          <span>Participants: <strong className="text-text-primary">{evt.participantCount}</strong></span>
                          <span>Mode: <strong className="text-text-primary">{evt.mode.replace(/_/g, ' ')}</strong></span>
                        </div>
                      </Card>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    icon={<Calendar className="h-6 w-6" />}
                    title="No Platform Events Yet"
                    description="Events created independently by Organizers will appear here for oversight."
                  />
                )}
              </div>

              {/* Platform Activity Logs */}
              <div className="lg:col-span-5 space-y-4">
                <h2 className="font-display text-xl font-bold flex items-center gap-2">
                  <Activity className="h-5 w-5 text-accent-secondary" />
                  Platform Activity Logs
                </h2>
                <Card className="space-y-3 max-h-[540px] overflow-y-auto">
                  {data.activityLogs.length > 0 ? (
                    data.activityLogs.map((log) => (
                      <div
                        key={log.id}
                        className="rounded-xl bg-bg-secondary p-3 border border-border text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-text-secondary">
                          <span className="font-semibold text-accent truncate">{log.eventName}</span>
                          <span className="shrink-0">
                            {new Date(log.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <p className="text-text-primary">{log.message}</p>
                        <p className="text-[11px] text-text-secondary">
                          Organizer: {log.organizerName} • {log.type}
                        </p>
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-text-secondary text-center py-8">
                      No platform activity logged yet.
                    </p>
                  )}
                </Card>
              </div>
            </div>

            {/* Registered Accounts & Moderation */}
            <section className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h2 className="font-display text-xl font-bold flex items-center gap-2">
                  <Shield className="h-5 w-5 text-highlight" />
                  Registered Accounts & Moderation
                </h2>
                <div className="flex gap-2">
                  {(['ALL', 'ORGANIZER', 'USER'] as const).map((filter) => (
                    <Button
                      key={filter}
                      size="sm"
                      variant={roleFilter === filter ? 'primary' : 'outline'}
                      onClick={() => setRoleFilter(filter)}
                    >
                      {filter === 'ALL' ? 'All Accounts' : filter}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {filteredUsers.map((account) => (
                  <Card key={account.id} className="p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-semibold text-sm truncate">{account.displayName}</p>
                        <Badge
                          tone={
                            account.platformRole === 'CREATOR'
                              ? 'violet'
                              : account.platformRole === 'ORGANIZER'
                                ? 'accent'
                                : 'neutral'
                          }
                        >
                          {account.platformRole}
                        </Badge>
                        <Badge tone={account.status === 'ACTIVE' ? 'success' : 'danger'}>
                          {account.status}
                        </Badge>
                      </div>
                      <p className="text-xs text-text-secondary truncate">{account.email}</p>
                      {account.platformRole === 'ORGANIZER' && (
                        <p className="text-[11px] text-text-secondary flex items-center gap-1">
                          <Users className="h-3 w-3 text-accent" />
                          Events Created: {account.eventsOwned}
                        </p>
                      )}
                    </div>
                    {account.platformRole !== 'CREATOR' && (
                      <Button
                        size="sm"
                        variant={account.status === 'ACTIVE' ? 'danger' : 'secondary'}
                        className="shrink-0"
                        onClick={() => void toggleAccountStatus(account.id, account.status)}
                      >
                        {account.status === 'ACTIVE' ? 'Suspend' : 'Restore'}
                      </Button>
                    )}
                  </Card>
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
