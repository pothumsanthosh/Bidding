import { Link } from 'react-router-dom';
import { Layers, PlusCircle } from 'lucide-react';
import { EVENT_TEMPLATES } from '@auction-hub/shared';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Badge, Button, Card } from '../components/ui/Primitives';

export function OrganizerTemplatesPage() {
  const { user } = useAuth();

  return (
    <AppShell userSummary={user}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <Badge tone="accent">CONFIGURABLE ENGINE BLUEPRINTS</Badge>
            <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
              Auction Templates & Rules
            </h1>
            <p className="text-sm text-text-secondary">
              Launch an event directly from a proven blueprint and customize levels, multipliers, and recovery rules.
            </p>
          </div>
          <Link to="/organizer/events/new" className="shrink-0">
            <Button size="sm" className="whitespace-nowrap">
              <PlusCircle className="h-4 w-4" /> Custom Event
            </Button>
          </Link>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {EVENT_TEMPLATES.map((tpl) => (
            <Card
              key={tpl.id}
              highlighted={tpl.id === 'electronic-auction-iete'}
              className="flex flex-col justify-between space-y-5"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <Badge tone={tpl.id === 'electronic-auction-iete' ? 'accent' : 'neutral'}>
                    {tpl.badge}
                  </Badge>
                  <span className="text-xs text-text-secondary">{tpl.recommendedAudience}</span>
                </div>
                <div>
                  <h2 className="font-display text-xl font-bold flex items-center gap-2">
                    <Layers className="h-5 w-5 text-accent" />
                    {tpl.name}
                  </h2>
                  <p className="text-xs font-semibold text-accent mt-0.5">{tpl.subtitle}</p>
                </div>
                <p className="text-sm text-text-secondary">{tpl.description}</p>

                <div className="flex flex-wrap gap-2 pt-1">
                  <Badge tone="neutral">
                    Start: {tpl.defaultConfig.startingCredits.toLocaleString()} cr
                  </Badge>
                  <Badge tone="neutral">{tpl.defaultConfig.levels.length} Tiers</Badge>
                  <Badge tone="neutral">Team Size: {tpl.defaultConfig.teamSize}</Badge>
                  {tpl.defaultConfig.recoveryRule.enabled && (
                    <Badge tone="success">Recovery Wheel Enabled</Badge>
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-border">
                <Link to={`/organizer/events/new?template=${tpl.id}`}>
                  <Button className="w-full" size="sm">
                    Use Template & Create Event
                  </Button>
                </Link>
              </div>
            </Card>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
