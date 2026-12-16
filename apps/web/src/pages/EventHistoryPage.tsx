import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, History, RefreshCw, WifiOff } from 'lucide-react';
import type { EventRecord, RankedBidder } from '@auction-hub/shared';
import { apiRequest } from '../lib/api';
import { getPortalHome, getPortalPrefix } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Badge, Button, Card } from '../components/ui/Primitives';

interface HistoryResponse {
  event: EventRecord;
  rounds: Array<{
    id: string;
    roundNumber: number;
    category: string;
    difficulty: string;
    openingBid: number;
    rewardMultiplier: number;
    status: string;
    rankedBidders: RankedBidder[];
    outcomeSummary: string | null;
    createdAt: string;
  }>;
  activities: Array<{
    id: string;
    actorRole: string;
    type: string;
    message: string;
    createdAt: string;
  }>;
  offlineBatches: Array<{
    id: string;
    batchReference: string;
    entries: Array<{ teamId: string; amount: number; reason: string; externalSlipRef: string }>;
    createdAt: string;
  }>;
  runArchives?: Array<{
    id: string;
    runNumber: number;
    archivedAt: string;
    previousEventStatus: string;
    roundsCount: number;
    bidsCount: number;
    transactionsCount: number;
    finalStandings: Array<{
      teamId: string;
      teamName: string;
      balance: number;
      correctAnswers: number;
      incorrectAnswers: number;
    }>;
  }>;
}

export function EventHistoryPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user } = useAuth();
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!eventId) return;
    try {
      const res = await apiRequest<HistoryResponse>(`/api/events/${eventId}/history`);
      setLoadError(null);
      setData(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load event history.');
    }
  }, [eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadError && !data) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-4">
          <AlertTriangle className="h-8 w-8 text-danger mx-auto" />
          <h1 className="font-display text-xl font-bold">Event History Unavailable</h1>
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
        <p className="text-sm text-text-secondary">Loading event history...</p>
      </AppShell>
    );
  }

  return (
    <AppShell userSummary={user}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <Badge tone="accent">EVENT ARCHIVE</Badge>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
              {data.event.name} — Event History
            </h1>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            {user?.platformRole === 'ORGANIZER' && (
              <Link to={`/organizer/events/${data.event.id}/analytics`}>
                <Button variant="outline" size="sm" className="whitespace-nowrap">
                  Analytics
                </Button>
              </Link>
            )}
            <Link to={`${getPortalPrefix(user?.platformRole)}/events/${data.event.id}/live`}>
              <Button size="sm" className="whitespace-nowrap">
                Live Room
              </Button>
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card className="space-y-4">
            <h2 className="font-display text-lg font-bold flex items-center gap-2">
              <History className="h-5 w-5 text-accent" />
              Round-by-Round Log
            </h2>
            {data.rounds.length === 0 ? (
              <p className="text-xs text-text-secondary py-4">No rounds recorded yet.</p>
            ) : (
              <div className="space-y-3">
                {data.rounds.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-xl bg-bg-secondary p-4 border border-border space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display font-bold text-sm">
                        Round #{r.roundNumber} — {r.category}
                      </span>
                      <Badge tone="violet">
                        {r.difficulty} ({r.rewardMultiplier}x)
                      </Badge>
                    </div>
                    {r.outcomeSummary && (
                      <p className="text-xs text-text-primary">{r.outcomeSummary}</p>
                    )}
                    {r.rankedBidders.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {r.rankedBidders.map((rb) => (
                          <Badge key={rb.bidId} tone="neutral">
                            #{rb.rank} {rb.teamName}: {rb.amount}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <div className="space-y-6">
            {data.runArchives && data.runArchives.length > 0 && (
              <Card className="space-y-3 border-accent/35">
                <h2 className="font-display text-lg font-bold flex items-center gap-2">
                  <History className="h-5 w-5 text-accent" />
                  Previous Archived Runs ({data.runArchives.length})
                </h2>
                <div className="space-y-2.5">
                  {data.runArchives.map((arch) => (
                    <div
                      key={arch.id}
                      className="rounded-xl bg-bg-secondary p-3 border border-border text-xs space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Badge tone="accent">Run #{arch.runNumber}</Badge>
                        <span className="text-text-secondary">
                          {new Date(arch.archivedAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-text-secondary">
                        Status before restart: <strong>{arch.previousEventStatus}</strong> •{' '}
                        {arch.roundsCount} round(s), {arch.bidsCount} bid(s), {arch.transactionsCount}{' '}
                        ledger tx
                      </p>
                      {arch.finalStandings.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {arch.finalStandings.map((s, idx) => (
                            <Badge key={s.teamId} tone="neutral">
                              #{idx + 1} {s.teamName}: {s.balance.toLocaleString()} cr
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </Card>
            )}

            {data.offlineBatches.length > 0 && (
              <Card className="space-y-3">
                <h2 className="font-display text-lg font-bold flex items-center gap-2">
                  <WifiOff className="h-5 w-5 text-warning" />
                  Offline Reconciliation Batches
                </h2>
                {data.offlineBatches.map((b) => (
                  <div
                    key={b.id}
                    className="rounded-xl bg-bg-secondary p-3 border border-border text-xs"
                  >
                    <div className="flex justify-between font-semibold">
                      <span className="text-warning">{b.batchReference}</span>
                      <span>{new Date(b.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="text-text-secondary mt-1">
                      {b.entries.length} verified paper slip(s)
                    </p>
                  </div>
                ))}
              </Card>
            )}

            <Card className="space-y-3">
              <h2 className="font-display text-lg font-bold">Audit Timeline</h2>
              {data.activities.length === 0 ? (
                <p className="text-xs text-text-secondary py-4">
                  No audit events logged yet. Team registrations, round updates, and credit changes
                  will appear here chronologically.
                </p>
              ) : (
                <div className="space-y-2 max-h-96 overflow-y-auto">
                  {data.activities.map((a) => (
                    <div
                      key={a.id}
                      className="rounded-xl bg-bg-secondary p-3 border border-border text-xs"
                    >
                      <div className="flex justify-between text-text-secondary gap-2">
                        <span className="font-semibold text-accent">{a.actorRole}</span>
                        <span className="whitespace-nowrap">
                          {new Date(a.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-text-primary mt-1">{a.message}</p>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
