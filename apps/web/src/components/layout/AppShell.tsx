import React, { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  LayoutDashboard,
  PlusCircle,
  Trophy,
  Menu,
  X,
  Sun,
  Moon,
  Sparkles,
  LogIn,
  LogOut,
  Layers,
  Settings,
  Compass,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type { PlatformRole } from '@auction-hub/shared';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { getPortalHome, getPortalLabel } from '../../lib/portal';
import { Badge, cn } from '../ui/Primitives';
import { AuthorizedImage } from '../media/AuthorizedImage';

export interface NavItem {
  to: string;
  label: string;
  icon: React.ReactNode;
}

function getNavForRole(role: PlatformRole | undefined): NavItem[] {
  if (role === 'CREATOR') {
    return [
      { to: '/creator', label: 'Platform Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
      { to: '/creator/settings', label: 'Platform Settings', icon: <Settings className="h-4 w-4" /> },
    ];
  }
  if (role === 'ORGANIZER') {
    return [
      { to: '/organizer', label: 'Organizer Dashboard', icon: <Sparkles className="h-4 w-4" /> },
      { to: '/organizer/events/new', label: 'Create Event', icon: <PlusCircle className="h-4 w-4" /> },
      { to: '/organizer/templates', label: 'Templates & Rules', icon: <Layers className="h-4 w-4" /> },
      { to: '/organizer/settings', label: 'Profile & Settings', icon: <Settings className="h-4 w-4" /> },
    ];
  }
  if (role === 'USER') {
    return [
      { to: '/user', label: 'User Dashboard', icon: <LayoutDashboard className="h-4 w-4" /> },
      { to: '/user/join', label: 'Join Event', icon: <Compass className="h-4 w-4" /> },
      { to: '/user/settings', label: 'Profile & Settings', icon: <Settings className="h-4 w-4" /> },
    ];
  }
  return [
    { to: '/join', label: 'Discover Events', icon: <Compass className="h-4 w-4" /> },
    { to: '/login', label: 'Sign In', icon: <LogIn className="h-4 w-4" /> },
  ];
}

export function AppShell({
  children,
  navItems,
  userSummary,
}: {
  children: React.ReactNode;
  navItems?: NavItem[];
  userSummary?: {
    displayName: string;
    email: string;
    platformRole: PlatformRole;
    avatarUrl?: string | null;
  } | null;
}) {
  const { theme, toggleTheme, branding } = useTheme();
  const { logout } = useAuth();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  const resolvedNav = useMemo(
    () => navItems ?? getNavForRole(userSummary?.platformRole),
    [navItems, userSummary?.platformRole],
  );
  const portalHome = getPortalHome(userSummary?.platformRole);
  const portalLabel = getPortalLabel(userSummary?.platformRole);

  const handleLogout = () => {
    logout();
    setMobileOpen(false);
    navigate('/login');
  };

  return (
    <div className="min-h-screen flex bg-bg text-text-primary">
      {/* Desktop Sidebar */}
      <aside
        className={cn(
          'hidden md:flex flex-col border-r border-border bg-bg-secondary/80 backdrop-blur-md transition-all duration-200 sticky top-0 h-screen shrink-0',
          collapsed ? 'w-[76px]' : 'w-68 lg:w-72',
        )}
      >
        <div className="flex items-center justify-between gap-2 px-3.5 py-3 min-h-16 border-b border-border">
          <Link to={portalHome} className="flex items-center gap-2.5 min-w-0 flex-1">
            {branding.logoUrl ? (
              <div className="h-9 w-9 rounded-xl overflow-hidden border border-accent/40 bg-bg-primary shrink-0">
                <AuthorizedImage
                  src={branding.logoUrl}
                  alt={branding.platformName}
                  fit="contain"
                  className="h-9 w-9"
                />
              </div>
            ) : (
              <div className="h-9 w-9 rounded-xl bg-accent/20 border border-accent/40 flex items-center justify-center text-accent font-display font-bold shrink-0">
                <Trophy className="h-4 w-4" />
              </div>
            )}
            {!collapsed && (
              <div className="min-w-0 flex-1">
                <p className="font-display font-bold text-sm tracking-wide text-text-primary truncate">
                  {branding.platformName}
                </p>
                <p className="text-[9.5px] tracking-[0.11em] text-accent uppercase leading-tight whitespace-nowrap">
                  {branding.tagline}
                </p>
              </div>
            )}
          </Link>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated shrink-0"
            aria-label="Toggle sidebar"
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        {!collapsed && userSummary && (
          <div className="px-4 pt-3 pb-1">
            <Badge tone={userSummary.platformRole === 'CREATOR' ? 'violet' : userSummary.platformRole === 'ORGANIZER' ? 'accent' : 'success'}>
              {portalLabel}
            </Badge>
          </div>
        )}

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {resolvedNav.map((item) => {
            const isExactPortalRoot =
              item.to === '/creator' || item.to === '/organizer' || item.to === '/user';
            const active = isExactPortalRoot
              ? location.pathname === item.to
              : location.pathname === item.to || location.pathname.startsWith(item.to + '/');
            return (
              <Link
                key={item.to}
                to={item.to}
                className={cn(
                  'relative flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors',
                  active
                    ? 'text-accent'
                    : 'text-text-secondary hover:text-text-primary hover:bg-elevated/60',
                )}
              >
                {active && (
                  <motion.span
                    layoutId="activeNavIndicator"
                    className="absolute inset-0 rounded-xl bg-accent/12 border border-accent/30"
                    transition={{ type: 'spring', stiffness: 360, damping: 30 }}
                  />
                )}
                <span className="relative z-10">{item.icon}</span>
                {!collapsed && <span className="relative z-10 truncate">{item.label}</span>}
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-border space-y-2">
          <button
            type="button"
            onClick={toggleTheme}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-border text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-elevated"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            {!collapsed && <span>{theme === 'dark' ? 'Light Mode' : 'Dark Mode'}</span>}
          </button>
          {userSummary ? (
            <div className="space-y-2">
              <div className="px-3 py-2 rounded-xl bg-elevated/60 border border-border flex items-center gap-2.5">
                {userSummary.avatarUrl && (
                  <div className="h-8 w-8 rounded-full overflow-hidden border border-accent/40 shrink-0">
                    <AuthorizedImage
                      src={userSummary.avatarUrl}
                      alt={userSummary.displayName}
                      fit="cover"
                      className="h-8 w-8"
                    />
                  </div>
                )}
                {!collapsed ? (
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold truncate">{userSummary.displayName}</p>
                    <p className="text-[11px] text-text-secondary truncate">{userSummary.email}</p>
                  </div>
                ) : !userSummary.avatarUrl ? (
                  <p className="text-xs font-bold text-center text-accent flex-1">
                    {userSummary.displayName.slice(0, 2).toUpperCase()}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-danger/10 text-danger border border-danger/30 text-xs font-semibold hover:bg-danger/20"
              >
                <LogOut className="h-3.5 w-3.5" />
                {!collapsed && <span>Sign Out</span>}
              </button>
            </div>
          ) : (
            <Link
              to="/login"
              className="flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-accent/15 text-accent text-xs font-semibold"
            >
              <LogIn className="h-3.5 w-3.5" />
              {!collapsed && <span>Sign In</span>}
            </Link>
          )}
        </div>
      </aside>

      {/* Main Content + Mobile Header */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="md:hidden sticky top-0 z-40 flex items-center justify-between px-4 h-14 bg-bg-secondary/90 backdrop-blur-md border-b border-border">
          <Link to={portalHome} className="flex items-center gap-2 font-display font-bold text-sm min-w-0">
            <Trophy className="h-4 w-4 text-accent shrink-0" />
            <span className="truncate">{branding.platformName}</span>
          </Link>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-lg text-text-secondary hover:bg-elevated"
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="p-2 rounded-lg text-text-primary hover:bg-elevated"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
          </div>
        </header>

        <AnimatePresence>
          {mobileOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 bg-black/65 md:hidden"
              onClick={() => setMobileOpen(false)}
            >
              <motion.div
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ type: 'tween', duration: 0.2 }}
                onClick={(e) => e.stopPropagation()}
                className="w-72 h-full bg-bg-secondary border-r border-border p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between pb-3 border-b border-border">
                    <div>
                      <p className="font-display font-bold text-sm">{branding.platformName}</p>
                      <p className="text-[9.5px] tracking-widest text-accent uppercase">
                        {branding.tagline}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMobileOpen(false)}
                      aria-label="Close menu"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>
                  {userSummary && (
                    <div className="px-2 py-1">
                      <Badge tone="accent">{portalLabel}</Badge>
                    </div>
                  )}
                  {resolvedNav.map((item) => (
                    <Link
                      key={item.to}
                      to={item.to}
                      onClick={() => setMobileOpen(false)}
                      className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-text-primary hover:bg-elevated"
                    >
                      {item.icon}
                      <span>{item.label}</span>
                    </Link>
                  ))}
                </div>

                <div className="pt-3 border-t border-border space-y-2">
                  {userSummary ? (
                    <>
                      <div className="px-3 py-2 rounded-xl bg-elevated/60 border border-border">
                        <p className="text-xs font-semibold truncate">{userSummary.displayName}</p>
                        <p className="text-[11px] text-text-secondary truncate">
                          {userSummary.email}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleLogout}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-danger/10 text-danger border border-danger/30 text-xs font-semibold"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        <span>Sign Out</span>
                      </button>
                    </>
                  ) : (
                    <Link
                      to="/login"
                      onClick={() => setMobileOpen(false)}
                      className="flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-accent/15 text-accent text-xs font-semibold"
                    >
                      <LogIn className="h-3.5 w-3.5" />
                      <span>Sign In</span>
                    </Link>
                  )}
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        <main className="flex-1 p-4 md:p-8 max-w-7xl w-full mx-auto min-w-0">{children}</main>
      </div>
    </div>
  );
}
