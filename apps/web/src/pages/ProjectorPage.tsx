import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { motion, AnimatePresence } from 'framer-motion';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Lock,
  Maximize2,
  Minimize2,
  Pause,
  RefreshCw,
  Trophy,
} from 'lucide-react';
import type { AuctionRound, EventRecord, MediaImageRef, QuestionType } from '@auction-hub/shared';
import { apiRequest } from '../lib/api';
import { subscribeToEventSync } from '../lib/eventSync';
import { getPortalPrefix } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { Badge, Button, Card, StatusPulse } from '../components/ui/Primitives';
import { AuthorizedImage } from '../components/media/AuthorizedImage';

interface ProjectorState {
  event: EventRecord;
  teams: Array<{
    id: string;
    name: string;
    logoUrl?: string | null;
    avatarUrl?: string | null;
    balance: number;
    correctAnswers: number;
    status: string;
  }>;
  currentRound:
    | (AuctionRound & {
        question: {
          id: string;
          questionNumber?: number;
          totalQuestions?: number;
          category: string;
          difficulty: string;
          questionType?: QuestionType;
          prompt: string;
          options: string[];
          images?: MediaImageRef[];
          correctAnswer?: string;
          explanation?: string | null;
        } | null;
        submittedTeamIds: string[];
      })
    | null;
  recentActivities: Array<{
    id: string;
    message: string;
    createdAt: string;
  }>;
}

const AUDIENCE_REVEALED_QUESTION_STATUSES = new Set([
  'QUESTION_REVEALED',
  'FIRST_BIDDER_ANSWERING',
  'SECOND_BIDDER_ANSWERING',
  'AUCTION_COMPLETED',
  'ROUND_COMPLETED',
]);

const AUDIENCE_REVEALED_BIDS_STATUSES = new Set([
  'REVEALING_BIDS',
  'QUESTION_REVEALED',
  'FIRST_BIDDER_ANSWERING',
  'SECOND_BIDDER_ANSWERING',
  'AUCTION_COMPLETED',
  'ROUND_COMPLETED',
]);

export function ProjectorPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user } = useAuth();
  const [state, setState] = useState<ProjectorState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [biddingSecondsLeft, setBiddingSecondsLeft] = useState<number>(0);
  const [qrUrl, setQrUrl] = useState<string>('');
  const [fullscreen, setFullscreen] = useState(false);
  const [showStandings, setShowStandings] = useState(true);

  const loadState = useCallback(async () => {
    if (!eventId) return;
    try {
      const data = await apiRequest<ProjectorState>(`/api/events/${eventId}/live/state`);
      setLoadError(null);
      setState(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to connect projector feed.');
    }
  }, [eventId]);

  useEffect(() => {
    void loadState();
    const timer = window.setInterval(() => void loadState(), 3500);
    if (!eventId) return () => window.clearInterval(timer);

    const unsubscribe = subscribeToEventSync({
      eventId,
      onSync: () => void loadState(),
    });

    return () => {
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [eventId, loadState]);

  useEffect(() => {
    if (!state?.event.inviteCode) return;
    const joinUrl = `${window.location.origin}/join/${state.event.inviteCode}`;
    void QRCode.toDataURL(joinUrl, {
      width: 150,
      margin: 1,
      color: { dark: '#080D1A', light: '#F4F7FC' },
    }).then(setQrUrl);
  }, [state?.event.inviteCode]);

  useEffect(() => {
    const r = state?.currentRound;
    if (!r) {
      setSecondsLeft(0);
      setBiddingSecondsLeft(0);
      return;
    }
    if (r.status === 'PAUSED' && typeof r.remainingMsOnPause === 'number') {
      const rem = Math.max(0, Math.ceil(r.remainingMsOnPause / 1000));
      if (r.pausedFromStatus === 'BIDDING_OPEN') {
        setBiddingSecondsLeft(rem);
        setSecondsLeft(0);
      } else {
        setSecondsLeft(rem);
        setBiddingSecondsLeft(0);
      }
      return;
    }
    const deadline =
      r.status === 'BIDDING_OPEN' ? r.biddingDeadlineAt : r.attemptDeadlineAt;
    if (!deadline) {
      setSecondsLeft(0);
      setBiddingSecondsLeft(0);
      return;
    }
    const tick = () => {
      const diff = Math.max(0, Math.ceil((new Date(deadline).getTime() - Date.now()) / 1000));
      if (r.status === 'BIDDING_OPEN') {
        setBiddingSecondsLeft(diff);
        setSecondsLeft(0);
      } else {
        setSecondsLeft(diff);
        setBiddingSecondsLeft(0);
      }
    };
    tick();
    const interval = window.setInterval(tick, 250);
    return () => window.clearInterval(interval);
  }, [state?.currentRound]);

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.();
      setFullscreen(true);
    } else {
      void document.exitFullscreen?.();
      setFullscreen(false);
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'f' || e.key === 'F') {
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleFullscreen]);

  const sortedTeams = useMemo(
    () => [...(state?.teams ?? [])].sort((a, b) => b.balance - a.balance),
    [state?.teams],
  );

  if (loadError && !state) {
    return (
      <div className="min-h-screen bg-[#080D1A] text-text-primary flex items-center justify-center p-6">
        <Card className="max-w-md w-full p-6 text-center space-y-4">
          <AlertTriangle className="h-8 w-8 text-danger mx-auto" />
          <h1 className="font-display text-xl font-bold">Projector Display Unavailable</h1>
          <p className="text-sm text-text-secondary">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => void loadState()}>
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </Button>
        </Card>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="min-h-screen bg-[#080D1A] text-text-primary flex items-center justify-center p-6">
        <p className="text-sm text-text-secondary">Synchronizing Auditorium Projector Screen...</p>
      </div>
    );
  }

  const { event, currentRound } = state;
  const isAuctionPaused = event.status === 'PAUSED' || currentRound?.status === 'PAUSED';
  const isRestarting = Boolean(event.restartingAt);
  const stageNum = event.activeStageRound ?? 1;
  const stageLevel = event.config.levels[stageNum - 1];
  const stageBadgeText = stageLevel ? `Round ${stageNum} – ${stageLevel.label}` : `Round ${stageNum}`;

  // Round-coded visual colors matching the 83-slide deck (Cyan Easy, Violet Medium, Rose/Pink Hard)
  const roundAccentHex =
    (currentRound?.difficulty ?? stageLevel?.key) === 'HARD'
      ? '#F06475'
      : (currentRound?.difficulty ?? stageLevel?.key) === 'MEDIUM'
        ? '#9C7BFF'
        : '#43D9C5';

  const activeBidder =
    currentRound &&
    (currentRound.status === 'FIRST_BIDDER_ANSWERING' ||
      currentRound.status === 'SECOND_BIDDER_ANSWERING')
      ? currentRound.rankedBidders[currentRound.activeAttemptIndex]
      : null;

  // Strictly gate public/projector question & answer visibility even if Organizer's browser opens /projector
  const canShowQuestionOnScreen = Boolean(
    currentRound?.question &&
      (AUDIENCE_REVEALED_QUESTION_STATUSES.has(currentRound.status) ||
        (currentRound.status === 'PAUSED' &&
          currentRound.pausedFromStatus &&
          AUDIENCE_REVEALED_QUESTION_STATUSES.has(currentRound.pausedFromStatus))),
  );

  const canShowBidsOnScreen = Boolean(
    currentRound &&
      currentRound.rankedBidders.length > 0 &&
      (AUDIENCE_REVEALED_BIDS_STATUSES.has(currentRound.status) ||
        (currentRound.status === 'PAUSED' &&
          currentRound.pausedFromStatus &&
          AUDIENCE_REVEALED_BIDS_STATUSES.has(currentRound.pausedFromStatus))),
  );

  // Explicit Organizer "REVEAL ANSWER" gate
  const revealAnswerToAudience = Boolean(currentRound?.answerRevealed && canShowQuestionOnScreen);
  const questionHasDiagrams = Boolean(currentRound?.question?.images && currentRound.question.images.length > 0);
  const correctIdx =
    revealAnswerToAudience && currentRound?.question?.correctAnswer
      ? currentRound.question.options.findIndex(
          (o) =>
            o.trim().toLowerCase() === currentRound.question!.correctAnswer!.trim().toLowerCase(),
        )
      : -1;

  return (
    <div className="relative min-h-screen bg-[#080D1A] text-[#F4F7FC] p-5 sm:p-8 flex flex-col gap-6 overflow-hidden">
      {/* Subtle Electronic PCB Circuit Pattern Backdrop */}
      <svg
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full opacity-[0.14]"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <radialGradient id="projGlow" cx="72%" cy="22%" r="60%">
            <stop offset="0%" stopColor={roundAccentHex} stopOpacity="0.22" />
            <stop offset="60%" stopColor="#5A8CFF" stopOpacity="0.06" />
            <stop offset="100%" stopColor="#080D1A" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#projGlow)" />
        <g stroke={roundAccentHex} strokeWidth="1.2" fill="none" opacity="0.55">
          <path d="M 40 90 H 240 V 170 H 390" />
          <circle cx="390" cy="170" r="4" />
          <path d="M 1020 70 H 1240 V 210 H 1360" />
          <circle cx="1020" cy="70" r="4" />
          <path d="M 90 640 H 290 V 550 H 470" />
          <circle cx="470" cy="550" r="4" />
          <path d="M 1100 680 H 920 V 590 H 780" />
          <circle cx="780" cy="590" r="4" />
        </g>
      </svg>

      {/* Top Stage Header */}
      <header className="relative z-10 flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2.5 flex-wrap">
            <Badge tone={isRestarting || isAuctionPaused ? 'warning' : 'success'}>
              {isRestarting ? (
                'RESTARTING'
              ) : isAuctionPaused ? (
                'PAUSED'
              ) : event.status === 'LIVE' ? (
                <StatusPulse label="LIVE ARENA PROJECTOR" />
              ) : (
                event.status.replace(/_/g, ' ')
              )}
            </Badge>
            <Badge tone="violet">{stageBadgeText}</Badge>
            {event.organizationName && <Badge tone="neutral">{event.organizationName}</Badge>}
          </div>
          <h1 className="font-display text-2xl sm:text-4xl font-bold tracking-tight">
            {event.name}
          </h1>
          {event.subtitle && (
            <p className="text-xs sm:text-sm text-accent font-semibold tracking-wider uppercase">
              {event.subtitle}
            </p>
          )}
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          {qrUrl && (
            <div className="hidden md:flex items-center gap-3 rounded-2xl bg-[#0D162B]/90 px-3 py-2 border border-white/10">
              <img src={qrUrl} alt="Event QR" className="w-12 h-12 rounded-lg bg-[#F4F7FC] p-0.5" />
              <div className="text-left">
                <p className="text-[10px] text-text-secondary uppercase tracking-wider">Join Code</p>
                <p className="font-mono text-sm font-bold text-accent">{event.inviteCode}</p>
              </div>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowStandings((v) => !v)}
              title="Toggle team leaderboard on projector"
            >
              {showStandings ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              {showStandings ? 'Hide Standings' : 'Show Standings'}
            </Button>
            <Button size="sm" variant="outline" onClick={toggleFullscreen} title="Shortcut: F">
              {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              {fullscreen ? 'Exit' : 'Fullscreen'}
            </Button>
            <Link
              to={`${getPortalPrefix(user?.platformRole)}/events/${event.id}/live`}
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated/50 transition"
            >
              <ArrowLeft className="h-4 w-4" /> Live Room
            </Link>
          </div>
        </div>
      </header>

      {/* Prominent Paused / Restarting Stage Banner */}
      {(isRestarting || isAuctionPaused) && (
        <div className="relative z-10 rounded-2xl border-2 border-warning/60 bg-warning/15 px-6 py-4 flex flex-wrap items-center justify-between gap-4 shadow-lg">
          <div className="flex items-center gap-3">
            <div className="h-11 w-11 rounded-xl bg-warning/25 border border-warning/50 flex items-center justify-center shrink-0">
              <Pause className="h-6 w-6 text-warning" />
            </div>
            <div>
              <p className="font-display text-lg sm:text-xl font-extrabold uppercase tracking-wider text-warning">
                {isRestarting ? 'RESTARTING EVENT' : 'AUCTION PAUSED BY ORGANIZER'}
              </p>
              <p className="text-xs sm:text-sm text-[#F4F7FC]/85">
                {isRestarting
                  ? 'Resetting live rounds, countdowns, and balances back to the starting round...'
                  : 'Bidding, timers, and round progression are frozen until the organizer resumes.'}
              </p>
            </div>
          </div>
          {currentRound?.status === 'PAUSED' &&
            typeof currentRound.remainingMsOnPause === 'number' && (
              <Badge tone="warning">
                <Clock className="h-3.5 w-3.5" />
                <span className="font-mono font-bold text-sm">
                  Timer Frozen: {Math.max(0, Math.ceil(currentRound.remainingMsOnPause / 1000))}s
                </span>
              </Badge>
            )}
        </div>
      )}

      {/* Main Projector Grid */}
      <div
        className={`relative z-10 grid grid-cols-1 gap-6 flex-1 items-start ${
          showStandings ? 'lg:grid-cols-12' : 'lg:grid-cols-1 max-w-6xl mx-auto w-full'
        }`}
      >
        {/* Stage Center Slide Canvas */}
        <Card
          highlighted
          className={`${
            showStandings ? 'lg:col-span-8' : 'w-full'
          } p-6 sm:p-8 space-y-6 bg-[#0B1325]/95 border-white/10`}
        >
          {!currentRound ? (
            /* Standby / Round Splash (Inspired by Slides 1, 34, 67) */
            <div className="py-10 sm:py-16 flex flex-col md:flex-row items-center justify-between gap-8 px-4">
              <div className="space-y-4 text-left max-w-xl">
                <span
                  className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-bold uppercase tracking-widest border"
                  style={{
                    color: roundAccentHex,
                    borderColor: `${roundAccentHex}66`,
                    backgroundColor: `${roundAccentHex}18`,
                  }}
                >
                  STANDBY • READY FOR NEXT QUESTION
                </span>
                <h2 className="font-display text-3xl sm:text-5xl font-extrabold tracking-tight uppercase">
                  ROUND {stageNum} –{' '}
                  <span style={{ color: roundAccentHex }}>
                    {stageLevel?.label ?? 'STAGE'}
                  </span>
                </h2>
                <p className="text-sm sm:text-base text-text-secondary">
                  Teams verify your credit balance on your devices. Category & difficulty will
                  appear as soon as the auctioneer opens blind bidding.
                </p>
              </div>
              <div
                className="relative h-44 w-44 rounded-3xl border-2 flex items-center justify-center shrink-0 shadow-2xl"
                style={{
                  borderColor: roundAccentHex,
                  backgroundColor: '#0A1224',
                  boxShadow: `0 0 40px ${roundAccentHex}28`,
                }}
              >
                <span
                  className="font-display text-6xl font-extrabold"
                  style={{ color: roundAccentHex }}
                >
                  {String(stageNum).padStart(2, '0')}
                </span>
              </div>
            </div>
          ) : (
            <>
              {/* Slide Metadata Strip (Q# + Round + Topic) */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
                <div className="flex flex-wrap items-center gap-2.5">
                  {currentRound.question?.questionNumber ? (
                    <span
                      className="px-3.5 py-1 rounded-lg font-display font-extrabold text-sm sm:text-base text-[#041117]"
                      style={{ backgroundColor: roundAccentHex }}
                    >
                      Q{currentRound.question.questionNumber}
                      {currentRound.question.totalQuestions
                        ? `/${currentRound.question.totalQuestions}`
                        : ''}
                    </span>
                  ) : (
                    <span
                      className="px-3.5 py-1 rounded-lg font-display font-extrabold text-sm text-[#041117]"
                      style={{ backgroundColor: roundAccentHex }}
                    >
                      TURN #{currentRound.roundNumber}
                    </span>
                  )}
                  <span
                    className="px-3.5 py-1 rounded-lg border text-xs font-bold uppercase tracking-wider"
                    style={{
                      color: roundAccentHex,
                      borderColor: `${roundAccentHex}66`,
                      backgroundColor: `${roundAccentHex}12`,
                    }}
                  >
                    ROUND {stageNum} • {currentRound.difficulty}
                  </span>
                  <Badge tone="neutral">{currentRound.rewardMultiplier}x Reward</Badge>
                  <Badge tone="neutral">Open: {currentRound.openingBid} cr</Badge>
                </div>

                <span className="px-3.5 py-1.5 rounded-lg border border-highlight/50 bg-highlight/10 text-xs font-bold uppercase tracking-widest text-highlight">
                  {currentRound.category}
                </span>
              </div>

              {/* Status Banner + Countdown Timer */}
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-[#0D162B] p-4 border border-white/10">
                <div className="flex items-center gap-3 flex-wrap">
                  <Badge tone={currentRound.status === 'PAUSED' ? 'warning' : 'accent'}>
                    {currentRound.status.replace(/_/g, ' ')}
                  </Badge>
                  {currentRound.status === 'BIDDING_OPEN' && (
                    <span className="text-xs sm:text-sm text-text-secondary">
                      {currentRound.submittedTeamIds.length} team(s) locked sealed entry
                    </span>
                  )}
                </div>

                {((currentRound.status === 'BIDDING_OPEN' && currentRound.biddingDeadlineAt) ||
                  (currentRound.status === 'PAUSED' &&
                    currentRound.pausedFromStatus === 'BIDDING_OPEN')) && (
                  <div
                    className={`inline-flex items-center gap-2 px-4 py-1.5 rounded-full font-mono text-2xl font-bold border ${
                      biddingSecondsLeft <= 10
                        ? 'bg-danger/20 border-danger text-danger animate-pulse'
                        : 'bg-accent/15 border-accent text-accent'
                    }`}
                  >
                    <Clock className="h-5 w-5" />
                    Bidding: {biddingSecondsLeft}s
                  </div>
                )}

                {(currentRound.status === 'FIRST_BIDDER_ANSWERING' ||
                  currentRound.status === 'SECOND_BIDDER_ANSWERING' ||
                  (currentRound.status === 'PAUSED' &&
                    currentRound.pausedFromStatus !== 'BIDDING_OPEN')) && (
                  <div className="flex items-center gap-3">
                    {activeBidder && (
                      <span className="text-sm sm:text-base font-semibold">
                        Answering:{' '}
                        <strong style={{ color: roundAccentHex }}>{activeBidder.teamName}</strong>
                      </span>
                    )}
                    <div
                      className={`inline-flex items-center gap-2 px-4 py-1.5 rounded-full font-mono text-2xl font-bold border ${
                        secondsLeft <= 5
                          ? 'bg-danger/20 border-danger text-danger animate-pulse'
                          : 'bg-accent/15 border-accent text-accent'
                      }`}
                    >
                      <Clock className="h-5 w-5" />
                      {secondsLeft}s
                    </div>
                  </div>
                )}
              </div>

              {/* Center Stage: Question + Diagram + Options OR Sealed / Completed */}
              {!canShowQuestionOnScreen ? (
                currentRound.status === 'ROUND_COMPLETED' ||
                currentRound.status === 'AUCTION_COMPLETED' ? (
                  <div className="rounded-2xl border border-border bg-[#0D162B]/80 p-10 text-center space-y-3">
                    <CheckCircle2 className="h-10 w-10 text-success mx-auto" />
                    <h3 className="font-display text-2xl font-bold">
                      Turn #{currentRound.roundNumber} Completed
                    </h3>
                    <p className="text-sm text-text-secondary">
                      {currentRound.outcomeSummary ||
                        `Category ${currentRound.category} (${currentRound.difficulty}) finished. Ready for next question.`}
                    </p>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-dashed border-accent/40 bg-accent/5 p-10 text-center space-y-3">
                    <Lock className="h-10 w-10 text-accent mx-auto" />
                    <h3 className="font-display text-2xl font-bold">
                      Question Sealed During Blind Bidding
                    </h3>
                    <p className="text-sm text-text-secondary">
                      {currentRound.submittedTeamIds.length} team(s) locked in entries. Question
                      reveals after the highest bidder takes the floor.
                    </p>
                  </div>
                )
              ) : (
                <AnimatePresence mode="wait">
                  <motion.div
                    key={currentRound.question!.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="space-y-6"
                  >
                    <h2 className="font-display text-2xl sm:text-3xl font-bold leading-snug text-white">
                      {currentRound.question!.prompt}
                    </h2>

                    {/* Split Layout when Diagrams exist (PDF Slides 2, 6, 18, 26, 30, 35, 43, 45, 47, 55, 63, 70, 76, 82) */}
                    <div
                      className={
                        questionHasDiagrams
                          ? 'grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch'
                          : 'space-y-4'
                      }
                    >
                      {questionHasDiagrams && (
                        <div className="lg:col-span-6 space-y-3">
                          {currentRound.question!.images!.map((img, idx) => (
                            <div
                              key={img.id}
                              className="rounded-2xl bg-[#0B1325] border border-accent/35 p-3 space-y-2 h-full flex flex-col justify-center"
                            >
                              <AuthorizedImage
                                src={img.url}
                                alt={img.caption || `Technical Diagram ${idx + 1}`}
                                caption={img.caption}
                                focalX={img.focalX}
                                focalY={img.focalY}
                                fit="contain"
                                enableZoom
                                className="max-h-[380px] w-full rounded-xl"
                              />
                              {img.caption && (
                                <p className="text-sm text-text-secondary text-center font-medium">
                                  {img.caption}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      <div
                        className={
                          questionHasDiagrams
                            ? 'lg:col-span-6 flex flex-col justify-center gap-3'
                            : 'grid grid-cols-1 sm:grid-cols-2 gap-3.5'
                        }
                      >
                        {currentRound.question!.options.map((opt, idx) => {
                          const letter = String.fromCharCode(65 + idx);
                          const isCorrect =
                            revealAnswerToAudience &&
                            currentRound.question?.correctAnswer?.trim().toLowerCase() ===
                              opt.trim().toLowerCase();
                          const dimmed = revealAnswerToAudience && !isCorrect;
                          return (
                            <div
                              key={`${letter}-${opt}`}
                              className={`flex items-center gap-3.5 rounded-2xl p-4 border text-base sm:text-lg font-medium transition-all ${
                                isCorrect
                                  ? 'bg-[#0F382E] border-[#28C98B] text-white shadow-[0_0_24px_rgba(40,201,139,0.28)] font-bold'
                                  : dimmed
                                    ? 'bg-[#0A1120]/60 border-white/10 text-text-secondary/65'
                                    : 'bg-[#0D172B] border-[#1E4968] text-[#F4F7FC]'
                              }`}
                            >
                              <span
                                className={`h-9 w-9 rounded-full flex items-center justify-center font-mono font-bold text-base shrink-0 border-2 ${
                                  isCorrect
                                    ? 'bg-[#28C98B] border-[#28C98B] text-[#041117]'
                                    : dimmed
                                      ? 'border-white/20 text-text-secondary/65'
                                      : 'border-accent text-accent'
                                }`}
                              >
                                {letter}
                              </span>
                              <span className="leading-snug">{opt}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Official Revealed Answer Banner (only after REVEAL ANSWER is pressed!) */}
                    {revealAnswerToAudience && currentRound.question?.correctAnswer && (
                      <motion.div
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="rounded-2xl bg-[#0F382E]/90 border border-[#28C98B] p-4 flex items-start gap-3.5"
                      >
                        <span className="h-9 w-9 rounded-full bg-[#28C98B] text-[#041117] font-mono font-bold text-base flex items-center justify-center shrink-0">
                          {correctIdx >= 0 ? String.fromCharCode(65 + correctIdx) : '✓'}
                        </span>
                        <div className="space-y-0.5 text-left">
                          <p className="text-xs font-bold uppercase tracking-wider text-[#28C98B]">
                            CORRECT ANSWER:{' '}
                            <span className="text-white text-sm">
                              {correctIdx >= 0 ? `${String.fromCharCode(65 + correctIdx)} – ` : ''}
                              {currentRound.question.correctAnswer}
                            </span>
                          </p>
                          {currentRound.question.explanation && (
                            <p className="text-sm text-[#D1FAE5]">
                              {currentRound.question.explanation}
                            </p>
                          )}
                        </div>
                      </motion.div>
                    )}

                    {/* Pending Answer Reveal Indicator when auction ended */}
                    {!revealAnswerToAudience &&
                      (currentRound.status === 'AUCTION_COMPLETED' ||
                        currentRound.status === 'ROUND_COMPLETED') && (
                        <div className="rounded-xl bg-accent/10 border border-accent/30 px-4 py-2.5 text-xs text-accent text-center">
                          Answering completed — waiting for organizer to press{' '}
                          <strong>REVEAL ANSWER</strong>.
                        </div>
                      )}
                  </motion.div>
                </AnimatePresence>
              )}

              {/* Ranked Bids Reveal (never shown during sealed bidding!) */}
              {canShowBidsOnScreen && (
                <div className="space-y-2.5 pt-2 border-t border-white/10">
                  <p className="text-xs uppercase tracking-widest text-text-secondary font-semibold">
                    Verified Bid Ranking
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {currentRound.rankedBidders.slice(0, 6).map((b) => (
                      <div
                        key={b.bidId}
                        className={`rounded-xl p-3 border flex items-center justify-between ${
                          b.rank === 1
                            ? 'bg-accent/15 border-accent'
                            : b.rank === 2
                              ? 'bg-accent-secondary/10 border-accent-secondary/40'
                              : 'bg-[#0D162B] border-white/10'
                        }`}
                      >
                        <span className="font-semibold truncate">
                          #{b.rank} {b.teamName}
                        </span>
                        <span className="font-mono font-bold text-accent shrink-0">
                          {b.amount.toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {currentRound.outcomeSummary && (
                <div className="rounded-2xl bg-success/10 border border-success/40 p-3.5 text-base font-bold text-center text-success">
                  {currentRound.outcomeSummary}
                </div>
              )}
            </>
          )}
        </Card>

        {/* Stage Standings (Toggleable 4 cols) */}
        {showStandings && (
          <Card className="lg:col-span-4 space-y-4 p-6 bg-[#0B1325]/95 border-white/10">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-bold flex items-center gap-2">
                <Trophy className="h-5 w-5 text-warning" />
                Live Standings
              </h2>
              <span className="text-xs text-text-secondary">{sortedTeams.length} Teams</span>
            </div>
            {sortedTeams.length === 0 ? (
              <p className="text-xs text-text-secondary py-6 text-center rounded-xl border border-dashed border-white/10">
                No teams registered yet. Teams joining with code{' '}
                <strong className="text-accent font-mono">{event.inviteCode}</strong> will appear
                here.
              </p>
            ) : (
              <div className="space-y-2.5">
                {sortedTeams.map((t, idx) => (
                  <div
                    key={t.id}
                    className={`flex items-center justify-between rounded-xl px-4 py-3 border ${
                      idx === 0
                        ? 'bg-warning/10 border-warning/40'
                        : idx === 1
                          ? 'bg-accent/10 border-accent/30'
                          : 'bg-[#0D162B] border-white/10'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="font-mono font-bold text-base w-6 text-accent">
                        #{idx + 1}
                      </span>
                      {(t.logoUrl || t.avatarUrl) && (
                        <div className="h-9 w-9 rounded-xl overflow-hidden border border-white/15 bg-bg-primary shrink-0">
                          <AuthorizedImage
                            src={t.logoUrl || t.avatarUrl}
                            alt={t.name}
                            fit="cover"
                            className="h-9 w-9"
                          />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="font-semibold text-sm sm:text-base truncate">{t.name}</p>
                        <p className="text-[11px] text-text-secondary">{t.correctAnswers} solved</p>
                      </div>
                    </div>
                    <span className="font-mono font-bold text-base sm:text-lg text-accent whitespace-nowrap">
                      {t.balance.toLocaleString()} cr
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
