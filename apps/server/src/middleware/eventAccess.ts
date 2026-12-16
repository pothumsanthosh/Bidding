import {
  DEFAULT_EVENT_ADMIN_PERMISSIONS,
  canViewEvent,
  hasEventPermission,
  type EventAdminPermissions,
  type EventConfig,
  type EventPermission,
  type EventRecord,
  type EventRole,
  type User,
} from '@auction-hub/shared';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';

export function mapEventDoc(doc: Record<string, unknown>, orgNameFallback?: string): EventRecord {
  const rawGallery = doc.galleryImages ?? doc.gallery_json;
  const galleryImages = Array.isArray(rawGallery)
    ? rawGallery
    : typeof rawGallery === 'string' && rawGallery
      ? JSON.parse(rawGallery)
      : [];

  const rawConfig = doc.config ?? doc.config_json;
  const config = (
    typeof rawConfig === 'string' ? JSON.parse(rawConfig) : rawConfig
  ) as EventConfig;

  return {
    id: String(doc.id ?? ''),
    organizationId: String(doc.organizationId ?? doc.organization_id ?? ''),
    organizationName:
      (doc.organizationName ?? doc.organization_name ?? orgNameFallback) as string | undefined,
    ownerUserId: String(doc.ownerUserId ?? doc.owner_user_id ?? ''),
    templateId: String(doc.templateId ?? doc.template_id ?? ''),
    name: String(doc.name ?? ''),
    subtitle: (doc.subtitle ?? null) as string | null,
    tagline: (doc.tagline ?? null) as string | null,
    description: String(doc.description ?? ''),
    category: String(doc.category ?? ''),
    mode: (doc.mode ?? 'HYBRID') as EventRecord['mode'],
    venue: (doc.venue ?? null) as string | null,
    startsAt: String(doc.startsAt ?? doc.starts_at ?? ''),
    endsAt: (doc.endsAt ?? doc.ends_at ?? null) as string | null,
    registrationDeadline: (doc.registrationDeadline ?? doc.registration_deadline ?? null) as string | null,
    status: (doc.status ?? 'DRAFT') as EventRecord['status'],
    visibility: (doc.visibility ?? 'PUBLIC') as EventRecord['visibility'],
    inviteCode: String(doc.inviteCode ?? doc.invite_code ?? ''),
    themeColor: String(doc.themeColor ?? doc.theme_color ?? '#43D9C5'),
    logoUrl: (doc.logoUrl ?? doc.logo_url ?? null) as string | null,
    bannerUrl: (doc.bannerUrl ?? doc.banner_url ?? null) as string | null,
    coverUrl: (doc.coverUrl ?? doc.cover_url ?? null) as string | null,
    posterUrl: (doc.posterUrl ?? doc.poster_url ?? null) as string | null,
    galleryImages,
    activeStageRound: Number(doc.activeStageRound ?? doc.active_stage_round ?? 1),
    offlineModeActive: Boolean(doc.offlineModeActive ?? doc.offline_mode_active ?? false),
    pausedFromStatus: (doc.pausedFromStatus ?? null) as EventRecord['pausedFromStatus'],
    pausedAt: (doc.pausedAt ?? null) as string | null,
    runNumber: Number(doc.runNumber ?? 1),
    restartingAt: (doc.restartingAt ?? null) as string | null,
    lastRestartedAt: (doc.lastRestartedAt ?? null) as string | null,
    config,
    createdAt: String(doc.createdAt ?? doc.created_at ?? ''),
    updatedAt: String(doc.updatedAt ?? doc.updated_at ?? ''),
  };
}

export const mapEventRow = mapEventDoc;

export interface EventAccessContext {
  event: EventRecord;
  role: EventRole | null;
  permissions: EventAdminPermissions;
  isOwner: boolean;
  canView: boolean;
  hasPermission: (perm: EventPermission) => boolean;
}

export async function getEventAccess(
  db: FirestoreDb,
  eventId: string,
  user: User | undefined,
): Promise<EventAccessContext | null> {
  const eventSnap = await db.collection(COLLECTIONS.events).doc(eventId).get();
  if (!eventSnap.exists || !eventSnap.data()) return null;

  const eventData = eventSnap.data()!;
  let orgName = eventData.organizationName as string | undefined;
  if (!orgName && typeof eventData.organizationId === 'string' && eventData.organizationId) {
    const orgSnap = await db.collection(COLLECTIONS.organizations).doc(eventData.organizationId).get();
    orgName = orgSnap.data()?.name as string | undefined;
  }

  const event = mapEventDoc(eventData, orgName);
  const isOwner = Boolean(
    user && user.platformRole === 'ORGANIZER' && event.ownerUserId === user.id,
  );

  let memberDoc: Record<string, unknown> | undefined;
  if (user && user.platformRole !== 'CREATOR') {
    const memberSnap = await db
      .collection(COLLECTIONS.eventMembers)
      .doc(`${eventId}_${user.id}`)
      .get();
    if (memberSnap.exists) {
      memberDoc = memberSnap.data();
    } else {
      const qSnap = await db
        .collection(COLLECTIONS.eventMembers)
        .where('eventId', '==', eventId)
        .where('userId', '==', user.id)
        .limit(1)
        .get();
      if (!qSnap.empty) {
        memberDoc = qSnap.docs[0]?.data();
      }
    }
  }

  const effectiveRole: EventRole | null = isOwner
    ? 'EVENT_ORGANIZER'
    : ((memberDoc?.role as EventRole | undefined) ?? null);
  const rawPerms = memberDoc?.permissions ?? memberDoc?.permissions_json;
  const parsedPerms = rawPerms
    ? ({
        ...DEFAULT_EVENT_ADMIN_PERMISSIONS,
        ...(typeof rawPerms === 'string' ? JSON.parse(rawPerms) : rawPerms),
      } as EventAdminPermissions)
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
