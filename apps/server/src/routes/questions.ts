import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { createQuestionSchema } from '@auction-hub/shared';
import { z } from 'zod';
import { queryAll, queryOne, runInTransaction } from '../db/schema.js';
import { requireAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';
import { insertElectronicAuction40Pack } from '../data/electronicAuction40.js';
import { logEventActivity } from './events.js';

const bulkImportSchema = z.object({
  questions: z.array(createQuestionSchema).min(1).max(200),
});

export function createQuestionsRouter(db: DatabaseSync, mediaDir?: string) {
  const router = Router({ mergeParams: true });

  router.get('/', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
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

    const rows = queryAll<{
      id: string;
      eventId: string;
      category: string;
      difficulty: string;
      questionType: string;
      prompt: string;
      optionsJson: string;
      correctAnswer: string;
      explanation: string | null;
      imagesJson: string;
      usedInRoundId: string | null;
      skippedAt: string | null;
      skippedInStage: number | null;
      isRecoveryPool: number;
      createdAt: string;
    }>(
      db,
      `SELECT id, event_id as eventId, category, difficulty, question_type as questionType, prompt,
              options_json as optionsJson, correct_answer as correctAnswer, explanation,
              images_json as imagesJson, used_in_round_id as usedInRoundId,
              skipped_at as skippedAt, skipped_in_stage as skippedInStage,
              is_recovery_pool as isRecoveryPool, created_at as createdAt
       FROM questions WHERE event_id = ? ORDER BY created_at DESC`,
      eventId,
    );

    res.json({
      questions: rows.map((r) => ({
        id: r.id,
        eventId: r.eventId,
        category: r.category,
        difficulty: r.difficulty,
        questionType: (r.questionType || 'MCQ') as 'MCQ' | 'NUMERICAL' | 'DESCRIPTIVE',
        prompt: r.prompt,
        options: JSON.parse(r.optionsJson || '[]') as string[],
        correctAnswer: r.correctAnswer,
        explanation: r.explanation,
        images: JSON.parse(r.imagesJson || '[]'),
        usedInRoundId: r.usedInRoundId,
        skippedAt: r.skippedAt ?? null,
        skippedInStage: r.skippedInStage ?? null,
        isRecoveryPool: Boolean(r.isRecoveryPool),
        createdAt: r.createdAt,
      })),
    });
  });

  router.post('/', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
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

    db.prepare(
      `INSERT INTO questions (
        id, event_id, category, difficulty, question_type, prompt, options_json,
        correct_answer, explanation, images_json, is_recovery_pool, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      eventId,
      d.category,
      d.difficulty,
      d.questionType,
      d.prompt,
      JSON.stringify(d.options),
      d.correctAnswer,
      d.explanation ?? null,
      JSON.stringify(d.images ?? []),
      d.isRecoveryPool ? 1 : 0,
      now,
    );

    for (const img of d.images ?? []) {
      db.prepare(
        `UPDATE media_assets SET event_id = ?, question_id = ? WHERE id = ? AND owner_user_id = ?`,
      ).run(eventId, id, img.id, req.user!.id);
    }

    logEventActivity(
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
  });

  router.post('/bulk', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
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
    runInTransaction(db, () => {
      const stmt = db.prepare(
        `INSERT INTO questions (
          id, event_id, category, difficulty, question_type, prompt, options_json,
          correct_answer, explanation, images_json, is_recovery_pool, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const q of parsed.data.questions) {
        const qId = `q_${crypto.randomUUID()}`;
        stmt.run(
          qId,
          eventId,
          q.category,
          q.difficulty,
          q.questionType,
          q.prompt,
          JSON.stringify(q.options),
          q.correctAnswer,
          q.explanation ?? null,
          JSON.stringify(q.images ?? []),
          q.isRecoveryPool ? 1 : 0,
          now,
        );
      }
      logEventActivity(
        db,
        eventId,
        req.user!.id,
        access.role ?? 'EVENT_ADMIN',
        'QUESTIONS_IMPORTED',
        `Imported ${parsed.data.questions.length} questions into Question Bank.`,
      );
    });

    res.status(201).json({ ok: true, count: parsed.data.questions.length });
  });

  router.post('/import-electronic-pack', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (!access.hasPermission('event:manage_questions')) {
      res.status(403).json({ error: 'Unauthorized to import questions.' });
      return;
    }

    const result = runInTransaction(db, () => {
      const existingCount = (
        db
          .prepare(`SELECT COUNT(*) as cnt FROM questions WHERE event_id = ? AND is_recovery_pool = 0`)
          .get(eventId) as { cnt: number }
      ).cnt;
      if (existingCount >= 40) {
        return { insertedCount: 0, alreadyPopulated: true };
      }
      const inserted = insertElectronicAuction40Pack(db, {
        eventId,
        ownerUserId: req.user!.id,
        mediaDir,
        useFixedQuestionIds: false,
        includeRecoveryPool: true,
      });
      if (inserted.insertedCount > 0) {
        logEventActivity(
          db,
          eventId,
          req.user!.id,
          access.role ?? 'EVENT_ADMIN',
          'QUESTIONS_IMPORTED',
          `Imported official 40-question Electronic Auction ECE pack (${inserted.insertedCount} questions + technical diagrams).`,
        );
      }
      return { insertedCount: inserted.insertedCount, alreadyPopulated: false };
    });

    res.status(201).json({ ok: true, ...result });
  });

  router.patch('/:questionId', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const questionId = String(req.params.questionId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (!access.hasPermission('event:manage_questions')) {
      res.status(403).json({ error: 'Unauthorized to edit questions.' });
      return;
    }

    const existing = queryOne<{ id: string; used_in_round_id: string | null }>(
      db,
      `SELECT id, used_in_round_id FROM questions WHERE id = ? AND event_id = ?`,
      questionId,
      eventId,
    );
    if (!existing) {
      res.status(404).json({ error: 'Question not found.' });
      return;
    }
    if (existing.used_in_round_id) {
      res.status(400).json({ error: 'Used auction questions cannot be modified after play.' });
      return;
    }

    const parsed = createQuestionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid question data.' });
      return;
    }

    const d = parsed.data;
    db.prepare(
      `UPDATE questions
       SET category = ?, difficulty = ?, question_type = ?, prompt = ?, options_json = ?,
           correct_answer = ?, explanation = ?, images_json = ?, is_recovery_pool = ?
       WHERE id = ?`,
    ).run(
      d.category,
      d.difficulty,
      d.questionType,
      d.prompt,
      JSON.stringify(d.options),
      d.correctAnswer,
      d.explanation ?? null,
      JSON.stringify(d.images ?? []),
      d.isRecoveryPool ? 1 : 0,
      questionId,
    );

    for (const img of d.images ?? []) {
      db.prepare(
        `UPDATE media_assets SET event_id = ?, question_id = ? WHERE id = ? AND owner_user_id = ?`,
      ).run(eventId, questionId, img.id, req.user!.id);
    }

    res.json({ ok: true });
  });

  router.delete('/:questionId', requireAuth, (req: AuthenticatedRequest, res) => {
    const eventId = String(req.params.eventId);
    const questionId = String(req.params.questionId);
    const access = getEventAccess(db, eventId, req.user);
    if (!access) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    if (!access.hasPermission('event:manage_questions')) {
      res.status(403).json({ error: 'Unauthorized to delete questions.' });
      return;
    }

    const q = queryOne<{ id: string; used_in_round_id: string | null }>(
      db,
      `SELECT id, used_in_round_id FROM questions WHERE id = ? AND event_id = ?`,
      questionId,
      eventId,
    );
    if (!q) {
      res.status(404).json({ error: 'Question not found.' });
      return;
    }
    if (q.used_in_round_id) {
      res.status(400).json({ error: 'Cannot delete a question already used in a completed round.' });
      return;
    }

    db.prepare(`DELETE FROM questions WHERE id = ?`).run(questionId);
    res.json({ ok: true });
  });

  return router;
}
