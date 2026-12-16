import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  Copy,
  Layers,
  Plus,
  Rocket,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  EVENT_TEMPLATES,
  type EventConfig,
  type EventLevelConfig,
  type EventMode,
  type EventRecord,
  type EventVisibility,
  type MediaImageRef,
} from '@auction-hub/shared';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Badge, Button, Card, Input, Select, useToast } from '../components/ui/Primitives';
import { EventQrCard } from '../components/auction/EventQrCard';
import { ImageUploader } from '../components/media/ImageUploader';
import { MultiImageUploader } from '../components/media/MultiImageUploader';

const STEPS = [
  '1. Basic Details',
  '2. Participation',
  '3. Auction Rules',
  '4. Credit Config',
  '5. Appearance',
  '6. Review & Publish',
];

export function CreateEventPage() {
  const { user, organizations } = useAuth();
  const { pushToast } = useToast();
  const [searchParams] = useSearchParams();

  const initialTemplate =
    EVENT_TEMPLATES.find((t) => t.id === searchParams.get('template')) ?? EVENT_TEMPLATES[0];

  const [step, setStep] = useState(0);
  const [templateId, setTemplateId] = useState(initialTemplate.id);

  const [name, setName] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [tagline, setTagline] = useState('');
  const [description, setDescription] = useState('');
  const [organizationId, setOrganizationId] = useState(organizations[0]?.id ?? '');
  const [organizationName, setOrganizationName] = useState('');
  const [category, setCategory] = useState(initialTemplate.category);
  const [startsAt, setStartsAt] = useState(
    new Date(Date.now() + 1000 * 60 * 60 * 24 * 7).toISOString().slice(0, 16),
  );
  const [registrationDeadline, setRegistrationDeadline] = useState('');
  const [mode, setMode] = useState<EventMode>('HYBRID');
  const [venue, setVenue] = useState('Main Auditorium');
  const [visibility, setVisibility] = useState<EventVisibility>('PUBLIC');
  const [themeColor, setThemeColor] = useState('#43D9C5');
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [bannerUrl, setBannerUrl] = useState<string | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [posterUrl, setPosterUrl] = useState<string | null>(null);
  const [galleryImages, setGalleryImages] = useState<MediaImageRef[]>([]);

  const [config, setConfig] = useState<EventConfig>(() =>
    structuredClone(initialTemplate.defaultConfig),
  );

  useEffect(() => {
    if (!organizationId && organizations[0]?.id) {
      setOrganizationId(organizations[0].id);
    }
  }, [organizations, organizationId]);
  const [newCategory, setNewCategory] = useState('');
  const [preloadTemplatePack, setPreloadTemplatePack] = useState(
    initialTemplate.id === 'electronic-auction-iete',
  );
  const [submitting, setSubmitting] = useState(false);
  const [createdEvent, setCreatedEvent] = useState<EventRecord | null>(null);

  const applyTemplate = (id: string) => {
    const tpl = EVENT_TEMPLATES.find((t) => t.id === id) ?? EVENT_TEMPLATES[0];
    setTemplateId(tpl.id);
    setConfig(structuredClone(tpl.defaultConfig));
    setCategory(tpl.category);
    setPreloadTemplatePack(tpl.id === 'electronic-auction-iete');
    if (!name.trim()) {
      setName(tpl.name);
      setSubtitle(tpl.subtitle);
      setTagline(tpl.tagline);
      setDescription(tpl.description);
    }
    pushToast({ tone: 'info', title: `Loaded "${tpl.name}" template defaults` });
  };

  const updateLevel = (idx: number, patch: Partial<EventLevelConfig>) => {
    setConfig((prev) => ({
      ...prev,
      levels: prev.levels.map((l, i) => (i === idx ? { ...l, ...patch } : l)),
    }));
  };

  const addLevel = () => {
    setConfig((prev) => ({
      ...prev,
      levels: [
        ...prev.levels,
        {
          key: `TIER_${prev.levels.length + 1}`,
          label: `Tier ${prev.levels.length + 1}`,
          openingBid: 100,
          bidIncrement: prev.bidMultiple,
          rewardMultiplier: 2,
          answerTimeSeconds: 30,
        },
      ],
    }));
  };

  const handleSubmit = async (publishNow: boolean) => {
    setSubmitting(true);
    try {
      const payload = {
        organizationId: organizationId || undefined,
        organizationName: !organizationId ? organizationName.trim() || undefined : undefined,
        templateId,
        name: name.trim(),
        subtitle: subtitle.trim() || null,
        tagline: tagline.trim() || null,
        description: description.trim(),
        category: category.trim(),
        mode,
        venue: venue.trim() || null,
        startsAt: new Date(startsAt).toISOString(),
        registrationDeadline: registrationDeadline
          ? new Date(registrationDeadline).toISOString()
          : null,
        visibility,
        themeColor,
        logoUrl: logoUrl || null,
        bannerUrl: bannerUrl || null,
        coverUrl: coverUrl || null,
        posterUrl: posterUrl || null,
        galleryImages,
        publishNow,
        preloadTemplatePack: templateId === 'electronic-auction-iete' ? preloadTemplatePack : false,
        config,
      };
      const res = await apiRequest<{ event: EventRecord }>('/api/events', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setCreatedEvent(res.event);
      pushToast({
        tone: 'success',
        title: publishNow ? 'Event published!' : 'Event saved as Draft',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Could not create event',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (createdEvent) {
    const shareLink = `${window.location.origin}/join/${createdEvent.inviteCode}`;
    return (
      <AppShell userSummary={user}>
        <Card highlighted className="max-w-2xl mx-auto space-y-6 text-center p-8">
          <div className="h-14 w-14 rounded-2xl bg-success/20 text-success flex items-center justify-center mx-auto">
            <CheckCircle2 className="h-8 w-8" />
          </div>
          <div className="space-y-1">
            <Badge tone="success">{createdEvent.status.replace('_', ' ')}</Badge>
            <h1 className="font-display text-3xl font-bold mt-2">{createdEvent.name}</h1>
            <p className="text-sm text-text-secondary">
              Your independent auction workspace is ready.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-left">
            <div className="rounded-xl bg-bg-secondary p-4 border border-border">
              <p className="text-xs text-text-secondary">Event ID</p>
              <p className="font-mono text-xs mt-1 break-all">{createdEvent.id}</p>
            </div>
            <div className="rounded-xl bg-bg-secondary p-4 border border-border">
              <p className="text-xs text-text-secondary">Invite Code</p>
              <div className="flex items-center justify-between mt-1">
                <span className="font-mono text-lg font-bold text-accent">
                  {createdEvent.inviteCode}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(createdEvent.inviteCode);
                    pushToast({ tone: 'info', title: 'Invite code copied' });
                  }}
                  className="p-1.5 rounded-lg hover:bg-elevated"
                >
                  <Copy className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-bg-secondary p-4 border border-border text-left">
            <p className="text-xs text-text-secondary">Shareable Join Link</p>
            <div className="flex items-center justify-between gap-2 mt-1">
              <code className="text-xs text-accent truncate">{shareLink}</code>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard?.writeText(shareLink);
                  pushToast({ tone: 'info', title: 'Join link copied' });
                }}
              >
                <Copy className="h-3.5 w-3.5" /> Copy
              </Button>
            </div>
          </div>

          <EventQrCard eventName={createdEvent.name} inviteCode={createdEvent.inviteCode} compact />

          <div className="flex flex-wrap justify-center gap-3 pt-2">
            <Link to={`/organizer/events/${createdEvent.id}/questions`}>
              <Button variant="outline">Add Questions</Button>
            </Link>
            <Link to={`/organizer/events/${createdEvent.id}/config`}>
              <Button>Event Config & QR</Button>
            </Link>
            <Link to={`/organizer/events/${createdEvent.id}/live`}>
              <Button variant="secondary">Open Live Room</Button>
            </Link>
            <Link to="/organizer">
              <Button variant="ghost">Back to Organizer Portal</Button>
            </Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell userSummary={user}>
      <div className="max-w-5xl mx-auto space-y-6">
        <div>
          <Badge tone="accent">UNIVERSAL EVENT BUILDER</Badge>
          <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
            Create & Customize Your Auction Event
          </h1>
        </div>

        {/* Template Selector */}
        <Card className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Layers className="h-4 w-4 text-accent" />
            <span>Start from a Template Blueprint</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {EVENT_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => applyTemplate(tpl.id)}
                className={`text-left p-3.5 rounded-xl border transition ${
                  templateId === tpl.id
                    ? 'border-accent bg-accent/10'
                    : 'border-border bg-bg-secondary hover:border-accent/40'
                }`}
              >
                <p className="font-display font-bold text-sm">{tpl.name}</p>
                <p className="text-[11px] text-text-secondary mt-0.5">{tpl.recommendedAudience}</p>
              </button>
            ))}
          </div>
        </Card>

        {/* Stepper */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {STEPS.map((label, idx) => (
            <button
              key={label}
              type="button"
              onClick={() => setStep(idx)}
              className={`px-3 py-2 rounded-xl text-xs font-semibold border transition ${
                step === idx
                  ? 'bg-accent text-[#041117] border-accent'
                  : idx < step
                    ? 'bg-accent/15 text-accent border-accent/30'
                    : 'bg-card text-text-secondary border-border'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <Card highlighted className="space-y-6">
          {step === 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Input
                label="Event Name *"
                placeholder="e.g. ELECTRONIC AUCTION"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Input
                label="Subtitle (Optional)"
                placeholder="e.g. THE BLIND BIDDING CHALLENGE"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
              />
              <Input
                label="Event Tagline"
                placeholder="e.g. THINK SMART. BID BLIND. WIN BIG."
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
              />
              <Input
                label="Category *"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              />
              {organizations.length > 0 ? (
                <Select
                  label="Organization Workspace"
                  value={organizationId}
                  onChange={(e) => setOrganizationId(e.target.value)}
                >
                  {organizations.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.name} ({org.type})
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  label="Organization Name"
                  placeholder="Your Club / College / Organization"
                  value={organizationName}
                  onChange={(e) => setOrganizationName(e.target.value)}
                />
              )}
              <Input
                label="Start Date & Time *"
                type="datetime-local"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
              />
              <Select
                label="Event Mode"
                value={mode}
                onChange={(e) => setMode(e.target.value as EventMode)}
              >
                <option value="ONLINE">Online</option>
                <option value="OFFLINE_VENUE">On-Site Venue</option>
                <option value="HYBRID">Hybrid (Venue + Live Devices)</option>
              </Select>
              <Input
                label="Venue / Arena Link"
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
              />
              <label className="md:col-span-2 block space-y-1.5">
                <span className="text-xs font-medium text-text-secondary">Event Description *</span>
                <textarea
                  rows={3}
                  className="w-full rounded-xl bg-bg-secondary border border-border px-3.5 py-2.5 text-sm text-text-primary focus:outline-none focus:border-accent"
                  placeholder="Describe the format, eligibility, and prizes..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
            </div>
          )}

          {step === 1 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Select
                label="Participation Mode"
                value={config.participationMode}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    participationMode: e.target.value as EventConfig['participationMode'],
                    teamSize: e.target.value === 'INDIVIDUAL' ? 1 : p.teamSize,
                  }))
                }
              >
                <option value="TEAM">Team Competition</option>
                <option value="INDIVIDUAL">Individual Participants</option>
              </Select>
              <Input
                label="Team Size (Members per Team)"
                type="number"
                min={1}
                max={20}
                value={config.teamSize}
                onChange={(e) => setConfig((p) => ({ ...p, teamSize: Number(e.target.value) || 1 }))}
              />
              <Input
                label="Maximum Teams"
                type="number"
                min={2}
                max={500}
                value={config.maxTeams}
                onChange={(e) => setConfig((p) => ({ ...p, maxTeams: Number(e.target.value) || 2 }))}
              />
              <Select
                label="Registration Method"
                value={config.registrationMethod}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    registrationMethod: e.target.value as EventConfig['registrationMethod'],
                  }))
                }
              >
                <option value="INVITE_CODE">Invite Code</option>
                <option value="JOIN_LINK">Shareable Join Link</option>
                <option value="OPEN">Open Registration</option>
                <option value="APPROVAL_REQUIRED">Organizer Approval Required</option>
              </Select>
              <Input
                label="Registration Deadline (Optional)"
                type="datetime-local"
                value={registrationDeadline}
                onChange={(e) => setRegistrationDeadline(e.target.value)}
              />
            </div>
          )}

          {step === 2 && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <Select
                  label="Bidding Type"
                  value={config.biddingType}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      biddingType: e.target.value as EventConfig['biddingType'],
                    }))
                  }
                >
                  <option value="BLIND_SEALED">Blind Simultaneous Bidding</option>
                  <option value="OPEN_ASCENDING">Open Ascending Bidding</option>
                </Select>
                <Input
                  label="Bid Multiple Step"
                  type="number"
                  min={1}
                  value={config.bidMultiple}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, bidMultiple: Number(e.target.value) || 100 }))
                  }
                />
                <Input
                  label="Max Answering Opportunities"
                  type="number"
                  min={1}
                  max={10}
                  value={config.maxAnswerOpportunities}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      maxAnswerOpportunities: Number(e.target.value) || 2,
                    }))
                  }
                />
                <div className="flex items-center justify-between rounded-xl border border-border px-3.5 py-2.5 self-end">
                  <span className="text-xs font-medium">Allow Teams to Pass</span>
                  <Button
                    type="button"
                    size="sm"
                    variant={config.allowPass ? 'primary' : 'outline'}
                    onClick={() => setConfig((p) => ({ ...p, allowPass: !p.allowPass }))}
                  >
                    {config.allowPass ? 'Yes' : 'No'}
                  </Button>
                </div>
              </div>

              {/* Difficulty Levels */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-display font-bold text-sm">Difficulty Levels & Multipliers</h3>
                  <Button type="button" size="sm" variant="outline" onClick={addLevel}>
                    <Plus className="h-3.5 w-3.5" /> Add Level
                  </Button>
                </div>
                <div className="space-y-2.5">
                  {config.levels.map((lvl, idx) => (
                    <div
                      key={`${lvl.key}-${idx}`}
                      className="grid grid-cols-2 sm:grid-cols-7 gap-2 rounded-xl bg-bg-secondary p-3 border border-border items-end"
                    >
                      <Input
                        label="Key"
                        value={lvl.key}
                        onChange={(e) => updateLevel(idx, { key: e.target.value.toUpperCase() })}
                      />
                      <Input
                        label="Label"
                        value={lvl.label}
                        onChange={(e) => updateLevel(idx, { label: e.target.value })}
                      />
                      <Input
                        label="Opening Bid"
                        type="number"
                        value={lvl.openingBid}
                        onChange={(e) =>
                          updateLevel(idx, { openingBid: Number(e.target.value) || 0 })
                        }
                      />
                      <Input
                        label="Multiplier (x)"
                        type="number"
                        step="0.5"
                        value={lvl.rewardMultiplier}
                        onChange={(e) =>
                          updateLevel(idx, { rewardMultiplier: Number(e.target.value) || 1 })
                        }
                      />
                      <Input
                        label="Bid Time (s)"
                        type="number"
                        min={5}
                        max={300}
                        value={lvl.biddingTimeSeconds ?? 45}
                        onChange={(e) =>
                          updateLevel(idx, { biddingTimeSeconds: Number(e.target.value) || 45 })
                        }
                      />
                      <Input
                        label="Answer Time (s)"
                        type="number"
                        value={lvl.answerTimeSeconds}
                        onChange={(e) =>
                          updateLevel(idx, { answerTimeSeconds: Number(e.target.value) || 30 })
                        }
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        disabled={config.levels.length <= 1}
                        onClick={() =>
                          setConfig((p) => ({
                            ...p,
                            levels: p.levels.filter((_, i) => i !== idx),
                          }))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Categories */}
              <div className="space-y-2.5">
                <h3 className="font-display font-bold text-sm">Auction Categories</h3>
                <div className="flex flex-wrap gap-2">
                  {config.categories.map((cat) => (
                    <Badge key={cat} tone="accent" className="gap-2 py-1 px-3">
                      {cat}
                      {config.categories.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setConfig((p) => ({
                              ...p,
                              categories: p.categories.filter((c) => c !== cat),
                            }))
                          }
                        >
                          ×
                        </button>
                      )}
                    </Badge>
                  ))}
                </div>
                <div className="flex gap-2 max-w-md">
                  <Input
                    placeholder="Add category..."
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      if (!newCategory.trim()) return;
                      setConfig((p) => ({
                        ...p,
                        categories: Array.from(new Set([...p.categories, newCategory.trim()])),
                      }));
                      setNewCategory('');
                    }}
                  >
                    Add
                  </Button>
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Input
                label="Starting Team Balance (Credits)"
                type="number"
                value={config.startingCredits}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, startingCredits: Number(e.target.value) || 0 }))
                }
              />
              <Select
                label="Credit Management Mode"
                value={config.creditManagementMode}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    creditManagementMode: e.target.value as EventConfig['creditManagementMode'],
                  }))
                }
              >
                <option value="HYBRID">Hybrid (Automatic + Verified Manual Ledger)</option>
                <option value="AUTOMATIC">Fully Automatic</option>
                <option value="MANUAL">Manual Organizer Ledger</option>
              </Select>
              <Input
                label="Round Participation Bonus (Credits)"
                type="number"
                value={config.participationBonus.amount}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    participationBonus: {
                      ...p.participationBonus,
                      amount: Number(e.target.value) || 0,
                      enabled: Number(e.target.value) > 0,
                    },
                  }))
                }
              />
              <Select
                label="Incorrect Answer Penalty"
                value={config.incorrectPenaltyMode}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    incorrectPenaltyMode: e.target.value as EventConfig['incorrectPenaltyMode'],
                  }))
                }
              >
                <option value="FORFEIT_BID">Forfeit Bid Amount</option>
                <option value="NONE">No Penalty</option>
              </Select>
              <Input
                label="Recovery Wheel Threshold Balance"
                type="number"
                value={config.recoveryRule.thresholdBalance}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    recoveryRule: {
                      ...p.recoveryRule,
                      thresholdBalance: Number(e.target.value) || 0,
                    },
                  }))
                }
              />
              <Input
                label="Recovery Correct Answer Reward"
                type="number"
                value={config.recoveryRule.rewardAmount}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    recoveryRule: {
                      ...p.recoveryRule,
                      rewardAmount: Number(e.target.value) || 0,
                    },
                  }))
                }
              />
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Select
                  label="Event Visibility"
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value as EventVisibility)}
                >
                  <option value="PUBLIC">Public (Listed & Discoverable)</option>
                  <option value="PRIVATE">Private (Invite Code / Members Only)</option>
                </Select>
                <Input
                  label="Theme Accent Color"
                  type="color"
                  value={themeColor}
                  onChange={(e) => setThemeColor(e.target.value)}
                />
                <ImageUploader
                  label="Event Cover Image"
                  hint="Displayed on discovery & dashboard cards (16:9)"
                  kind="EVENT_COVER"
                  defaultAspect="16:9"
                  value={coverUrl}
                  onChange={(url) => setCoverUrl(url)}
                />
                <ImageUploader
                  label="Event Banner"
                  hint="Header backdrop in live room & event detail"
                  kind="EVENT_BANNER"
                  defaultAspect="16:9"
                  value={bannerUrl}
                  onChange={(url) => setBannerUrl(url)}
                />
                <ImageUploader
                  label="Event Poster"
                  hint="Tall promotional poster (3:4 portrait)"
                  kind="EVENT_POSTER"
                  defaultAspect="3:4"
                  previewClassName="h-44 w-full rounded-xl"
                  value={posterUrl}
                  onChange={(url) => setPosterUrl(url)}
                />
                <ImageUploader
                  label="Event Logo"
                  hint="Square emblem or organization badge (1:1)"
                  kind="EVENT_COVER"
                  defaultAspect="1:1"
                  previewFit="contain"
                  previewClassName="h-32 w-full rounded-xl"
                  value={logoUrl}
                  onChange={(url) => setLogoUrl(url)}
                />
              </div>
              <MultiImageUploader
                label="Optional Event Gallery"
                hint="Venue photos, sponsor cards, or stage highlights (JPG, PNG, WebP)"
                kind="EVENT_GALLERY"
                items={galleryImages}
                onChange={setGalleryImages}
                maxImages={8}
              />
            </div>
          )}

          {step === 5 && (
            <div className="space-y-5">
              <div className="rounded-2xl bg-bg-secondary p-5 border border-border space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <Badge tone="accent">{visibility}</Badge>
                  <Badge tone="violet">{config.biddingType}</Badge>
                </div>
                <h2 className="font-display text-2xl font-bold">{name || 'Untitled Event'}</h2>
                {subtitle && <p className="text-xs font-semibold text-accent">{subtitle}</p>}
                <p className="text-sm text-text-secondary">
                  {description || 'No description provided yet.'}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 text-xs">
                  <div>
                    <span className="text-text-secondary">Starting Credits</span>
                    <p className="font-mono font-bold mt-0.5">{config.startingCredits}</p>
                  </div>
                  <div>
                    <span className="text-text-secondary">Team Size / Max</span>
                    <p className="font-mono font-bold mt-0.5">
                      {config.teamSize} / {config.maxTeams}
                    </p>
                  </div>
                  <div>
                    <span className="text-text-secondary">Levels</span>
                    <p className="font-mono font-bold mt-0.5">{config.levels.length}</p>
                  </div>
                  <div>
                    <span className="text-text-secondary">Answer Opportunities</span>
                    <p className="font-mono font-bold mt-0.5">{config.maxAnswerOpportunities}</p>
                  </div>
                </div>
              </div>

              {templateId === 'electronic-auction-iete' && (
                <label className="flex items-center gap-3 rounded-xl bg-accent/10 border border-accent/30 p-3.5 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preloadTemplatePack}
                    onChange={(e) => setPreloadTemplatePack(e.target.checked)}
                  />
                  <span>
                    <strong className="text-accent block">
                      Preload Official 40-Question ECE Bank & Circuit Diagrams
                    </strong>
                    Includes Q1–Q40 across 3 rounds (16 Easy, 16 Medium, 8 Hard), all 8 ECE topics,
                    technical schematics/waveforms, and 8 recovery questions.
                  </span>
                </label>
              )}

              <div className="flex flex-col sm:flex-row justify-end gap-3">
                <Button
                  type="button"
                  variant="outline"
                  loading={submitting}
                  onClick={() => handleSubmit(false)}
                >
                  <Save className="h-4 w-4" /> Save as Draft
                </Button>
                <Button
                  type="button"
                  loading={submitting}
                  onClick={() => handleSubmit(true)}
                >
                  <Rocket className="h-4 w-4" /> Publish & Open Registration
                </Button>
              </div>
            </div>
          )}

          <div className="flex justify-between pt-4 border-t border-border">
            <Button
              type="button"
              variant="ghost"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
            >
              Previous
            </Button>
            {step < STEPS.length - 1 && (
              <Button type="button" onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}>
                Next Step <Sparkles className="h-4 w-4" />
              </Button>
            )}
          </div>
        </Card>
      </div>
    </AppShell>
  );
}
