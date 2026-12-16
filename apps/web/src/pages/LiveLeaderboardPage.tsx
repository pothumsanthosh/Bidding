import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { AlertTriangle, ArrowDown, ArrowUp, Crown, Medal, RefreshCw, Search, Trophy } from 'lucide-react';
import type { LeaderboardEntry } from '@auction-hub/shared';
import { apiRequest } from '../lib/api';
import { subscribeToEventSync } from '../lib/eventSync';
import { getPortalHome, getPortalPrefix } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { AnimatedCounter, Badge, Button, Card, EmptyState, Input, Modal } from '../components/ui/Primitives';
import { AuthorizedImage } from '../components/media/AuthorizedImage';

interface LeaderboardResponse {
  event: {
    id: string;
    name: string;
    subtitle: string | null;
    status: string;
    startingCredits: number;
  };
  leaderboard: Array<LeaderboardEntry & { status: string }>;
  winner: (LeaderboardEntry & { status: string }) | null;
}

export function LiveLeaderboardPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user } = useAuth();
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedTeam, setSelectedTeam] = useState<(LeaderboardEntry & { status: string }) | null>(null);

  const load = useCallback(async () => {
    if (!eventId) return;
    try {
      const res = await apiRequest<LeaderboardResponse>(`/api/events/${eventId}/leaderboard`);
      setLoadError(null);
      setData(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load leaderboard.');
    }
  }, [eventId]);

  useEffect(() => {
    void load();
    if (!eventId) return;
    const timer = window.setInterval(() => void load(), 8000);
    const unsubscribe = subscribeToEventSync({
      eventId,
      onSync: () => void load(),
    });
    return () => {
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [eventId, load]);

  if (loadError && !data) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-4">
          <AlertTriangle className="h-8 w-8 text-danger mx-auto" />
          <h1 className="font-display text-xl font-bold">Leaderboard Unavailable</h1>
          <p className="text-sm text-text-secondary">{loadError}</p>
          <div className="flex justify-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void load()}>
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </Button>
            <Link to={getPortalHome(user?.platformRole)}>
              <Button size="sm">Back to Dashboard</Button>
            </Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  if (!data) {
    return (
      <AppShell userSummary={user}>
        <p className="text-sm text-text-secondary">Loading live leaderboard...</p>
      </AppShell>
    );
  }

  const top3 = data.leaderboard.slice(0, 3);
  const filtered = data.leaderboard.filter((t) =>
    t.teamName.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <AppShell userSummary={user}>
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <Badge tone="accent">VERIFIED STANDINGS</Badge>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
              {data.event.name} — Live Leaderboard
            </h1>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            {user?.platformRole !== 'CREATOR' && (
              <>
                <Link to={`${getPortalPrefix(user?.platformRole)}/events/${data.event.id}/history`}>
                  <Button variant="outline" size="sm" className="whitespace-nowrap">
                    Event History
                  </Button>
                </Link>
                <Link to={`${getPortalPrefix(user?.platformRole)}/events/${data.event.id}/live`}>
                  <Button size="sm" className="whitespace-nowrap">
                    Live Auction Room
                  </Button>
                </Link>
              </>
            )}
          </div>
        </div>

        {/* Final Winner Announcement */}
        {data.winner && (
          <Card highlighted className="text-center p-8 space-y-2 border-accent">
            <Crown className="h-10 w-10 text-warning mx-auto" />
            <Badge tone="success">OFFICIAL CHAMPION</Badge>
            <h2 className="font-display text-3xl font-bold">{data.winner.teamName}</h2>
            <p className="font-mono text-xl text-accent font-bold">
              {data.winner.balance.toLocaleString()} credits verified
            </p>
          </Card>
        )}

        {/* Top 3 Podium */}
        {top3.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            {[top3[1], top3[0], top3[2]].filter(Boolean).map((entry) => {
              const isFirst = entry.rank === 1;
              return (
                <motion.div
                  key={entry.teamId}
                  layout
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  className={isFirst ? 'md:order-2' : entry.rank === 2 ? 'md:order-1' : 'md:order-3'}
                >
                  <Card
                    highlighted={isFirst}
                    className={`text-center space-y-3 ${isFirst ? 'py-8 border-accent' : 'py-6'}`}
                  >
                    <div className="flex justify-center">
                      {isFirst ? (
                        <Trophy className="h-8 w-8 text-warning" />
                      ) : (
                        <Medal
                          className={`h-7 w-7 ${
                            entry.rank === 2 ? 'text-text-primary' : 'text-warning/70'
                          }`}
                        />
                      )}
                    </div>
                    <Badge tone={isFirst ? 'accent' : 'neutral'}>Rank #{entry.rank}</Badge>
                    {(entry.logoUrl || entry.avatarUrl) && (
                      <div className="h-14 w-14 rounded-2xl overflow-hidden border border-border bg-bg-secondary mx-auto">
                        <AuthorizedImage
                          src={entry.logoUrl || entry.avatarUrl}
                          alt={entry.teamName}
                          fit="cover"
                          className="h-14 w-14"
                        />
                      </div>
                    )}
                    <h3 className="font-display text-xl font-bold">{entry.teamName}</h3>
                    <p className="font-mono text-2xl font-bold text-accent">
                      <AnimatedCounter value={entry.balance} suffix=" cr" />
                    </p>
                    <p className="text-xs text-text-secondary">
                      {entry.correctAnswers} correct • Net{' '}
                      {entry.netChange >= 0 ? `+${entry.netChange}` : entry.netChange}
                    </p>
                  </Card>
                </motion.div>
              );
            })}
          </div>
        )}

        {/* Search & Full Standings Table */}
        <Card className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="font-display text-lg font-bold">All Teams</h2>
            <div className="w-full sm:w-72 relative">
              <Search className="h-4 w-4 text-text-secondary absolute left-3 top-3" />
              <Input
                className="pl-9"
                placeholder="Search teams..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>

          {filtered.length === 0 ? (
            <EmptyState
              icon={<Trophy className="h-6 w-6" />}
              title="No Teams Found"
              description={
                search
                  ? `No teams matched "${search}".`
                  : 'Teams will appear on the leaderboard once registered.'
              }
            />
          ) : (
            <div className="space-y-2">
              {filtered.map((row) => {
                const delta = row.previousRank !== null ? row.previousRank - row.rank : 0;
                return (
                  <motion.button
                    layout
                    type="button"
                    key={row.teamId}
                    onClick={() => setSelectedTeam(row)}
                    className="w-full text-left flex items-center justify-between gap-4 rounded-xl bg-bg-secondary hover:bg-elevated/70 p-3.5 border border-border transition"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="font-mono font-bold text-base text-accent w-8 shrink-0">
                        #{row.rank}
                      </span>
                      {delta > 0 && (
                        <span className="inline-flex items-center text-xs text-success shrink-0">
                          <ArrowUp className="h-3 w-3" /> {delta}
                        </span>
                      )}
                      {delta < 0 && (
                        <span className="inline-flex items-center text-xs text-danger shrink-0">
                          <ArrowDown className="h-3 w-3" /> {Math.abs(delta)}
                        </span>
                      )}
                      {(row.logoUrl || row.avatarUrl) && (
                        <div className="h-10 w-10 rounded-xl overflow-hidden border border-border bg-bg-primary shrink-0">
                          <AuthorizedImage
                            src={row.logoUrl || row.avatarUrl}
                            alt={row.teamName}
                            fit="cover"
                            className="h-10 w-10"
                          />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="font-semibold truncate">{row.teamName}</p>
                        <p className="text-xs text-text-secondary">
                          {row.correctAnswers} correct • {row.incorrectAnswers} missed
                        </p>
                      </div>
                    </div>
                    <div className="text-right font-mono shrink-0">
                      <p className="font-bold text-base text-accent whitespace-nowrap">
                        {row.balance.toLocaleString()} cr
                      </p>
                      <p className={`text-xs ${row.netChange >= 0 ? 'text-success' : 'text-danger'}`}>
                        {row.netChange >= 0 ? `+${row.netChange}` : row.netChange} net
                      </p>
                    </div>
                  </motion.button>
                );
              })}
            </div>
          )}
        </Card>

        <Modal
          open={Boolean(selectedTeam)}
          onClose={() => setSelectedTeam(null)}
          title={selectedTeam?.teamName ?? 'Team Profile'}
        >
          {selectedTeam && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl bg-bg-secondary p-3 border border-border">
                  <p className="text-xs text-text-secondary">Official Rank</p>
                  <p className="font-mono font-bold text-xl text-accent">#{selectedTeam.rank}</p>
                </div>
                <div className="rounded-xl bg-bg-secondary p-3 border border-border">
                  <p className="text-xs text-text-secondary">Verified Balance</p>
                  <p className="font-mono font-bold text-xl">
                    {selectedTeam.balance.toLocaleString()} cr
                  </p>
                </div>
                <div className="rounded-xl bg-bg-secondary p-3 border border-border">
                  <p className="text-xs text-text-secondary">Correct Answers</p>
                  <p className="font-mono font-bold text-success">{selectedTeam.correctAnswers}</p>
                </div>
                <div className="rounded-xl bg-bg-secondary p-3 border border-border">
                  <p className="text-xs text-text-secondary">Recovery Spins Used</p>
                  <p className="font-mono font-bold">{selectedTeam.recoveryUsed}</p>
                </div>
              </div>
            </div>
          )}
        </Modal>
      </div>
    </AppShell>
  );
}
