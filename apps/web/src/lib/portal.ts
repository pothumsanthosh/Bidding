import type { PlatformRole } from '@auction-hub/shared';

export function getPortalHome(role: PlatformRole | undefined): string {
  switch (role) {
    case 'CREATOR':
      return '/creator';
    case 'ORGANIZER':
      return '/organizer';
    case 'USER':
      return '/user';
    default:
      return '/login';
  }
}

export function getPortalPrefix(role: PlatformRole | undefined): string {
  switch (role) {
    case 'CREATOR':
      return '/creator';
    case 'ORGANIZER':
      return '/organizer';
    case 'USER':
      return '/user';
    default:
      return '/user';
  }
}

export function getPortalLabel(role: PlatformRole | undefined): string {
  switch (role) {
    case 'CREATOR':
      return 'Creator Portal';
    case 'ORGANIZER':
      return 'Organizer Portal';
    case 'USER':
      return 'User Portal';
    default:
      return 'Auction Hub';
  }
}
