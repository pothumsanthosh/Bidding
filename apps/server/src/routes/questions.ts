import crypto from 'node:crypto';
import { Router } from 'express';
import { createQuestionSchema } from '@auction-hub/shared';
import { z } from 'zod';
import {
  COLLECTIONS,
  commitChunkedBatch,
  type FirestoreDb,
  type FirestoreDocRef,
} from '../db/firestoreTypes.js';
import { asyncHandler, requireAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';
import { insertElectronicAuction40Pack } from '../data/electronicAuction40.js';
import { logEventActivity } from './events.js';

const bulkImportSchema = z.object({
  questions: z.array(createQuestionSchema).min(1).max(200),
});

async function bindQuestionMedia(
  db: FirestoreDb,
  eventId: string,
  questionId: string,
  userId: string,
  images: Array<{ id?: string }> = [],
) {
  await Promise.all(
    images
      .filter((img) => typeof img.id === 'string' && img.id)
      .map(async (img) => {
        const ref = db.collection(COLLECTIONS.mediaAssets).doc(img.id!);
        const snap = await ref.get();
        if (snap.exists && snap.data()?.ownerUserId === userId) {
          await ref.update({ eventId, questionId });
        }
      }),
  );
}

export function createQuestionsRouter(db: FirestoreDb, mediaDir?: string) {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:manage_questions')) {
        res.status(403).json({
          error: 'Question bank access is restricted to event organizers and authorized question admins.',
        });
        return;
      }

      const snap = await db
        .collection(COLLECTIONS.questions)
        .where('eventId', '==', eventId)
        .get();

      const questions = snap.docs
        .map((doc) => {
          const r = doc.data()!;
          const rawOpts = r.options ?? r.options_json;
          const options = (
            Array.isArray(rawOpts) ? rawOpts : rawOpts ? JSON.parse(String(rawOpts)) : []
          ) as string[];
          const rawImgs = r.images ?? r.images_json;
          const images = Array.isArray(rawImgs)
            ? rawImgs
            : rawImgs
              ? JSON.parse(String(rawImgs))
              : [];

          return {
            id: doc.id,
            eventId: String(r.eventId ?? eventId),
            category: String(r.category ?? ''),
            difficulty: String(r.difficulty ?? 'MEDIUM'),
            questionType: (r.questionType || r.question_type || 'MCQ') as
              | 'MCQ'
              | 'NUMERICAL'
              | 'DESCRIPTIVE',
            prompt: String(r.prompt ?? ''),
            options,
            correctAnswer: String(r.correctAnswer ?? r.correct_answer ?? ''),
            explanation: (r.explanation ?? null) as string | null,
            images,
            usedInRoundId: (r.usedInRoundId ?? r.used_in_round_id ?? null) as string | null,
            skippedAt: (r.skippedAt ?? r.skipped_at ?? null) as string | null,
            skippedInStage: (r.skippedInStage ?? r.skipped_in_stage ?? null) as number | null,
            isRecoveryPool: Boolean(r.isRecoveryPool ?? r.is_recovery_pool),
            createdAt: String(r.createdAt ?? r.created_at ?? ''),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({ questions });
    }),
  );

  router.post(
    '/',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:manage_questions')) {
        res.status(403).json({ error: 'Unauthorized to manage questions.' });
        return;
      }

      const parsed = createQuestionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid question payload.' });
        return;
      }

      const id = `q_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      const d = parsed.data;

      await db.collection(COLLECTIONS.questions).doc(id).set({
        id,
        eventId,
        category: d.category,
        difficulty: d.difficulty,
        questionType: d.questionType,
        prompt: d.prompt,
        options: d.options,
        correctAnswer: d.correctAnswer,
        explanation: d.explanation ?? null,
        images: d.images ?? [],
        usedInRoundId: null,
        skippedAt: null,
        skippedInStage: null,
        isRecoveryPool: Boolean(d.isRecoveryPool),
        createdAt: now,
      });

      await bindQuestionMedia(db, eventId, id, req.user!.id, d.images ?? []);

      await logEventActivity(
        db,
        eventId,
        req.user!.id,
        access.role ?? 'EVENT_ADMIN',
        'QUESTION_CREATED',
        `Added ${d.difficulty} question in ${d.category}.`,
      );

      res.status(201).json({
        question: {
          id,
          eventId,
          ...d,
          usedInRoundId: null,
          createdAt: now,
        },
      });
    }),
  );

  router.post(
    '/bulk',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:manage_questions')) {
        res.status(403).json({ error: 'Unauthorized to import questions.' });
        return;
      }

      const parsed = bulkImportSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid bulk payload.' });
        return;
      }

      const now = new Date().toISOString();
      const ops: Array<{ kind: 'set'; ref: FirestoreDocRef; data: Record<string, unknown> }> = [];
      for (const q of parsed.data.questions) {
        const qId = `q_${crypto.randomUUID()}`;
        ops.push({
          kind: 'set',
          ref: db.collection(COLLECTIONS.questions).doc(qId),
          data: {
            id: qId,
            eventId,
            category: q.category,
            difficulty: q.difficulty,
            questionType: q.questionType,
            prompt: q.prompt,
            options: q.options,
            correctAnswer: q.correctAnswer,
            explanation: q.explanation ?? null,
            images: q.images ?? [],
            usedInRoundId: null,
            skippedAt: null,
            skippedInStage: null,
            isRecoveryPool: Boolean(q.isRecoveryPool),
            createdAt: now,
          },
        });
      }
      await commitChunkedBatch(db, ops);

      await logEventActivity(
        db,
        eventId,
        req.user!.id,
        access.role ?? 'EVENT_ADMIN',
        'QUESTIONS_IMPORTED',
        `Imported ${parsed.data.questions.length} questions into Question Bank.`,
      );

      res.status(201).json({ ok: true, count: parsed.data.questions.length });
    }),
  );

  router.post(
    '/import-electronic-pack',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:manage_questions')) {
        res.status(403).json({ error: 'Unauthorized to import questions.' });
        return;
      }

      const qSnap = await db
        .collection(COLLECTIONS.questions)
        .where('eventId', '==', eventId)
        .get();
      const existingCount = qSnap.docs.filter((d) => !d.data()?.isRecoveryPool).length;
      if (existingCount >= 40) {
        res.status(201).json({ ok: true, insertedCount: 0, alreadyPopulated: true });
        return;
      }

      const inserted = await insertElectronicAuction40Pack(db, {
        eventId,
        ownerUserId: req.user!.id,
        mediaDir,
        useFixedQuestionIds: false,
        includeRecoveryPool: true,
      });

      if (inserted.insertedCount > 0) {
        await logEventActivity(
          db,
          eventId,
          req.user!.id,
          access.role ?? 'EVENT_ADMIN',
          'QUESTIONS_IMPORTED',
          `Imported official 40-question Electronic Auction ECE pack (${inserted.insertedCount} questions + technical diagrams).`,
        );
      }

      res.status(201).json({ ok: true, insertedCount: inserted.insertedCount, alreadyPopulated: false });
    }),
  );

  router.patch(
    '/:questionId',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const questionId = String(req.params.questionId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:manage_questions')) {
        res.status(403).json({ error: 'Unauthorized to edit questions.' });
        return;
      }

      const qRef = db.collection(COLLECTIONS.questions).doc(questionId);
      const qSnap = await qRef.get();
      const existing = qSnap.data();
      if (!qSnap.exists || !existing || existing.eventId !== eventId) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }
      if (existing.usedInRoundId) {
        res.status(400).json({ error: 'Used auction questions cannot be modified after play.' });
        return;
      }

      const parsed = createQuestionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid question data.' });
        return;
      }

      const d = parsed.data;
      await qRef.update({
        category: d.category,
        difficulty: d.difficulty,
        questionType: d.questionType,
        prompt: d.prompt,
        options: d.options,
        correctAnswer: d.correctAnswer,
        explanation: d.explanation ?? null,
        images: d.images ?? [],
        isRecoveryPool: Boolean(d.isRecoveryPool),
      });

      await bindQuestionMedia(db, eventId, questionId, req.user!.id, d.images ?? []);
      res.json({ ok: true });
    }),
  );

  router.delete(
    '/:questionId',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res) => {
      const eventId = String(req.params.eventId);
      const questionId = String(req.params.questionId);
      const access = await getEventAccess(db, eventId, req.user);
      if (!access) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }
      if (!access.hasPermission('event:manage_questions')) {
        res.status(403).json({ error: 'Unauthorized to delete questions.' });
        return;
      }

      const qRef = db.collection(COLLECTIONS.questions).doc(questionId);
      const qSnap = await qRef.get();
      const qData = qSnap.data();
      if (!qSnap.exists || !qData || qData.eventId !== eventId) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }
      if (qData.usedInRoundId) {
        res.status(400).json({ error: 'Cannot delete a question already used in a completed round.' });
        return;
      }

      await qRef.delete();
      res.json({ ok: true });
    }),
  );

  return router;
}
