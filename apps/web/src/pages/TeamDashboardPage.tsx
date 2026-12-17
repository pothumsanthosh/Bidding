import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Coins, Copy, Radio, Send, Users } from 'lucide-react';
import type { CreditTransaction, EventRecord, Team } from '@auction-hub/shared';
import { apiRequest } from '../lib/api';
import { subscribeToEventSync } from '../lib/eventSync';
import { getPortalPrefix } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { AnimatedCounter, Badge, Button, Card, Input, useToast } from '../components/ui/Primitives';
import { ImageUploader } from '../components/media/ImageUploader';
import { AuthorizedImage } from '../components/media/AuthorizedImage';

interface MyTeamResponse {
  event: EventRecord;
  team: Team;
  myTeamRole: string;
  members: Array<{ id: string; userId: string; role: string; displayName: string; email: string }>;
  transactions: CreditTransaction[];
  bids: Array<{
    id: string;
    roundNumber: number;
    category: string;
    difficulty: string;
    amount: number;
    isPass: number;
    status: string;
    rank: number | null;
  }>;
}

export function TeamDashboardPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();

  const [data, setData] = useState<MyTeamResponse | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!eventId) return;
    apiRequest<MyTeamResponse>(`/api/events/${eventId}/teams/my-team`)
      .then((res) => {
        setError(null);
        setData(res);
      })
      .catch((err) => {
        setData(null);
        setError(err instanceof Error ? err.message : 'Unable to load team');
      });
  }, [eventId]);

  useEffect(() => {
    load();
    if (!eventId) return;
    const timer = window.setInterval(() => load(), 10000);
    const unsubscribe = subscribeToEventSync({
      eventId,
      onSync: () => load(),
    });
    return () => {
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [eventId, load]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data) return;
    try {
      await apiRequest(`/api/events/${data.event.id}/teams/${data.team.id}/invite`, {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail }),
      });
      setInviteEmail('');
      pushToast({ tone: 'success', title: 'Invitation recorded! Share your team code too.' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Invite failed',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  if (error) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto text-center space-y-4 p-8">
          <p className="text-sm text-danger">{error}</p>
          <Link to={`${getPortalPrefix(user?.platformRole)}/join`}>
            <Button>Join or Create a Team</Button>
          </Link>
        </Card>
      </AppShell>
    );
  }

  if (!data) {
    return (
      <AppShell userSummary={user}>
        <p className="text-sm text-text-secondary">Loading team dashboard...</p>
      </AppShell>
    );
  }

  return (
    <AppShell userSummary={user}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {(data.team.avatarUrl || data.team.logoUrl) && (
              <div className="h-14 w-14 rounded-2xl overflow-hidden border border-accent/40 bg-bg-secondary shrink-0">
                <AuthorizedImage
                  src={data.team.avatarUrl || data.team.logoUrl}
                  alt={data.team.name}
                  fit="cover"
                  className="h-14 w-14"
                />
              </div>
            )}
            <div>
              <div className="flex items-center gap-2">
                <Badge tone="accent">{data.myTeamRole.replace('_', ' ')}</Badge>
                <Badge tone="neutral">{data.event.name}</Badge>
              </div>
              <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">{data.team.name}</h1>
            </div>
          </div>
          <div className="flex gap-2">
            <Link to={`${getPortalPrefix(user?.platformRole)}/events/${data.event.id}/leaderboard`}>
              <Button variant="outline" size="sm">
                Leaderboard
              </Button>
            </Link>
            <Link to={`${getPortalPrefix(user?.platformRole)}/events/${data.event.id}/live`}>
              <Button size="sm">
                <Radio className="h-4 w-4" /> Enter Live Auction Room
              </Button>
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Card highlighted>
            <p className="text-xs text-text-secondary">Official Credit Balance</p>
            <p className="text-2xl sm:text-3xl font-display font-bold text-accent mt-1">
              <AnimatedCounter value={data.team.balance} suffix=" cr" />
            </p>
          </Card>
          <Card>
            <p className="text-xs text-text-secondary">Correct Answers</p>
            <p className="text-2xl font-display font-bold text-success mt-1">
              {data.team.correctAnswers}
            </p>
          </Card>
          <Card>
            <p className="text-xs text-text-secondary">Team Roster</p>
            <p className="text-2xl font-display font-bold mt-1">
              {data.members.length} / {data.event.config.teamSize}
            </p>
          </Card>
          <Card>
            <p className="text-xs text-text-secondary">Team Invite Code</p>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(data.team.inviteCode);
                pushToast({ tone: 'info', title: 'Team invite code copied' });
              }}
              className="mt-1 inline-flex items-center gap-1.5 font-mono text-lg font-bold text-accent hover:underline"
            >
              {data.team.inviteCode} <Copy className="h-4 w-4" />
            </button>
          </Card>
        </div>

        {data.myTeamRole === 'TEAM_LEAD' && (
          <Card className="space-y-3">
            <h2 className="font-display text-base font-bold">Team Identity &amp; Visual Branding</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <ImageUploader
                label="Team Profile Picture"
                hint="Shown on team cards and projector roster (1:1)"
                kind="TEAM_AVATAR"
                eventId={data.event.id}
                teamId={data.team.id}
                defaultAspect="1:1"
                previewClassName="h-28 w-28 rounded-2xl mx-auto"
                value={data.team.avatarUrl ?? null}
                onChange={async (url) => {
                  await apiRequest(`/api/events/${data.event.id}/teams/${data.team.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ avatarUrl: url }),
                  });
                  load();
                }}
              />
              <ImageUploader
                label="Team Logo"
                hint="Displayed on podium & live leaderboard (1:1)"
                kind="TEAM_LOGO"
                eventId={data.event.id}
                teamId={data.team.id}
                defaultAspect="1:1"
                previewFit="contain"
                previewClassName="h-28 w-28 rounded-2xl mx-auto"
                value={data.team.logoUrl}
                onChange={async (url) => {
                  await apiRequest(`/api/events/${data.event.id}/teams/${data.team.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ logoUrl: url }),
                  });
                  load();
                }}
              />
            </div>
          </Card>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card className="space-y-4">
            <h2 className="font-display text-lg font-bold flex items-center gap-2">
              <Users className="h-5 w-5 text-accent" />
              Team Members
            </h2>
            <div className="space-y-2">
              {data.members.map((m) => (
                <div
                  key={m.id}
                  className="flex items-center justify-between rounded-xl bg-bg-secondary p-3 border border-border text-sm"
                >
                  <div>
                    <p className="font-semibold">{m.displayName}</p>
                    <p className="text-xs text-text-secondary">{m.email}</p>
                  </div>
                  <Badge tone={m.role === 'TEAM_LEAD' ? 'accent' : 'neutral'}>
                    {m.role === 'TEAM_LEAD' ? 'Team Lead' : 'Member'}
                  </Badge>
                </div>
              ))}
            </div>

            {data.myTeamRole === 'TEAM_LEAD' &&
              data.members.length < data.event.config.teamSize && (
                <form onSubmit={handleInvite} className="flex gap-2 pt-2 border-t border-border">
                  <div className="flex-1">
                    <Input
                      type="email"
                      required
                      placeholder="Invite teammate by email..."
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                    />
                  </div>
                  <Button type="submit" size="sm">
                    <Send className="h-3.5 w-3.5" /> Invite
                  </Button>
                </form>
              )}
          </Card>

          <Card className="space-y-4">
            <h2 className="font-display text-lg font-bold flex items-center gap-2">
              <Coins className="h-5 w-5 text-warning" />
              Credit Transaction History
            </h2>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {data.transactions.map((tx) => (
                <div
                  key={tx.id}
                  className="flex items-center justify-between rounded-xl bg-bg-secondary p-3 border border-border text-xs"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <Badge tone={tx.type === 'MANUAL_BONUS' ? 'success' : 'neutral'}>
                        {tx.type === 'MANUAL_BONUS' ? 'Manual Bonus' : tx.type.replace(/_/g, ' ')}
                      </Badge>
                      <span className="text-[11px] text-text-secondary">
                        {new Date(tx.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="text-text-secondary mt-1">{tx.reason}</p>
                  </div>
                  <div className="text-right font-mono">
                    <p className={tx.amount >= 0 ? 'text-success font-bold' : 'text-danger font-bold'}>
                      {tx.amount >= 0 ? `+${tx.amount}` : tx.amount}
                    </p>
                    <p className="text-text-secondary">Bal: {tx.newBalance.toLocaleString()}</p>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
