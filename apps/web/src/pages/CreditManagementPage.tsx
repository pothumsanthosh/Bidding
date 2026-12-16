import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Coins,
  Download,
  Plus,
  Printer,
  RefreshCw,
  Trash2,
  WifiOff,
} from 'lucide-react';
import {
  ALL_TEAMS_BONUS_TARGET,
  type CreditTransaction,
  type EventRecord,
  type OfflineReconciliationEntry,
} from '@auction-hub/shared';
import { apiRequest, getAuthToken, resolveApiUrl } from '../lib/api';
import { getPortalHome, getPortalPrefix } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Badge, Button, Card, Input, Modal, Select, useToast } from '../components/ui/Primitives';

interface CreditsResponse {
  event: EventRecord;
  canAdjustCredits: boolean;
  canManageOffline: boolean;
  teams: Array<{ id: string; name: string; balance: number; status: string }>;
  rounds: Array<{ id: string; roundNumber: number; category: string; difficulty: string }>;
  transactions: CreditTransaction[];
  offlineBatches: Array<{
    id: string;
    batchReference: string;
    entries: OfflineReconciliationEntry[];
    createdAt: string;
  }>;
}

export function CreditManagementPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();

  const [data, setData] = useState<CreditsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filterTeam, setFilterTeam] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterRound, setFilterRound] = useState('');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');

  // Dedicated Manual Bonus state
  const [bonusTeamId, setBonusTeamId] = useState('');
  const [bonusAmount, setBonusAmount] = useState<number>(500);
  const [bonusReason, setBonusReason] = useState('');
  const [bonusConfirmOpen, setBonusConfirmOpen] = useState(false);
  const [bonusIdempotencyKey, setBonusIdempotencyKey] = useState('');
  const [bonusSubmitting, setBonusSubmitting] = useState(false);

  // Manual credit adjustment form
  const [teamId, setTeamId] = useState('');
  const [direction, setDirection] = useState<'CREDIT' | 'DEBIT'>('CREDIT');
  const [amount, setAmount] = useState<number>(100);
  const [reason, setReason] = useState('');
  const [roundId, setRoundId] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Offline reconciliation state
  const [batchReference, setBatchReference] = useState(`OFF-${new Date().toISOString().slice(0, 10)}`);
  const [entries, setEntries] = useState<OfflineReconciliationEntry[]>([]);
  const [previewRows, setPreviewRows] = useState<
    Array<{
      teamId: string;
      teamName: string;
      currentBalance: number;
      delta: number;
      projectedBalance: number;
    }> | null
  >(null);

  const loadCredits = useCallback(async () => {
    if (!eventId) return;
    try {
      const qs = new URLSearchParams();
      if (filterTeam) qs.set('teamId', filterTeam);
      if (filterType) qs.set('type', filterType);
      if (filterRound) qs.set('roundId', filterRound);
      if (filterFrom) qs.set('from', filterFrom);
      if (filterTo) qs.set('to', filterTo);
      const res = await apiRequest<CreditsResponse>(
        `/api/events/${eventId}/credits?${qs.toString()}`,
      );
      setLoadError(null);
      setData(res);
      setTeamId((prev) => prev || res.teams[0]?.id || '');
      setBonusTeamId((prev) => prev || res.teams[0]?.id || '');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load credit ledger.');
    }
  }, [eventId, filterTeam, filterType, filterRound, filterFrom, filterTo]);

  useEffect(() => {
    void loadCredits();
  }, [loadCredits]);

  const activeBonusTeams = data?.teams.filter((t) => t.status !== 'DISQUALIFIED') ?? [];
  const isAllTeamsBonus = bonusTeamId === ALL_TEAMS_BONUS_TARGET;
  const selectedBonusTeam = !isAllTeamsBonus
    ? data?.teams.find((t) => t.id === bonusTeamId)
    : undefined;
  const hasValidBonusRecipient = Boolean(
    selectedBonusTeam || (isAllTeamsBonus && activeBonusTeams.length > 0),
  );
  const projectedBonusBalance = selectedBonusTeam
    ? selectedBonusTeam.balance + Math.max(0, bonusAmount)
    : 0;
  const totalAllBonusDistributed = Math.max(0, bonusAmount) * activeBonusTeams.length;

  const openBonusConfirmModal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasValidBonusRecipient) {
      pushToast({ tone: 'error', title: 'Select a team or All Teams first' });
      return;
    }
    if (!Number.isInteger(bonusAmount) || bonusAmount <= 0) {
      pushToast({ tone: 'error', title: 'Bonus amount must be a positive whole number' });
      return;
    }
    if (!bonusReason.trim()) {
      pushToast({ tone: 'error', title: 'Reason cannot be empty' });
      return;
    }
    setBonusIdempotencyKey(`mbonus-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    setBonusConfirmOpen(true);
  };

  const commitManualBonus = async () => {
    if (!eventId || bonusSubmitting) return;
    setBonusSubmitting(true);
    try {
      await apiRequest(`/api/events/${eventId}/credits/manual-bonus`, {
        method: 'POST',
        body: JSON.stringify({
          teamId: bonusTeamId,
          amount: bonusAmount,
          reason: bonusReason.trim(),
          idempotencyKey: bonusIdempotencyKey,
        }),
      });
      setBonusConfirmOpen(false);
      setBonusReason('');
      pushToast({
        tone: 'success',
        title: `Manual bonus (+${bonusAmount.toLocaleString()} cr) awarded!`,
        message: isAllTeamsBonus
          ? `All ${activeBonusTeams.length} active teams updated cleanly.`
          : `${selectedBonusTeam?.name ?? 'Team'} balance updated cleanly.`,
      });
      await loadCredits();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Manual bonus rejected',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBonusSubmitting(false);
    }
  };

  const selectedTeam = data?.teams.find((t) => t.id === teamId);
  const projectedBalance = selectedTeam
    ? selectedTeam.balance + (direction === 'CREDIT' ? amount : -amount)
    : 0;

  const openConfirmModal = (e: React.FormEvent) => {
    e.preventDefault();
    setIdempotencyKey(`manual-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    setConfirmOpen(true);
  };

  const commitAdjustment = async () => {
    if (!eventId) return;
    setSubmitting(true);
    try {
      await apiRequest(`/api/events/${eventId}/credits/adjust`, {
        method: 'POST',
        body: JSON.stringify({
          teamId,
          direction,
          amount,
          reason,
          roundId: roundId || null,
          idempotencyKey,
        }),
      });
      setConfirmOpen(false);
      setReason('');
      pushToast({ tone: 'success', title: 'Official credit adjustment recorded' });
      await loadCredits();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Adjustment rejected',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const toggleOfflineMode = async (enable: boolean, resumeEventLive = false) => {
    if (!eventId) return;
    try {
      await apiRequest(`/api/events/${eventId}/credits/offline-mode`, {
        method: 'POST',
        body: JSON.stringify({ offlineModeActive: enable, resumeEventLive }),
      });
      pushToast({
        tone: enable ? 'warning' : 'success',
        title: enable ? 'Manual Offline Mode Activated' : 'Returned to Online Mode',
      });
      await loadCredits();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Offline mode toggle failed',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const addOfflineEntry = () => {
    if (!data?.teams[0]) return;
    setEntries((prev) => [
      ...prev,
      {
        id: `ent_${Date.now()}_${prev.length}`,
        teamId: data.teams[0].id,
        roundNumber: null,
        actionType: 'OFFLINE_MANUAL_ADJUSTMENT',
        amount: 100,
        reason: 'Verified paper slip',
        externalSlipRef: `SLIP-${prev.length + 1}`,
      },
    ]);
    setPreviewRows(null);
  };

  const updateOfflineActionType = (
    idx: number,
    nextType: OfflineReconciliationEntry['actionType'],
  ) => {
    setEntries((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const absAmt = Math.abs(item.amount || 100);
        const signedAmt =
          nextType === 'OFFLINE_BID_LOSS'
            ? -absAmt
            : nextType === 'OFFLINE_BID_WIN' ||
                nextType === 'OFFLINE_BONUS' ||
                nextType === 'OFFLINE_RECOVERY_WIN'
              ? absAmt
              : item.amount;
        return { ...item, actionType: nextType, amount: signedAmt };
      }),
    );
    setPreviewRows(null);
  };

  const updateOfflineAmount = (idx: number, raw: number) => {
    setEntries((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        if (item.actionType === 'OFFLINE_BID_LOSS') {
          return { ...item, amount: -Math.abs(raw) };
        }
        if (
          item.actionType === 'OFFLINE_BID_WIN' ||
          item.actionType === 'OFFLINE_BONUS' ||
          item.actionType === 'OFFLINE_RECOVERY_WIN'
        ) {
          return { ...item, amount: Math.abs(raw) };
        }
        return { ...item, amount: raw };
      }),
    );
    setPreviewRows(null);
  };

  const runOfflinePreview = async (confirmCommit: boolean) => {
    if (!eventId) return;
    try {
      const res = await apiRequest<{
        preview: Array<{
          teamId: string;
          teamName: string;
          currentBalance: number;
          delta: number;
          projectedBalance: number;
        }>;
      }>(`/api/events/${eventId}/credits/offline-reconcile`, {
        method: 'POST',
        body: JSON.stringify({ batchReference, entries, confirmCommit }),
      });
      if (confirmCommit) {
        setEntries([]);
        setPreviewRows(null);
        pushToast({ tone: 'success', title: 'Offline batch verified & committed!' });
        await loadCredits();
      } else {
        setPreviewRows(res.preview);
      }
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Offline reconciliation error',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const downloadCsv = async () => {
    if (!eventId) return;
    const token = getAuthToken();
    const res = await fetch(resolveApiUrl(`/api/events/${eventId}/credits/export.csv`), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `credits-${eventId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loadError && !data) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-4">
          <AlertTriangle className="h-8 w-8 text-danger mx-auto" />
          <h1 className="font-display text-xl font-bold">Credit Ledger Unavailable</h1>
          <p className="text-sm text-text-secondary">{loadError}</p>
          <div className="flex justify-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void loadCredits()}>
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
        <p className="text-sm text-text-secondary">Loading credit ledger...</p>
      </AppShell>
    );
  }

  return (
    <AppShell userSummary={user}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <Badge tone="accent">IMMUTABLE AUDIT LEDGER</Badge>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
              Credit Management — {data.event.name}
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
              to={`${getPortalPrefix(user?.platformRole)}/events/${eventId}/live`}
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg bg-accent text-[#041117] font-semibold hover:brightness-110 shadow-glow transition whitespace-nowrap"
            >
              Live Room
            </Link>
          </div>
        </div>

        {/* Dedicated Organizer-Only Manual Bonus Section */}
        {data.canAdjustCredits && (
          <Card highlighted className="space-y-4 border-success/40">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-lg font-bold flex items-center gap-2">
                  <Award className="h-5 w-5 text-success" />
                  Award Manual Bonus
                </h2>
                <p className="text-xs text-text-secondary">
                  Recognize standout performance or special awards for any participating team.
                  Recorded separately from automatic auction rewards.
                </p>
              </div>
              <Badge tone="success">MANUAL BONUS</Badge>
            </div>
            <form onSubmit={openBonusConfirmModal} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
                <Select
                  label="Select Team"
                  value={bonusTeamId}
                  onChange={(e) => setBonusTeamId(e.target.value)}
                >
                  {data.teams.length === 0 ? (
                    <option value="">No teams registered yet</option>
                  ) : (
                    <>
                      {activeBonusTeams.length > 0 && (
                        <option value={ALL_TEAMS_BONUS_TARGET}>
                          All Teams ({activeBonusTeams.length} active)
                        </option>
                      )}
                      {data.teams.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.balance.toLocaleString()} cr)
                        </option>
                      ))}
                    </>
                  )}
                </Select>
                <Input
                  label="Bonus Amount (+ credits)"
                  type="number"
                  min={1}
                  required
                  value={bonusAmount}
                  onChange={(e) => setBonusAmount(Number(e.target.value) || 0)}
                />
                <div className="sm:col-span-2">
                  <Input
                    label="Bonus Reason / Description *"
                    required
                    placeholder="e.g. Outstanding performance / Judges special prize"
                    value={bonusReason}
                    onChange={(e) => setBonusReason(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                {isAllTeamsBonus && activeBonusTeams.length > 0 ? (
                  <div className="rounded-xl bg-bg-secondary px-4 py-2.5 border border-success/30 text-xs flex flex-wrap items-center gap-3">
                    <span className="text-text-secondary">
                      Recipients:{' '}
                      <strong className="text-text-primary">
                        All {activeBonusTeams.length} active teams
                      </strong>
                    </span>
                    <span className="text-success font-mono font-bold">
                      +{Math.max(0, bonusAmount).toLocaleString()} cr each
                    </span>
                    <span className="text-text-secondary">
                      → Total:{' '}
                      <strong className="font-mono text-accent">
                        +{totalAllBonusDistributed.toLocaleString()} cr
                      </strong>
                    </span>
                  </div>
                ) : selectedBonusTeam ? (
                  <div className="rounded-xl bg-bg-secondary px-4 py-2.5 border border-success/30 text-xs flex flex-wrap items-center gap-3">
                    <span className="text-text-secondary">
                      Current:{' '}
                      <strong className="font-mono text-text-primary">
                        {selectedBonusTeam.balance.toLocaleString()} cr
                      </strong>
                    </span>
                    <span className="text-success font-mono font-bold">
                      +{Math.max(0, bonusAmount).toLocaleString()} cr
                    </span>
                    <span className="text-text-secondary">
                      → Updated:{' '}
                      <strong className="font-mono text-accent">
                        {projectedBonusBalance.toLocaleString()} cr
                      </strong>
                    </span>
                  </div>
                ) : (
                  <p className="text-xs text-text-secondary">
                    Register at least one team to award manual bonuses.
                  </p>
                )}
                <Button
                  type="submit"
                  className="whitespace-nowrap shrink-0"
                  disabled={!hasValidBonusRecipient || bonusAmount <= 0 || !bonusReason.trim()}
                >
                  <Award className="h-4 w-4" /> Award Bonus
                </Button>
              </div>
            </form>
          </Card>
        )}

        {/* Manual Adjustment Form — Responsive 2/4-column layout */}
        {data.canAdjustCredits && (
          <Card highlighted className="space-y-4">
            <h2 className="font-display text-lg font-bold flex items-center gap-2">
              <Coins className="h-5 w-5 text-accent" />
              Manual Credit Adjustment
            </h2>
            <form onSubmit={openConfirmModal} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <Select label="Team" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
                  {data.teams.length === 0 ? (
                    <option value="">No teams registered yet</option>
                  ) : (
                    <>
                      {activeBonusTeams.length > 0 && (
                        <option value={ALL_TEAMS_BONUS_TARGET}>
                          All Teams ({activeBonusTeams.length} active)
                        </option>
                      )}
                      {data.teams.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.balance.toLocaleString()} cr)
                        </option>
                      ))}
                    </>
                  )}
                </Select>
                <Select
                  label="Action"
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as 'CREDIT' | 'DEBIT')}
                >
                  <option value="CREDIT">Add Credits (+)</option>
                  <option value="DEBIT">Deduct Credits (-)</option>
                </Select>
                <Input
                  label="Amount"
                  type="number"
                  min={1}
                  required
                  value={amount}
                  onChange={(e) => setAmount(Number(e.target.value) || 0)}
                />
                <Select
                  label="Related Round (Optional)"
                  value={roundId}
                  onChange={(e) => setRoundId(e.target.value)}
                >
                  <option value="">General / Event-wide</option>
                  {data.rounds.map((r) => (
                    <option key={r.id} value={r.id}>
                      Round #{r.roundNumber} ({r.category})
                    </option>
                  ))}
                </Select>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
                <div className="lg:col-span-6">
                  <Input
                    label="Official Adjustment Reason *"
                    required
                    placeholder="e.g. Manual tiebreaker bonus / verified slip adjustment"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
                {selectedTeam && (
                  <div className="lg:col-span-4 rounded-xl bg-bg-secondary px-4 py-2.5 border border-border text-xs flex items-center justify-between gap-2 whitespace-nowrap">
                    <span className="text-text-secondary">Balance Preview:</span>
                    <span className="font-mono font-bold">
                      {selectedTeam.balance.toLocaleString()} →{' '}
                      <span className={projectedBalance < 0 ? 'text-danger' : 'text-accent'}>
                        {projectedBalance.toLocaleString()} cr
                      </span>
                    </span>
                  </div>
                )}
                <div className="lg:col-span-2 flex justify-end">
                  <Button
                    type="submit"
                    className="w-full whitespace-nowrap"
                    disabled={!selectedTeam || projectedBalance < 0}
                  >
                    Preview & Confirm
                  </Button>
                </div>
              </div>
            </form>
          </Card>
        )}

        {/* Manual Offline Mode & Slip Reconciliation */}
        {data.canManageOffline && (
          <Card className="space-y-4 border-warning/30">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold flex items-center gap-2">
                  <WifiOff className="h-5 w-5 text-warning" />
                  Manual Offline Mode & Paper Slip Reconciliation
                </h2>
                <p className="text-xs text-text-secondary">
                  Activate Offline Mode during venue internet outages, then reconcile verified paper
                  slips with duplicate protection and balance preview.
                </p>
              </div>
              <div className="flex gap-2 shrink-0">
                {!data.event.offlineModeActive ? (
                  <Button
                    size="sm"
                    variant="danger"
                    className="whitespace-nowrap"
                    onClick={() => toggleOfflineMode(true)}
                  >
                    Activate Offline Mode
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    className="whitespace-nowrap"
                    onClick={() => toggleOfflineMode(false, true)}
                  >
                    Verify Restored & Resume Event
                  </Button>
                )}
              </div>
            </div>

            {data.event.offlineModeActive && (
              <div className="rounded-xl bg-warning/10 border border-warning/35 p-3 text-xs text-warning flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  EVENT IS CURRENTLY IN MANUAL OFFLINE MODE. Online bidding is locked until you
                  verify restored connectivity and resume.
                </span>
              </div>
            )}

            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-3 items-end">
                <div className="flex-1 w-full">
                  <Input
                    label="Offline Batch Reference"
                    value={batchReference}
                    onChange={(e) => setBatchReference(e.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="whitespace-nowrap shrink-0"
                  disabled={data.teams.length === 0}
                  onClick={addOfflineEntry}
                >
                  <Plus className="h-3.5 w-3.5" /> Add Offline Slip Entry
                </Button>
              </div>

              {data.teams.length === 0 ? (
                <p className="text-xs text-text-secondary">
                  Register at least one team before recording offline paper slips.
                </p>
              ) : !data.event.offlineModeActive ? (
                <p className="text-xs text-text-secondary">
                  Offline Mode is inactive — you can stage slip entries now, and activate Manual Offline Mode above to commit verified offline batches.
                </p>
              ) : null}

              {entries.map((entry, idx) => {
                const entryTeam = data.teams.find((t) => t.id === entry.teamId);
                const resulting = entryTeam ? entryTeam.balance + entry.amount : entry.amount;
                return (
                  <div
                    key={entry.id}
                    className="space-y-2 rounded-xl bg-bg-secondary p-3.5 border border-border"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
                      <Select
                        label="Team"
                        value={entry.teamId}
                        onChange={(e) => {
                          setEntries((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, teamId: e.target.value } : item,
                            ),
                          );
                          setPreviewRows(null);
                        }}
                      >
                        {data.teams.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </Select>
                      <Select
                        label="Offline Action"
                        value={entry.actionType}
                        onChange={(e) =>
                          updateOfflineActionType(
                            idx,
                            e.target.value as OfflineReconciliationEntry['actionType'],
                          )
                        }
                      >
                        <option value="OFFLINE_BID_WIN">Offline Win (+)</option>
                        <option value="OFFLINE_BID_LOSS">Offline Penalty (-)</option>
                        <option value="OFFLINE_BONUS">Offline Bonus (+)</option>
                        <option value="OFFLINE_RECOVERY_WIN">Offline Recovery (+)</option>
                        <option value="OFFLINE_MANUAL_ADJUSTMENT">Manual Adjustment (+/-)</option>
                      </Select>
                      <Input
                        label={
                          entry.actionType === 'OFFLINE_BID_LOSS'
                            ? 'Deduction (-)'
                            : 'Delta (+/-)'
                        }
                        type="number"
                        value={entry.amount}
                        onChange={(e) => updateOfflineAmount(idx, Number(e.target.value) || 0)}
                      />
                      <Input
                        label="Paper Slip Ref"
                        value={entry.externalSlipRef}
                        onChange={(e) => {
                          setEntries((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, externalSlipRef: e.target.value } : item,
                            ),
                          );
                          setPreviewRows(null);
                        }}
                      />
                      <Input
                        label="Note"
                        value={entry.reason}
                        onChange={(e) =>
                          setEntries((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, reason: e.target.value } : item,
                            ),
                          )
                        }
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          setEntries((prev) => prev.filter((_, i) => i !== idx));
                          setPreviewRows(null);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    {entryTeam && (
                      <p className="text-[11px] font-mono text-text-secondary">
                        Prev: {entryTeam.balance.toLocaleString()} | Delta:{' '}
                        <span className={entry.amount >= 0 ? 'text-success' : 'text-danger'}>
                          {entry.amount >= 0 ? `+${entry.amount}` : entry.amount}
                        </span>{' '}
                        | Resulting:{' '}
                        <strong className={resulting < 0 ? 'text-danger' : 'text-accent'}>
                          {resulting.toLocaleString()} cr
                        </strong>
                      </p>
                    )}
                  </div>
                );
              })}

              {entries.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="whitespace-nowrap"
                    onClick={() => runOfflinePreview(false)}
                  >
                    Check Duplicates & Preview Balances
                  </Button>
                  {previewRows && (
                    <Button
                      type="button"
                      className="whitespace-nowrap"
                      onClick={() => runOfflinePreview(true)}
                    >
                      <CheckCircle2 className="h-4 w-4" /> Confirm & Commit Offline Batch
                    </Button>
                  )}
                </div>
              )}

              {previewRows && (
                <div className="rounded-xl bg-bg-secondary p-4 border border-accent/40 space-y-2">
                  <p className="text-xs font-bold text-accent">
                    Projected Balance Preview (No Duplicates Found)
                  </p>
                  {previewRows.map((p) => (
                    <div key={p.teamId} className="flex justify-between text-xs font-mono">
                      <span>{p.teamName}</span>
                      <span>
                        {p.currentBalance} ({p.delta >= 0 ? `+${p.delta}` : p.delta}) →{' '}
                        <strong className="text-accent">{p.projectedBalance}</strong>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>
        )}

        {/* Filterable Credit History */}
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="font-display text-lg font-bold">Official Transaction Ledger</h2>
              <button
                type="button"
                onClick={() =>
                  setFilterType((prev) => (prev === 'MANUAL_BONUS' ? '' : 'MANUAL_BONUS'))
                }
                className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition ${
                  filterType === 'MANUAL_BONUS'
                    ? 'bg-success/20 border-success text-success'
                    : 'bg-bg-secondary border-border text-text-secondary hover:border-success/50'
                }`}
              >
                Manual Bonuses Only
              </button>
            </div>
            <div className="flex flex-wrap gap-2 items-end">
              <Select value={filterTeam} onChange={(e) => setFilterTeam(e.target.value)}>
                <option value="">All Teams</option>
                {data.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
              <Select value={filterType} onChange={(e) => setFilterType(e.target.value)}>
                <option value="">All Types</option>
                <option value="MANUAL_BONUS">Manual Bonus</option>
                <option value="REWARD_PAYOUT">Reward Payout</option>
                <option value="PENALTY_DEDUCTION">Incorrect / Timeout Penalty</option>
                <option value="BID_LOCK">Bid Deduction</option>
                <option value="PARTICIPATION_BONUS">Participation Bonus</option>
                <option value="BID_RETURN">Returned Bid</option>
                <option value="RECOVERY_REWARD">Recovery Reward</option>
                <option value="MANUAL_CREDIT">Manual Credit</option>
                <option value="MANUAL_DEBIT">Manual Debit</option>
                <option value="OFFLINE_ADJUSTMENT">Offline Adjustment</option>
                <option value="STARTING_BALANCE">Starting Balance</option>
              </Select>
              <Select value={filterRound} onChange={(e) => setFilterRound(e.target.value)}>
                <option value="">All Rounds</option>
                {data.rounds.map((r) => (
                  <option key={r.id} value={r.id}>
                    Turn #{r.roundNumber}
                  </option>
                ))}
              </Select>
              <Input
                type="date"
                aria-label="Filter from date"
                value={filterFrom}
                onChange={(e) => setFilterFrom(e.target.value)}
                className="py-1.5 text-xs"
              />
              <Input
                type="date"
                aria-label="Filter to date"
                value={filterTo}
                onChange={(e) => setFilterTo(e.target.value)}
                className="py-1.5 text-xs"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-text-secondary">
                  <th className="py-2.5 pr-3">Date &amp; Time</th>
                  <th className="py-2.5 pr-3">Team</th>
                  <th className="py-2.5 pr-3">Type</th>
                  <th className="py-2.5 pr-3">Prev</th>
                  <th className="py-2.5 pr-3">Amount</th>
                  <th className="py-2.5 pr-3">New</th>
                  <th className="py-2.5 pr-3">Reason</th>
                  <th className="py-2.5">Awarded By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.transactions.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-text-secondary">
                      No credit transactions recorded yet matching these filters.
                    </td>
                  </tr>
                ) : (
                  data.transactions.map((tx) => {
                    const typeDisplay: Record<
                      string,
                      { label: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'violet' }
                    > = {
                      MANUAL_BONUS: { label: 'Manual Bonus', tone: 'success' },
                      REWARD_PAYOUT: { label: 'Reward Payout', tone: 'accent' },
                      PARTICIPATION_BONUS: { label: 'Participation Bonus', tone: 'violet' },
                      RECOVERY_REWARD: { label: 'Recovery Reward', tone: 'violet' },
                      PENALTY_DEDUCTION: { label: 'Penalty', tone: 'danger' },
                      BID_LOCK: { label: 'Bid Deduction', tone: 'warning' },
                      BID_RETURN: { label: 'Returned Bid', tone: 'neutral' },
                      MANUAL_CREDIT: { label: 'Manual Credit', tone: 'accent' },
                      MANUAL_DEBIT: { label: 'Manual Debit', tone: 'danger' },
                      OFFLINE_ADJUSTMENT: { label: 'Offline Entry', tone: 'warning' },
                      STARTING_BALANCE: { label: 'Starting Balance', tone: 'neutral' },
                    };
                    const badge = typeDisplay[tx.type] ?? {
                      label: tx.type.replace(/_/g, ' '),
                      tone: 'neutral' as const,
                    };
                    return (
                      <tr
                        key={tx.id}
                        className={tx.type === 'MANUAL_BONUS' ? 'bg-success/5' : undefined}
                      >
                        <td className="py-2.5 pr-3 text-text-secondary whitespace-nowrap">
                          {new Date(tx.createdAt).toLocaleString()}
                        </td>
                        <td className="py-2.5 pr-3 font-semibold">{tx.teamName}</td>
                        <td className="py-2.5 pr-3">
                          <Badge tone={badge.tone}>{badge.label}</Badge>
                        </td>
                        <td className="py-2.5 pr-3 font-mono">{tx.previousBalance.toLocaleString()}</td>
                        <td
                          className={`py-2.5 pr-3 font-mono font-bold ${
                            tx.amount >= 0 ? 'text-success' : 'text-danger'
                          }`}
                        >
                          {tx.amount >= 0 ? `+${tx.amount}` : tx.amount}
                        </td>
                        <td className="py-2.5 pr-3 font-mono font-bold">
                          {tx.newBalance.toLocaleString()}
                        </td>
                        <td className="py-2.5 pr-3 max-w-xs truncate">{tx.reason}</td>
                        <td className="py-2.5 text-text-secondary">{tx.adminName ?? 'System'}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <Modal
          open={bonusConfirmOpen}
          onClose={() => setBonusConfirmOpen(false)}
          title="Confirm Manual Bonus Award"
        >
          <div className="space-y-3 text-sm">
            {isAllTeamsBonus ? (
              <>
                <p>
                  Recipients: <strong>All Active Teams ({activeBonusTeams.length} teams)</strong>
                </p>
                <p>
                  Bonus Per Team:{' '}
                  <strong className="font-mono text-success">
                    +{bonusAmount.toLocaleString()} credits
                  </strong>
                </p>
                <p>
                  Total Credits Distributed:{' '}
                  <strong className="font-mono text-accent">
                    +{totalAllBonusDistributed.toLocaleString()} credits
                  </strong>
                </p>
              </>
            ) : (
              <>
                <p>
                  Team: <strong>{selectedBonusTeam?.name}</strong>
                </p>
                <p>
                  Current Balance:{' '}
                  <strong className="font-mono">
                    {selectedBonusTeam?.balance.toLocaleString()} cr
                  </strong>
                </p>
                <p>
                  Bonus Amount:{' '}
                  <strong className="font-mono text-success">
                    +{bonusAmount.toLocaleString()} credits
                  </strong>
                </p>
                <p>
                  New Balance:{' '}
                  <strong className="font-mono text-accent">
                    {projectedBonusBalance.toLocaleString()} cr
                  </strong>
                </p>
              </>
            )}
            <p className="text-xs text-text-secondary">Reason: {bonusReason.trim()}</p>
            <p className="text-[11px] font-mono text-text-secondary">
              Reference Key: {bonusIdempotencyKey}
            </p>
          </div>
          <div className="flex justify-end gap-2 pt-3">
            <Button variant="outline" onClick={() => setBonusConfirmOpen(false)}>
              Cancel
            </Button>
            <Button onClick={commitManualBonus} loading={bonusSubmitting}>
              Confirm &amp; Award Bonus
            </Button>
          </div>
        </Modal>

        <Modal
          open={confirmOpen}
          onClose={() => setConfirmOpen(false)}
          title="Confirm Official Credit Adjustment"
        >
          <div className="space-y-3 text-sm">
            <p>
              Team: <strong>{selectedTeam?.name}</strong>
            </p>
            <p>
              Previous Balance:{' '}
              <strong className="font-mono">
                {selectedTeam?.balance.toLocaleString()} cr
              </strong>
            </p>
            <p>
              Adjustment:{' '}
              <strong className={direction === 'CREDIT' ? 'text-success' : 'text-danger'}>
                {direction === 'CREDIT' ? `+${amount}` : `-${amount}`} credits
              </strong>
            </p>
            <p>
              Updated Balance:{' '}
              <strong className="font-mono text-accent">
                {projectedBalance.toLocaleString()} cr
              </strong>
            </p>
            <p className="text-xs text-text-secondary">Reason: {reason}</p>
            <p className="text-[11px] font-mono text-text-secondary">
              Idempotency Key: {idempotencyKey}
            </p>
          </div>
          <div className="flex justify-end gap-2 pt-3">
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              Cancel
            </Button>
            <Button onClick={commitAdjustment} loading={submitting}>
              Authorize & Commit
            </Button>
          </div>
        </Modal>
      </div>
    </AppShell>
  );
}
