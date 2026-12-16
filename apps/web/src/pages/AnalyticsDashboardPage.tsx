import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BarChart3, Download, Printer } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { EventRecord } from '@auction-hub/shared';
import { apiRequest, getAuthToken, resolveApiUrl } from '../lib/api';
import { getPortalHome, getPortalPrefix } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { AnimatedCounter, Badge, Button, Card } from '../components/ui/Primitives';

interface AnalyticsResponse {
  event: EventRecord;
  summary: {
    totalParticipants: number;
    totalTeams: number;
    completedRounds: number;
    totalBids: number;
    correctAnswers: number;
    incorrectAnswers: number;
    totalCreditsDistributed: number;
    totalCreditsDeducted: number;
  };
  teamPerformance: Array<{
    teamName: string;
    balance: number;
    correctAnswers: number;
    incorrectAnswers: number;
  }>;
  roundPerformance: Array<{
    round: string;
    category: string;
    difficulty: string;
    topBid: number;
    avgBid: number;
    hadWinner: boolean;
  }>;
  timeline: Array<{
    id: string;
    actorRole: string;
    type: string;
    message: string;
    createdAt: string;
  }>;
}

export function AnalyticsDashboardPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user } = useAuth();
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!eventId) return;
    apiRequest<AnalyticsResponse>(`/api/events/${eventId}/analytics`)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load analytics'));
  }, [eventId]);

  const downloadCsv = async () => {
    if (!eventId) return;
    const token = getAuthToken();
    const res = await fetch(resolveApiUrl(`/api/events/${eventId}/analytics/export.csv`), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `analytics-${eventId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (error) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-3">
          <p className="text-sm text-danger">{error}</p>
          <Link to={getPortalHome(user?.platformRole)}>
            <Button size="sm">Return to Dashboard</Button>
          </Link>
        </Card>
      </AppShell>
    );
  }

  if (!data) {
    return (
      <AppShell userSummary={user}>
        <p className="text-sm text-text-secondary">Loading analytics...</p>
      </AppShell>
    );
  }

  return (
    <AppShell userSummary={user}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <Badge tone="accent">EVENT TELEMETRY</Badge>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
              {data.event.name} — Analytics
            </h1>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <Button size="sm" variant="outline" className="whitespace-nowrap" onClick={downloadCsv}>
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="whitespace-nowrap"
              onClick={() => window.print()}
            >
              <Printer className="h-3.5 w-3.5" /> Print / PDF
            </Button>
            <Link
              to={`${getPortalPrefix(user?.platformRole)}/events/${data.event.id}/leaderboard`}
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg bg-accent text-[#041117] font-semibold hover:brightness-110 shadow-glow transition whitespace-nowrap"
            >
              Leaderboard
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[
            { label: 'Participants', val: data.summary.totalParticipants },
            { label: 'Teams', val: data.summary.totalTeams },
            { label: 'Completed Rounds', val: data.summary.completedRounds },
            { label: 'Total Bids', val: data.summary.totalBids },
            { label: 'Correct Answers', val: data.summary.correctAnswers },
            { label: 'Incorrect / Timeouts', val: data.summary.incorrectAnswers },
            { label: 'Credits Distributed', val: data.summary.totalCreditsDistributed },
            { label: 'Credits Deducted', val: data.summary.totalCreditsDeducted },
          ].map((k) => (
            <Card key={k.label} className="p-4">
              <p className="text-xs text-text-secondary">{k.label}</p>
              <p className="text-2xl font-display font-bold mt-1">
                <AnimatedCounter value={k.val} />
              </p>
            </Card>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card className="space-y-4">
            <h2 className="font-display text-lg font-bold flex items-center gap-2">
              <BarChart3 className="h-5 w-5 text-accent" />
              Team Balance Performance
            </h2>
            {data.teamPerformance.length === 0 ? (
              <p className="text-xs text-text-secondary py-16 text-center rounded-xl border border-dashed border-border">
                No teams registered yet. Team credit charts will populate automatically once teams join.
              </p>
            ) : (
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.teamPerformance}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(167,180,200,0.12)" />
                    <XAxis dataKey="teamName" stroke="#A7B4C8" fontSize={11} />
                    <YAxis stroke="#A7B4C8" fontSize={11} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#121E32',
                        borderColor: 'rgba(67,217,197,0.3)',
                        borderRadius: '12px',
                      }}
                    />
                    <Bar
                      dataKey="balance"
                      fill="#43D9C5"
                      radius={[6, 6, 0, 0]}
                      name="Credits"
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>

          <Card className="space-y-4">
            <h2 className="font-display text-lg font-bold">Round Bidding Intensity</h2>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data.roundPerformance}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(167,180,200,0.12)" />
                  <XAxis dataKey="round" stroke="#A7B4C8" fontSize={11} />
                  <YAxis stroke="#A7B4C8" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#121E32',
                      borderColor: 'rgba(90,140,255,0.3)',
                      borderRadius: '12px',
                    }}
                  />
                  <Line type="monotone" dataKey="topBid" stroke="#43D9C5" strokeWidth={2.5} name="Top Bid" />
                  <Line type="monotone" dataKey="avgBid" stroke="#9C7BFF" strokeWidth={2} name="Avg Bid" />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
