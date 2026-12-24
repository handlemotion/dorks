# SettingsKit Implementation Patterns

## Pattern 1: Tabbed Settings Page (Component API)

```tsx
import { useState } from 'react';
import { GitHubDark } from '@ridemountainpig/svgl-react';
import '@handlemotion/settingskit/styles.css';
import {
  ActionRow,
  Button,
  ConfirmDialog,
  EmptyState,
  LinkRow,
  ProfileRow,
  SectionAction,
  SelectRow,
  SettingsDialog,
  SettingsIsland,
  SettingsPage,
  SettingsToaster,
  TextInput,
  ThemeRow,
  ToggleRow,
  ValueRow,
  useSettingsNotify,
  useTheme,
} from '@handlemotion/settingskit';

export function AppSettings() {
  const toast = useSettingsNotify();
  const [theme, setTheme] = useTheme();
  const [name, setName] = useState('Alex Rivera');
  const [draftName, setDraftName] = useState(name);
  const [nameDialogOpen, setNameDialogOpen] = useState(false);
  const [model, setModel] = useState('pro');
  const [digests, setDigests] = useState(true);
  const [signOutOpen, setSignOutOpen] = useState(false);

  return (
    <>
      <SettingsPage
        defaultTab="general"
        tabs={[
          { id: 'general', label: 'General' },
          { id: 'connections', label: 'Connections' },
        ]}
      >
        {(tab) =>
          tab === 'general' ? (
            <>
              <SettingsIsland>
                <ProfileRow
                  name={name}
                  subtitle="alex@example.com"
                  actionLabel="Sign out"
                  actionVariant="danger"
                  onAction={() => setSignOutOpen(true)}
                />
              </SettingsIsland>

              <SettingsIsland title="Preferences">
                <SelectRow
                  label="Model"
                  value={model}
                  options={[
                    { value: 'fast', label: 'Fast' },
                    { value: 'pro', label: 'Pro' },
                  ]}
                  onChange={setModel}
                />
                <ToggleRow
                  label="Daily summary"
                  description="Send a morning recap of completed tasks"
                  checked={digests}
                  onChange={setDigests}
                />
              </SettingsIsland>

              <SettingsIsland title="Account">
                <ValueRow
                  label="Name"
                  value={name}
                  onEdit={() => {
                    setDraftName(name);
                    setNameDialogOpen(true);
                  }}
                />
                <ThemeRow value={theme} onChange={setTheme} />
                <LinkRow
                  label="Documentation"
                  href="https://example.com/docs"
                  external
                />
              </SettingsIsland>
            </>
          ) : (
            <SettingsIsland
              title="Integrations"
              action={<SectionAction onClick={() => toast.success('Add flow opened')}>+ Add</SectionAction>}
              empty={<EmptyState title="No integrations connected" />}
            >
              {/* Prefer @ridemountainpig/svgl-react for known providers, or faviconUrl for automatic favicons */}
              <ActionRow
                label="GitHub"
                icon={<GitHubDark width={16} height={16} />}
                status="connected"
                description="Connected · 4 repositories"
                actionLabel="Disconnect"
                actionVariant="danger"
                onAction={() => toast.success('GitHub disconnected')}
              />
              <ActionRow
                label="Acme"
                faviconUrl="https://acme.example.com"
                status="idle"
                description="Not connected"
                actionLabel="Connect"
                onAction={() => toast.success('Acme connected')}
              />
            </SettingsIsland>
          )
        }
      </SettingsPage>

      <SettingsDialog
        open={nameDialogOpen}
        onOpenChange={setNameDialogOpen}
        title="Edit name"
        description="Shown across your workspace and shared links."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setName(draftName.trim() || name);
            setNameDialogOpen(false);
            toast.success('Name updated');
          }}
        >
          <TextInput
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder="Your name"
            autoFocus
          />
          <div className="sk-dialog-actions">
            <Button onClick={() => setNameDialogOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary">Save</Button>
          </div>
        </form>
      </SettingsDialog>

      <ConfirmDialog
        open={signOutOpen}
        onOpenChange={setSignOutOpen}
        title="Sign out?"
        description="You will need to sign in again on this browser."
        confirmLabel="Sign out"
        variant="danger"
        onConfirm={() => {
          setSignOutOpen(false);
          toast.success('Signed out');
        }}
      />

      <SettingsToaster />
    </>
  );
}
```

## Pattern 2: Declarative Schema / JSON API (`<SettingsRenderer />`)

Use when generating settings directly from JSON or config:

```tsx
import { useState } from 'react';
import {
  SettingsRenderer,
  useSettingsNotify,
  useTheme,
  type SettingsSchema,
  type SettingsValueMap,
} from '@handlemotion/settingskit';

const schema: SettingsSchema = {
  islands: [
    {
      id: 'notifications',
      title: 'Notifications',
      rows: [
        {
          kind: 'toggle',
          id: 'push',
          label: 'Push notifications',
          description: 'Alert when background runs finish',
        },
        {
          kind: 'select',
          id: 'digest',
          label: 'Email digest',
          options: [
            { value: 'off', label: 'Off' },
            { value: 'daily', label: 'Daily' },
            { value: 'weekly', label: 'Weekly' },
          ],
        },
        { kind: 'theme', id: 'theme' },
      ],
    },
  ],
};

export function SchemaSettings() {
  const toast = useSettingsNotify();
  const [theme, setTheme] = useTheme();
  const [values, setValues] = useState<SettingsValueMap>({
    push: true,
    digest: 'daily',
    theme,
  });

  return (
    <SettingsRenderer
      schema={schema}
      values={{ ...values, theme }}
      onChange={(id, next) => {
        if (id === 'theme' && (next === 'system' || next === 'dark' || next === 'light')) {
          setTheme(next);
          return;
        }
        setValues((prev) => ({ ...prev, [id]: next }));
      }}
      onAction={(actionId) => toast.success(`Triggered ${actionId}`)}
    />
  );
}
```

## Pattern 3: Collection Island with RowMenu (3+ Actions, Icons Required)

Every item in a 3-dot overflow menu (`RowMenu`) should include a `14px` outlined/line icon:

```tsx
import { Copy, Pencil, Trash2 } from 'lucide-react';

<SettingsIsland
  title="Devices"
  action={<SectionAction onClick={openAddDevice}>+ Add device</SectionAction>}
>
  {devices.map((device) => (
    <ActionRow
      key={device.id}
      label={device.name}
      description={`${device.platform} · ${device.lastSeen}`}
      status={device.online ? 'online' : 'idle'}
      statusLabel={device.online ? 'Online' : 'Offline'}
      menuItems={[
        { label: 'Edit', icon: <Pencil size={14} />, onSelect: () => editDevice(device) },
        { label: 'Copy device ID', icon: <Copy size={14} />, onSelect: () => copyId(device.id) },
        { type: 'separator' },
        {
          label: 'Remove device',
          icon: <Trash2 size={14} />,
          tone: 'danger',
          onSelect: () => removeDevice(device),
        },
      ]}
    />
  ))}
</SettingsIsland>
```

## Pattern 4: Wire a Host App's Own Dropdowns & Toasts (`<SettingsKitProvider>`)

Override any subset of controls and route toasts to your app's own notification system. Anything omitted falls back to SettingsKit's built-in UI:

```tsx
import {
  SettingsKitProvider,
  type InlineSelectProps,
  type RowMenuProps,
} from '@handlemotion/settingskit';
import { AppDropdownMenu, AppSelect, appToast } from '@/components/ui';

function HostMenu({ ariaLabel, items, disabled }: RowMenuProps) {
  return <AppDropdownMenu ariaLabel={ariaLabel} items={items} disabled={disabled} />;
}

function HostSelect<T extends string>(props: InlineSelectProps<T>) {
  return <AppSelect {...props} />;
}

export function WiredSettings() {
  return (
    <SettingsKitProvider
      components={{ Menu: HostMenu, Select: HostSelect }}
      toast={{
        success: (title, opts) => appToast.success(title, opts),
        error: (title, opts) => appToast.error(title, opts),
        dismiss: (id) => appToast.dismiss(id),
      }}
    >
      <AppSettings />
    </SettingsKitProvider>
  );
}
```

## Pattern 5: Big-Avatar Profile & Team Member Rows (`<ProfileRow />`)

Use default `ProfileRow` (`48px` left avatar, `72px` row) for the signed-in account or organization header—optionally clickable to upload/change the picture—and `size="compact"` (`40px` left avatar, `60px` row) for team member lists:

```tsx
import { Shield, Trash2 } from 'lucide-react';
import { ProfileRow, SettingsIsland } from '@handlemotion/settingskit';

// Top untitled identity island with clickable 48px avatar
<SettingsIsland>
  <ProfileRow
    name={user.name}
    subtitle={user.email}
    avatarUrl={user.image}
    onAvatarClick={openAvatarPicker}
    actionLabel="Sign out"
    actionVariant="danger"
    onAction={signOut}
  />
</SettingsIsland>

// Organization members with 40px left avatars and overflow menus
<SettingsIsland title="Members">
  {members.map((m) => (
    <ProfileRow
      key={m.id}
      size="compact"
      name={m.name}
      subtitle={m.email}
      avatarUrl={m.image}
      badge={m.role}
      menuItems={[
        { label: 'Make admin', icon: <Shield size={14} />, onSelect: () => promote(m) },
        { type: 'separator' },
        { label: 'Remove member', icon: <Trash2 size={14} />, tone: 'danger', onSelect: () => remove(m) },
      ]}
    />
  ))}
</SettingsIsland>
```

