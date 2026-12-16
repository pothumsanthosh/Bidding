import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Eye, FileQuestion, Pencil, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import type { EventRecord, MediaImageRef, Question, QuestionType } from '@auction-hub/shared';
import { apiRequest } from '../lib/api';
import { getPortalHome } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Badge, Button, Card, EmptyState, Input, Modal, Select, useToast } from '../components/ui/Primitives';
import { MultiImageUploader } from '../components/media/MultiImageUploader';
import { AuthorizedImage } from '../components/media/AuthorizedImage';

export function QuestionBankPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();

  const [event, setEvent] = useState<EventRecord | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [filterCat, setFilterCat] = useState('ALL');
  const [filterDiff, setFilterDiff] = useState('ALL');

  const [category, setCategory] = useState('');
  const [difficulty, setDifficulty] = useState('EASY');
  const [questionType, setQuestionType] = useState<QuestionType>('MCQ');
  const [prompt, setPrompt] = useState('');
  const [optionsText, setOptionsText] = useState('Option A\nOption B\nOption C\nOption D');
  const [correctAnswer, setCorrectAnswer] = useState('Option A');
  const [explanation, setExplanation] = useState('');
  const [images, setImages] = useState<MediaImageRef[]>([]);
  const [isRecoveryPool, setIsRecoveryPool] = useState(false);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkJson, setBulkJson] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [importingPack, setImportingPack] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAll = async () => {
    if (!eventId) return;
    try {
      const evtRes = await apiRequest<{ event: EventRecord }>(`/api/events/${eventId}`);
      setEvent(evtRes.event);
      if (!category && evtRes.event.config.categories[0]) {
        setCategory(evtRes.event.config.categories[0]);
      }
      if (evtRes.event.config.levels[0]) {
        setDifficulty(evtRes.event.config.levels[0].key);
      }
      const qRes = await apiRequest<{ questions: Question[] }>(`/api/events/${eventId}/questions`);
      setQuestions(qRes.questions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load question bank');
    }
  };

  useEffect(() => {
    void loadAll();
  }, [eventId]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventId) return;
    const options =
      questionType === 'MCQ'
        ? optionsText
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    try {
      if (editingId) {
        await apiRequest(`/api/events/${eventId}/questions/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            category: category || 'General',
            difficulty,
            questionType,
            prompt,
            options,
            correctAnswer,
            explanation: explanation.trim() || null,
            images,
            isRecoveryPool,
          }),
        });
        setEditingId(null);
        pushToast({ tone: 'success', title: 'Question updated' });
      } else {
        await apiRequest(`/api/events/${eventId}/questions`, {
          method: 'POST',
          body: JSON.stringify({
            category: category || 'General',
            difficulty,
            questionType,
            prompt,
            options,
            correctAnswer,
            explanation: explanation.trim() || null,
            images,
            isRecoveryPool,
          }),
        });
        pushToast({ tone: 'success', title: 'Question added to secure bank' });
      }
      setPrompt('');
      setExplanation('');
      setImages([]);
      void loadAll();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: editingId ? 'Could not update question' : 'Could not add question',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleImportElectronicPack = async () => {
    if (!eventId) return;
    setImportingPack(true);
    try {
      const res = await apiRequest<{ insertedCount: number; alreadyPopulated?: boolean }>(
        `/api/events/${eventId}/questions/import-electronic-pack`,
        { method: 'POST' },
      );
      pushToast({
        tone: 'success',
        title: res.alreadyPopulated
          ? '40-question bank already loaded'
          : `Imported ${res.insertedCount} official Electronic Auction questions`,
      });
      void loadAll();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Import failed',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setImportingPack(false);
    }
  };

  const startEditing = (q: Question) => {
    setEditingId(q.id);
    setCategory(q.category);
    setDifficulty(q.difficulty);
    setQuestionType(q.questionType ?? 'MCQ');
    setPrompt(q.prompt);
    setOptionsText(q.options?.length ? q.options.join('\n') : 'Option A\nOption B\nOption C\nOption D');
    setCorrectAnswer(q.correctAnswer);
    setExplanation(q.explanation ?? '');
    setImages(q.images ?? []);
    setIsRecoveryPool(Boolean(q.isRecoveryPool));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBulkImport = async () => {
    if (!eventId) return;
    try {
      const parsed = JSON.parse(bulkJson);
      const list = Array.isArray(parsed) ? parsed : parsed.questions;
      await apiRequest(`/api/events/${eventId}/questions/bulk`, {
        method: 'POST',
        body: JSON.stringify({ questions: list }),
      });
      setBulkOpen(false);
      setBulkJson('');
      pushToast({ tone: 'success', title: 'Bulk questions imported' });
      void loadAll();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Invalid JSON or import failed',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  if (error) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-3">
          <p className="text-danger text-sm">{error}</p>
          <Link to={getPortalHome(user?.platformRole)}>
            <Button size="sm">Back to Dashboard</Button>
          </Link>
        </Card>
      </AppShell>
    );
  }

  const filtered = questions.filter((q) => {
    if (filterCat !== 'ALL' && q.category !== filterCat) return false;
    if (filterDiff !== 'ALL' && q.difficulty !== filterDiff) return false;
    return true;
  });

  return (
    <AppShell userSummary={user}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <Badge tone="accent">CONFIDENTIAL ORGANIZER BANK</Badge>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
              Question Bank {event ? `— ${event.name}` : ''}
            </h1>
            <p className="text-xs text-text-secondary">
              Questions stay hidden from teams and spectators until revealed in the live auction room.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            {questions.filter((q) => !q.isRecoveryPool).length < 40 && (
              <Button
                variant="secondary"
                size="sm"
                className="whitespace-nowrap"
                loading={importingPack}
                onClick={handleImportElectronicPack}
              >
                <Sparkles className="h-4 w-4" /> Import 40-Q ECE Pack
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              className="whitespace-nowrap"
              onClick={() => setBulkOpen(true)}
            >
              <Upload className="h-4 w-4" /> Bulk JSON Import
            </Button>
            <Link
              to={`/organizer/events/${eventId}/config`}
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg border border-border text-text-primary hover:border-accent/60 hover:bg-elevated/60 transition whitespace-nowrap"
            >
              Config & QR
            </Link>
            <Link
              to={`/organizer/events/${eventId}/live`}
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg bg-accent text-[#041117] font-semibold hover:brightness-110 shadow-glow transition whitespace-nowrap"
            >
              Live Auction Room
            </Link>
          </div>
        </div>

        <Card highlighted className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold flex items-center gap-2">
              {editingId ? <Pencil className="h-5 w-5 text-accent" /> : <Plus className="h-5 w-5 text-accent" />}
              {editingId ? 'Edit Question' : 'Add Question'}
            </h2>
            {editingId && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setEditingId(null);
                  setPrompt('');
                  setExplanation('');
                  setImages([]);
                }}
              >
                Cancel Edit
              </Button>
            )}
          </div>
          <form onSubmit={handleAdd} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Select
              label="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {(event?.config.categories ?? ['General']).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
            <Select
              label="Difficulty Level"
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value)}
            >
              {(event?.config.levels ?? [{ key: 'EASY', label: 'Easy' }]).map((l) => (
                <option key={l.key} value={l.key}>
                  {l.label} ({l.key})
                </option>
              ))}
            </Select>
            <Select
              label="Question Format"
              value={questionType}
              onChange={(e) => setQuestionType(e.target.value as QuestionType)}
            >
              <option value="MCQ">Multiple Choice (MCQ)</option>
              <option value="NUMERICAL">Numerical Calculation</option>
              <option value="DESCRIPTIVE">Descriptive / Technical Explanation</option>
            </Select>
            <label className="md:col-span-2 block space-y-1.5">
              <span className="text-xs font-medium text-text-secondary">Question Prompt *</span>
              <textarea
                rows={2}
                required
                className="w-full rounded-xl bg-bg-secondary border border-border px-3.5 py-2.5 text-sm"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </label>
            <div className="md:col-span-2">
              <MultiImageUploader
                label="Question Diagrams, Waveforms & Circuit Schematics"
                hint="Upload circuit diagrams, waveforms, schematics, or technical illustrations (JPG, PNG, WebP up to 5 MB)"
                kind="QUESTION_IMAGE"
                eventId={eventId}
                items={images}
                onChange={setImages}
                maxImages={6}
              />
            </div>
            {questionType === 'MCQ' && (
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-text-secondary">
                  Answer Options (One per line)
                </span>
                <textarea
                  rows={4}
                  required
                  className="w-full rounded-xl bg-bg-secondary border border-border px-3.5 py-2.5 text-sm font-mono"
                  value={optionsText}
                  onChange={(e) => setOptionsText(e.target.value)}
                />
              </label>
            )}
            <div className={questionType === 'MCQ' ? 'space-y-3' : 'md:col-span-2 space-y-3'}>
              <Input
                label={
                  questionType === 'NUMERICAL'
                    ? 'Exact Numerical Answer *'
                    : questionType === 'DESCRIPTIVE'
                      ? 'Official Expected Answer Key *'
                      : 'Exact Correct Answer *'
                }
                required
                value={correctAnswer}
                onChange={(e) => setCorrectAnswer(e.target.value)}
              />
              <Input
                label="Explanation (Optional)"
                value={explanation}
                onChange={(e) => setExplanation(e.target.value)}
              />
              <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={isRecoveryPool}
                  onChange={(e) => setIsRecoveryPool(e.target.checked)}
                />
                Include in Recovery Spin Wheel Question Pool
              </label>
            </div>
            <div className="md:col-span-2 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setPreviewOpen(true)}
                disabled={!prompt.trim() && images.length === 0}
              >
                <Eye className="h-4 w-4" /> Preview Question
              </Button>
              <Button type="submit">{editingId ? 'Save Question Changes' : 'Add Question'}</Button>
            </div>
          </form>
        </Card>

        {/* Filters & List */}
        <div className="flex flex-wrap gap-3 items-center justify-between">
          <div className="flex gap-2">
            <Select value={filterCat} onChange={(e) => setFilterCat(e.target.value)}>
              <option value="ALL">All Categories</option>
              {(event?.config.categories ?? []).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
            <Select value={filterDiff} onChange={(e) => setFilterDiff(e.target.value)}>
              <option value="ALL">All Levels</option>
              {(event?.config.levels ?? []).map((l) => (
                <option key={l.key} value={l.key}>
                  {l.label}
                </option>
              ))}
            </Select>
          </div>
          <span className="text-xs text-text-secondary">
            {filtered.length} {filtered.length === 1 ? 'question' : 'questions'} shown
          </span>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={<FileQuestion className="h-6 w-6" />}
            title="No Questions Match Filters"
            description="Add questions above or import a JSON batch to build your auction rounds."
          />
        ) : (
          <div className="space-y-3">
            {filtered.map((q) => (
              <Card key={q.id} className="space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge tone="accent">{q.category}</Badge>
                    <Badge tone="violet">{q.difficulty}</Badge>
                    <Badge tone="neutral">{q.questionType ?? 'MCQ'}</Badge>
                    {q.isRecoveryPool && <Badge tone="warning">Recovery Pool</Badge>}
                    {q.usedInRoundId && <Badge tone="neutral">Used in Round</Badge>}
                  </div>
                  {!q.usedInRoundId && (
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label="Edit question"
                        onClick={() => startEditing(q)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        aria-label="Delete question"
                        onClick={async () => {
                          await apiRequest(`/api/events/${eventId}/questions/${q.id}`, {
                            method: 'DELETE',
                          });
                          void loadAll();
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
                <p className="font-medium text-sm">{q.prompt}</p>
                {q.images && q.images.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 pt-1">
                    {q.images.map((img, i) => (
                      <div key={img.id} className="rounded-xl bg-bg-secondary p-2 border border-border space-y-1">
                        <AuthorizedImage
                          src={img.url}
                          alt={img.caption || `Diagram ${i + 1}`}
                          caption={img.caption}
                          fit="contain"
                          enableZoom
                          className="h-36 w-full rounded-lg"
                        />
                        {img.caption && (
                          <p className="text-[11px] text-text-secondary text-center truncate">{img.caption}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {q.options && q.options.length > 0 ? (
                  <div className="flex flex-wrap gap-2 text-xs">
                    {q.options.map((opt) => (
                      <span
                        key={opt}
                        className={`px-2.5 py-1 rounded-lg border ${
                          opt === q.correctAnswer
                            ? 'bg-success/15 border-success/40 text-success font-semibold'
                            : 'bg-bg-secondary border-border text-text-secondary'
                        }`}
                      >
                        {opt}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-success bg-success/10 border border-success/30 rounded-lg px-3 py-1.5 inline-block">
                    Official Answer Key: <strong>{q.correctAnswer}</strong>
                  </p>
                )}
              </Card>
            ))}
          </div>
        )}

        <Modal open={previewOpen} onClose={() => setPreviewOpen(false)} title="Question Preview (Player & Projector View)">
          <div className="space-y-4">
            <div className="flex gap-2">
              <Badge tone="accent">{category || 'General'}</Badge>
              <Badge tone="violet">{difficulty}</Badge>
              <Badge tone="neutral">{questionType}</Badge>
            </div>
            <p className="text-base font-semibold leading-relaxed">{prompt || 'No prompt entered yet.'}</p>
            {images.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {images.map((img, idx) => (
                  <div key={img.id} className="rounded-xl bg-bg-secondary p-2 border border-border">
                    <AuthorizedImage
                      src={img.url}
                      alt={img.caption || `Preview diagram ${idx + 1}`}
                      fit="contain"
                      enableZoom
                      className="h-44 w-full rounded-lg"
                    />
                    {img.caption && (
                      <p className="text-xs text-text-secondary text-center mt-1">{img.caption}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
            {questionType === 'MCQ' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                {optionsText
                  .split('\n')
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .map((o) => (
                    <div key={o} className="rounded-xl bg-bg-secondary border border-border p-3 font-medium">
                      {o}
                    </div>
                  ))}
              </div>
            ) : (
              <div className="rounded-xl bg-bg-secondary border border-border p-3 text-xs text-text-secondary">
                Participants will submit a {questionType.toLowerCase()} response field.
              </div>
            )}
          </div>
        </Modal>

        <Modal open={bulkOpen} onClose={() => setBulkOpen(false)} title="Bulk JSON Question Import">
          <p className="text-xs text-text-secondary">
            Paste a JSON array of objects with <code>category</code>, <code>difficulty</code>,{' '}
            <code>prompt</code>, <code>options</code>, <code>correctAnswer</code>, and optional{' '}
            <code>isRecoveryPool</code>.
          </p>
          <textarea
            rows={8}
            className="w-full rounded-xl bg-bg-secondary border border-border p-3 text-xs font-mono"
            placeholder={`[{"category":"${event?.config.categories[0] ?? 'General'}","difficulty":"${event?.config.levels[0]?.key ?? 'EASY'}","prompt":"...","options":["A","B","C","D"],"correctAnswer":"A"}]`}
            value={bulkJson}
            onChange={(e) => setBulkJson(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setBulkOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleBulkImport}>Import Questions</Button>
          </div>
        </Modal>
      </div>
    </AppShell>
  );
}
