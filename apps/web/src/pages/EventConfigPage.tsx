import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { RefreshCw, RotateCcw, ShieldAlert, Trash2 } from 'lucide-react';
import type { EventRecord, EventStatus, MediaImageRef } from '@auction-hub/shared';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { getPortalHome } from '../lib/portal';
import { AppShell } from '../components/layout/AppShell';
import { Badge, Button, Card, Input, Modal, Select, useToast } from '../components/ui/Primitives';
import { EventQrCard } from '../components/auction/EventQrCard';
import { ImageUploader } from '../components/media/ImageUploader';
import { MultiImageUploader } from '../components/media/MultiImageUploader';

const EVENT_STATUSES: EventStatus[] = [
  'DRAFT',
  'UPCOMING',
  'REGISTRATION_OPEN',
  'LIVE',
  'PAUSED',
  'COMPLETED',
  'CANCELLED',
];

export function EventConfigPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [event, setEvent] = useState<EventRecord | null>(null);
  const [myRole, setMyRole] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [restartOpen, setRestartOpen] = useState(false);
  const [restartKey, setRestartKey] = useState('');
  const [restarting, setRestarting] = useState(false);

  const loadData = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<{ event: EventRecord; myRole: string | null }>(
        `/api/events/${eventId}`,
      );
      setEvent(res.event);
      setMyRole(res.myRole);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load event configuration.');
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleStatusChange = async (status: EventStatus) => {
    if (!event) return;
    try {
      await apiRequest(`/api/events/${event.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setEvent({ ...event, status });
      pushToast({ tone: 'success', title: `Event status updated to ${status.replace(/_/g, ' ')}` });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Status update failed',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveBasics = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!event) return;
    try {
      const res = await apiRequest<{ event: EventRecord }>(`/api/events/${event.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: event.name,
          subtitle: event.subtitle,
          description: event.description,
          visibility: event.visibility,
          venue: event.venue,
          logoUrl: event.logoUrl,
          bannerUrl: event.bannerUrl,
          coverUrl: event.coverUrl ?? null,
          posterUrl: event.posterUrl ?? null,
          galleryImages: event.galleryImages ?? [],
          config: event.config,
        }),
      });
      setEvent(res.event);
      pushToast({ tone: 'success', title: 'Configuration saved' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Save failed',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleDelete = async () => {
    if (!event) return;
    try {
      await apiRequest(`/api/events/${event.id}`, { method: 'DELETE' });
      pushToast({ tone: 'info', title: 'Event deleted' });
      navigate('/organizer');
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Delete failed',
        message: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleRestartEvent = async () => {
    if (!event || restarting) return;
    setRestarting(true);
    try {
      await apiRequest(`/api/events/${event.id}/restart`, {
        method: 'POST',
        body: JSON.stringify({
          confirmAction: true,
          idempotencyKey: restartKey,
        }),
      });
      setRestartOpen(false);
      pushToast({
        tone: 'success',
        title: 'Event restarted cleanly!',
        message: 'Previous run archived; rounds, bids, and team credits reset to Round 1.',
      });
      await loadData();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Restart failed',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setRestarting(false);
    }
  };

  if (loading && !event && !loadError) {
    return (
      <AppShell userSummary={user}>
        <p className="text-sm text-text-secondary">Loading event configuration...</p>
      </AppShell>
    );
  }

  if (loadError) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-6 text-center space-y-4">
          <ShieldAlert className="h-9 w-9 text-danger mx-auto" />
          <h1 className="font-display text-xl font-bold">Cannot Open Configuration</h1>
          <p className="text-sm text-text-secondary">{loadError}</p>
          <div className="flex justify-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void loadData()}>
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </Button>
            <Link to={getPortalHome(user?.platformRole)}>
              <Button size="sm">Back to Portal</Button>
            </Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  const canConfigure = user?.platformRole === 'ORGANIZER' && myRole === 'EVENT_ORGANIZER';
  if (!event || !canConfigure) {
    return (
      <AppShell userSummary={user}>
        <Card className="max-w-lg mx-auto p-8 text-center space-y-4">
          <ShieldAlert className="h-10 w-10 text-danger mx-auto" />
          <Badge tone="danger">403 — ACCESS DENIED</Badge>
          <h1 className="font-display text-2xl font-bold">Organizer Ownership Required</h1>
          <p className="text-sm text-text-secondary">
            Only the owning Organizer of this event can configure rules, publish status, or delete
            this event.
          </p>
          <div className="flex justify-center gap-2">
            <Link to={getPortalHome(user?.platformRole)}>
              <Button size="sm">Return to My Portal</Button>
            </Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell userSummary={user}>
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <Badge tone="accent">ORGANIZER EVENT CONFIGURATION</Badge>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
              Configure: {event.name}
            </h1>
            <p className="text-xs text-text-secondary font-mono mt-1">
              Invite Code: <span className="text-accent">{event.inviteCode}</span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <Link
              to={`/organizer/events/${event.id}/questions`}
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg border border-border text-text-primary hover:border-accent/60 hover:bg-elevated/60 transition whitespace-nowrap"
            >
              Manage Questions
            </Link>
            <Link
              to={`/organizer/events/${event.id}/live`}
              className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs rounded-lg bg-accent text-[#041117] font-semibold hover:brightness-110 shadow-glow transition whitespace-nowrap"
            >
              Live Auction Room
            </Link>
          </div>
        </div>

        {/* Event QR Code & Join Links */}
        <EventQrCard eventName={event.name} inviteCode={event.inviteCode} />

        {/* Lifecycle Control */}
        <Card highlighted className="space-y-3">
          <h2 className="font-display text-lg font-bold">Event Publication & Lifecycle</h2>
          <div className="flex flex-wrap gap-2">
            {EVENT_STATUSES.map((st) => (
              <Button
                key={st}
                size="sm"
                variant={event.status === st ? 'primary' : 'outline'}
                onClick={() => handleStatusChange(st)}
              >
                {st.replace(/_/g, ' ')}
              </Button>
            ))}
          </div>
        </Card>

        {/* General & Rule Updates */}
        <Card className="space-y-4">
          <h2 className="font-display text-lg font-bold">Core Details & Rules</h2>
          <form onSubmit={handleSaveBasics} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Input
              label="Event Name"
              value={event.name}
              onChange={(e) => setEvent({ ...event, name: e.target.value })}
            />
            <Input
              label="Subtitle"
              value={event.subtitle ?? ''}
              onChange={(e) => setEvent({ ...event, subtitle: e.target.value })}
            />
            <Select
              label="Visibility"
              value={event.visibility}
              onChange={(e) =>
                setEvent({ ...event, visibility: e.target.value as EventRecord['visibility'] })
              }
            >
              <option value="PUBLIC">Public</option>
              <option value="PRIVATE">Private</option>
            </Select>
            <Input
              label="Starting Balance"
              type="number"
              value={event.config.startingCredits}
              onChange={(e) =>
                setEvent({
                  ...event,
                  config: { ...event.config, startingCredits: Number(e.target.value) || 0 },
                })
              }
            />
            <label className="md:col-span-2 block space-y-1.5">
              <span className="text-xs font-medium text-text-secondary">Description</span>
              <textarea
                rows={3}
                className="w-full rounded-xl bg-bg-secondary border border-border px-3.5 py-2.5 text-sm"
                value={event.description}
                onChange={(e) => setEvent({ ...event, description: e.target.value })}
              />
            </label>
            <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-border">
              <ImageUploader
                label="Event Cover Image"
                kind="EVENT_COVER"
                eventId={event.id}
                defaultAspect="16:9"
                value={event.coverUrl ?? null}
                onChange={(url) => setEvent({ ...event, coverUrl: url })}
              />
              <ImageUploader
                label="Event Banner"
                kind="EVENT_BANNER"
                eventId={event.id}
                defaultAspect="16:9"
                value={event.bannerUrl}
                onChange={(url) => setEvent({ ...event, bannerUrl: url })}
              />
              <ImageUploader
                label="Event Poster"
                kind="EVENT_POSTER"
                eventId={event.id}
                defaultAspect="3:4"
                previewClassName="h-44 w-full rounded-xl"
                value={event.posterUrl ?? null}
                onChange={(url) => setEvent({ ...event, posterUrl: url })}
              />
              <ImageUploader
                label="Event Logo"
                kind="EVENT_COVER"
                eventId={event.id}
                defaultAspect="1:1"
                previewFit="contain"
                value={event.logoUrl}
                onChange={(url) => setEvent({ ...event, logoUrl: url })}
              />
              <div className="md:col-span-2">
                <MultiImageUploader
                  label="Event Photo Gallery (Optional)"
                  hint="Upload event gallery photos, stage banners, or promotional highlights (JPG, PNG, WebP up to 5 MB)"
                  kind="EVENT_GALLERY"
                  eventId={event.id}
                  items={event.galleryImages ?? []}
                  onChange={(next: MediaImageRef[]) => setEvent({ ...event, galleryImages: next })}
                  maxImages={10}
                />
              </div>
            </div>

            {/* Editable Round Rules, Categories, Bidding & Recovery Rules */}
            <div className="md:col-span-2 space-y-4 pt-3 border-t border-border">
              <h3 className="font-display font-bold text-base">
                Round Rules, Categories & Rewards
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <Input
                  label="Bid Multiple"
                  type="number"
                  min={10}
                  value={event.config.bidMultiple}
                  onChange={(e) =>
                    setEvent({
                      ...event,
                      config: { ...event.config, bidMultiple: Math.max(10, Number(e.target.value) || 100) },
                    })
                  }
                />
                <Input
                  label="Max Answer Opportunities"
                  type="number"
                  min={1}
                  max={5}
                  value={event.config.maxAnswerOpportunities}
                  onChange={(e) =>
                    setEvent({
                      ...event,
                      config: {
                        ...event.config,
                        maxAnswerOpportunities: Math.min(5, Math.max(1, Number(e.target.value) || 2)),
                      },
                    })
                  }
                />
                <Input
                  label="Participation Bonus (cr)"
                  type="number"
                  min={0}
                  value={event.config.participationBonus.amount}
                  onChange={(e) =>
                    setEvent({
                      ...event,
                      config: {
                        ...event.config,
                        participationBonus: {
                          ...event.config.participationBonus,
                          amount: Math.max(0, Number(e.target.value) || 0),
                        },
                      },
                    })
                  }
                />
                <Input
                  label="Recovery Reward (cr)"
                  type="number"
                  min={0}
                  value={event.config.recoveryRule.rewardAmount}
                  onChange={(e) =>
                    setEvent({
                      ...event,
                      config: {
                        ...event.config,
                        recoveryRule: {
                          ...event.config.recoveryRule,
                          rewardAmount: Math.max(0, Number(e.target.value) || 0),
                        },
                      },
                    })
                  }
                />
              </div>

              <Input
                label="Categories / Topics (comma-separated)"
                value={event.config.categories.join(', ')}
                onChange={(e) => {
                  const list = e.target.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                  setEvent({
                    ...event,
                    config: {
                      ...event.config,
                      categories: list.length > 0 ? list : ['General'],
                    },
                  });
                }}
              />

              <div className="space-y-2">
                <span className="text-xs font-medium text-text-secondary block">
                  Round Difficulty Levels
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {event.config.levels.map((lvl, idx) => (
                    <div
                      key={lvl.key}
                      className="rounded-xl bg-bg-secondary p-3 border border-border space-y-2 text-xs"
                    >
                      <p className="font-bold text-accent">
                        Round {idx + 1} – {lvl.label} ({lvl.key})
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <Input
                          label="Open"
                          type="number"
                          min={10}
                          value={lvl.openingBid}
                          onChange={(e) => {
                            const nextLevels = event.config.levels.map((item, i) =>
                              i === idx ? { ...item, openingBid: Number(e.target.value) || 100 } : item,
                            );
                            setEvent({ ...event, config: { ...event.config, levels: nextLevels } });
                          }}
                        />
                        <Input
                          label="Mult"
                          type="number"
                          step="0.5"
                          min={1}
                          value={lvl.rewardMultiplier}
                          onChange={(e) => {
                            const nextLevels = event.config.levels.map((item, i) =>
                              i === idx
                                ? { ...item, rewardMultiplier: Number(e.target.value) || 1.5 }
                                : item,
                            );
                            setEvent({ ...event, config: { ...event.config, levels: nextLevels } });
                          }}
                        />
                        <Input
                          label="Bid (s)"
                          type="number"
                          min={5}
                          max={300}
                          value={lvl.biddingTimeSeconds ?? 45}
                          onChange={(e) => {
                            const nextLevels = event.config.levels.map((item, i) =>
                              i === idx
                                ? { ...item, biddingTimeSeconds: Number(e.target.value) || 45 }
                                : item,
                            );
                            setEvent({ ...event, config: { ...event.config, levels: nextLevels } });
                          }}
                        />
                        <Input
                          label="Ans (s)"
                          type="number"
                          min={5}
                          value={lvl.answerTimeSeconds}
                          onChange={(e) => {
                            const nextLevels = event.config.levels.map((item, i) =>
                              i === idx
                                ? { ...item, answerTimeSeconds: Number(e.target.value) || 30 }
                                : item,
                            );
                            setEvent({ ...event, config: { ...event.config, levels: nextLevels } });
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="md:col-span-2 flex flex-wrap justify-between items-center gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {event.status !== 'CANCELLED' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="border-warning/60 text-warning hover:bg-warning/10"
                    loading={restarting}
                    onClick={() => {
                      setRestartKey(
                        `cfg-restart-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                      );
                      setRestartOpen(true);
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Restart Event
                  </Button>
                )}
                <Button type="button" variant="danger" size="sm" onClick={() => setDeleteOpen(true)}>
                  <Trash2 className="h-3.5 w-3.5" /> Delete Event
                </Button>
              </div>
              <Button type="submit">Save Configuration</Button>
            </div>
          </form>
        </Card>

        <Modal
          open={restartOpen}
          onClose={() => !restarting && setRestartOpen(false)}
          title="Restart Event & Reset Progress"
        >
          <div className="space-y-3 text-sm">
            <p className="text-text-secondary">
              Restarting <strong>{event.name}</strong> resets the event to Round 1 (
              <strong>REGISTRATION OPEN</strong>), clears active auction rounds, bids, and current
              transactions, and resets all team balances to{' '}
              <strong>{event.config.startingCredits.toLocaleString()} cr</strong>.
            </p>
            <p className="text-xs text-text-secondary">
              Your event, questions, diagrams, registered teams, and an archived snapshot of the
              previous run remain preserved.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                disabled={restarting}
                onClick={() => setRestartOpen(false)}
              >
                Cancel
              </Button>
              <Button variant="danger" loading={restarting} onClick={handleRestartEvent}>
                <RotateCcw className="h-3.5 w-3.5" /> Confirm Restart Event
              </Button>
            </div>
          </div>
        </Modal>

        <Modal open={deleteOpen} onClose={() => setDeleteOpen(false)} title="Confirm Event Deletion">
          <p className="text-sm text-text-secondary">
            Deleting <strong>{event.name}</strong> permanently removes its teams, questions, rounds,
            and credit ledger. This action cannot be undone.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleDelete}>
              Confirm Delete
            </Button>
          </div>
        </Modal>
      </div>
    </AppShell>
  );
}
