import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Compass, RefreshCw, Trophy, Users, ArrowRight } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Badge, Button, Card, EmptyState, Skeleton } from '../components/ui/Primitives';
import { AuthorizedImage } from '../components/media/AuthorizedImage';

interface UserDashboardData {
  myEvents: Array<{
    id: string;
    name: string;
    subtitle: string | null;
    category: string;
    startsAt: string;
    status: string;
    inviteCode: string;
    organizationName: string;
    myRole: string;
    teamCount: number;
    participantCount: number;
  }>;
  discoverEvents: Array<{
    id: string;
    name: string;
    subtitle: string | null;
    category: string;
    mode: string;
    startsAt: string;
    status: string;
    inviteCode: string;
    coverUrl?: string | null;
    bannerUrl?: string | null;
    organizationName: string;
    teamCount: number;
  }>;
  myTeams: Array<{
    id: string;
    eventId: string;
    name: string;
    logoUrl?: string | null;
    avatarUrl?: string | null;
    balance: number;
    inviteCode: string;
    correctAnswers: number;
    teamRole: string;
    eventName: string;
    eventStatus: string;
  }>;
}

export function UserDashboardPage() {
  const { user } = useAuth();
  const [data, setData] = useState<UserDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<UserDashboardData>('/api/dashboard/user');
      setLoadError(null);
      setData(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load User Portal.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadError && !data) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-4">
          <AlertTriangle className="h-8 w-8 text-danger mx-auto" />
          <h1 className="font-display text-xl font-bold">User Portal Unavailable</h1>
          <p className="text-sm text-text-secondary">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </Button>
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell userSummary={user}>
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <Badge tone="success">USER PORTAL</Badge>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
              Welcome, {user?.displayName}
            </h1>
            <p className="text-sm text-text-secondary">
              Discover published events, manage your team participation, and compete live.
            </p>
          </div>
          <Link to="/user/join" className="shrink-0">
            <Button className="whitespace-nowrap">
              <Compass className="h-4 w-4" />
              Join Event by Code
            </Button>
          </Link>
        </div>

        {loading || !data ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Skeleton className="h-40" />
            <Skeleton className="h-40" />
          </div>
        ) : (
          <>
            {/* My Teams */}
            <section className="space-y-4">
              <h2 className="font-display text-xl font-bold flex items-center gap-2">
                <Users className="h-5 w-5 text-accent" />
                My Registered Teams
              </h2>
              {data.myTeams.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {data.myTeams.map((team) => (
                    <Card key={team.id} highlighted className="space-y-4">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <Badge tone="accent">
                          {team.teamRole === 'TEAM_LEAD' ? 'Team Lead' : 'Team Member'}
                        </Badge>
                        <Badge tone={team.eventStatus === 'LIVE' ? 'success' : 'neutral'}>
                          {team.eventStatus.replace(/_/g, ' ')}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-3">
                        {(team.avatarUrl || team.logoUrl) && (
                          <div className="h-10 w-10 rounded-xl overflow-hidden border border-border bg-bg-secondary shrink-0">
                            <AuthorizedImage
                              src={team.avatarUrl || team.logoUrl}
                              alt={team.name}
                              fit="cover"
                              className="h-10 w-10"
                            />
                          </div>
                        )}
                        <div className="min-w-0">
                          <h3 className="font-display text-lg font-bold truncate">{team.name}</h3>
                          <p className="text-xs text-text-secondary truncate">{team.eventName}</p>
                        </div>
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-border gap-2">
                        <div>
                          <p className="text-[11px] text-text-secondary">Official Balance</p>
                          <p className="font-mono font-bold text-lg text-accent whitespace-nowrap">
                            {team.balance.toLocaleString()} cr
                          </p>
                        </div>
                        <div className="flex gap-2 shrink-0">
                          <Link to={`/user/events/${team.eventId}/team`}>
                            <Button size="sm" variant="outline" className="whitespace-nowrap">
                              Team Hub
                            </Button>
                          </Link>
                          <Link to={`/user/events/${team.eventId}/live`}>
                            <Button size="sm" className="whitespace-nowrap">
                              Live Room
                            </Button>
                          </Link>
                        </div>
                      </div>
                    </Card>
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon={<Users className="h-6 w-6" />}
                  title="No Teams Joined Yet"
                  description="Enter an event invite code or pick a published event below to join or create a team."
                  action={
                    <Link to="/user/join">
                      <Button size="sm">Join an Event</Button>
                    </Link>
                  }
                />
              )}
            </section>

            {/* My Joined Events */}
            {data.myEvents.length > 0 && (
              <section className="space-y-4">
                <h2 className="font-display text-xl font-bold flex items-center gap-2">
                  <Trophy className="h-5 w-5 text-accent-secondary" />
                  My Events
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {data.myEvents.map((evt) => (
                    <Card key={evt.id} className="space-y-4">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <Badge tone="violet">
                          {evt.myRole === 'TEAM_LEAD'
                            ? 'Team Lead'
                            : evt.myRole.replace(/_/g, ' ')}
                        </Badge>
                        <Badge tone={evt.status === 'LIVE' ? 'success' : 'neutral'}>
                          {evt.status.replace(/_/g, ' ')}
                        </Badge>
                      </div>
                      <div>
                        <h3 className="font-display text-lg font-bold">{evt.name}</h3>
                        <p className="text-xs text-text-secondary">
                          {evt.organizationName} • Code:{' '}
                          <span className="font-mono">{evt.inviteCode}</span>
                        </p>
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-border gap-2">
                        <span className="text-xs text-text-secondary">
                          {evt.teamCount} teams • {evt.participantCount} participants
                        </span>
                        <div className="flex gap-2 shrink-0">
                          <Link to={`/user/events/${evt.id}/leaderboard`}>
                            <Button size="sm" variant="outline" className="whitespace-nowrap">
                              Leaderboard
                            </Button>
                          </Link>
                          <Link to={`/user/events/${evt.id}/live`}>
                            <Button size="sm" className="whitespace-nowrap">
                              Enter Room <ArrowRight className="h-3.5 w-3.5" />
                            </Button>
                          </Link>
                        </div>
                      </div>
                    </Card>
                  ))}
                </div>
              </section>
            )}

            {/* Discover Published Events */}
            <section className="space-y-4">
              <h2 className="font-display text-xl font-bold flex items-center gap-2">
                <Compass className="h-5 w-5 text-accent" />
                Discover Published Events
              </h2>
              {data.discoverEvents.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {data.discoverEvents.map((evt) => (
                    <Card key={evt.id} className="space-y-3 flex flex-col justify-between overflow-hidden">
                      <div className="space-y-2">
                        {(evt.coverUrl || evt.bannerUrl) && (
                          <div className="-mx-5 -mt-5 mb-2 h-28 overflow-hidden border-b border-border bg-bg-secondary">
                            <AuthorizedImage
                              src={evt.coverUrl || evt.bannerUrl}
                              alt={evt.name}
                              fit="cover"
                              className="h-28 w-full"
                            />
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-2">
                          <Badge tone={evt.status === 'LIVE' ? 'success' : 'accent'}>
                            {evt.status.replace(/_/g, ' ')}
                          </Badge>
                          <span className="font-mono text-xs text-accent">{evt.inviteCode}</span>
                        </div>
                        <h3 className="font-display text-lg font-bold">{evt.name}</h3>
                        <p className="text-xs text-text-secondary">
                          {evt.organizationName} • {evt.teamCount} teams
                        </p>
                      </div>
                      <div className="flex gap-2 pt-2">
                        <Link to={`/user/join/${evt.inviteCode}`} className="flex-1">
                          <Button size="sm" className="w-full">
                            Join Event
                          </Button>
                        </Link>
                        <Link to={`/user/events/${evt.id}/leaderboard`}>
                          <Button size="sm" variant="outline">
                            Standings
                          </Button>
                        </Link>
                      </div>
                    </Card>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-text-secondary">
                  No public published events right now. Use an invite code if you have a private
                  invitation.
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
