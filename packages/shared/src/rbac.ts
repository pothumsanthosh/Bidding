import type { EventAdminPermissions, EventRole, PlatformRole } from './types.js';

export type PlatformPermission =
  | 'portal:creator'
  | 'portal:organizer'
  | 'portal:user'
  | 'event:create'
  | 'platform:manage_settings'
  | 'platform:monitor';

export type EventPermission =
  | 'event:view_private'
  | 'event:configure'
  | 'event:delete'
  | 'event:lifecycle'
  | 'event:operate_auction'
  | 'event:manage_questions'
  | 'event:manage_teams'
  | 'event:adjust_credits'
  | 'event:manage_offline'
  | 'event:submit_bid'
  | 'event:activate_recovery'
  | 'event:view_team_private'
  | 'event:view_analytics'
  | 'event:view_public';

const PLATFORM_ROLE_PERMISSIONS: Record<PlatformRole, PlatformPermission[]> = {
  CREATOR: ['portal:creator', 'platform:manage_settings', 'platform:monitor'],
  ORGANIZER: ['portal:organizer', 'event:create'],
  USER: ['portal:user'],
};

const BASE_EVENT_ROLE_PERMISSIONS: Record<EventRole, EventPermission[]> = {
  EVENT_ORGANIZER: [
    'event:view_private',
    'event:configure',
    'event:delete',
    'event:lifecycle',
    'event:operate_auction',
    'event:manage_questions',
    'event:manage_teams',
    'event:adjust_credits',
    'event:manage_offline',
    'event:view_analytics',
    'event:view_public',
  ],
  EVENT_ADMIN: [
    'event:view_private',
    'event:view_analytics',
    'event:view_public',
  ],
  TEAM_LEAD: [
    'event:view_private',
    'event:submit_bid',
    'event:activate_recovery',
    'event:view_team_private',
    'event:view_public',
  ],
  TEAM_MEMBER: [
    'event:view_private',
    'event:view_team_private',
    'event:view_public',
  ],
  SPECTATOR: [
    'event:view_public',
  ],
};

export const DEFAULT_EVENT_ADMIN_PERMISSIONS: EventAdminPermissions = {
  canOperateAuction: true,
  canManageQuestions: true,
  canManageTeams: true,
  canAdjustCredits: true,
  canManageOffline: true,
};

export function hasPlatformPermission(
  platformRole: PlatformRole | undefined,
  permission: PlatformPermission,
): boolean {
  if (!platformRole) return false;
  return PLATFORM_ROLE_PERMISSIONS[platformRole].includes(permission);
}

export function hasEventPermission(
  platformRole: PlatformRole | undefined,
  eventRole: EventRole | null | undefined,
  permission: EventPermission,
  adminPermissions?: Partial<EventAdminPermissions> | null,
): boolean {
  if (!eventRole) {
    return false;
  }

  // Enforce strict portal boundaries:
  // - Creator (Platform Owner) performs platform oversight only — never creates, configures, or operates events
  // - Organizer creates, configures, and operates their own events — never bids as a player
  // - User participates in bidding, recovery, and viewing — never accesses organizer/creator management controls
  if (platformRole === 'CREATOR') {
    return false;
  }

  if (platformRole === 'USER') {
    const userAllowed: EventPermission[] = [
      'event:view_private',
      'event:submit_bid',
      'event:activate_recovery',
      'event:view_team_private',
      'event:view_public',
    ];
    if (!userAllowed.includes(permission)) return false;
  }

  if (BASE_EVENT_ROLE_PERMISSIONS[eventRole].includes(permission)) {
    return true;
  }

  if (eventRole === 'EVENT_ADMIN' && adminPermissions) {
    switch (permission) {
      case 'event:operate_auction':
        return Boolean(adminPermissions.canOperateAuction);
      case 'event:manage_questions':
        return Boolean(adminPermissions.canManageQuestions);
      case 'event:manage_teams':
        return Boolean(adminPermissions.canManageTeams);
      case 'event:adjust_credits':
        return Boolean(adminPermissions.canAdjustCredits);
      case 'event:manage_offline':
        return Boolean(adminPermissions.canManageOffline);
      default:
        return false;
    }
  }

  return false;
}

export function canViewEvent(
  visibility: 'PUBLIC' | 'PRIVATE',
  _platformRole: PlatformRole | undefined,
  eventRole: EventRole | null | undefined,
  isOwner: boolean,
): boolean {
  if (isOwner) return true;
  if (visibility === 'PUBLIC') return true;
  return Boolean(eventRole);
}
