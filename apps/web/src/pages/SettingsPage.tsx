import React, { useState } from 'react';
import { apiRequest } from '../lib/api';
import { getPortalLabel } from '../lib/portal';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { AppShell } from '../components/layout/AppShell';
import { Badge, Button, Card, Input, useToast } from '../components/ui/Primitives';
import { ImageUploader } from '../components/media/ImageUploader';

export function SettingsPage() {
  const { user, updateProfile, logout } = useAuth();
  const { theme, setTheme, reducedMotion, setReducedMotion, branding, setBranding } = useTheme();
  const { pushToast } = useToast();

  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(user?.avatarUrl ?? null);
  const [platformName, setPlatformName] = useState(branding.platformName);
  const [tagline, setTagline] = useState(branding.tagline);
  const [platformLogoUrl, setPlatformLogoUrl] = useState<string | null>(branding.logoUrl ?? null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateProfile({
        displayName,
        avatarUrl: avatarUrl || null,
        preferredTheme: theme,
        reducedMotion,
      });
      pushToast({ tone: 'success', title: 'Profile settings saved' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to update profile',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateProfile({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      pushToast({ tone: 'success', title: 'Password updated securely' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Password change failed',
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell userSummary={user}>
      <div className="max-w-3xl space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold">Profile & Account Settings</h1>
            <p className="text-sm text-text-secondary">
              Manage your identity, appearance, and accessibility preferences.
            </p>
          </div>
          {user && <Badge tone="accent">{getPortalLabel(user.platformRole)}</Badge>}
        </div>

        <Card className="space-y-4">
          <h2 className="font-display text-lg font-bold">Identity & Appearance</h2>
          <form onSubmit={handleSaveProfile} className="space-y-4">
            <Input
              label="Display Name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              required
            />
            <ImageUploader
              label="Profile Picture"
              hint="Visible on your portal sidebar and team roster (1:1)"
              kind="USER_AVATAR"
              defaultAspect="1:1"
              previewFit="cover"
              previewClassName="h-28 w-28 rounded-2xl mx-auto"
              value={avatarUrl}
              onChange={(url) => {
                setAvatarUrl(url);
                void updateProfile({ avatarUrl: url });
              }}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
              <div className="rounded-xl border border-border p-3.5 flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold">Theme Appearance</p>
                  <p className="text-xs text-text-secondary">Dark mode default</p>
                </div>
                <div className="flex gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant={theme === 'dark' ? 'primary' : 'outline'}
                    onClick={() => setTheme('dark')}
                  >
                    Dark
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={theme === 'light' ? 'primary' : 'outline'}
                    onClick={() => setTheme('light')}
                  >
                    Light
                  </Button>
                </div>
              </div>

              <div className="rounded-xl border border-border p-3.5 flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold">Reduced Motion</p>
                  <p className="text-xs text-text-secondary">Minimize animations</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={reducedMotion ? 'primary' : 'outline'}
                  onClick={() => setReducedMotion(!reducedMotion)}
                >
                  {reducedMotion ? 'Enabled' : 'Off'}
                </Button>
              </div>
            </div>

            <div className="flex justify-end">
              <Button type="submit" loading={saving}>
                Save Preferences
              </Button>
            </div>
          </form>
        </Card>

        <Card className="space-y-4">
          <h2 className="font-display text-lg font-bold">Security & Password</h2>
          <form onSubmit={handlePasswordChange} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Current Password"
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
            <Input
              label="New Password (min 8 chars)"
              type="password"
              minLength={8}
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <div className="sm:col-span-2 flex justify-between items-center">
              <Button type="button" variant="danger" size="sm" onClick={logout}>
                Sign Out
              </Button>
              <Button type="submit" variant="secondary" loading={saving}>
                Update Password
              </Button>
            </div>
          </form>
        </Card>

        {user?.platformRole === 'CREATOR' && (
          <Card className="space-y-4">
            <h2 className="font-display text-lg font-bold">Platform White-Label Branding</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSaving(true);
                try {
                  const res = await apiRequest<{ settings: typeof branding }>('/api/platform/admin/settings', {
                    method: 'PATCH',
                    body: JSON.stringify({
                      platformName,
                      tagline,
                      logoUrl: platformLogoUrl,
                    }),
                  });
                  setBranding(res.settings);
                  pushToast({ tone: 'success', title: 'Platform branding updated' });
                } catch (err) {
                  pushToast({
                    tone: 'error',
                    title: 'Update failed',
                    message: err instanceof Error ? err.message : undefined,
                  });
                } finally {
                  setSaving(false);
                }
              }}
              className="grid grid-cols-1 sm:grid-cols-2 gap-4"
            >
              <Input
                label="Platform Name"
                value={platformName}
                onChange={(e) => setPlatformName(e.target.value)}
                required
              />
              <Input
                label="Tagline"
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                required
              />
              <div className="sm:col-span-2">
                <ImageUploader
                  label="Platform Logo"
                  hint="Replaces default brand icon across landing page and sidebars"
                  kind="PLATFORM_LOGO"
                  defaultAspect="1:1"
                  previewFit="contain"
                  previewClassName="h-24 w-24 rounded-xl mx-auto"
                  value={platformLogoUrl}
                  onChange={async (url) => {
                    setPlatformLogoUrl(url);
                    const res = await apiRequest<{ settings: typeof branding }>('/api/platform/admin/settings', {
                      method: 'PATCH',
                      body: JSON.stringify({ logoUrl: url }),
                    });
                    setBranding(res.settings);
                  }}
                />
              </div>
              <div className="sm:col-span-2 flex justify-end">
                <Button type="submit" size="sm" loading={saving}>
                  Save Branding
                </Button>
              </div>
            </form>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
