import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_EVENT_ADMIN_PERMISSIONS,
  canViewEvent,
  hasEventPermission,
  type EventAdminPermissions,
  type EventConfig,
  type EventRecord,
  type EventRole,
  type User,
} from '@auction-hub/shared';
import type { EventPermission } from '@auction-hub/shared';
import { queryOne } from '../db/schema.js';

interface DbEventRow {
  id: string;
  organization_id: string;
  organization_name?: string;
  owner_user_id: string;
  template_id: string;
  name: string;
  subtitle: string | null;
  tagline: string | null;
  description: string;
  category: string;
  mode: EventRecord['mode'];
  venue: string | null;
  starts_at: string;
  ends_at: string | null;
  registration_deadline: string | null;
  status: EventRecord['status'];
  visibility: EventRecord['visibility'];
  invite_code: string;
  theme_color: string;
  logo_url: string | null;
  banner_url: string | null;
  offline_mode_active: number;
  active_stage_round?: number;
  cover_url?: string | null;
  poster_url?: string | null;
  gallery_json?: string | null;
  config_json: string;
  created_at: string;
  updated_at: string;
}

interface DbEventMemberRow {
  id: string;
  event_id: string;
  user_id: string;
  role: EventRole;
  permissions_json: string;
  joined_at: string;
}

export function mapEventRow(row: DbEventRow): EventRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    ownerUserId: row.owner_user_id,
    templateId: row.template_id,
    name: row.name,
    subtitle: row.subtitle,
    tagline: row.tagline,
    description: row.description,
    category: row.category,
    mode: row.mode,
    venue: row.venue,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    registrationDeadline: row.registration_deadline,
    status: row.status,
    visibility: row.visibility,
    inviteCode: row.invite_code,
    themeColor: row.theme_color,
    logoUrl: row.logo_url,
    bannerUrl: row.banner_url,
    coverUrl: row.cover_url ?? null,
    posterUrl: row.poster_url ?? null,
    galleryImages: row.gallery_json ? JSON.parse(row.gallery_json) : [],
    activeStageRound: row.active_stage_round ?? 1,
    offlineModeActive: Boolean(row.offline_mode_active),
    config: JSON.parse(row.config_json) as EventConfig,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface EventAccessContext {
  event: EventRecord;
  role: EventRole | null;
  permissions: EventAdminPermissions;
  isOwner: boolean;
  canView: boolean;
  hasPermission: (perm: EventPermission) => boolean;
}

export function getEventAccess(
  db: DatabaseSync,
  eventId: string,
  user: User | undefined,
): EventAccessContext | null {
  const row = queryOne<DbEventRow>(
    db,
    `SELECT e.*, o.name as organization_name
     FROM events e
     JOIN organizations o ON o.id = e.organization_id
     WHERE e.id = ?`,
    eventId,
  );
  if (!row) return null;

  const event = mapEventRow(row);
  const isOwner = Boolean(
    user && user.platformRole === 'ORGANIZER' && event.ownerUserId === user.id,
  );

  let member: DbEventMemberRow | undefined;
  if (user && user.platformRole !== 'CREATOR') {
    member = queryOne<DbEventMemberRow>(
      db,
      `SELECT * FROM event_members WHERE event_id = ? AND user_id = ?`,
      eventId,
      user.id,
    );
  }

  const effectiveRole: EventRole | null = isOwner ? 'EVENT_ORGANIZER' : (member?.role ?? null);
  const parsedPerms = member?.permissions_json
    ? ({ ...DEFAULT_EVENT_ADMIN_PERMISSIONS, ...JSON.parse(member.permissions_json) } as EventAdminPermissions)
    : DEFAULT_EVENT_ADMIN_PERMISSIONS;

  const canView = canViewEvent(event.visibility, user?.platformRole, effectiveRole, isOwner);

  return {
    event,
    role: effectiveRole,
    permissions: parsedPerms,
    isOwner,
    canView,
    hasPermission: (perm: EventPermission) =>
      hasEventPermission(user?.platformRole, effectiveRole, perm, parsedPerms),
  };
}
