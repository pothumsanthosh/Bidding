import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  ChevronDown,
  Coins,
  Gavel,
  Globe,
  Layers,
  Lock,
  Radio,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
  WifiOff,
  Zap,
} from 'lucide-react';
import { EVENT_TEMPLATES, type EventTemplate } from '@auction-hub/shared';
import { apiRequest } from '../lib/api';
import { getPortalHome, getPortalPrefix } from '../lib/portal';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { AnimatedCounter, Badge, Button, Card, StatusPulse } from '../components/ui/Primitives';
import { AuthorizedImage } from '../components/media/AuthorizedImage';

interface PublicOverview {
  stats: {
    totalEvents: number;
    activeEvents: number;
    totalTeams: number;
    totalOrganizations: number;
    totalParticipants: number;
  };
  featuredEvents: Array<{
    id: string;
    name: string;
    subtitle: string | null;
    tagline: string | null;
    description: string;
    category: string;
    mode: string;
    startsAt: string;
    status: string;
    inviteCode: string;
    themeColor: string;
    coverUrl?: string | null;
    bannerUrl?: string | null;
    organizationName: string;
    teamCount: number;
    participantCount: number;
  }>;
  templates: EventTemplate[];
}

const FEATURES = [
  {
    icon: <Lock className="h-5 w-5 text-accent" />,
    title: 'Blind & Open Bidding Engines',
    desc: 'Sealed simultaneous bids locked server-side with dramatic ranked reveals and zero client trust.',
  },
  {
    icon: <Layers className="h-5 w-5 text-accent-secondary" />,
    title: 'True Multi-Tenant Isolation',
    desc: 'Every college, club, or company operates in an isolated workspace with granular admin permissions.',
  },
  {
    icon: <Coins className="h-5 w-5 text-warning" />,
    title: 'Auditable Credit Ledger',
    desc: 'Atomic balance updates, manual organizer adjustments with preview & confirmation, and CSV/PDF reports.',
  },
  {
    icon: <Radio className="h-5 w-5 text-success" />,
    title: 'Real-Time Live Arena',
    desc: 'Dedicated Organizer, Team Lead, and Spectator views synchronized via WebSockets with live timers.',
  },
  {
    icon: <Zap className="h-5 w-5 text-highlight" />,
    title: 'Recovery Spin Wheel',
    desc: 'Configurable comeback mechanics with animated topic wheels when teams drop below target credits.',
  },
  {
    icon: <WifiOff className="h-5 w-5 text-danger" />,
    title: 'Manual Offline Fallback',
    desc: 'Automatic timer pause on disconnect plus verified offline slip reconciliation when internet returns.',
  },
];

const HOW_IT_WORKS = [
  {
    step: '01',
    title: 'Pick a Template or Custom Rules',
    desc: 'Launch from Electronic Auction or configure tiers, multipliers, team sizes, and bonuses in 6 guided steps.',
  },
  {
    step: '02',
    title: 'Invite Teams & Load Questions',
    desc: 'Share an invite code or link. Team Leads form rosters while organizers curate category & difficulty pools.',
  },
  {
    step: '03',
    title: 'Host the Live Bidding Arena',
    desc: 'Open blind bidding, lock entries, reveal ranked bids, and escalate answering opportunities automatically.',
  },
  {
    step: '04',
    title: 'Verify Ledger & Crown Winners',
    desc: 'Award participation bonuses, spin recovery wheels, reconcile offline slips, and export official analytics.',
  },
];

const DEMO_TESTIMONIALS = [
  {
    quote:
      'Running a 16-team blind electronics auction with automatic 1.5x–4x payouts and zero spreadsheet errors completely transformed our technical symposium.',
    author: 'Demo Showcase — Technical Club Lead',
    org: 'Sample Engineering Chapter',
  },
  {
    quote:
      'When venue Wi-Fi flickered mid-round, the timer paused safely and we reconciled paper slips with full audit previews once connectivity returned.',
    author: 'Demo Showcase — Event Coordinator',
    org: 'Sample University Fest',
  },
  {
    quote:
      'Having Team Leads submit blind bids right from their phones while the auditorium projector showed the live podium kept everyone locked in.',
    author: 'Demo Showcase — Student Forum Chair',
    org: 'Sample Campus Society',
  },
];

const FAQS = [
  {
    q: 'Is AUCTION HUB restricted to a single college or event format?',
    a: 'No. Any university, student club, technical society, company, or individual can create independent workspaces and configure their own rules. IETE Electronic Auction is included as our flagship preset template.',
  },
  {
    q: 'How are blind bids kept secret before the reveal?',
    a: 'All bids are validated and stored on the backend. Until an authorized organizer transitions the round to reveal, hidden questions and rival bid amounts are excluded from non-admin API and WebSocket payloads.',
  },
  {
    q: 'What happens if venue internet drops during a live round?',
    a: 'Live timers and bidding pause automatically on critical disconnect. Organizers can activate Manual Offline Mode, log paper slips, and reconcile verified batches with balance previews when connectivity returns.',
  },
  {
    q: 'Can organizers adjust team credits manually?',
    a: 'Yes. Authorized admins can issue manual credits or deductions with mandatory reasons, live balance previews, idempotency protection, and an immutable transaction ledger.',
  },
];

export function LandingPage() {
  const { branding } = useTheme();
  const { user } = useAuth();
  const [overview, setOverview] = useState<PublicOverview | null>(null);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  useEffect(() => {
    apiRequest<PublicOverview>('/api/public/overview')
      .then(setOverview)
      .catch(() => {
        // fallback empty overview if server offline
      });
  }, []);

  const templates = overview?.templates ?? EVENT_TEMPLATES;
  const stats = overview?.stats ?? {
    totalEvents: 1,
    activeEvents: 1,
    totalTeams: 2,
    totalOrganizations: 1,
    totalParticipants: 2,
  };

  return (
    <div className="min-h-screen bg-bg text-text-primary overflow-hidden">
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 border-b border-border bg-bg/80 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2.5">
            {branding.logoUrl ? (
              <div className="h-9 w-9 rounded-xl overflow-hidden border border-accent/40 bg-bg-secondary shrink-0">
                <AuthorizedImage
                  src={branding.logoUrl}
                  alt={branding.platformName}
                  fit="contain"
                  className="h-9 w-9"
                />
              </div>
            ) : (
              <div className="h-9 w-9 rounded-xl bg-accent/20 border border-accent/40 flex items-center justify-center text-accent shadow-glow">
                <Gavel className="h-4 w-4" />
              </div>
            )}
            <div>
              <span className="font-display font-bold tracking-wide text-sm sm:text-base">
                {branding.platformName}
              </span>
              <span className="hidden sm:block text-[10px] tracking-[0.2em] text-accent">
                {branding.tagline}
              </span>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-sm text-text-secondary">
            <a href="#how-it-works" className="hover:text-text-primary transition">
              How It Works
            </a>
            <a href="#features" className="hover:text-text-primary transition">
              Features
            </a>
            <a href="#templates" className="hover:text-text-primary transition">
              Templates
            </a>
            <a href="#faq" className="hover:text-text-primary transition">
              FAQ
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            {user ? (
              <Link to={getPortalHome(user.platformRole)}>
                <Button size="sm">Open Portal</Button>
              </Link>
            ) : (
              <>
                <Link to="/login">
                  <Button variant="ghost" size="sm">
                    Login
                  </Button>
                </Link>
                <Link to="/signup">
                  <Button size="sm">Get Started</Button>
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Cinematic Hero Section */}
      <section className="relative pt-16 pb-24 sm:pt-24 sm:pb-32 grid-backdrop">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[780px] h-[420px] rounded-full opacity-25 blur-[110px]"
          style={{
            background:
              'radial-gradient(circle, rgba(67,217,197,0.55) 0%, rgba(90,140,255,0.35) 45%, rgba(156,123,255,0.2) 100%)',
          }}
        />

        {/* Floating 3D-inspired Geometric Elements */}
        <div
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute top-20 left-12 w-24 h-24 rounded-2xl border border-accent/30 bg-accent/5 rotate-12 animate-float-slow"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute bottom-20 right-16 w-28 h-28 rounded-3xl border border-highlight/30 bg-highlight/5 -rotate-12 animate-float-slow"
          style={{ animationDelay: '1.5s' }}
        />

        <div className="relative max-w-6xl mx-auto px-4 sm:px-6 text-center space-y-8">
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45 }}
            className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full glass-highlight text-xs font-medium text-accent"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>MULTI-TENANT REAL-TIME AUCTION PLATFORM</span>
          </motion.div>

          <motion.h1
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, delay: 0.08 }}
            className="font-display text-4xl sm:text-6xl lg:text-7xl font-bold tracking-tight leading-[1.06] max-w-4xl mx-auto"
          >
            THE NEXT GENERATION OF{' '}
            <span className="bg-gradient-to-r from-accent via-accent-secondary to-highlight bg-clip-text text-transparent">
              AUCTIONS.
            </span>
          </motion.h1>

          <motion.p
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, delay: 0.16 }}
            className="text-base sm:text-xl text-text-secondary max-w-2xl mx-auto leading-relaxed"
          >
            Create. Customize. Host. Compete. One powerful platform for every auction event.
          </motion.p>

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, delay: 0.24 }}
            className="flex flex-col sm:flex-row items-center justify-center gap-4 pt-2"
          >
            <Link to={user?.platformRole === 'ORGANIZER' ? '/organizer/events/new' : '/organizer/signup'}>
              <Button size="lg" className="w-full sm:w-auto px-8">
                CREATE YOUR EVENT
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
            <Link to={user?.platformRole === 'USER' ? '/user/join' : '/join'}>
              <Button variant="outline" size="lg" className="w-full sm:w-auto px-8">
                JOIN AN EVENT
              </Button>
            </Link>
          </motion.div>

          {/* Live Platform Telemetry Strip */}
          <motion.div
            initial={{ opacity: 0, y: 22 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.34 }}
            className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-10 max-w-4xl mx-auto"
          >
            {[
              { label: 'Events Hosted', value: stats.totalEvents },
              { label: 'Active & Open', value: stats.activeEvents },
              { label: 'Registered Teams', value: stats.totalTeams },
              { label: 'Organizations', value: stats.totalOrganizations },
            ].map((item) => (
              <div key={item.label} className="glass-surface rounded-2xl p-4 text-left">
                <p className="text-xs text-text-secondary">{item.label}</p>
                <p className="text-2xl sm:text-3xl font-display font-bold text-text-primary mt-1">
                  <AnimatedCounter value={item.value} />
                </p>
              </div>
            ))}
          </motion.div>
        </div>
      </section>

      {/* Featured Public Events */}
      <section className="py-16 border-t border-border bg-bg-secondary/40">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <Badge tone="accent">LIVE & UPCOMING ARENAS</Badge>
              <h2 className="font-display text-2xl sm:text-3xl font-bold mt-2">
                Featured Public Events
              </h2>
            </div>
            <Link
              to={user?.platformRole === 'USER' ? '/user/join' : '/join'}
              className="text-sm text-accent hover:underline inline-flex items-center gap-1"
            >
              Have an invite code? Join directly <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {(overview?.featuredEvents ?? []).map((evt, idx) => (
              <motion.div
                key={evt.id}
                initial={{ opacity: 0, y: 18 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.4, delay: idx * 0.08 }}
              >
                <Card highlighted className="h-full flex flex-col justify-between space-y-5 hover:-translate-y-1 overflow-hidden">
                  <div className="space-y-3">
                    {(evt.coverUrl || evt.bannerUrl) && (
                      <div className="-mx-5 -mt-5 mb-1 h-32 overflow-hidden border-b border-border bg-bg-secondary">
                        <AuthorizedImage
                          src={evt.coverUrl || evt.bannerUrl}
                          alt={evt.name}
                          fit="cover"
                          className="h-32 w-full"
                        />
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <Badge tone={evt.status === 'LIVE' ? 'success' : 'accent'}>
                        {evt.status === 'LIVE' ? <StatusPulse label="LIVE NOW" /> : evt.status.replace('_', ' ')}
                      </Badge>
                      <span className="font-mono text-xs text-text-secondary">{evt.inviteCode}</span>
                    </div>
                    <div>
                      <h3 className="font-display text-xl font-bold">{evt.name}</h3>
                      {evt.subtitle && (
                        <p className="text-xs font-semibold tracking-wider text-accent mt-0.5">
                          {evt.subtitle}
                        </p>
                      )}
                    </div>
                    <p className="text-sm text-text-secondary line-clamp-3">{evt.description}</p>
                  </div>

                  <div className="space-y-4 pt-3 border-t border-border">
                    <div className="flex items-center justify-between text-xs text-text-secondary">
                      <span className="inline-flex items-center gap-1.5">
                        <Globe className="h-3.5 w-3.5 text-accent-secondary" />
                        {evt.organizationName}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <Users className="h-3.5 w-3.5 text-accent" />
                        {evt.teamCount} teams
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <Link
                        to={
                          user?.platformRole === 'USER'
                            ? `/user/join/${evt.inviteCode}`
                            : `/join/${evt.inviteCode}`
                        }
                        className="flex-1"
                      >
                        <Button size="sm" className="w-full">
                          Join Event
                        </Button>
                      </Link>
                      <Link
                        to={
                          user
                            ? `${getPortalPrefix(user.platformRole)}/events/${evt.id}/leaderboard`
                            : `/events/${evt.id}/leaderboard`
                        }
                      >
                        <Button size="sm" variant="outline">
                          Leaderboard
                        </Button>
                      </Link>
                    </div>
                  </div>
                </Card>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section id="how-it-works" className="py-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-10">
          <div className="text-center max-w-2xl mx-auto space-y-2">
            <Badge tone="violet">WORKFLOW</Badge>
            <h2 className="font-display text-3xl sm:text-4xl font-bold">
              From Template to Champion in Minutes
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
            {HOW_IT_WORKS.map((item, idx) => (
              <motion.div
                key={item.step}
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.35, delay: idx * 0.08 }}
              >
                <Card className="h-full space-y-3 hover:border-accent/40">
                  <span className="font-mono text-xs font-bold text-accent">{item.step}</span>
                  <h3 className="font-display text-lg font-bold">{item.title}</h3>
                  <p className="text-sm text-text-secondary leading-relaxed">{item.desc}</p>
                </Card>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* Features */}
      <section id="features" className="py-20 bg-bg-secondary/40 border-y border-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-10">
          <div className="max-w-2xl space-y-2">
            <Badge tone="accent">PLATFORM CAPABILITIES</Badge>
            <h2 className="font-display text-3xl sm:text-4xl font-bold">
              Engineered for High-Stakes Competition
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {FEATURES.map((f, idx) => (
              <motion.div
                key={f.title}
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.35, delay: idx * 0.06 }}
              >
                <Card className="h-full space-y-3 hover:-translate-y-1 hover:border-accent/40">
                  <div className="h-10 w-10 rounded-xl bg-elevated flex items-center justify-center">
                    {f.icon}
                  </div>
                  <h3 className="font-display text-lg font-bold">{f.title}</h3>
                  <p className="text-sm text-text-secondary leading-relaxed">{f.desc}</p>
                </Card>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* Event Templates */}
      <section id="templates" className="py-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-10">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-2">
              <Badge tone="success">REUSABLE PRESETS</Badge>
              <h2 className="font-display text-3xl sm:text-4xl font-bold">
                Start with Proven Auction Blueprints
              </h2>
            </div>
            <Link to={user?.platformRole === 'ORGANIZER' ? '/organizer/events/new' : '/organizer/signup'}>
              <Button variant="outline">Customize Your Own</Button>
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {templates.map((tpl) => (
              <Card
                key={tpl.id}
                highlighted={tpl.id === 'electronic-auction-iete'}
                className="space-y-4"
              >
                <div className="flex items-center justify-between">
                  <Badge tone={tpl.id === 'electronic-auction-iete' ? 'accent' : 'neutral'}>
                    {tpl.badge}
                  </Badge>
                  <span className="text-xs text-text-secondary">{tpl.recommendedAudience}</span>
                </div>
                <div>
                  <h3 className="font-display text-xl font-bold">{tpl.name}</h3>
                  <p className="text-xs font-semibold text-accent tracking-wider mt-0.5">
                    {tpl.subtitle}
                  </p>
                </div>
                <p className="text-sm text-text-secondary">{tpl.description}</p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Badge tone="neutral">
                    Start: {tpl.defaultConfig.startingCredits.toLocaleString()} cr
                  </Badge>
                  <Badge tone="neutral">{tpl.defaultConfig.levels.length} Difficulty Tiers</Badge>
                  <Badge tone="neutral">
                    Team Size: {tpl.defaultConfig.teamSize}
                  </Badge>
                </div>
              </Card>
            ))}
          </div>
        </div>
      </section>

      {/* Demo Testimonials */}
      <section className="py-20 bg-bg-secondary/40 border-y border-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="space-y-2">
            <Badge tone="warning">DEMO SHOWCASE TESTIMONIALS</Badge>
            <h2 className="font-display text-2xl sm:text-3xl font-bold">
              Built for Organizers Everywhere
            </h2>
            <p className="text-xs text-text-secondary">
              Illustrative showcase scenarios demonstrating how student chapters and clubs run live auctions on {branding.platformName}.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {DEMO_TESTIMONIALS.map((t) => (
              <Card key={t.author} className="space-y-4 flex flex-col justify-between">
                <p className="text-sm text-text-primary leading-relaxed">“{t.quote}”</p>
                <div className="pt-3 border-t border-border">
                  <p className="text-xs font-semibold text-accent">{t.author}</p>
                  <p className="text-xs text-text-secondary">{t.org}</p>
                </div>
              </Card>
            ))}
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="text-center space-y-2">
            <Badge tone="accent">FAQ</Badge>
            <h2 className="font-display text-3xl font-bold">Frequently Asked Questions</h2>
          </div>

          <div className="space-y-3">
            {FAQS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <Card key={item.q} className="p-0 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="w-full px-5 py-4 text-left flex items-center justify-between gap-4 font-semibold text-sm sm:text-base"
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      className={`h-4 w-4 text-accent shrink-0 transition-transform ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-5 pb-4 text-sm text-text-secondary border-t border-border pt-3">
                      {item.a}
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-border bg-bg-secondary/70 py-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-text-secondary">
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-accent" />
            <span className="font-display font-bold text-text-primary">{branding.platformName}</span>
            <span>— {branding.tagline}</span>
          </div>
          <div className="flex items-center gap-5">
            <Link to="/organizer/signup" className="hover:text-text-primary">
              Create Event
            </Link>
            <Link to="/join" className="hover:text-text-primary">
              Join Event
            </Link>
            <Link to="/login" className="hover:text-text-primary">
              Sign In
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
