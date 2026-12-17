import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, Copy, PlusCircle, RefreshCw, ShieldAlert, Trash2, UserMinus, Users } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { subscribeToEventSync } from '../lib/eventSync';
import { getPortalHome, getPortalPrefix } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Badge, Button, Card, EmptyState, Input, Modal, useToast } from '../components/ui/Primitives';
import { AuthorizedImage } from '../components/media/AuthorizedImage';
import { ImageUploader } from '../components/media/ImageUploader';

interface TeamEntry {
  id: string;
  name: string;
  inviteCode?: string;
  logoUrl?: string | null;
  avatarUrl?: string | null;
  balance: number;
  correctAnswers: number;
  incorrectAnswers: number;
  recoveryUsed: number;
  status: 'ACTIVE' | 'DISQUALIFIED';
  members: Array<{
    id: string;
    userId: string;
    role: string;
    displayName: string;
    email?: string;
  }>;
}

export function TeamManagementPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();

  const [teams, setTeams] = useState<TeamEntry[]>([]);
  const [eventInviteCode, setEventInviteCode] = useState<string | null>(null);
  const [myRole, setMyRole] = useState<string | null>(null);
  const [newTeamName, setNewTeamName] = useState('');
  const [leadEmail, setLeadEmail] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [teamToDelete, setTeamToDelete] = useState<TeamEntry | null>(null);
  const [deletingTeam, setDeletingTeam] = useState(false);

  const loadTeams = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
    try {
      const [res, evtRes] = await Promise.all([
        apiRequest<{ teams: TeamEntry[]; myRole: string | null }>(`/api/events/${eventId}/teams`),
        apiRequest<{ event: { inviteCode?: string } }>(`/api/events/${eventId}`).catch(() => null),
      ]);
      setLoadError(null);
      setTeams(res.teams);
      setMyRole(res.myRole);
      if (evtRes?.event?.inviteCode) setEventInviteCode(evtRes.event.inviteCode);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load teams.');
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    void loadTeams();
    if (!eventId) return;
    return subscribeToEventSync({
      eventId,
      onSync: () => void loadTeams(),
    });
  }, [eventId, loadTeams]);

  const isManager = myRole === 'EVENT_ORGANIZER' || myRole === 'EVENT_ADMIN';

  const handleConfirmDeleteTeam = async () => {
    if (!eventId || !teamToDelete || deletingTeam) return;
    setDeletingTeam(true);
    try {
      await apiRequest(`/api/events/${eventId}/teams/${teamToDelete.id}`, {
        method: 'DELETE',
      });
      pushToast({
        tone: 'success',
        title: `Team "${teamToDelete.name}" deleted`,
        message: 'Team roster, balances, and participation records were cleanly removed.',
      });
      setTeamToDelete(null);
      await loadTeams();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Cannot delete team',
        message: err instanceof Error ? err.message : 'Failed to delete team.',
      });
    } finally {
      setDeletingTeam(false);
    }
  };

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventId) return;
    try {
      await apiRequest(`/api/events/${eventId}/teams`, {
        method: 'POST',
        body: JSON.stringify({
          name: newTeamName,
          leadEmail: leadEmail.trim() || undefined,
        }),
      });
      setNewTeamName('');
      setLeadEmail('');
      pushToast({ tone: 'success', title: 'Team created with starting credits' });
      void loadTeams();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to create team',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  if (loadError && teams.length === 0) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-4">
          <AlertTriangle className="h-8 w-8 text-danger mx-auto" />
          <h1 className="font-display text-xl font-bold">Unable to Load Teams</h1>
          <p className="text-sm text-text-secondary">{loadError}</p>
          <div className="flex justify-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void loadTeams()}>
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

  return (
    <AppShell userSummary={user}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <Badge tone="accent">ROSTER & TEAMS</Badge>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">Team Management</h1>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <Link
              to={`${getPortalPrefix(user?.platformRole)}/events/${eventId}/live`}
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg bg-accent text-[#041117] font-semibold hover:brightness-110 shadow-glow transition whitespace-nowrap"
            >
              Live Auction Room
            </Link>
            <Link
              to={`${getPortalPrefix(user?.platformRole)}/events/${eventId}/credits`}
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg border border-border text-text-primary hover:border-accent/60 hover:bg-elevated/60 transition whitespace-nowrap"
            >
              Credit Ledger
            </Link>
          </div>
        </div>

        {isManager && (
          <Card highlighted className="space-y-4">
            <h2 className="font-display text-lg font-bold flex items-center gap-2">
              <PlusCircle className="h-5 w-5 text-accent" />
              Register New Team
            </h2>
            <form onSubmit={handleCreateTeam} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <Input
                label="Team Name"
                required
                placeholder="e.g. Quantum Logic"
                value={newTeamName}
                onChange={(e) => setNewTeamName(e.target.value)}
              />
              <Input
                label="Team Lead Email (Optional, defaults to you)"
                type="email"
                placeholder="user@college.edu"
                value={leadEmail}
                onChange={(e) => setLeadEmail(e.target.value)}
              />
              <Button type="submit" className="whitespace-nowrap">
                Add Team
              </Button>
            </form>
          </Card>
        )}

        {!loading && teams.length === 0 ? (
          <EmptyState
            icon={<Users className="h-6 w-6" />}
            title="No Teams Registered Yet"
            description={
              eventInviteCode
                ? `Share invite code ${eventInviteCode} so captains can register, or add teams manually above.`
                : 'Share the event invite code or create teams directly above.'
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {teams.map((team) => (
              <Card key={team.id} className="space-y-4 overflow-hidden">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    {(team.logoUrl || team.avatarUrl) ? (
                      <div className="h-12 w-12 rounded-xl overflow-hidden border border-border bg-bg-secondary shrink-0">
                        <AuthorizedImage
                          src={team.logoUrl || team.avatarUrl}
                          alt={team.name}
                          fit="cover"
                          className="h-12 w-12"
                        />
                      </div>
                    ) : (
                      <div className="h-12 w-12 rounded-xl border border-border bg-bg-secondary flex items-center justify-center font-display font-bold text-accent shrink-0">
                        {team.name.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-display text-xl font-bold truncate">{team.name}</h3>
                        <Badge tone={team.status === 'ACTIVE' ? 'success' : 'danger'}>
                          {team.status}
                        </Badge>
                      </div>
                      {team.inviteCode && (
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(team.inviteCode!);
                            pushToast({ tone: 'info', title: 'Team invite code copied' });
                          }}
                          className="inline-flex items-center gap-1.5 text-xs font-mono text-accent mt-1 hover:underline"
                        >
                          {team.inviteCode} <Copy className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-[11px] text-text-secondary">Balance</p>
                    <p className="font-mono font-bold text-lg text-accent whitespace-nowrap">
                      {team.balance.toLocaleString()} cr
                    </p>
                  </div>
                </div>

                <div className="space-y-2 border-t border-border pt-3">
                  <p className="text-xs font-semibold text-text-secondary">
                    Members ({team.members.length})
                  </p>
                  {team.members.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between gap-2 rounded-xl bg-bg-secondary px-3 py-2 text-xs min-w-0"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold truncate">{m.displayName}</p>
                        {m.email && <p className="text-text-secondary truncate">{m.email}</p>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Badge tone={m.role === 'TEAM_LEAD' ? 'accent' : 'neutral'}>
                          {m.role === 'TEAM_LEAD' ? 'Team Lead' : 'Member'}
                        </Badge>
                        {isManager && m.role !== 'TEAM_LEAD' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await apiRequest(
                                `/api/events/${eventId}/teams/${team.id}/members/${m.userId}`,
                                { method: 'DELETE' },
                              );
                              void loadTeams();
                            }}
                            className="text-danger hover:opacity-80"
                            title="Remove member"
                          >
                            <UserMinus className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {isManager && (
                  <div className="space-y-3 pt-2 border-t border-border">
                    <ImageUploader
                      label="Team Logo"
                      hint="Organizer logo override (1:1)"
                      kind="TEAM_LOGO"
                      eventId={eventId}
                      teamId={team.id}
                      defaultAspect="1:1"
                      previewFit="contain"
                      previewClassName="h-20 w-20 rounded-xl mx-auto"
                      value={team.logoUrl ?? null}
                      onChange={async (url) => {
                        await apiRequest(`/api/events/${eventId}/teams/${team.id}`, {
                          method: 'PATCH',
                          body: JSON.stringify({ logoUrl: url }),
                        });
                        void loadTeams();
                      }}
                    />
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <Button
                        size="sm"
                        variant={team.status === 'ACTIVE' ? 'danger' : 'secondary'}
                        onClick={async () => {
                          await apiRequest(`/api/events/${eventId}/teams/${team.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({
                              status: team.status === 'ACTIVE' ? 'DISQUALIFIED' : 'ACTIVE',
                            }),
                          });
                          void loadTeams();
                        }}
                      >
                        <ShieldAlert className="h-3.5 w-3.5" />
                        {team.status === 'ACTIVE' ? 'Disqualify' : 'Restore'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Delete team ${team.name}`}
                        title={`Delete team ${team.name}`}
                        className="border-danger/50 text-danger hover:bg-danger/10"
                        onClick={() => setTeamToDelete(team)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete Team
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}

        <Modal
          open={Boolean(teamToDelete)}
          onClose={() => !deletingTeam && setTeamToDelete(null)}
          title="Delete Team?"
        >
          {teamToDelete && (
            <div className="space-y-4 text-sm">
              <p className="text-text-primary font-medium">
                Are you sure you want to delete this team?
              </p>
              <div className="rounded-xl bg-danger/10 border border-danger/35 p-3 text-xs space-y-1">
                <p className="font-bold text-danger text-sm">{teamToDelete.name}</p>
                <p className="text-text-secondary">
                  Balance: <strong className="font-mono">{teamToDelete.balance.toLocaleString()} cr</strong> •{' '}
                  Members: <strong>{teamToDelete.members.length}</strong>
                </p>
              </div>
              <p className="text-xs text-text-secondary">
                Deleting this team permanently removes its team membership, credits, and auction
                participation while preserving all other teams and event history.
              </p>
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={deletingTeam}
                  onClick={() => setTeamToDelete(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  loading={deletingTeam}
                  onClick={handleConfirmDeleteTeam}
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </Button>
              </div>
            </div>
          )}
        </Modal>
      </div>
    </AppShell>
  );
}
