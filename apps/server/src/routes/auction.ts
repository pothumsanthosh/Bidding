import { Router } from 'express';
import { submitBidSchema } from '@auction-hub/shared';
import { z } from 'zod';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';
import {
  asyncHandler,
  createRateLimiter,
  requireAuth,
  requirePortalRole,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';
import { publishEventSync } from '../realtime/eventSync.js';
import type { RealtimeHub } from '../realtime/hub.js';
import {
  DeadlineExpiredError,
  changeEventStageRound,
  completeRoundWithBonuses,
  endActiveQuestionTurn,
  endEventFromLiveRoom,
  getFilteredLiveState,
  lockRoundBids,
  mapRoundDoc,
  pauseAuctionRound,
  pauseLiveEvent,
  processExpiredAnswerDeadline,
  processExpiredBiddingDeadline,
  resolveRecoveryAnswer,
  resumeAuctionRound,
  resumeLiveEvent,
  revealRoundAnswer,
  revealRoundBids,
  revealRoundQuestion,
  skipQuestionInRound,
  spinRecoveryWheel,
  startAuctionRound,
  submitRoundAnswer,
  submitTeamBid,
} from '../engine/auctionService.js';

const openRoundSchema = z.object({
  category: z.string().trim().min(1),
  difficulty: z.string().trim().min(1),
  questionId: z.string().optional(),
  selectionMode: z.enum(['MANUAL', 'AUTO']).optional(),
  stageRound: z.number().int().min(1).optional(),
  authorizeReuse: z.boolean().optional(),
  biddingTimeSeconds: z.number().int().min(5).max(300).optional(),
});

const changeStageSchema = z.object({
  targetStageRound: z.number().int().min(1),
  skipRemaining: z.boolean().default(false),
  confirmAction: z.literal(true, {
    errorMap: () => ({ message: 'Organizer confirmation is required to change rounds.' }),
  }),
});

const skipQuestionSchema = z.object({
  unskip: z.boolean().default(false),
  stageRound: z.number().int().min(1).optional(),
  confirmAction: z.literal(true, {
    errorMap: () => ({ message: 'Organizer confirmation is required to skip a question.' }),
  }),
});

const confirmActionSchema = z.object({
  confirmAction: z.literal(true, {
    errorMap: () => ({ message: 'Explicit organizer confirmation is required.' }),
  }),
});

const answerSchema = z.object({
  selectedOption: z.string().optional(),
  isCorrect: z.boolean().optional(),
  timedOut: z.boolean().optional(),
});

const recoveryAnswerSchema = z.object({
  teamId: z.string().min(1),
  questionId: z.string().nullable().default(null),
  selectedOption: z.string().optional(),
  isCorrect: z.boolean().optional(),
  timedOut: z.boolean().optional(),
});

export function createAuctionRouter(db: FirestoreDb, hub?: RealtimeHub) {
  const router = Router({ mergeParams: true });
  const bidLimiter = createRateLimiter({ windowMs: 10_000, maxRequests: 25 });

  const broadcast = async (eventId: string, reason: string) => {
    await publishEventSync(db, eventId, reason, hub);
  };

  router.get(
    '/state',
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      if (req.user?.platformRole === 'CREATOR') {
        res.status(403).json({
          error:
            'Platform Owner monitoring is restricted to metadata and logs via the Creator Portal.',
        });
        return;
      }
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.canView) {
        res.status(403).json({ error: 'Access denied for this private event.' });
        return;
      }

      const state = await getFilteredLiveState(db, access.event, {
        role: access.role,
        canManageQuestions: access.hasPermission('event:manage_questions'),
        canOperateAuction: access.hasPermission('event:operate_auction'),
        userId: req.user?.id,
      });

      res.json({
        ...state,
        myPermissions: access.permissions,
      });
    }),
  );

  router.post(
    '/rounds',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Only assigned event organizers can open rounds.' });
        return;
      }

      const parsed = openRoundSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid round parameters.' });
        return;
      }

      try {
        const round = await startAuctionRound(db, {
          event: access.event,
          category: parsed.data.category,
          difficulty: parsed.data.difficulty,
          questionId: parsed.data.questionId,
          selectionMode: parsed.data.selectionMode,
          stageRound: parsed.data.stageRound,
          authorizeReuse: parsed.data.authorizeReuse,
          biddingTimeSeconds: parsed.data.biddingTimeSeconds,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'EVENT_ORGANIZER',
        });
        await broadcast(eventId, 'ROUND_OPENED');
        res.status(201).json({ round });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to open round.' });
      }
    }),
  );

  router.post(
    '/rounds/:roundId/bids',
    requirePortalRole('USER'),
    bidLimiter,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:submit_bid')) {
        res.status(403).json({ error: 'Only registered Team Leads can submit official bids.' });
        return;
      }

      const parsed = submitBidSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid bid input.' });
        return;
      }

      const tmSnap = await db
        .collection(COLLECTIONS.teamMembers)
        .doc(`${eventId}_${req.user!.id}`)
        .get();
      const membership = tmSnap.exists ? tmSnap.data() : undefined;
      if (
        !membership ||
        membership.teamId !== parsed.data.teamId ||
        membership.role !== 'TEAM_LEAD'
      ) {
        res.status(403).json({ error: 'You may only submit bids for your own team as Team Lead.' });
        return;
      }

      try {
        const bid = await submitTeamBid(db, {
          event: access.event,
          roundId,
          teamId: parsed.data.teamId,
          userId: req.user!.id,
          amount: parsed.data.amount,
          isPass: parsed.data.isPass,
        });
        await broadcast(eventId, 'BID_SUBMITTED');
        res.status(201).json({ bid });
      } catch (err) {
        if (err instanceof DeadlineExpiredError) {
          const lockRes = await processExpiredBiddingDeadline(db, access.event, roundId);
          if (lockRes.processed) {
            await broadcast(eventId, 'BIDS_LOCKED');
          }
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'Bid rejected.' });
      }
    }),
  );

  router.post(
    '/rounds/:roundId/lock-bids',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Organizer auctioneer permissions required.' });
        return;
      }
      try {
        const round = await lockRoundBids(
          db,
          access.event,
          roundId,
          req.user!.id,
          access.role ?? 'EVENT_ADMIN',
        );
        await broadcast(eventId, 'BIDS_LOCKED');
        res.json({ round });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to lock bids.' });
      }
    }),
  );

  router.post(
    '/rounds/:roundId/reveal-bids',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Organizer auctioneer permissions required.' });
        return;
      }
      try {
        const round = await revealRoundBids(
          db,
          access.event,
          roundId,
          req.user!.id,
          access.role ?? 'EVENT_ADMIN',
        );
        await broadcast(eventId, 'BIDS_REVEALED');
        res.json({ round });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to reveal bids.' });
      }
    }),
  );

  router.post(
    '/rounds/:roundId/reveal-question',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Auctioneer permissions required.' });
        return;
      }
      try {
        const round = await revealRoundQuestion(
          db,
          access.event,
          roundId,
          req.user!.id,
          access.role ?? 'EVENT_ADMIN',
        );
        await broadcast(eventId, 'QUESTION_REVEALED');
        res.json({ round });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to reveal question.' });
      }
    }),
  );

  router.post(
    '/rounds/:roundId/answer',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      const parsed = answerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid answer payload.' });
        return;
      }

      const isOperator =
        req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:operate_auction');
      if (!isOperator) {
        if (
          req.user!.platformRole !== 'USER' ||
          !access.hasPermission('event:submit_bid') ||
          parsed.data.isCorrect !== undefined
        ) {
          res.status(403).json({
            error: 'Only the active answering Team Lead or assigned Organizer can answer.',
          });
          return;
        }
        const [roundSnap, tmSnap] = await Promise.all([
          db.collection(COLLECTIONS.auctionRounds).doc(roundId).get(),
          db.collection(COLLECTIONS.teamMembers).doc(`${eventId}_${req.user!.id}`).get(),
        ]);
        const roundObj =
          roundSnap.exists && roundSnap.data()?.eventId === eventId
            ? mapRoundDoc(roundSnap.data()!, roundSnap.id)
            : null;
        const membership = tmSnap.exists ? tmSnap.data() : undefined;
        const activeTeam = roundObj
          ? roundObj.rankedBidders[roundObj.activeAttemptIndex]
          : undefined;
        if (
          !membership ||
          membership.role !== 'TEAM_LEAD' ||
          !activeTeam ||
          activeTeam.teamId !== membership.teamId
        ) {
          res.status(403).json({ error: 'It is not your team’s answering turn.' });
          return;
        }
      }

      try {
        const round = await submitRoundAnswer(db, {
          event: access.event,
          roundId,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'TEAM_LEAD',
          selectedOption: parsed.data.selectedOption,
          isCorrectOverride: parsed.data.isCorrect,
          timedOut: parsed.data.timedOut,
        });
        await broadcast(eventId, 'ANSWER_RESOLVED');
        res.json({ round });
      } catch (err) {
        if (err instanceof DeadlineExpiredError) {
          await broadcast(eventId, 'ANSWER_TIMEOUT');
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'Answer failed.' });
      }
    }),
  );

  router.post(
    '/rounds/:roundId/check-timeout',
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.canView) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      const bidResult = await processExpiredBiddingDeadline(db, access.event, roundId);
      if (bidResult.processed) {
        await broadcast(eventId, 'BIDS_LOCKED');
        res.json(bidResult);
        return;
      }
      const result = await processExpiredAnswerDeadline(db, access.event, roundId);
      if (result.processed) {
        await broadcast(eventId, 'ANSWER_TIMEOUT');
      }
      res.json(result);
    }),
  );

  router.post(
    '/rounds/:roundId/reveal-answer',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Auctioneer permissions required.' });
        return;
      }
      try {
        const round = await revealRoundAnswer(
          db,
          access.event,
          roundId,
          req.user!.id,
          access.role ?? 'EVENT_ADMIN',
        );
        await broadcast(eventId, 'ANSWER_REVEALED');
        res.json({ round });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to reveal answer.' });
      }
    }),
  );

  router.post(
    '/rounds/:roundId/complete-round',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Auctioneer permissions required.' });
        return;
      }
      try {
        const result = await completeRoundWithBonuses(
          db,
          access.event,
          roundId,
          req.user!.id,
          access.role ?? 'EVENT_ADMIN',
        );
        await broadcast(eventId, 'ROUND_COMPLETED');
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to complete round.' });
      }
    }),
  );

  router.post(
    '/pause',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Auctioneer permissions required.' });
        return;
      }
      try {
        const result = await pauseLiveEvent(db, {
          event: access.event,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'EVENT_ORGANIZER',
        });
        await broadcast(eventId, 'EVENT_PAUSED');
        res.json({ ok: true, ...result });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to pause auction.' });
      }
    }),
  );

  router.post(
    '/resume',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Auctioneer permissions required.' });
        return;
      }
      try {
        const result = await resumeLiveEvent(db, {
          event: access.event,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'EVENT_ORGANIZER',
        });
        await broadcast(eventId, 'EVENT_RESUMED');
        res.json({ ok: true, ...result });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to resume auction.' });
      }
    }),
  );

  router.post(
    '/rounds/:roundId/pause',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Auctioneer permissions required.' });
        return;
      }
      try {
        const round = await pauseAuctionRound(
          db,
          access.event,
          roundId,
          req.user!.id,
          access.role ?? 'EVENT_ADMIN',
        );
        await broadcast(eventId, 'ROUND_PAUSED');
        res.json({ ok: true, round });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to pause round.' });
      }
    }),
  );

  router.post(
    '/rounds/:roundId/resume',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Auctioneer permissions required.' });
        return;
      }
      try {
        const round = await resumeAuctionRound(
          db,
          access.event,
          roundId,
          req.user!.id,
          access.role ?? 'EVENT_ADMIN',
        );
        await broadcast(eventId, 'ROUND_RESUMED');
        res.json({ ok: true, round });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to resume round.' });
      }
    }),
  );

  router.post(
    '/rounds/:roundId/end-turn',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const roundId = String(req.params.roundId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Auctioneer permissions required.' });
        return;
      }
      const parsed = confirmActionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Confirmation required.' });
        return;
      }
      try {
        const round = await endActiveQuestionTurn(db, {
          event: access.event,
          roundId,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'EVENT_ORGANIZER',
        });
        await broadcast(eventId, 'ROUND_ENDED_MANUALLY');
        res.json({ ok: true, round });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to end current round turn.',
        });
      }
    }),
  );

  router.post(
    '/stage',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Only authorized organizers can switch rounds.' });
        return;
      }
      const parsed = changeStageSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid stage transition.' });
        return;
      }
      try {
        const result = await changeEventStageRound(db, {
          event: access.event,
          targetStageRound: parsed.data.targetStageRound,
          skipRemaining: parsed.data.skipRemaining,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'EVENT_ORGANIZER',
        });
        await broadcast(eventId, 'STAGE_CHANGED');
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to switch round.' });
      }
    }),
  );

  router.post(
    '/questions/:questionId/skip',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const questionId = String(req.params.questionId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Only authorized organizers can skip or restore questions.' });
        return;
      }
      const parsed = skipQuestionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Confirmation required.' });
        return;
      }
      try {
        const result = await skipQuestionInRound(db, {
          event: access.event,
          questionId,
          unskip: parsed.data.unskip,
          stageRound: parsed.data.stageRound,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'EVENT_ORGANIZER',
        });
        await broadcast(eventId, 'QUESTION_SKIPPED');
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update question status.' });
      }
    }),
  );

  router.post(
    '/end-event',
    requirePortalRole('ORGANIZER'),
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access || !access.hasPermission('event:operate_auction')) {
        res.status(403).json({ error: 'Only authorized organizers can end the event.' });
        return;
      }
      const parsed = confirmActionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Confirmation required.' });
        return;
      }
      try {
        const result = await endEventFromLiveRoom(db, {
          event: access.event,
          actorUserId: req.user!.id,
          actorRole: access.role ?? 'EVENT_ORGANIZER',
        });
        await broadcast(eventId, 'EVENT_ENDED');
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to end event.' });
      }
    }),
  );

  router.post(
    '/recovery/spin',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      const teamId = String((req.body as { teamId?: string }).teamId ?? '');
      const isOperator =
        req.user!.platformRole === 'ORGANIZER' && access.hasPermission('event:operate_auction');
      if (!isOperator) {
        const tmSnap = await db
          .collection(COLLECTIONS.teamMembers)
          .doc(`${eventId}_${req.user!.id}`)
          .get();
        const membership = tmSnap.exists ? tmSnap.data() : undefined;
        if (
          req.user!.platformRole !== 'USER' ||
          !membership ||
          membership.teamId !== teamId ||
          membership.role !== 'TEAM_LEAD'
        ) {
          res.status(403).json({
            error: 'Only the eligible Team Lead or assigned Organizer can activate recovery.',
          });
          return;
        }
      }

      try {
        const result = await spinRecoveryWheel(db, access.event, teamId, req.user!.id);
        await broadcast(eventId, 'RECOVERY_SPUN');
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Recovery spin failed.' });
      }
    }),
  );

  router.post(
    '/recovery/answer',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      const parsed = recoveryAnswerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid recovery answer.' });
        return;
      }

      try {
        const result = await resolveRecoveryAnswer(db, {
          event: access.event,
          teamId: parsed.data.teamId,
          questionId: parsed.data.questionId,
          selectedOption: parsed.data.selectedOption,
          isCorrectOverride: access.hasPermission('event:operate_auction')
            ? parsed.data.isCorrect
            : undefined,
          timedOut: parsed.data.timedOut,
          actorUserId: req.user!.id,
        });
        await broadcast(eventId, 'RECOVERY_RESOLVED');
        res.json(result);
      } catch (err) {
        if (err instanceof DeadlineExpiredError) {
          await broadcast(eventId, 'RECOVERY_EXPIRED');
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'Recovery answer failed.' });
      }
    }),
  );

  return router;
}
