import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import confetti from 'canvas-confetti';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  CheckCircle2,
  Clock,
  Eye,
  FastForward,
  Gavel,
  Image as ImageIcon,
  Lock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Sparkles,
  Square,
  Trophy,
  Unlock,
  XCircle,
} from 'lucide-react';
import {
  ALL_TEAMS_BONUS_TARGET,
  type AuctionRound,
  type Bid,
  type EventRecord,
  type MediaImageRef,
  type QuestionType,
  type RankedBidder,
} from '@auction-hub/shared';
import { apiRequest } from '../lib/api';
import { subscribeToEventSync } from '../lib/eventSync';
import { getPortalHome, getPortalPrefix } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { AuthorizedImage } from '../components/media/AuthorizedImage';
import {
  AnimatedCounter,
  Badge,
  Button,
  Card,
  Input,
  Modal,
  Select,
  StatusPulse,
  useToast,
} from '../components/ui/Primitives';
import {
  RecoverySpinWheelModal,
  type ActiveRecoverySessionPayload,
} from '../components/auction/RecoverySpinWheel';
import {
  ConnectionStatusBanner,
  useConnectionMonitor,
} from '../components/auction/ConnectionMonitor';

interface LiveStateResponse {
  event: EventRecord;
  myRole: string | null;
  myTeamId: string | null;
  myPermissions: {
    canOperateAuction?: boolean;
    canManageOffline?: boolean;
  };
  teams: Array<{
    id: string;
    name: string;
    logoUrl?: string | null;
    avatarUrl?: string | null;
    balance: number;
    correctAnswers: number;
    incorrectAnswers: number;
    recoveryUsed: number;
    status: string;
  }>;
  currentRound:
    | (AuctionRound & {
        question: {
          id: string;
          category: string;
          difficulty: string;
          questionType?: QuestionType;
          prompt: string;
          options: string[];
          images?: MediaImageRef[];
          correctAnswer?: string;
          explanation?: string | null;
        } | null;
        myBid: Bid | null;
        submittedTeamIds: string[];
      })
    | null;
  recoveryEligibility: { eligible: boolean; reason?: string };
  activeRecoverySession?: ActiveRecoverySessionPayload | null;
  recentActivities: Array<{
    id: string;
    actorRole: string;
    type: string;
    message: string;
    createdAt: string;
  }>;
  organizerQuestionConsole?: {
    activeStageRound: number;
    stages: Array<{
      stageNumber: number;
      key: string;
      label: string;
      openingBid: number;
      rewardMultiplier: number;
      answerTimeSeconds: number;
      biddingTimeSeconds?: number;
      totalQuestions: number;
      completedCount: number;
      skippedCount: number;
      remainingCount: number;
    }>;
    questions: Array<{
      id: string;
      questionNumber: number;
      stageNumber: number;
      category: string;
      difficulty: string;
      questionType: QuestionType;
      prompt: string;
      options: string[];
      correctAnswer: string;
      images: MediaImageRef[];
      diagramCount: number;
      usedInRoundId: string | null;
      skippedAt: string | null;
      skippedInStage: number | null;
      status: 'AVAILABLE' | 'COMPLETED' | 'SKIPPED';
    }>;
  };
}

export function LiveAuctionRoomPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();

  const [state, setState] = useState<LiveStateResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [biddingSecondsLeft, setBiddingSecondsLeft] = useState<number>(0);

  // Organizer round & question selector controls
  const [newCategory, setNewCategory] = useState('ALL');
  const [selectionMode, setSelectionMode] = useState<'MANUAL' | 'AUTO'>('MANUAL');
  const [selectedQuestionId, setSelectedQuestionId] = useState<string>('');
  const [customBiddingSeconds, setCustomBiddingSeconds] = useState<number | ''>('');
  const [stageConfirmModal, setStageConfirmModal] = useState<{
    open: boolean;
    targetStageRound: number;
    skipRemaining: boolean;
  } | null>(null);
  const [skipConfirmQuestionId, setSkipConfirmQuestionId] = useState<string | null>(null);
  const [endTurnConfirmOpen, setEndTurnConfirmOpen] = useState(false);
  const [endEventConfirmOpen, setEndEventConfirmOpen] = useState(false);
  const [restartModalOpen, setRestartModalOpen] = useState(false);
  const [restartIdempotencyKey, setRestartIdempotencyKey] = useState('');
  const [restartingEvent, setRestartingEvent] = useState(false);

  // Organizer Manual Bonus quick modal state
  const [manualBonusOpen, setManualBonusOpen] = useState(false);
  const [manualBonusTeamId, setManualBonusTeamId] = useState('');
  const [manualBonusAmount, setManualBonusAmount] = useState(500);
  const [manualBonusReason, setManualBonusReason] = useState('');
  const [manualBonusStep, setManualBonusStep] = useState<'EDIT' | 'CONFIRM'>('EDIT');
  const [manualBonusKey, setManualBonusKey] = useState('');

  // Team Lead bid controls — preserve typed input across polls
  const [bidAmount, setBidAmount] = useState<number>(100);
  const [textAnswer, setTextAnswer] = useState('');
  const lastRoundIdRef = useRef<string | null>(null);
  const lastRunNumberRef = useRef<number | null>(null);
  const timeoutCheckKeyRef = useRef<string | null>(null);
  const biddingTimeoutCheckKeyRef = useRef<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [lastWinRoundId, setLastWinRoundId] = useState<string | null>(null);

  const conn = useConnectionMonitor(wsConnected, Boolean(state?.event.offlineModeActive));

  const loadState = useCallback(async () => {
    if (!eventId) return;
    try {
      const data = await apiRequest<LiveStateResponse>(`/api/events/${eventId}/live/state`);
      setLoadError(null);
      setState(data);

      const incomingRun = Number(data.event.runNumber ?? 1);
      if (lastRunNumberRef.current !== null && incomingRun !== lastRunNumberRef.current) {
        lastRoundIdRef.current = null;
        timeoutCheckKeyRef.current = null;
        biddingTimeoutCheckKeyRef.current = null;
        setTextAnswer('');
        setLastWinRoundId(null);
        setBidAmount(data.event.config.levels[0]?.openingBid ?? 100);
      }
      lastRunNumberRef.current = incomingRun;

      if (data.currentRound && data.currentRound.id !== lastRoundIdRef.current) {
        lastRoundIdRef.current = data.currentRound.id;
        setBidAmount(data.currentRound.openingBid);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load Live Auction Room.');
    }
  }, [eventId]);

  useEffect(() => {
    void loadState();
    const timer = setInterval(() => {
      void loadState();
    }, 5000);
    return () => clearInterval(timer);
  }, [loadState]);

  useEffect(() => {
    if (!eventId) return;
    return subscribeToEventSync({
      eventId,
      onSync: () => void loadState(),
      onConnectionChange: setWsConnected,
    });
  }, [eventId, loadState]);

  useEffect(() => {
    const r = state?.currentRound;
    const deadline = r?.attemptDeadlineAt;
    if (!r || !deadline) {
      setSecondsLeft(0);
      return;
    }
    const attemptKey = `${r.id}:${r.activeAttemptIndex}:${deadline}`;
    const updateClock = () => {
      const diff = Math.max(0, Math.ceil((new Date(deadline).getTime() - Date.now()) / 1000));
      setSecondsLeft(diff);
      if (diff === 0 && timeoutCheckKeyRef.current !== attemptKey) {
        timeoutCheckKeyRef.current = attemptKey;
        void apiRequest(`/api/events/${eventId}/live/rounds/${r.id}/check-timeout`, {
          method: 'POST',
        })
          .then(() => loadState())
          .catch(() => {
            // ignore if already transitioned
          });
      }
    };
    updateClock();
    const id = setInterval(updateClock, 500);
    return () => clearInterval(id);
  }, [
    eventId,
    loadState,
    state?.currentRound?.id,
    state?.currentRound?.activeAttemptIndex,
    state?.currentRound?.attemptDeadlineAt,
  ]);

  // Authoritative server-driven Bidding Countdown (never resets on refresh/reconnect)
  useEffect(() => {
    const r = state?.currentRound;
    if (!r) {
      setBiddingSecondsLeft(0);
      return;
    }
    if (r.status === 'PAUSED' && r.pausedFromStatus === 'BIDDING_OPEN') {
      setBiddingSecondsLeft(
        typeof r.remainingMsOnPause === 'number'
          ? Math.max(0, Math.ceil(r.remainingMsOnPause / 1000))
          : 0,
      );
      return;
    }
    const biddingDeadline = r.status === 'BIDDING_OPEN' ? r.biddingDeadlineAt : null;
    if (!biddingDeadline) {
      setBiddingSecondsLeft(0);
      return;
    }
    const bidTimeoutKey = `${r.id}:BIDDING:${biddingDeadline}`;
    const updateBidClock = () => {
      const diff = Math.max(
        0,
        Math.ceil((new Date(biddingDeadline).getTime() - Date.now()) / 1000),
      );
      setBiddingSecondsLeft(diff);
      if (diff === 0 && biddingTimeoutCheckKeyRef.current !== bidTimeoutKey) {
        biddingTimeoutCheckKeyRef.current = bidTimeoutKey;
        void apiRequest(`/api/events/${eventId}/live/rounds/${r.id}/check-timeout`, {
          method: 'POST',
        })
          .then(() => loadState())
          .catch(() => {
            // ignore if already locked
          });
      }
    };
    updateBidClock();
    const id = setInterval(updateBidClock, 500);
    return () => clearInterval(id);
  }, [
    eventId,
    loadState,
    state?.currentRound?.id,
    state?.currentRound?.status,
    state?.currentRound?.biddingDeadlineAt,
    state?.currentRound?.pausedFromStatus,
    state?.currentRound?.remainingMsOnPause,
  ]);

  useEffect(() => {
    const round = state?.currentRound;
    if (
      round &&
      round.winningTeamId &&
      (round.status === 'AUCTION_COMPLETED' || round.status === 'ROUND_COMPLETED') &&
      lastWinRoundId !== round.id
    ) {
      setLastWinRoundId(round.id);
      confetti({ particleCount: 90, spread: 70, origin: { y: 0.65 } });
    }
  }, [state?.currentRound, lastWinRoundId]);

  const isOperator =
    user?.platformRole === 'ORGANIZER' &&
    (state?.myRole === 'EVENT_ORGANIZER' ||
      (state?.myRole === 'EVENT_ADMIN' && state?.myPermissions?.canOperateAuction));

  const activeStageNumber =
    state?.organizerQuestionConsole?.activeStageRound ?? state?.event.activeStageRound ?? 1;
  const activeStageInfo = useMemo(() => {
    const stages = state?.organizerQuestionConsole?.stages;
    if (stages && stages.length > 0) {
      return stages.find((s) => s.stageNumber === activeStageNumber) ?? stages[0];
    }
    const lvl = state?.event.config.levels[activeStageNumber - 1] ?? state?.event.config.levels[0];
    return lvl
      ? {
          stageNumber: activeStageNumber,
          key: lvl.key,
          label: `Round ${activeStageNumber} – ${lvl.label}`,
          openingBid: lvl.openingBid,
          rewardMultiplier: lvl.rewardMultiplier,
          answerTimeSeconds: lvl.answerTimeSeconds,
          totalQuestions: 0,
          completedCount: 0,
          skippedCount: 0,
          remainingCount: 0,
        }
      : null;
  }, [state, activeStageNumber]);

  const stageQuestions = useMemo(() => {
    const all = state?.organizerQuestionConsole?.questions ?? [];
    return all.filter((q) => q.stageNumber === activeStageNumber);
  }, [state?.organizerQuestionConsole?.questions, activeStageNumber]);

  const filteredStageQuestions = useMemo(() => {
    if (newCategory === 'ALL') return stageQuestions;
    return stageQuestions.filter((q) => q.category.toLowerCase() === newCategory.toLowerCase());
  }, [stageQuestions, newCategory]);

  const availableFilteredCount = useMemo(
    () => filteredStageQuestions.filter((q) => q.status === 'AVAILABLE').length,
    [filteredStageQuestions],
  );

  const selectedQuestion = useMemo(() => {
    const found = filteredStageQuestions.find((q) => q.id === selectedQuestionId);
    if (found) return found;
    return filteredStageQuestions.find((q) => q.status === 'AVAILABLE') ?? null;
  }, [filteredStageQuestions, selectedQuestionId]);

  useEffect(() => {
    if (selectedQuestion && selectedQuestion.id !== selectedQuestionId) {
      setSelectedQuestionId(selectedQuestion.id);
    } else if (!selectedQuestion && selectedQuestionId) {
      setSelectedQuestionId('');
    }
  }, [selectedQuestion, selectedQuestionId]);

  const myTeam = useMemo(
    () => state?.teams.find((t) => t.id === state?.myTeamId) ?? null,
    [state],
  );

  const activeBidder: RankedBidder | null = useMemo(() => {
    const r = state?.currentRound;
    if (!r) return null;
    if (r.status !== 'FIRST_BIDDER_ANSWERING' && r.status !== 'SECOND_BIDDER_ANSWERING') {
      return null;
    }
    return r.rankedBidders[r.activeAttemptIndex] ?? null;
  }, [state?.currentRound]);

  const runAction = async (path: string, body?: unknown, successMsg?: string) => {
    setSubmitting(true);
    try {
      await apiRequest(`/api/events/${eventId}/live/${path}`, {
        method: 'POST',
        body: body ? JSON.stringify(body) : undefined,
      });
      if (successMsg) pushToast({ tone: 'success', title: successMsg });
      await loadState();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Action failed',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (loadError && !state) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-4">
          <AlertTriangle className="h-8 w-8 text-danger mx-auto" />
          <h1 className="font-display text-xl font-bold">Unable to Open Live Auction Room</h1>
          <p className="text-sm text-text-secondary">{loadError}</p>
          <div className="flex justify-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void loadState()}>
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

  if (!state) {
    return (
      <AppShell userSummary={user}>
        <p className="text-sm text-text-secondary">Connecting to Live Auction Room...</p>
      </AppShell>
    );
  }

  const { event, currentRound, teams } = state;
  const step = event.config.bidMultiple || 100;
  const eventLocked = event.status === 'COMPLETED' || event.status === 'CANCELLED';
  const isRestarting = Boolean(restartingEvent || event.restartingAt);
  const isAuctionPaused = event.status === 'PAUSED' || currentRound?.status === 'PAUSED';

  const handleRestartEvent = async () => {
    if (!eventId || restartingEvent) return;
    setRestartingEvent(true);
    try {
      await apiRequest(`/api/events/${eventId}/restart`, {
        method: 'POST',
        body: JSON.stringify({
          confirmAction: true,
          idempotencyKey: restartIdempotencyKey,
        }),
      });
      setRestartModalOpen(false);
      lastRoundIdRef.current = null;
      timeoutCheckKeyRef.current = null;
      biddingTimeoutCheckKeyRef.current = null;
      setTextAnswer('');
      setLastWinRoundId(null);
      setNewCategory('ALL');
      setSelectedQuestionId('');
      pushToast({
        tone: 'success',
        title: 'Event restarted cleanly!',
        message: 'Previous run was archived and all teams were restored to starting credits.',
      });
      await loadState();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Event restart failed',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setRestartingEvent(false);
    }
  };

  return (
    <AppShell userSummary={user}>
      <div className="space-y-4">
        {/* Top Live Status Banner */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-card border border-border px-4 py-3">
          <div className="flex items-center gap-3 flex-wrap">
            <StatusPulse
              label={
                isRestarting
                  ? 'RESTARTING'
                  : event.offlineModeActive
                    ? 'MANUAL OFFLINE MODE'
                    : isAuctionPaused
                      ? 'PAUSED'
                      : event.status.replace(/_/g, ' ')
              }
              tone={
                isRestarting || isAuctionPaused || event.offlineModeActive
                  ? 'warning'
                  : event.status === 'LIVE'
                    ? 'success'
                    : 'accent'
              }
            />
            <h1 className="font-display font-bold text-lg">{event.name}</h1>
            {state.myRole && <Badge tone="violet">{state.myRole.replace(/_/g, ' ')}</Badge>}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {isOperator && !eventLocked && (
              isAuctionPaused ? (
                <Button
                  size="sm"
                  loading={submitting}
                  disabled={event.offlineModeActive || isRestarting}
                  onClick={() =>
                    void runAction(
                      'resume',
                      undefined,
                      'Auction resumed cleanly — countdown restored!',
                    )
                  }
                  className="whitespace-nowrap shrink-0"
                >
                  <Play className="h-3.5 w-3.5" /> Resume Auction
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  loading={submitting}
                  disabled={isRestarting}
                  onClick={() =>
                    void runAction(
                      'pause',
                      undefined,
                      'Auction paused by organizer — bidding & timers frozen.',
                    )
                  }
                  className="border-warning/60 text-warning hover:bg-warning/10 whitespace-nowrap shrink-0"
                >
                  <Pause className="h-3.5 w-3.5" /> Pause Auction
                </Button>
              )
            )}
            <ConnectionStatusBanner
              status={conn.status}
              checking={conn.checking}
              offlineModeActive={event.offlineModeActive}
              onRetry={() => {
                void conn.retryNow().then((ok) => {
                  if (ok) void loadState();
                });
              }}
              onAcknowledgeResume={() => {
                conn.markOnline();
                void loadState();
              }}
            />
            <Link
              to={`${getPortalPrefix(user?.platformRole)}/events/${event.id}/leaderboard`}
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg border border-border text-text-primary hover:border-accent/60 hover:bg-elevated/60 transition whitespace-nowrap shrink-0"
            >
              <Trophy className="h-3.5 w-3.5" /> Leaderboard
            </Link>
            {isOperator && (
              <>
                <Link
                  to={`/organizer/events/${event.id}/projector`}
                  className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg bg-accent-secondary/20 text-accent-secondary border border-accent-secondary/40 hover:bg-accent-secondary/30 transition whitespace-nowrap shrink-0"
                >
                  Projector Screen
                </Link>
                <Link
                  to={`/organizer/events/${event.id}/credits`}
                  className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg border border-border text-text-primary hover:border-accent/60 hover:bg-elevated/60 transition whitespace-nowrap shrink-0"
                >
                  Credits & Offline
                </Link>
              </>
            )}
          </div>
        </div>

        {/* 3-Panel Responsive Arena */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT PANEL: Event Info, Round Specs & Team Balances */}
          <div className="lg:col-span-3 space-y-4">
            <Card className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-text-secondary">ACTIVE STAGE</span>
                <Badge tone="violet">
                  {activeStageInfo ? activeStageInfo.label : `Round ${activeStageNumber}`}
                </Badge>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-text-secondary">AUCTION TURN</span>
                <Badge tone="accent">
                  {currentRound ? `#${currentRound.roundNumber}` : 'STANDBY'}
                </Badge>
              </div>
              {currentRound ? (
                <div className="space-y-2 text-xs">
                  <div className="rounded-xl bg-bg-secondary p-3 border border-border">
                    <p className="text-text-secondary">Category</p>
                    <p className="font-semibold text-sm text-text-primary mt-0.5">
                      {currentRound.category}
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-xl bg-bg-secondary p-2.5 border border-border">
                      <p className="text-text-secondary">Difficulty</p>
                      <p className="font-bold text-accent">{currentRound.difficulty}</p>
                    </div>
                    <div className="rounded-xl bg-bg-secondary p-2.5 border border-border">
                      <p className="text-text-secondary">Multiplier</p>
                      <p className="font-mono font-bold text-highlight">
                        {currentRound.rewardMultiplier}x
                      </p>
                    </div>
                    <div className="rounded-xl bg-bg-secondary p-2.5 border border-border">
                      <p className="text-text-secondary">Opening Bid</p>
                      <p className="font-mono font-bold">{currentRound.openingBid}</p>
                    </div>
                    <div className="rounded-xl bg-bg-secondary p-2.5 border border-border">
                      <p className="text-text-secondary">Answer Time</p>
                      <p className="font-mono font-bold">{currentRound.answerTimeSeconds}s</p>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-text-secondary">
                  Waiting for the auctioneer to open Round #1.
                </p>
              )}
            </Card>

            <Card className="space-y-3">
              <h2 className="font-display font-bold text-sm">Teams & Balances</h2>
              {teams.length === 0 ? (
                <p className="text-xs text-text-secondary py-4 text-center rounded-xl border border-dashed border-border">
                  No teams registered yet. Share code{' '}
                  <strong className="font-mono text-accent">{event.inviteCode}</strong> so teams can join.
                </p>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto">
                  {teams.map((t) => {
                    const hasBid = currentRound?.submittedTeamIds.includes(t.id);
                    return (
                      <div
                        key={t.id}
                        className={`flex items-center justify-between rounded-xl px-3 py-2 text-xs border ${
                          t.id === state.myTeamId
                            ? 'bg-accent/10 border-accent/40'
                            : 'bg-bg-secondary border-border'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {(t.logoUrl || t.avatarUrl) && (
                            <div className="h-7 w-7 rounded-lg overflow-hidden border border-border bg-bg-primary shrink-0">
                              <AuthorizedImage
                                src={t.logoUrl || t.avatarUrl}
                                alt={t.name}
                                fit="cover"
                                className="h-7 w-7"
                              />
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="font-semibold truncate">{t.name}</p>
                            {currentRound?.status === 'BIDDING_OPEN' && (
                              <p className="text-[10px] text-text-secondary">
                                {hasBid ? 'Sealed bid received' : 'Waiting...'}
                              </p>
                            )}
                          </div>
                        </div>
                        <span className="font-mono font-bold text-accent shrink-0 whitespace-nowrap ml-2">
                          {t.balance.toLocaleString()}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>

          {/* CENTER PANEL: Stage, Bidding, Reveal, Timer & Question */}
          <div className="lg:col-span-6 space-y-4">
            <Card highlighted className="space-y-5 p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Badge tone={currentRound?.status === 'PAUSED' ? 'warning' : 'accent'}>
                  <Gavel className="h-3.5 w-3.5" />
                  {currentRound ? currentRound.status.replace(/_/g, ' ') : 'ARENA READY'}
                </Badge>
                {currentRound?.status === 'BIDDING_OPEN' && currentRound.biddingDeadlineAt && (
                  <Badge tone={biddingSecondsLeft <= 10 ? 'danger' : 'accent'}>
                    <Clock className="h-3.5 w-3.5" />
                    <span className="font-mono text-sm font-bold">
                      Bidding: {biddingSecondsLeft}s
                    </span>
                  </Badge>
                )}
                {activeBidder && (
                  <Badge tone={secondsLeft <= 10 ? 'danger' : 'warning'}>
                    <Clock className="h-3.5 w-3.5" />
                    <span className="font-mono text-sm font-bold">{secondsLeft}s</span>
                  </Badge>
                )}
              </div>

              {(isRestarting || isAuctionPaused) && (
                <div className="rounded-xl bg-warning/15 border border-warning/45 p-4 text-xs text-warning space-y-1">
                  <p className="font-bold text-sm flex items-center gap-2">
                    <Pause className="h-4 w-4" />
                    {isRestarting ? 'RESTARTING EVENT...' : 'Auction Paused by Organizer'}
                  </p>
                  <p>
                    {isRestarting
                      ? 'Resetting live rounds, timers, and team balances to initial starting credits.'
                      : currentRound
                        ? `Saved state: ${
                            (currentRound.pausedFromStatus ?? currentRound.status).replace(/_/g, ' ')
                          }${
                            currentRound.remainingMsOnPause !== null &&
                            currentRound.remainingMsOnPause !== undefined
                              ? ` • ${Math.ceil(currentRound.remainingMsOnPause / 1000)}s ${
                                  currentRound.pausedFromStatus === 'BIDDING_OPEN' ? 'bidding' : 'answer'
                                } timer frozen`
                              : ''
                          }. Bidding and progression are locked until resumed.`
                        : 'Live bidding and round progression are paused until resumed by the organizer.'}
                  </p>
                </div>
              )}

              {/* Sealed Question Vault vs Completed Turn */}
              {currentRound && !currentRound.question && (
                currentRound.status === 'ROUND_COMPLETED' ||
                currentRound.status === 'AUCTION_COMPLETED' ? (
                  <div className="rounded-2xl border border-border bg-bg-secondary/70 p-6 text-center space-y-2">
                    <CheckCircle2 className="h-7 w-7 text-success mx-auto" />
                    <h3 className="font-display font-bold text-lg">
                      Auction Turn #{currentRound.roundNumber} Completed
                    </h3>
                    <p className="text-xs text-text-secondary">
                      {currentRound.outcomeSummary ||
                        `Turn completed for ${currentRound.category} (${currentRound.difficulty}). Open the next question when ready.`}
                    </p>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-dashed border-accent/40 bg-bg-secondary/70 p-6 text-center space-y-2">
                    <Lock className="h-7 w-7 text-accent mx-auto" />
                    <h3 className="font-display font-bold text-lg">Question Sealed</h3>
                    <p className="text-xs text-text-secondary">
                      Category <strong>{currentRound.category}</strong> ({currentRound.difficulty})
                      is active. Exact question remains hidden until bids are revealed.
                    </p>
                  </div>
                )
              )}

              {/* Team Lead Blind Bidding Interface */}
              {currentRound?.status === 'BIDDING_OPEN' &&
                myTeam &&
                state.myRole === 'TEAM_LEAD' && (
                  <div className="rounded-2xl bg-bg-secondary p-5 border border-accent/30 space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs text-text-secondary">Bidding as Team Lead</p>
                        <p className="font-display font-bold text-lg">{myTeam.name}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-text-secondary">Available</p>
                        <p className="font-mono font-bold text-accent whitespace-nowrap">
                          {myTeam.balance.toLocaleString()} cr
                        </p>
                      </div>
                    </div>

                    {currentRound.myBid && (
                      <Badge tone="success">
                        Current Sealed Entry:{' '}
                        {currentRound.myBid.isPass
                          ? 'PASSED'
                          : `${currentRound.myBid.amount.toLocaleString()} cr`}
                      </Badge>
                    )}

                    <div className="flex flex-wrap gap-2">
                      {[1, 2, 5, 10].map((mult) => (
                        <Button
                          key={mult}
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setBidAmount((prev) =>
                              Math.min(
                                myTeam.balance,
                                Math.max(currentRound.openingBid, prev + step * mult),
                              ),
                            )
                          }
                        >
                          +{step * mult}
                        </Button>
                      ))}
                    </div>

                    <div className="flex flex-col sm:flex-row gap-3">
                      <div className="flex-1">
                        <Input
                          type="number"
                          min={currentRound.openingBid}
                          step={step}
                          max={myTeam.balance}
                          value={bidAmount}
                          onChange={(e) => setBidAmount(Number(e.target.value) || 0)}
                        />
                      </div>
                      <Button
                        loading={submitting}
                        disabled={
                          isAuctionPaused ||
                          isRestarting ||
                          Boolean(currentRound.biddingDeadlineAt && biddingSecondsLeft === 0)
                        }
                        className="whitespace-nowrap"
                        onClick={() =>
                          runAction(
                            `rounds/${currentRound.id}/bids`,
                            { teamId: myTeam.id, amount: bidAmount, isPass: false },
                            'Blind bid locked in!',
                          )
                        }
                      >
                        Submit Blind Bid
                      </Button>
                      {event.config.allowPass && (
                        <Button
                          variant="outline"
                          loading={submitting}
                          disabled={
                            isAuctionPaused ||
                            isRestarting ||
                            Boolean(currentRound.biddingDeadlineAt && biddingSecondsLeft === 0)
                          }
                          onClick={() =>
                            runAction(
                              `rounds/${currentRound.id}/bids`,
                              { teamId: myTeam.id, amount: 0, isPass: true },
                              'Passed this round',
                            )
                          }
                        >
                          Pass
                        </Button>
                      )}
                    </div>
                  </div>
                )}

              {/* Dramatic Ranked Bid Reveal */}
              {currentRound && currentRound.rankedBidders.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
                    Ranked Bids
                  </h3>
                  <AnimatePresence>
                    {currentRound.rankedBidders.map((rb, idx) => {
                      const isActive = activeBidder?.teamId === rb.teamId;
                      return (
                        <motion.div
                          key={rb.bidId}
                          initial={{ opacity: 0, x: -12 }}
                          animate={{ opacity: 1, x: 0 }}
                          transition={{ delay: idx * 0.08 }}
                          className={`flex items-center justify-between rounded-xl px-4 py-2.5 border ${
                            isActive
                              ? 'bg-accent/15 border-accent shadow-glow'
                              : 'bg-bg-secondary border-border'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="font-mono font-bold text-sm text-accent">
                              #{rb.rank}
                            </span>
                            <span className="font-semibold text-sm truncate">{rb.teamName}</span>
                            {isActive && <Badge tone="warning">ANSWERING NOW</Badge>}
                            {rb.rank > currentRound.maxAnswerAttempts && (
                              <Badge tone="neutral">Bid Returned</Badge>
                            )}
                          </div>
                          <span className="font-mono font-bold text-sm whitespace-nowrap shrink-0 ml-2">
                            {rb.amount.toLocaleString()} cr
                          </span>
                        </motion.div>
                      );
                    })}
                  </AnimatePresence>
                </div>
              )}

              {/* Revealed Question + Answer Controls */}
              {currentRound?.question && (
                <motion.div
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="rounded-2xl bg-bg-secondary p-5 border border-accent/30 space-y-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge tone="accent">{currentRound.question.category}</Badge>
                    <div className="flex items-center gap-2">
                      {currentRound.question.questionType && (
                        <Badge tone="neutral">{currentRound.question.questionType}</Badge>
                      )}
                      <Badge tone="violet">{currentRound.question.difficulty}</Badge>
                    </div>
                  </div>
                  <p className="text-base sm:text-lg font-semibold leading-relaxed">
                    {currentRound.question.prompt}
                  </p>
                  {currentRound.question.images && currentRound.question.images.length > 0 && (
                    <div
                      className={`grid gap-3 ${
                        currentRound.question.images.length === 1
                          ? 'grid-cols-1'
                          : 'grid-cols-1 sm:grid-cols-2'
                      }`}
                    >
                      {currentRound.question.images.map((img, idx) => (
                        <div
                          key={img.id}
                          className="rounded-xl bg-bg-primary/70 border border-border p-2.5 space-y-1.5"
                        >
                          <AuthorizedImage
                            src={img.url}
                            alt={img.caption || `Question diagram ${idx + 1}`}
                            caption={img.caption}
                            focalX={img.focalX}
                            focalY={img.focalY}
                            fit="contain"
                            enableZoom
                            className="max-h-72 w-full rounded-lg"
                          />
                          {img.caption && (
                            <p className="text-xs text-text-secondary text-center">{img.caption}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {(currentRound.question.questionType ?? 'MCQ') === 'MCQ' &&
                  currentRound.question.options.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {currentRound.question.options.map((opt) => {
                        const canTeamLeadAnswer =
                          !isAuctionPaused &&
                          !isRestarting &&
                          activeBidder?.teamId === myTeam?.id &&
                          state.myRole === 'TEAM_LEAD' &&
                          secondsLeft > 0;
                        const isCorrectOption = currentRound.question?.correctAnswer === opt;
                        return (
                          <Button
                            key={opt}
                            variant={isCorrectOption ? 'secondary' : 'outline'}
                            disabled={!canTeamLeadAnswer || submitting}
                            onClick={() =>
                              runAction(
                                `rounds/${currentRound.id}/answer`,
                                { selectedOption: opt },
                                'Answer submitted',
                              )
                            }
                            className="justify-start text-left h-auto py-3"
                          >
                            {opt}
                          </Button>
                        );
                      })}
                    </div>
                  ) : (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!textAnswer.trim()) return;
                        void runAction(
                          `rounds/${currentRound.id}/answer`,
                          { selectedOption: textAnswer.trim() },
                          'Answer submitted',
                        );
                        setTextAnswer('');
                      }}
                      className="space-y-2.5"
                    >
                      {currentRound.question.questionType === 'DESCRIPTIVE' ? (
                        <textarea
                          rows={3}
                          placeholder="Enter your technical answer..."
                          value={textAnswer}
                          onChange={(e) => setTextAnswer(e.target.value)}
                          disabled={
                            !(
                              activeBidder?.teamId === myTeam?.id &&
                              state.myRole === 'TEAM_LEAD' &&
                              secondsLeft > 0
                            ) || submitting
                          }
                          className="w-full rounded-xl bg-bg-primary border border-border px-3.5 py-2.5 text-sm"
                        />
                      ) : (
                        <Input
                          placeholder="Enter exact numerical answer..."
                          value={textAnswer}
                          onChange={(e) => setTextAnswer(e.target.value)}
                          disabled={
                            !(
                              activeBidder?.teamId === myTeam?.id &&
                              state.myRole === 'TEAM_LEAD' &&
                              secondsLeft > 0
                            ) || submitting
                          }
                        />
                      )}
                      {activeBidder?.teamId === myTeam?.id &&
                        state.myRole === 'TEAM_LEAD' &&
                        secondsLeft > 0 && (
                          <Button type="submit" size="sm" disabled={submitting || !textAnswer.trim()}>
                            Submit Official Answer
                          </Button>
                        )}
                    </form>
                  )}

                  {isOperator &&
                    (currentRound.status === 'FIRST_BIDDER_ANSWERING' ||
                      currentRound.status === 'SECOND_BIDDER_ANSWERING') && (
                      <div className="flex flex-wrap gap-2 pt-2 border-t border-border">
                        <Button
                          size="sm"
                          onClick={() =>
                            runAction(`rounds/${currentRound.id}/answer`, { isCorrect: true })
                          }
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Mark Correct
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() =>
                            runAction(`rounds/${currentRound.id}/answer`, { isCorrect: false })
                          }
                        >
                          <XCircle className="h-3.5 w-3.5" /> Mark Incorrect
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            runAction(`rounds/${currentRound.id}/answer`, { timedOut: true })
                          }
                        >
                          <Clock className="h-3.5 w-3.5" /> Timeout
                        </Button>
                      </div>
                    )}
                </motion.div>
              )}

              {/* Outcome Summary */}
              {currentRound?.outcomeSummary && (
                <div className="rounded-xl bg-accent/10 border border-accent/35 p-4 text-sm font-semibold text-text-primary">
                  {currentRound.outcomeSummary}
                </div>
              )}

              {/* Recovery Wheel Trigger for Eligible Team or Pending Session */}
              {myTeam && (state.recoveryEligibility.eligible || state.activeRecoverySession) && (
                <div className="rounded-2xl bg-highlight/10 border border-highlight/40 p-4 flex flex-col sm:flex-row items-center justify-between gap-3">
                  <div>
                    <p className="font-display font-bold text-sm text-highlight">
                      {state.activeRecoverySession
                        ? 'Recovery Challenge In Progress'
                        : 'Recovery Spin Wheel Unlocked!'}
                    </p>
                    <p className="text-xs text-text-secondary">
                      {state.activeRecoverySession
                        ? `Resume your "${state.activeRecoverySession.chosenTopic}" recovery question before the timer expires.`
                        : `Balance is below ${event.config.recoveryRule.thresholdBalance}. Spin once for a chance at +${event.config.recoveryRule.rewardAmount} credits.`}
                    </p>
                  </div>
                  {state.myRole === 'TEAM_LEAD' && (
                    <Button size="sm" onClick={() => setRecoveryOpen(true)} className="whitespace-nowrap shrink-0">
                      <Sparkles className="h-3.5 w-3.5" />{' '}
                      {state.activeRecoverySession ? 'Resume Recovery' : 'Activate Recovery'}
                    </Button>
                  )}
                </div>
              )}
            </Card>
          </div>

          {/* RIGHT PANEL: Organizer Question/Round Management, Live Standings & Activity Feed */}
          <div className="lg:col-span-3 space-y-4">
            {isOperator && state.organizerQuestionConsole && activeStageInfo && (
              <>
                <Card highlighted className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display font-bold text-sm text-accent">
                      Auctioneer Controls
                    </h2>
                    <Badge tone="violet">{activeStageInfo.label}</Badge>
                  </div>

                  {eventLocked ? (
                    <p className="text-xs text-text-secondary">
                      Event is <strong>{event.status}</strong>. Auction controls are locked.
                    </p>
                  ) : (
                    <>
                      {/* Question Management (Only when ready to open next question) */}
                      {(!currentRound || currentRound.status === 'ROUND_COMPLETED') && (
                        <div className="space-y-3">
                          <p className="text-[11px] uppercase tracking-wider font-semibold text-text-secondary">
                            Question Management
                          </p>

                          {/* Select Round (Stage Navigation triggers confirmation) */}
                          <div className="space-y-1">
                            <span className="text-xs font-medium text-text-secondary block">
                              Select Round
                            </span>
                            <div className="grid grid-cols-1 gap-1.5">
                              {state.organizerQuestionConsole.stages.map((st) => {
                                const isCurrent = st.stageNumber === activeStageNumber;
                                return (
                                  <button
                                    key={st.stageNumber}
                                    type="button"
                                    onClick={() => {
                                      if (!isCurrent) {
                                        setStageConfirmModal({
                                          open: true,
                                          targetStageRound: st.stageNumber,
                                          skipRemaining: st.stageNumber > activeStageNumber,
                                        });
                                      }
                                    }}
                                    className={`w-full text-left px-3 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 transition ${
                                      isCurrent
                                        ? 'bg-accent/15 border-accent text-accent font-semibold'
                                        : 'bg-bg-secondary border-border text-text-secondary hover:border-accent/50'
                                    }`}
                                  >
                                    <span className="truncate">{st.label}</span>
                                    <span className="font-mono text-[10px] shrink-0">
                                      {st.completedCount}/{st.totalQuestions}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Category & Difficulty */}
                          <div className="grid grid-cols-1 gap-2">
                            <Select
                              label="Select Category"
                              value={newCategory}
                              onChange={(e) => setNewCategory(e.target.value)}
                            >
                              <option value="ALL">All Categories in Round</option>
                              {event.config.categories.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </Select>
                            <div className="rounded-xl bg-bg-secondary px-3 py-2 border border-border text-xs flex items-center justify-between">
                              <span className="text-text-secondary">Difficulty</span>
                              <span className="font-semibold text-accent">
                                {activeStageInfo.key} ({activeStageInfo.openingBid} cr /{' '}
                                {activeStageInfo.rewardMultiplier}x)
                              </span>
                            </div>
                          </div>

                          {/* Mode Switch: Manual vs Auto-pick */}
                          <Input
                            label={`Bidding Window (sec, default ${activeStageInfo.biddingTimeSeconds ?? 45}s)`}
                            type="number"
                            min={5}
                            max={300}
                            placeholder={String(activeStageInfo.biddingTimeSeconds ?? 45)}
                            value={customBiddingSeconds}
                            onChange={(e) => {
                              const v = e.target.value;
                              setCustomBiddingSeconds(v === '' ? '' : Math.max(5, Math.min(300, Number(v) || 45)));
                            }}
                          />
                          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-bg-secondary p-1 border border-border text-xs">
                            <button
                              type="button"
                              onClick={() => setSelectionMode('MANUAL')}
                              className={`py-1.5 rounded-lg font-medium transition ${
                                selectionMode === 'MANUAL'
                                  ? 'bg-accent text-bg-primary font-semibold'
                                  : 'text-text-secondary hover:text-text-primary'
                              }`}
                            >
                              Manual Pick
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectionMode('AUTO')}
                              className={`py-1.5 rounded-lg font-medium transition ${
                                selectionMode === 'AUTO'
                                  ? 'bg-accent text-bg-primary font-semibold'
                                  : 'text-text-secondary hover:text-text-primary'
                              }`}
                            >
                              Auto-pick
                            </button>
                          </div>

                          {selectionMode === 'MANUAL' ? (
                            <div className="space-y-2.5">
                              <Select
                                label={`Select Question (${activeStageInfo.remainingCount} unused)`}
                                value={selectedQuestion?.id ?? ''}
                                onChange={(e) => setSelectedQuestionId(e.target.value)}
                              >
                                {filteredStageQuestions.length === 0 ? (
                                  <option value="">No questions in this filter</option>
                                ) : (
                                  filteredStageQuestions.map((q) => {
                                    const labelTag =
                                      q.status === 'COMPLETED'
                                        ? ' [USED]'
                                        : q.status === 'SKIPPED'
                                          ? ' [SKIPPED]'
                                          : '';
                                    const diagTag =
                                      q.diagramCount > 0 ? ` (${q.diagramCount} img)` : '';
                                    return (
                                      <option
                                        key={q.id}
                                        value={q.id}
                                        disabled={q.status !== 'AVAILABLE'}
                                      >
                                        Q{q.questionNumber} • {q.category}
                                        {diagTag}
                                        {labelTag}
                                      </option>
                                    );
                                  })
                                )}
                              </Select>

                              {/* Preview Selected Question + Diagram */}
                              {selectedQuestion && (
                                <div className="rounded-xl bg-bg-secondary p-3 border border-border space-y-2 text-xs">
                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <span className="font-mono font-bold text-accent">
                                      Q{selectedQuestion.questionNumber} • {selectedQuestion.category}
                                    </span>
                                    {selectedQuestion.diagramCount > 0 && (
                                      <Badge tone="accent">
                                        <ImageIcon className="h-3 w-3" />{' '}
                                        {selectedQuestion.diagramCount} diagram
                                        {selectedQuestion.diagramCount > 1 ? 's' : ''}
                                      </Badge>
                                    )}
                                  </div>
                                  <p className="text-text-primary leading-relaxed line-clamp-3">
                                    {selectedQuestion.prompt}
                                  </p>
                                  {selectedQuestion.images.length > 0 && (
                                    <div className="rounded-lg overflow-hidden border border-border bg-bg-primary p-1">
                                      <AuthorizedImage
                                        src={selectedQuestion.images[0].url}
                                        alt={`Q${selectedQuestion.questionNumber} preview`}
                                        fit="contain"
                                        enableZoom
                                        className="max-h-28 w-full rounded"
                                      />
                                    </div>
                                  )}
                                  {selectedQuestion.status === 'AVAILABLE' && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      className="w-full"
                                      onClick={() => setSkipConfirmQuestionId(selectedQuestion.id)}
                                    >
                                      <SkipForward className="h-3.5 w-3.5" /> Skip Q
                                      {selectedQuestion.questionNumber}
                                    </Button>
                                  )}
                                </div>
                              )}

                              {/* Show skipped questions restore helper if any exist */}
                              {stageQuestions.some((q) => q.status === 'SKIPPED') && (
                                <div className="space-y-1">
                                  <p className="text-[11px] text-text-secondary">
                                    Skipped in {activeStageInfo.label}:
                                  </p>
                                  <div className="flex flex-wrap gap-1.5">
                                    {stageQuestions
                                      .filter((q) => q.status === 'SKIPPED')
                                      .map((sq) => (
                                        <button
                                          key={sq.id}
                                          type="button"
                                          onClick={() =>
                                            runAction(
                                              `questions/${sq.id}/skip`,
                                              { unskip: true, confirmAction: true },
                                              `Restored Q${sq.questionNumber}`,
                                            )
                                          }
                                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-warning/10 border border-warning/30 text-[11px] text-warning hover:bg-warning/20"
                                          title="Restore question to unused pool"
                                        >
                                          <RotateCcw className="h-3 w-3" /> Q{sq.questionNumber}
                                        </button>
                                      ))}
                                  </div>
                                </div>
                              )}

                              <Button
                                className="w-full"
                                loading={submitting}
                                disabled={
                                  isAuctionPaused ||
                                  isRestarting ||
                                  !selectedQuestion ||
                                  selectedQuestion.status !== 'AVAILABLE'
                                }
                                onClick={() =>
                                  runAction(
                                    'rounds',
                                    {
                                      category:
                                        newCategory === 'ALL'
                                          ? selectedQuestion!.category
                                          : newCategory,
                                      difficulty: activeStageInfo.key,
                                      questionId: selectedQuestion!.id,
                                      selectionMode: 'MANUAL',
                                      stageRound: activeStageNumber,
                                      ...(customBiddingSeconds !== ''
                                        ? { biddingTimeSeconds: Number(customBiddingSeconds) }
                                        : {}),
                                    },
                                    `Opened Q${selectedQuestion?.questionNumber} for blind bidding!`,
                                  )
                                }
                              >
                                <Play className="h-4 w-4" /> Start Selected Question
                              </Button>
                            </div>
                          ) : (
                            <div className="space-y-2">
                              {availableFilteredCount === 0 && (
                                <p className="text-[11px] text-warning bg-warning/10 border border-warning/30 rounded-xl px-3 py-2">
                                  No unused questions remain in this filter. Add questions in Question Bank or switch rounds.
                                </p>
                              )}
                              <Button
                                className="w-full"
                                loading={submitting}
                                disabled={isAuctionPaused || isRestarting || availableFilteredCount === 0}
                                onClick={() =>
                                  runAction(
                                    'rounds',
                                    {
                                      category: newCategory,
                                      difficulty: activeStageInfo.key,
                                      selectionMode: 'AUTO',
                                      stageRound: activeStageNumber,
                                      ...(customBiddingSeconds !== ''
                                        ? { biddingTimeSeconds: Number(customBiddingSeconds) }
                                        : {}),
                                    },
                                    'Auto-picked next question and opened bidding!',
                                  )
                                }
                              >
                                <Sparkles className="h-4 w-4" /> Auto-pick Next Question
                              </Button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Active Turn Flow Actions */}
                      {isAuctionPaused && (
                        <Button
                          className="w-full"
                          loading={submitting}
                          disabled={event.offlineModeActive || isRestarting}
                          onClick={() =>
                            runAction(
                              currentRound?.status === 'PAUSED'
                                ? `rounds/${currentRound.id}/resume`
                                : 'resume',
                              undefined,
                              'Auction resumed cleanly!',
                            )
                          }
                        >
                          <Play className="h-4 w-4" /> Resume Auction
                        </Button>
                      )}

                      {currentRound?.status === 'BIDDING_OPEN' && (
                        <Button
                          className="w-full"
                          loading={submitting}
                          onClick={() => runAction(`rounds/${currentRound.id}/lock-bids`)}
                        >
                          <Lock className="h-4 w-4" /> Lock Blind Bids
                        </Button>
                      )}

                      {currentRound?.status === 'BIDS_LOCKED' && (
                        <Button
                          className="w-full"
                          loading={submitting}
                          onClick={() => runAction(`rounds/${currentRound.id}/reveal-bids`)}
                        >
                          <Unlock className="h-4 w-4" /> Reveal Ranked Bids
                        </Button>
                      )}

                      {currentRound?.status === 'REVEALING_BIDS' && (
                        <Button
                          className="w-full"
                          loading={submitting}
                          onClick={() => runAction(`rounds/${currentRound.id}/reveal-question`)}
                        >
                          <Sparkles className="h-4 w-4" /> Reveal Question & Start Timer
                        </Button>
                      )}

                      {currentRound?.status === 'AUCTION_COMPLETED' && (
                        <div className="space-y-2">
                          {!currentRound.answerRevealed ? (
                            <Button
                              className="w-full"
                              variant="secondary"
                              loading={submitting}
                              onClick={() =>
                                runAction(
                                  `rounds/${currentRound.id}/reveal-answer`,
                                  undefined,
                                  'Official answer & explanation revealed on Projector!',
                                )
                              }
                            >
                              <Eye className="h-4 w-4" /> REVEAL ANSWER
                            </Button>
                          ) : (
                            <div className="rounded-xl bg-success/15 border border-success/40 px-3 py-2 text-xs text-success text-center font-semibold">
                              Official Answer Revealed on Projector
                            </div>
                          )}
                          <Button
                            className="w-full"
                            loading={submitting}
                            onClick={() =>
                              runAction(
                                `rounds/${currentRound.id}/complete-round`,
                                undefined,
                                'Round finalized & participation bonuses awarded!',
                              )
                            }
                          >
                            <CheckCircle2 className="h-4 w-4" /> Complete Turn (+
                            {event.config.participationBonus.amount} Bonus)
                          </Button>
                        </div>
                      )}

                      {currentRound &&
                        currentRound.status !== 'ROUND_COMPLETED' &&
                        currentRound.status !== 'AUCTION_COMPLETED' &&
                        currentRound.status !== 'PAUSED' && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="w-full"
                            onClick={() =>
                              runAction(`rounds/${currentRound.id}/pause`, undefined, 'Round paused')
                            }
                          >
                            <Pause className="h-3.5 w-3.5" /> Pause Round
                          </Button>
                        )}
                    </>
                  )}
                </Card>

                {/* Round Management Card */}
                {!eventLocked && (
                  <Card className="space-y-3">
                    <h2 className="font-display font-bold text-sm flex items-center gap-2">
                      <FastForward className="h-4 w-4 text-accent" />
                      Round Management
                    </h2>
                    <div className="grid grid-cols-3 gap-1.5 text-center text-xs">
                      <div className="rounded-xl bg-bg-secondary px-1.5 py-2 border border-border min-w-0">
                        <p className="text-[10px] leading-tight text-text-secondary truncate">Completed</p>
                        <p className="font-mono font-bold text-success text-sm mt-0.5">
                          {activeStageInfo.completedCount}
                        </p>
                      </div>
                      <div className="rounded-xl bg-bg-secondary px-1.5 py-2 border border-border min-w-0">
                        <p className="text-[10px] leading-tight text-text-secondary truncate">Remaining</p>
                        <p className="font-mono font-bold text-accent text-sm mt-0.5">
                          {activeStageInfo.remainingCount}
                        </p>
                      </div>
                      <div className="rounded-xl bg-bg-secondary px-1.5 py-2 border border-border min-w-0">
                        <p className="text-[10px] leading-tight text-text-secondary truncate">Skipped</p>
                        <p className="font-mono font-bold text-warning text-sm mt-0.5">
                          {activeStageInfo.skippedCount}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2 pt-1">
                      {currentRound && currentRound.status !== 'ROUND_COMPLETED' && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="w-full"
                          onClick={() => setEndTurnConfirmOpen(true)}
                        >
                          <Square className="h-3.5 w-3.5" /> End Current Round Turn
                        </Button>
                      )}

                      {activeStageNumber < state.organizerQuestionConsole.stages.length && (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="w-full"
                          disabled={Boolean(
                            currentRound && currentRound.status !== 'ROUND_COMPLETED',
                          )}
                          onClick={() =>
                            setStageConfirmModal({
                              open: true,
                              targetStageRound: activeStageNumber + 1,
                              skipRemaining: true,
                            })
                          }
                        >
                          <ArrowRight className="h-3.5 w-3.5" /> Move to Round{' '}
                          {activeStageNumber + 1}
                        </Button>
                      )}

                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full"
                        disabled={teams.length === 0}
                        onClick={() => {
                          setManualBonusTeamId(teams[0]?.id ?? '');
                          setManualBonusAmount(500);
                          setManualBonusReason('');
                          setManualBonusStep('EDIT');
                          setManualBonusKey(`livebonus-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
                          setManualBonusOpen(true);
                        }}
                      >
                        <Award className="h-3.5 w-3.5 text-success" /> Award Manual Bonus
                      </Button>

                      <Button
                        size="sm"
                        variant="danger"
                        className="w-full"
                        disabled={Boolean(currentRound && currentRound.status !== 'ROUND_COMPLETED')}
                        onClick={() => setEndEventConfirmOpen(true)}
                      >
                        <Square className="h-3.5 w-3.5" /> End Event
                      </Button>

                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full border-danger/50 text-danger hover:bg-danger/10"
                        loading={restartingEvent}
                        onClick={() => {
                          setRestartIdempotencyKey(
                            `restart-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                          );
                          setRestartModalOpen(true);
                        }}
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Restart Event
                      </Button>
                    </div>
                  </Card>
                )}

                {event.status === 'COMPLETED' && (
                  <Card className="space-y-3 border-danger/40">
                    <h2 className="font-display font-bold text-sm text-danger flex items-center gap-2">
                      <RotateCcw className="h-4 w-4" />
                      Re-run Completed Event
                    </h2>
                    <p className="text-xs text-text-secondary">
                      Archive this completed run and reset rounds, bids, and team credits back to
                      starting values without deleting questions or teams.
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full border-danger/50 text-danger hover:bg-danger/10"
                      loading={restartingEvent}
                      onClick={() => {
                        setRestartIdempotencyKey(
                          `restart-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                        );
                        setRestartModalOpen(true);
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Restart Event
                    </Button>
                  </Card>
                )}
              </>
            )}

            <Card className="space-y-3">
              <h2 className="font-display font-bold text-sm">Live Top Standings</h2>
              {teams.length === 0 ? (
                <p className="text-xs text-text-secondary py-4 text-center">
                  Rankings will appear once teams register.
                </p>
              ) : (
                <div className="space-y-2">
                  {teams.slice(0, 5).map((t, i) => (
                    <div key={t.id} className="flex items-center justify-between text-xs gap-2">
                      <span className="truncate">
                        <strong className="text-accent mr-1.5">#{i + 1}</strong>
                        {t.name}
                      </span>
                      <span className="font-mono font-semibold whitespace-nowrap shrink-0">
                        <AnimatedCounter value={t.balance} />
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card className="space-y-3">
              <h2 className="font-display font-bold text-sm">Live Activity Feed</h2>
              {state.recentActivities.length === 0 ? (
                <p className="text-xs text-text-secondary py-4 text-center">
                  No activity recorded yet. Bids, timer events, and payouts will stream here live.
                </p>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {state.recentActivities.map((a) => (
                    <div
                      key={a.id}
                      className="text-xs rounded-xl bg-bg-secondary p-2.5 border border-border"
                    >
                      <p className="text-text-primary">{a.message}</p>
                      <p className="text-[10px] text-text-secondary mt-0.5">
                        {new Date(a.createdAt).toLocaleTimeString()}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      </div>

      {myTeam && (
        <RecoverySpinWheelModal
          open={recoveryOpen}
          onClose={() => setRecoveryOpen(false)}
          eventId={event.id}
          teamId={myTeam.id}
          topics={event.config.recoveryRule.topics}
          activeSession={state.activeRecoverySession}
          onCompleted={() => void loadState()}
        />
      )}

      {/* Confirmation Dialogs for Round Navigation & Skipping */}
      <Modal
        open={Boolean(stageConfirmModal?.open)}
        onClose={() => setStageConfirmModal(null)}
        title={`Switch to Round ${stageConfirmModal?.targetStageRound ?? ''}?`}
      >
        {stageConfirmModal && activeStageInfo && state.organizerQuestionConsole && (
          <div className="space-y-4 text-sm">
            <p className="text-text-secondary">
              You are moving from <strong>{activeStageInfo.label}</strong> (
              {activeStageInfo.completedCount} completed, {activeStageInfo.remainingCount} remaining
              unused) to{' '}
              <strong>
                {state.organizerQuestionConsole.stages.find(
                  (s) => s.stageNumber === stageConfirmModal.targetStageRound,
                )?.label ?? `Round ${stageConfirmModal.targetStageRound}`}
              </strong>
              . All completed credits, bids, and history will remain untouched.
            </p>
            {activeStageInfo.remainingCount > 0 && (
              <label className="flex items-center gap-2 rounded-xl bg-bg-secondary p-3 border border-border text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={stageConfirmModal.skipRemaining}
                  onChange={(e) =>
                    setStageConfirmModal((m) =>
                      m ? { ...m, skipRemaining: e.target.checked } : null,
                    )
                  }
                />
                <span>
                  Mark the remaining <strong>{activeStageInfo.remainingCount}</strong> unused question(s)
                  in {activeStageInfo.label} as <strong>Skipped</strong>
                </span>
              </label>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setStageConfirmModal(null)}>
                Cancel
              </Button>
              <Button
                size="sm"
                loading={submitting}
                onClick={async () => {
                  const payload = stageConfirmModal;
                  setStageConfirmModal(null);
                  await runAction(
                    'stage',
                    {
                      targetStageRound: payload.targetStageRound,
                      skipRemaining: payload.skipRemaining,
                      confirmAction: true,
                    },
                    `Moved to Round ${payload.targetStageRound}!`,
                  );
                }}
              >
                Confirm Switch Round
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(skipConfirmQuestionId)}
        onClose={() => setSkipConfirmQuestionId(null)}
        title="Skip Selected Question?"
      >
        <div className="space-y-4 text-sm">
          <p className="text-text-secondary">
            Skipping removes this question from auto-pick without marking it answered and without
            automatically advancing to the next round. You can restore skipped questions anytime.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setSkipConfirmQuestionId(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="secondary"
              loading={submitting}
              onClick={async () => {
                const qId = skipConfirmQuestionId!;
                setSkipConfirmQuestionId(null);
                await runAction(
                  `questions/${qId}/skip`,
                  { stageRound: activeStageNumber, confirmAction: true },
                  'Question marked as skipped',
                );
              }}
            >
              Confirm Skip
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={endTurnConfirmOpen}
        onClose={() => setEndTurnConfirmOpen(false)}
        title="End Active Question Turn?"
      >
        <div className="space-y-4 text-sm">
          <p className="text-text-secondary">
            Ending this turn manually closes the live question without awarding answer payouts. Any
            completed earlier rounds and balances remain preserved.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setEndTurnConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={submitting}
              onClick={async () => {
                if (!currentRound) return;
                setEndTurnConfirmOpen(false);
                await runAction(
                  `rounds/${currentRound.id}/end-turn`,
                  { confirmAction: true },
                  'Current turn ended manually',
                );
              }}
            >
              Confirm End Turn
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={manualBonusOpen}
        onClose={() => setManualBonusOpen(false)}
        title={manualBonusStep === 'CONFIRM' ? 'Confirm Manual Bonus' : 'Award Manual Bonus'}
      >
        {(() => {
          const activeTeams = teams.filter((t) => t.status !== 'DISQUALIFIED');
          const isAllTeams = manualBonusTeamId === ALL_TEAMS_BONUS_TARGET;
          const targetTeam = !isAllTeams ? teams.find((t) => t.id === manualBonusTeamId) : undefined;
          const hasValidRecipient = Boolean(targetTeam || (isAllTeams && activeTeams.length > 0));
          const nextBal = targetTeam ? targetTeam.balance + Math.max(0, manualBonusAmount) : 0;
          const totalAllDistributed = Math.max(0, manualBonusAmount) * activeTeams.length;
          if (manualBonusStep === 'CONFIRM' && hasValidRecipient) {
            return (
              <div className="space-y-3 text-sm">
                {isAllTeams ? (
                  <>
                    <p>
                      Recipients:{' '}
                      <strong>All Active Teams ({activeTeams.length} teams)</strong>
                    </p>
                    <p>
                      Bonus Per Team:{' '}
                      <strong className="font-mono text-success">
                        +{manualBonusAmount.toLocaleString()} cr
                      </strong>
                    </p>
                    <p>
                      Total Credits Distributed:{' '}
                      <strong className="font-mono text-accent">
                        +{totalAllDistributed.toLocaleString()} cr
                      </strong>
                    </p>
                    <div className="rounded-xl bg-bg-secondary p-2.5 border border-border/70 max-h-32 overflow-y-auto space-y-1 text-xs">
                      {activeTeams.map((t) => (
                        <div key={t.id} className="flex justify-between">
                          <span className="text-text-secondary truncate pr-2">{t.name}</span>
                          <span className="font-mono">
                            {t.balance.toLocaleString()} →{' '}
                            <strong className="text-accent">
                              {(t.balance + Math.max(0, manualBonusAmount)).toLocaleString()} cr
                            </strong>
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <p>
                      Team: <strong>{targetTeam!.name}</strong>
                    </p>
                    <p>
                      Current Balance:{' '}
                      <strong className="font-mono">
                        {targetTeam!.balance.toLocaleString()} cr
                      </strong>
                    </p>
                    <p>
                      Bonus Amount:{' '}
                      <strong className="font-mono text-success">
                        +{manualBonusAmount.toLocaleString()} cr
                      </strong>
                    </p>
                    <p>
                      Updated Balance:{' '}
                      <strong className="font-mono text-accent">
                        {nextBal.toLocaleString()} cr
                      </strong>
                    </p>
                  </>
                )}
                <p className="text-xs text-text-secondary">Reason: {manualBonusReason.trim()}</p>
                <div className="flex justify-end gap-2 pt-2">
                  <Button variant="outline" size="sm" onClick={() => setManualBonusStep('EDIT')}>
                    Back
                  </Button>
                  <Button
                    size="sm"
                    loading={submitting}
                    onClick={async () => {
                      if (!eventId) return;
                      setSubmitting(true);
                      try {
                        await apiRequest(`/api/events/${eventId}/credits/manual-bonus`, {
                          method: 'POST',
                          body: JSON.stringify({
                            teamId: isAllTeams ? ALL_TEAMS_BONUS_TARGET : targetTeam!.id,
                            amount: manualBonusAmount,
                            reason: manualBonusReason.trim(),
                            idempotencyKey: manualBonusKey,
                          }),
                        });
                        setManualBonusOpen(false);
                        pushToast({
                          tone: 'success',
                          title: isAllTeams
                            ? `Awarded +${manualBonusAmount.toLocaleString()} bonus to all ${activeTeams.length} teams`
                            : `Awarded +${manualBonusAmount} bonus to ${targetTeam!.name}`,
                        });
                        void loadState();
                      } catch (err) {
                        pushToast({
                          tone: 'error',
                          title: 'Bonus failed',
                          message: err instanceof Error ? err.message : undefined,
                        });
                      } finally {
                        setSubmitting(false);
                      }
                    }}
                  >
                    Confirm &amp; Award Bonus
                  </Button>
                </div>
              </div>
            );
          }

          return (
            <div className="space-y-4 text-sm">
              <Select
                label="Select Team"
                value={manualBonusTeamId}
                onChange={(e) => setManualBonusTeamId(e.target.value)}
              >
                {activeTeams.length > 0 && (
                  <option value={ALL_TEAMS_BONUS_TARGET}>
                    All Teams ({activeTeams.length} active)
                  </option>
                )}
                {teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.balance.toLocaleString()} cr)
                  </option>
                ))}
              </Select>
              <Input
                label="Bonus Amount (+ credits)"
                type="number"
                min={1}
                value={manualBonusAmount}
                onChange={(e) => setManualBonusAmount(Number(e.target.value) || 0)}
              />
              <Input
                label="Reason *"
                placeholder="e.g. Outstanding performance"
                value={manualBonusReason}
                onChange={(e) => setManualBonusReason(e.target.value)}
              />
              {isAllTeams ? (
                <div className="rounded-xl bg-bg-secondary p-3 border border-success/30 text-xs flex justify-between">
                  <span className="text-text-secondary">
                    Recipients: <strong className="text-text-primary">{activeTeams.length} active teams</strong>
                  </span>
                  <span className="text-accent font-mono font-bold">
                    Total: +{totalAllDistributed.toLocaleString()} cr
                  </span>
                </div>
              ) : (
                targetTeam && (
                  <div className="rounded-xl bg-bg-secondary p-3 border border-success/30 text-xs flex justify-between">
                    <span className="text-text-secondary">
                      Current: <strong className="font-mono">{targetTeam.balance.toLocaleString()} cr</strong>
                    </span>
                    <span className="text-accent font-mono font-bold">
                      Updated: {nextBal.toLocaleString()} cr
                    </span>
                  </div>
                )
              )}
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setManualBonusOpen(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={!hasValidRecipient || manualBonusAmount <= 0 || !manualBonusReason.trim()}
                  onClick={() => setManualBonusStep('CONFIRM')}
                >
                  Award Bonus
                </Button>
              </div>
            </div>
          );
        })()}
      </Modal>

      <Modal
        open={endEventConfirmOpen}
        onClose={() => setEndEventConfirmOpen(false)}
        title="End Event & Finalize Results?"
      >
        <div className="space-y-4 text-sm">
          <p className="text-text-secondary">
            Ending <strong>{event.name}</strong> transitions the event to <strong>COMPLETED</strong>{' '}
            so final official results and winners appear on the leaderboard.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setEndEventConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={submitting}
              onClick={async () => {
                setEndEventConfirmOpen(false);
                await runAction('end-event', { confirmAction: true }, 'Event ended cleanly!');
              }}
            >
              Confirm End Event
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={restartModalOpen}
        onClose={() => !restartingEvent && setRestartModalOpen(false)}
        title="Restart Event & Reset Progress?"
      >
        <div className="space-y-4 text-sm">
          <div className="rounded-xl bg-danger/10 border border-danger/35 p-3 text-xs text-danger space-y-1">
            <p className="font-bold">Resets Live Auction Progress</p>
            <p>
              Restarting <strong>{event.name}</strong> clears all current rounds, live bids, active
              timers, and current ledger transactions, and restores all teams to{' '}
              <strong>{event.config.startingCredits.toLocaleString()} cr</strong> from Round 1.
            </p>
          </div>
          <p className="text-xs text-text-secondary">
            Preserved automatically: previous-run history is archived in Event History, and your event
            name, code, questions, circuit diagrams, levels, and team registrations stay intact.
          </p>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={restartingEvent}
              onClick={() => setRestartModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={restartingEvent}
              onClick={handleRestartEvent}
            >
              <RotateCcw className="h-3.5 w-3.5" /> Confirm Restart Event
            </Button>
          </div>
        </div>
      </Modal>
    </AppShell>
  );
}
