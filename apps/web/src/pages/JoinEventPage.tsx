import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Compass, Eye, Search, UserPlus, Users } from 'lucide-react';
import type { EventConfig } from '@auction-hub/shared';
import { apiRequest } from '../lib/api';
import { getPortalPrefix } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Badge, Button, Card, Input, useToast } from '../components/ui/Primitives';
import { AuthorizedImage } from '../components/media/AuthorizedImage';

interface LookedUpEvent {
  id: string;
  name: string;
  subtitle: string | null;
  tagline: string | null;
  description: string;
  category: string;
  mode: string;
  venue: string | null;
  startsAt: string;
  status: string;
  visibility: string;
  inviteCode: string;
  organizationName: string;
  coverUrl?: string | null;
  bannerUrl?: string | null;
  posterUrl?: string | null;
  galleryImages?: Array<{ id: string; url: string; caption?: string | null }>;
  config: EventConfig;
  teamCount: number;
}

export function JoinEventPage() {
  const { inviteCode: paramCode } = useParams<{ inviteCode?: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [code, setCode] = useState(paramCode ?? '');
  const [event, setEvent] = useState<LookedUpEvent | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const [teamName, setTeamName] = useState('');
  const [teamInviteCode, setTeamInviteCode] = useState('');
  const [busy, setBusy] = useState(false);

  const lookup = async (targetCode: string) => {
    if (!targetCode.trim()) return;
    setLookupError(null);
    try {
      const res = await apiRequest<{ event: LookedUpEvent }>(
        `/api/events/lookup/${encodeURIComponent(targetCode.trim())}`,
      );
      setEvent(res.event);
    } catch (err) {
      setEvent(null);
      setLookupError(err instanceof Error ? err.message : 'Event not found');
    }
  };

  useEffect(() => {
    if (paramCode) {
      void lookup(paramCode);
    }
  }, [paramCode]);

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!event) return;
    if (!user) {
      navigate('/user/login');
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/api/events/${event.id}/teams`, {
        method: 'POST',
        body: JSON.stringify({ name: teamName }),
      });
      pushToast({ tone: 'success', title: `Team "${teamName}" registered!` });
      navigate(`${getPortalPrefix(user.platformRole)}/events/${event.id}/team`);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Could not register team',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleJoinTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!event) return;
    if (!user) {
      navigate('/user/login');
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/api/events/${event.id}/teams/join`, {
        method: 'POST',
        body: JSON.stringify({ teamInviteCode }),
      });
      pushToast({ tone: 'success', title: 'Joined team successfully!' });
      navigate(`${getPortalPrefix(user.platformRole)}/events/${event.id}/team`);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Could not join team',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSpectate = async () => {
    if (!event) return;
    if (!user) {
      navigate(`/events/${event.id}/leaderboard`);
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/api/events/${event.id}/teams/spectate`, { method: 'POST' });
      navigate(`${getPortalPrefix(user.platformRole)}/events/${event.id}/live`);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Cannot enter as spectator',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell userSummary={user}>
      <div className="max-w-4xl mx-auto space-y-6">
        <div>
          <Badge tone="accent">EVENT ENTRY</Badge>
          <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">Join an Auction Event</h1>
          <p className="text-sm text-text-secondary">
            Enter an invite code (e.g. <code className="text-accent font-mono">IETE-EA26</code>) to
            register a squad, join a team, or watch live.
          </p>
        </div>

        <Card className="space-y-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void lookup(code);
            }}
            className="flex flex-col sm:flex-row gap-3"
          >
            <div className="flex-1">
              <Input
                placeholder="Enter Event Invite Code (e.g. IETE-EA26)"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
              />
            </div>
            <Button type="submit">
              <Search className="h-4 w-4" /> Find Event
            </Button>
          </form>
          {lookupError && <p className="text-xs text-danger">{lookupError}</p>}
        </Card>

        {event && (
          <div className="space-y-6">
            <Card highlighted className="space-y-4 overflow-hidden">
              {(event.coverUrl || event.bannerUrl || event.posterUrl) && (
                <div className="-mx-5 -mt-5 h-44 overflow-hidden border-b border-border bg-bg-secondary">
                  <AuthorizedImage
                    src={event.bannerUrl || event.coverUrl || event.posterUrl}
                    alt={event.name}
                    fit="cover"
                    className="h-44 w-full"
                  />
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge tone="success">{event.status.replace('_', ' ')}</Badge>
                  <Badge tone="neutral">{event.organizationName}</Badge>
                </div>
                <span className="font-mono text-sm text-accent">{event.inviteCode}</span>
              </div>
              <div>
                <h2 className="font-display text-2xl font-bold">{event.name}</h2>
                {event.subtitle && (
                  <p className="text-xs font-semibold text-accent mt-0.5">{event.subtitle}</p>
                )}
              </div>
              <p className="text-sm text-text-secondary">{event.description}</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl bg-bg-secondary p-3.5 border border-border text-xs">
                <div>
                  <span className="text-text-secondary">Teams Registered</span>
                  <p className="font-mono font-bold mt-0.5">
                    {event.teamCount} / {event.config.maxTeams}
                  </p>
                </div>
                <div>
                  <span className="text-text-secondary">Team Size</span>
                  <p className="font-mono font-bold mt-0.5">Up to {event.config.teamSize}</p>
                </div>
                <div>
                  <span className="text-text-secondary">Starting Balance</span>
                  <p className="font-mono font-bold mt-0.5">
                    {event.config.startingCredits.toLocaleString()} cr
                  </p>
                </div>
                <div>
                  <span className="text-text-secondary">Mode</span>
                  <p className="font-mono font-bold mt-0.5">{event.mode}</p>
                </div>
              </div>
            </Card>

            {!user && (
              <Card className="flex flex-col sm:flex-row items-center justify-between gap-4">
                <p className="text-sm text-text-secondary">
                  Sign in or create an account to register a team or join an existing squad.
                </p>
                <div className="flex gap-2">
                  <Link to="/user/login">
                    <Button size="sm">User Sign In</Button>
                  </Link>
                  <Link to="/user/signup">
                    <Button size="sm" variant="outline">
                      User Sign Up
                    </Button>
                  </Link>
                </div>
              </Card>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card className="space-y-4">
                <div className="flex items-center gap-2 text-accent font-display font-bold">
                  <Users className="h-5 w-5" />
                  <h3>Create New Team</h3>
                </div>
                <p className="text-xs text-text-secondary">
                  Register as Team Lead and get a shareable invite code for your teammates.
                </p>
                <form onSubmit={handleCreateTeam} className="space-y-3">
                  <Input
                    placeholder="Team Name"
                    required
                    value={teamName}
                    onChange={(e) => setTeamName(e.target.value)}
                  />
                  <Button type="submit" className="w-full" loading={busy}>
                    Create Team
                  </Button>
                </form>
              </Card>

              <Card className="space-y-4">
                <div className="flex items-center gap-2 text-accent-secondary font-display font-bold">
                  <UserPlus className="h-5 w-5" />
                  <h3>Join Existing Team</h3>
                </div>
                <p className="text-xs text-text-secondary">
                  Have a team invite code from your team lead? Enter it below to join their roster.
                </p>
                <form onSubmit={handleJoinTeam} className="space-y-3">
                  <Input
                    placeholder="Team Code (e.g. TM-SILICON)"
                    required
                    value={teamInviteCode}
                    onChange={(e) => setTeamInviteCode(e.target.value.toUpperCase())}
                  />
                  <Button type="submit" variant="secondary" className="w-full" loading={busy}>
                    Join Team
                  </Button>
                </form>
              </Card>

              <Card className="space-y-4 flex flex-col justify-between">
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-highlight font-display font-bold">
                    <Eye className="h-5 w-5" />
                    <h3>Watch as Spectator</h3>
                  </div>
                  <p className="text-xs text-text-secondary">
                    Follow the live auction room and leaderboard in read-only mode.
                  </p>
                </div>
                <Button variant="outline" className="w-full" onClick={handleSpectate} loading={busy}>
                  <Compass className="h-4 w-4" /> Enter Spectator View
                </Button>
              </Card>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
