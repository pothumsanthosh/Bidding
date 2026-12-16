import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Sparkles, Timer } from 'lucide-react';
import confetti from 'canvas-confetti';
import type { MediaImageRef } from '@auction-hub/shared';
import { apiRequest } from '../../lib/api';
import { Badge, Button, Modal, useToast } from '../ui/Primitives';
import { AuthorizedImage } from '../media/AuthorizedImage';

export interface ActiveRecoverySessionPayload {
  chosenTopic: string;
  chosenIndex: number;
  topics: string[];
  answerTimeSeconds: number;
  rewardAmount: number;
  startedAt: string;
  deadlineAt: string;
  question: {
    id: string;
    category: string;
    difficulty: string;
    prompt: string;
    options: string[];
    images?: MediaImageRef[];
  } | null;
}

interface SpinResult extends ActiveRecoverySessionPayload {
  resumed?: boolean;
}

const SLICE_COLORS = [
  '#43D9C5',
  '#5A8CFF',
  '#9C7BFF',
  '#28C98B',
  '#F5B942',
  '#38BDF8',
  '#A78BFA',
  '#F472B6',
];

export function RecoverySpinWheelModal({
  open,
  onClose,
  eventId,
  teamId,
  topics,
  activeSession,
  onCompleted,
}: {
  open: boolean;
  onClose: () => void;
  eventId: string;
  teamId: string;
  topics: string[];
  activeSession?: ActiveRecoverySessionPayload | null;
  onCompleted: () => void;
}) {
  const { pushToast } = useToast();
  const [spinning, setSpinning] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [spinResult, setSpinResult] = useState<SpinResult | null>(null);
  const [showQuestion, setShowQuestion] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(30);
  const [outcome, setOutcome] = useState<{ isCorrect: boolean; rewardAwarded: number } | null>(null);
  const autoTimedOutRef = useRef(false);

  // Restore any unfinished server-persisted recovery session when modal opens
  useEffect(() => {
    if (!open) return;
    if (activeSession) {
      autoTimedOutRef.current = false;
      setSpinResult(activeSession);
      setShowQuestion(true);
      setOutcome(null);
      const rem = Math.max(
        0,
        Math.ceil((new Date(activeSession.deadlineAt).getTime() - Date.now()) / 1000),
      );
      setSecondsLeft(rem);
    } else if (!spinning && !showQuestion) {
      setOutcome(null);
      setSpinResult(null);
    }
  }, [open, activeSession]);

  useEffect(() => {
    if (!open || !showQuestion || outcome || !spinResult?.deadlineAt) return;
    const tick = () => {
      const rem = Math.max(
        0,
        Math.ceil((new Date(spinResult.deadlineAt).getTime() - Date.now()) / 1000),
      );
      setSecondsLeft(rem);
      if (rem === 0 && !autoTimedOutRef.current) {
        autoTimedOutRef.current = true;
        void submitAnswer(undefined, undefined, true);
      }
    };
    tick();
    const t = setInterval(tick, 500);
    return () => clearInterval(t);
  }, [open, showQuestion, outcome, spinResult?.deadlineAt]);

  const handleSpin = async () => {
    setSpinning(true);
    autoTimedOutRef.current = false;
    try {
      const res = await apiRequest<SpinResult>(`/api/events/${eventId}/live/recovery/spin`, {
        method: 'POST',
        body: JSON.stringify({ teamId }),
      });
      setSpinResult(res);
      if (res.resumed) {
        setSpinning(false);
        setShowQuestion(true);
        setSecondsLeft(res.answerTimeSeconds);
        return;
      }
      const count = res.topics.length;
      const sliceDeg = 360 / count;
      const targetAngle = 360 * 5 + (360 - (res.chosenIndex * sliceDeg + sliceDeg / 2));
      setRotation(targetAngle);
      setSecondsLeft(res.answerTimeSeconds);
      setTimeout(() => {
        setSpinning(false);
        setShowQuestion(true);
      }, 3200);
    } catch (err) {
      setSpinning(false);
      pushToast({
        tone: 'error',
        title: 'Cannot spin recovery wheel',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const submitAnswer = async (
    selectedOption?: string,
    isCorrectOverride?: boolean,
    timedOut = false,
  ) => {
    if (!spinResult) return;
    try {
      const res = await apiRequest<{ isCorrect: boolean; rewardAwarded: number }>(
        `/api/events/${eventId}/live/recovery/answer`,
        {
          method: 'POST',
          body: JSON.stringify({
            teamId,
            questionId: spinResult.question?.id ?? null,
            selectedOption,
            isCorrect: isCorrectOverride,
            timedOut,
          }),
        },
      );
      setOutcome(res);
      if (res.isCorrect) {
        confetti({ particleCount: 70, spread: 65, origin: { y: 0.6 } });
      }
      onCompleted();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Recovery answer failed',
        message: err instanceof Error ? err.message : undefined,
      });
      onCompleted();
    }
  };

  const count = Math.max(1, topics.length);
  const sliceAngle = 360 / count;

  return (
    <Modal open={open} onClose={onClose} title="Recovery Spin Wheel" maxWidth="max-w-2xl">
      <div className="space-y-6">
        {!showQuestion ? (
          <div className="flex flex-col items-center space-y-5">
            <p className="text-xs text-text-secondary text-center">
              Spin to randomly draw 1 of {topics.length} engineering topics. Answer in 30s to earn{' '}
              <strong className="text-success">+500 credits</strong> (0 penalty if missed).
            </p>

            <div className="relative w-72 h-72 sm:w-80 sm:h-80 flex items-center justify-center">
              <div
                className="absolute -top-2 z-20 w-0 h-0 border-l-[12px] border-r-[12px] border-t-[20px] border-l-transparent border-r-transparent border-t-accent drop-shadow"
                aria-hidden="true"
              />
              <motion.svg
                viewBox="0 0 200 200"
                animate={{ rotate: rotation }}
                transition={{ duration: 3.1, ease: [0.16, 1, 0.3, 1] }}
                className="w-full h-full rounded-full border-4 border-accent/40 shadow-glow"
              >
                {topics.map((topic, idx) => {
                  const startRad = ((idx * sliceAngle - 90) * Math.PI) / 180;
                  const endRad = (((idx + 1) * sliceAngle - 90) * Math.PI) / 180;
                  const x1 = 100 + 98 * Math.cos(startRad);
                  const y1 = 100 + 98 * Math.sin(startRad);
                  const x2 = 100 + 98 * Math.cos(endRad);
                  const y2 = 100 + 98 * Math.sin(endRad);
                  const largeArc = sliceAngle > 180 ? 1 : 0;
                  const midAngle = (idx + 0.5) * sliceAngle - 90;
                  return (
                    <g key={topic}>
                      <path
                        d={`M100,100 L${x1},${y1} A98,98 0 ${largeArc},1 ${x2},${y2} Z`}
                        fill={SLICE_COLORS[idx % SLICE_COLORS.length]}
                        fillOpacity={0.85}
                        stroke="#080D1A"
                        strokeWidth={1.5}
                      />
                      <text
                        x="100"
                        y="100"
                        fill="#080D1A"
                        fontSize="6.5"
                        fontWeight="700"
                        textAnchor="middle"
                        transform={`rotate(${midAngle + 90}, 100, 100) translate(0, -64)`}
                      >
                        {topic.length > 14 ? `${topic.slice(0, 13)}…` : topic}
                      </text>
                    </g>
                  );
                })}
                <circle cx="100" cy="100" r="14" fill="#080D1A" stroke="#43D9C5" strokeWidth="3" />
              </motion.svg>
            </div>

            <Button onClick={handleSpin} disabled={spinning} loading={spinning} size="lg">
              <Sparkles className="h-4 w-4" />
              {spinning ? 'Spinning Wheel...' : 'Spin Recovery Wheel'}
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <Badge tone="accent">{spinResult?.chosenTopic}</Badge>
              <Badge tone={secondsLeft <= 10 ? 'danger' : 'warning'}>
                <Timer className="h-3.5 w-3.5" /> {secondsLeft}s remaining
              </Badge>
            </div>

            {spinResult?.question ? (
              <div className="space-y-3">
                <p className="text-base font-semibold">{spinResult.question.prompt}</p>
                {spinResult.question.images && spinResult.question.images.length > 0 && (
                  <div className="grid grid-cols-1 gap-2.5">
                    {spinResult.question.images.map((img, i) => (
                      <AuthorizedImage
                        key={img.id}
                        src={img.url}
                        alt={img.caption || `Recovery diagram ${i + 1}`}
                        fit="contain"
                        enableZoom
                        className="max-h-52 w-full rounded-xl"
                      />
                    ))}
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {spinResult.question.options.map((opt) => (
                    <Button
                      key={opt}
                      variant="outline"
                      disabled={Boolean(outcome) || secondsLeft <= 0}
                      onClick={() => submitAnswer(opt)}
                      className="justify-start text-left h-auto py-3"
                    >
                      {opt}
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-text-secondary">
                  Topic drawn: <strong>{spinResult?.chosenTopic}</strong>. Organizer can adjudicate
                  verbal recovery question below:
                </p>
                <div className="flex gap-2">
                  <Button disabled={Boolean(outcome)} onClick={() => submitAnswer(undefined, true)}>
                    Mark Correct (+{spinResult?.rewardAmount} cr)
                  </Button>
                  <Button
                    variant="danger"
                    disabled={Boolean(outcome)}
                    onClick={() => submitAnswer(undefined, false)}
                  >
                    Mark Missed (0 penalty)
                  </Button>
                </div>
              </div>
            )}

            {outcome && (
              <div
                className={`rounded-xl p-4 border text-sm font-semibold ${
                  outcome.isCorrect
                    ? 'bg-success/15 border-success/40 text-success'
                    : 'bg-bg-secondary border-border text-text-secondary'
                }`}
              >
                {outcome.isCorrect
                  ? `Recovery Successful! +${outcome.rewardAwarded} credits added to your team balance.`
                  : 'Recovery missed or expired — 0 credits deducted.'}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
