import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vite-plus/test'
import { MicFilledIcon, ServerIcon } from '@dorks/ui/icons'
import { SettingsActionRow, SettingsGroup, SettingsProfileRow, SettingsSection, SettingsToggleRow, SettingsValueRow } from './kit'

describe('SettingsKit Dorks primitives', () => {
  it('renders SettingsProfileRow with large left profile picture, subtitle, badge, and trailing action', () => {
    const html = renderToStaticMarkup(
      <SettingsGroup label="profile">
        <SettingsProfileRow name="Mina Chen" subtitle="mina@handlemotion.dev" fallback="MC" badge="Owner" control={<button type="button">Sign out</button>} />
      </SettingsGroup>,
    )

    expect(html).toContain('Mina Chen')
    expect(html).toContain('mina@handlemotion.dev')
    expect(html).toContain('Owner')
    expect(html).toContain('Sign out')
    expect(html).toContain('size-12')
  })

  it('renders SettingsActionRow with Central Icons (React.memo), faviconUrl, and inline status dot', () => {
    const html = renderToStaticMarkup(
      <SettingsSection title="Providers">
        <SettingsGroup>
          <SettingsActionRow icon={MicFilledIcon} status="connected" statusLabel="Ready" label="Dictation" description="Included with your plan" actionLabel="Manage" onAction={() => {}} />
          <SettingsActionRow
            icon={ServerIcon}
            faviconUrl="https://boat.dev"
            status="idle"
            statusLabel="Not connected"
            label="Boat"
            description="Not connected"
            actionLabel="Connect"
            onAction={() => {}}
          />
        </SettingsGroup>
      </SettingsSection>,
    )

    expect(html).toContain('Dictation')
    expect(html).toContain('title="Ready"')
    expect(html).toContain('Boat')
    expect(html).toContain('www.google.com/s2/favicons?domain=boat.dev')
  })

  it('renders SettingsValueRow with Edit trigger and SettingsToggleRow with switch', () => {
    const html = renderToStaticMarkup(
      <SettingsGroup>
        <SettingsValueRow label="Name" value="Mina Chen" onEdit={() => {}} />
        <SettingsToggleRow label="Claude Code Mode" checked={false} onCheckedChange={() => {}} />
      </SettingsGroup>,
    )

    expect(html).toContain('aria-label="Edit name"')
    expect(html).toContain('role="switch"')
    expect(html).toContain('Claude Code Mode')
  })
})
