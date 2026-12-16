import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Calendar,
  Coins,
  FileQuestion,
  History,
  Layers,
  MonitorPlay,
  PlusCircle,
  RefreshCw,
  Settings,
  Trophy,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  CartesianGrid,
} from 'recharts';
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
} from '../components/ui/Primitives';
import { AuthorizedImage } from '../components/media/AuthorizedImage';

interface OrganizerOverview {
  kpis: {
    totalEvents: number;
    activeEvents: number;
    completedEvents: number;
    upcomingEvents: number;
    totalParticipants: number;
    totalTeams: number;
  };
  events: Array<{
    id: string;
    name: string;
    subtitle: string | null;
    templateId: string;
    category: string;
    mode: string;
    startsAt: string;
    status: string;
    visibility: string;
    inviteCode: string;
    coverUrl?: string | null;
    bannerUrl?: string | null;
    posterUrl?: string | null;
    organizationName: string;
    teamCount: number;
    participantCount: number;
    roundCount: number;
  }>;
  recentActivities: Array<{
    id: string;
    eventId: string;
    eventName: string;
    actorRole: string;
    type: string;
    message: string;
    createdAt: string;
  }>;
  performanceSeries: Array<{
    name: string;
    teams: number;
    participants: number;
    rounds: number;
  }>;
}

export function OrganizerDashboardPage() {
  const { user } = useAuth();
  const [data, setData] = useState<OrganizerOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<OrganizerOverview>('/api/dashboard/organizer');
      setLoadError(null);
      setData(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load Organizer Portal.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const statusTone = (status: string) => {
    if (status === 'LIVE') return 'success';
    if (status === 'REGISTRATION_OPEN' || status === 'UPCOMING') return 'accent';
    if (status === 'PAUSED') return 'warning';
    if (status === 'CANCELLED') return 'danger';
    return 'neutral';
  };

  if (loadError && !data) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-4">
          <AlertTriangle className="h-8 w-8 text-danger mx-auto" />
          <h1 className="font-display text-xl font-bold">Organizer Portal Unavailable</h1>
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
            <Badge tone="accent">ORGANIZER PORTAL</Badge>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
              Organizer Command Dashboard
            </h1>
            <p className="text-sm text-text-secondary">
              Create, configure, publish, and operate your independent auction events.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <Link
              to="/organizer/templates"
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg border border-border text-text-primary hover:border-accent/60 hover:bg-elevated/60 transition whitespace-nowrap"
            >
              <Layers className="h-4 w-4" /> Templates
            </Link>
            <Link
              to="/organizer/events/new"
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg bg-accent text-[#041117] font-semibold hover:brightness-110 shadow-glow transition whitespace-nowrap"
            >
              <PlusCircle className="h-4 w-4" /> Create New Event
            </Link>
          </div>
        </div>

        {loading || !data ? (
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
        ) : (
          <>
            {/* KPI Counters */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
              {[
                { label: 'My Events', val: data.kpis.totalEvents },
                { label: 'Active Events', val: data.kpis.activeEvents },
                { label: 'Completed', val: data.kpis.completedEvents },
                { label: 'Upcoming', val: data.kpis.upcomingEvents },
                { label: 'Total Teams', val: data.kpis.totalTeams },
                { label: 'Participants', val: data.kpis.totalParticipants },
              ].map((kpi) => (
                <Card key={kpi.label} className="p-4">
                  <p className="text-xs text-text-secondary">{kpi.label}</p>
                  <p className="text-2xl font-display font-bold mt-1 text-text-primary">
                    <AnimatedCounter value={kpi.val} />
                  </p>
                </Card>
              ))}
            </div>

            {/* Chart + Recent Activity */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <Card className="lg:col-span-2 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-lg font-bold flex items-center gap-2">
                    <BarChart3 className="h-5 w-5 text-accent" />
                    My Event Scale & Participation
                  </h2>
                  <span className="text-xs text-text-secondary">Teams & Participants</span>
                </div>
                {data.performanceSeries.length > 0 ? (
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={data.performanceSeries}>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(167,180,200,0.12)" />
                        <XAxis dataKey="name" stroke="#A7B4C8" fontSize={11} />
                        <YAxis stroke="#A7B4C8" fontSize={11} allowDecimals={false} />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#121E32',
                            borderColor: 'rgba(67,217,197,0.3)',
                            borderRadius: '12px',
                          }}
                        />
                        <Bar
                          dataKey="teams"
                          fill="#43D9C5"
                          radius={[6, 6, 0, 0]}
                          name="Teams"
                          isAnimationActive={false}
                        />
                        <Bar
                          dataKey="participants"
                          fill="#5A8CFF"
                          radius={[6, 6, 0, 0]}
                          name="Participants"
                          isAnimationActive={false}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <p className="text-sm text-text-secondary py-12 text-center">
                    Create your first event to start tracking live participation charts.
                  </p>
                )}
              </Card>

              <Card className="space-y-4">
                <h2 className="font-display text-lg font-bold flex items-center gap-2">
                  <Activity className="h-5 w-5 text-accent-secondary" />
                  Recent Activity
                </h2>
                {data.recentActivities.length > 0 ? (
                  <div className="space-y-3 max-h-64 overflow-y-auto pr-1">
                    {data.recentActivities.map((act) => (
                      <div key={act.id} className="rounded-xl bg-bg-secondary p-3 border border-border">
                        <div className="flex items-center justify-between text-[11px] text-text-secondary">
                          <span className="font-semibold text-accent">{act.eventName}</span>
                          <span>{new Date(act.createdAt).toLocaleTimeString()}</span>
                        </div>
                        <p className="text-xs text-text-primary mt-1">{act.message}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-text-secondary py-8 text-center">
                    No activity recorded yet across your assigned events.
                  </p>
                )}
              </Card>
            </div>

            {/* Organizer Event Cards */}
            <section className="space-y-4">
              <h2 className="font-display text-xl font-bold">My Auction Events</h2>
              {data.events.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {data.events.map((evt) => (
                    <Card key={evt.id} highlighted={evt.status === 'LIVE'} className="space-y-4 overflow-hidden">
                      {(evt.coverUrl || evt.bannerUrl) && (
                        <div className="-mx-5 -mt-5 h-32 overflow-hidden border-b border-border bg-bg-secondary">
                          <AuthorizedImage
                            src={evt.coverUrl || evt.bannerUrl}
                            alt={evt.name}
                            fit="cover"
                            className="h-32 w-full"
                          />
                        </div>
                      )}
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge tone={statusTone(evt.status)}>
                              {evt.status === 'LIVE' ? (
                                <StatusPulse label="LIVE" />
                              ) : (
                                evt.status.replace(/_/g, ' ')
                              )}
                            </Badge>
                            <Badge tone="neutral">{evt.visibility}</Badge>
                            <span className="font-mono text-xs text-accent">{evt.inviteCode}</span>
                          </div>
                          <h3 className="font-display text-xl font-bold mt-2">{evt.name}</h3>
                          <p className="text-xs text-text-secondary">
                            {evt.category} • {evt.organizationName}
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-3 rounded-xl bg-bg-secondary p-3 border border-border text-xs">
                        <div>
                          <p className="text-text-secondary flex items-center gap-1">
                            <Calendar className="h-3.5 w-3.5" /> Date
                          </p>
                          <p className="font-semibold mt-0.5">
                            {new Date(evt.startsAt).toLocaleDateString()}
                          </p>
                        </div>
                        <div>
                          <p className="text-text-secondary flex items-center gap-1">
                            <Users className="h-3.5 w-3.5" /> Teams
                          </p>
                          <p className="font-semibold mt-0.5">{evt.teamCount}</p>
                        </div>
                        <div>
                          <p className="text-text-secondary">Participants</p>
                          <p className="font-semibold mt-0.5">{evt.participantCount}</p>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2 pt-1">
                        <Link to={`/organizer/events/${evt.id}/live`}>
                          <Button size="sm" className="whitespace-nowrap">
                            Operate Live Room
                          </Button>
                        </Link>
                        <Link to={`/organizer/events/${evt.id}/projector`}>
                          <Button size="sm" variant="secondary" className="whitespace-nowrap">
                            <MonitorPlay className="h-3.5 w-3.5" /> Projector
                          </Button>
                        </Link>
                        <Link to={`/organizer/events/${evt.id}/config`}>
                          <Button size="sm" variant="outline" className="whitespace-nowrap">
                            <Settings className="h-3.5 w-3.5" /> Config & QR
                          </Button>
                        </Link>
                        <Link to={`/organizer/events/${evt.id}/teams`}>
                          <Button size="sm" variant="outline" className="whitespace-nowrap">
                            <Users className="h-3.5 w-3.5" /> Teams
                          </Button>
                        </Link>
                        <Link to={`/organizer/events/${evt.id}/questions`}>
                          <Button size="sm" variant="outline" className="whitespace-nowrap">
                            <FileQuestion className="h-3.5 w-3.5" /> Questions
                          </Button>
                        </Link>
                        <Link to={`/organizer/events/${evt.id}/credits`}>
                          <Button size="sm" variant="outline" className="whitespace-nowrap">
                            <Coins className="h-3.5 w-3.5" /> Credits
                          </Button>
                        </Link>
                        <Link to={`/organizer/events/${evt.id}/leaderboard`}>
                          <Button size="sm" variant="outline" className="whitespace-nowrap">
                            <Trophy className="h-3.5 w-3.5" /> Leaderboard
                          </Button>
                        </Link>
                        <Link to={`/organizer/events/${evt.id}/history`}>
                          <Button size="sm" variant="outline" className="whitespace-nowrap">
                            <History className="h-3.5 w-3.5" /> History
                          </Button>
                        </Link>
                        <Link to={`/organizer/events/${evt.id}/analytics`}>
                          <Button size="sm" variant="outline" className="whitespace-nowrap">
                            <BarChart3 className="h-3.5 w-3.5" /> Analytics
                          </Button>
                        </Link>
                      </div>
                    </Card>
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon={<Users className="h-6 w-6" />}
                  title="No Events Created Yet"
                  description="Use the Create New Event wizard or start from the Electronic Auction blueprint."
                  action={
                    <Link to="/organizer/events/new">
                      <Button size="sm">Create Your First Event</Button>
                    </Link>
                  }
                />
              )}
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
