import { useState } from 'react'
import { ExternalLinkIcon, PencilIcon, Trash2Icon } from '@dorks/ui/icons'
import { VAULT_KIND_LABEL, VAULT_KINDS, VAULT_TEMPLATES, type VaultField, type VaultItemView, type VaultKind, type VaultScope } from '@dorks/shared'
import { useDorksClient, useStoreValue } from '@dorks/client/react'
import { Field, FieldDescription, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { NativeSelect, NativeSelectOption } from '@dorks/ui/native-select'
import { toast } from 'sonner'
import { openExternal } from '../../lib/desktop'
import { usePending } from '../../lib/pending'
import { VAULT_KIND_ICON } from '../VaultRequest'
import { SettingsActionRow, SettingsAddRow, SettingsDialog, SettingsGroup, SettingsLoadError, SettingsLoadingGroup, SettingsSection, SettingsSections, type SettingsRowMenuItem } from './kit'

// Settings › Vault (docs/vault.md): logins, keys, cards and notes agents may ask to use, rendered with SettingsKit ActionRows,
// automatic site favicons for logins, and 3-dot overflow menus with outlined icons.

const KIND_ORDER: Record<VaultKind, number> = { login: 0, secret: 1, card: 2, note: 3 }

export function VaultPage() {
  const client = useDorksClient()
  const items = useStoreValue(client.vault())
  const [adding, setAdding] = useState<VaultScope | null>(null)
  const [editing, setEditing] = useState<VaultItemView | null>(null)
  const shown = (items.data ?? []).sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.title.localeCompare(b.title))
  const loading = items.data === undefined && items.status !== 'error'
  const scope = (s: VaultScope) => shown.filter((i) => i.scope === s)
  return (
    <SettingsSections>
      {(['personal', 'shared'] as const).map((s) => (
        <SettingsSection
          key={s}
          title={s === 'personal' ? 'My vault' : 'Team vault'}
          count={items.data ? scope(s).length : undefined}
          description={s === 'personal' ? 'Only you see these, and only you can let an agent use one.' : 'Everyone on the team sees these and can let their agents use one.'}
        >
          {loading ? (
            <SettingsLoadingGroup rows={2} />
          ) : (
            <SettingsGroup label={s === 'personal' ? 'my vault items' : 'team vault items'}>
              {items.status === 'error' && !items.data && <SettingsLoadError what="the vault" />}
              {scope(s).map((i) => (
                <ItemRow key={i.id} item={i} onEdit={() => setEditing(i)} />
              ))}
              <SettingsAddRow label={s === 'personal' ? 'Add to my vault' : 'Add to the team vault'} onClick={() => setAdding(s)} />
            </SettingsGroup>
          )}
        </SettingsSection>
      ))}
      <AddDialog scope={adding} onClose={() => setAdding(null)} initialKind="login" />
      <EditDialog item={editing} onClose={() => setEditing(null)} />
    </SettingsSections>
  )
}

const hostOf = (url: string | null) => {
  if (!url) return null
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

const ago = (t: number | null) => {
  if (!t) return 'Never used'
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return 'Used just now'
  if (s < 3600) return `Used ${Math.round(s / 60)}m ago`
  if (s < 86400) return `Used ${Math.round(s / 3600)}h ago`
  return `Used ${Math.round(s / 86400)}d ago`
}

function ItemRow({ item, onEdit }: { item: VaultItemView; onEdit: () => void }) {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  const host = hostOf(item.url)
  const menuItems: SettingsRowMenuItem[] | undefined = item.canEdit
    ? [
        { label: 'Edit', icon: <PencilIcon />, disabled: pending, onSelect: onEdit },
        ...(item.kind === 'login' && item.url ? [{ label: 'Open sign-in page', icon: <ExternalLinkIcon />, onSelect: () => openExternal(item.url!) }] : []),
        { type: 'separator' },
        {
          label: 'Delete',
          icon: <Trash2Icon />,
          tone: 'danger',
          disabled: pending,
          onSelect: () =>
            void run(async () => {
              await actions.deleteVaultItem(item.id)
              toast.success(`Removed ${item.title}`)
            }),
        },
      ]
    : undefined

  return (
    <SettingsActionRow
      icon={VAULT_KIND_ICON[item.kind]}
      faviconUrl={item.kind === 'login' && item.url ? item.url : undefined}
      label={item.title}
      description={[VAULT_KIND_LABEL[item.kind], item.name, host, ago(item.lastUsedAt)].filter(Boolean).join(' · ')}
      menuItems={menuItems}
      menuAriaLabel={`Options for ${item.title}`}
    />
  )
}

/** One field's input: masked for a secret, never prefilled (values never come back). */
function ValueField({ id, field, value, onChange, keep }: { id: string; field: VaultField; value: string; onChange: (v: string) => void; keep?: boolean }) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>
        {field.label}
        {field.optional && <span className="text-muted-foreground"> (optional)</span>}
      </FieldLabel>
      <Input
        id={id}
        type={field.kind === 'secret' ? 'password' : field.kind === 'email' ? 'email' : 'text'}
        autoComplete={field.kind === 'secret' ? 'new-password' : 'off'}
        spellCheck={false}
        placeholder={keep ? 'Unchanged' : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  )
}

function AddDialog({ scope, onClose, initialKind }: { scope: VaultScope | null; onClose: () => void; initialKind: VaultKind }) {
  const { actions } = useDorksClient()
  const add = usePending()
  const [kind, setKind] = useState<VaultKind>(initialKind)
  const [title, setTitle] = useState('')
  const [url, setUrl] = useState('')
  const [values, setValues] = useState<Record<string, string>>({})
  const fields = VAULT_TEMPLATES[kind]
  const ready = !!title.trim() && fields.every((f) => f.optional || (values[f.key] ?? '') !== '')
  const reset = () => {
    setTitle('')
    setUrl('')
    setValues({})
  }
  return (
    <SettingsDialog
      open={scope !== null}
      onOpenChange={(open) => {
        if (!open) {
          reset()
          onClose()
        }
      }}
      title={scope === 'shared' ? 'Add to the team vault' : 'Add to my vault'}
      description="Values are sealed as soon as you add them and never shown again. Agents ask before each use."
      submitLabel="Add"
      disabled={!ready}
      pending={add.pending}
      onSubmit={() =>
        void add.run(async () => {
          const filled = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== '' && fields.some((f) => f.key === k)))
          await actions.createVaultItem({ scope: scope ?? 'personal', kind, title: title.trim(), url: kind === 'login' && url.trim() ? url.trim() : null, values: filled })
          reset()
          onClose()
          toast.success('Added to vault')
        })
      }
    >
      <Field>
        <FieldLabel htmlFor="vault-kind">Kind</FieldLabel>
        <NativeSelect id="vault-kind" value={kind} onChange={(e) => setKind(e.target.value as VaultKind)}>
          {VAULT_KINDS.map((k) => (
            <NativeSelectOption key={k} value={k}>
              {VAULT_KIND_LABEL[k]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <Field>
        <FieldLabel htmlFor="vault-title">Title</FieldLabel>
        <Input
          id="vault-title"
          autoComplete="off"
          placeholder={kind === 'login' ? 'Stripe dashboard' : kind === 'card' ? 'Company Visa' : 'OpenAI API key'}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      {kind === 'login' && (
        <Field>
          <FieldLabel htmlFor="vault-url">Sign-in page</FieldLabel>
          <Input id="vault-url" type="url" autoComplete="off" placeholder="https://dashboard.stripe.com/login" value={url} onChange={(e) => setUrl(e.target.value)} />
          <FieldDescription>Where agents use it.</FieldDescription>
        </Field>
      )}
      {fields.map((f) => (
        <ValueField key={`${kind}-${f.key}`} id={`vault-${f.key}`} field={f} value={values[f.key] ?? ''} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />
      ))}
    </SettingsDialog>
  )
}

function EditDialog({ item, onClose }: { item: VaultItemView | null; onClose: () => void }) {
  const { actions } = useDorksClient()
  const save = usePending()
  const [title, setTitle] = useState<string | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const close = () => {
    setTitle(null)
    setValues({})
    onClose()
  }
  const nextTitle = title ?? item?.title ?? ''
  return (
    <SettingsDialog
      open={item !== null}
      onOpenChange={(open) => !open && close()}
      title={`Edit ${item?.title ?? ''}`}
      description="Leave a value empty to keep it. Values are never shown again."
      submitLabel="Save"
      disabled={!nextTitle.trim()}
      pending={save.pending}
      onSubmit={() =>
        void save.run(async () => {
          if (!item) return
          const filled = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''))
          await actions.updateVaultItem(item.id, { title: nextTitle.trim(), ...(Object.keys(filled).length ? { values: filled } : {}) })
          close()
          toast.success('Vault item updated')
        })
      }
    >
      <Field>
        <FieldLabel htmlFor="vault-edit-title">Title</FieldLabel>
        <Input id="vault-edit-title" autoComplete="off" value={nextTitle} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      {item?.fields.map((f) => (
        <ValueField key={f.key} id={`vault-edit-${f.key}`} field={f} keep value={values[f.key] ?? ''} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />
      ))}
    </SettingsDialog>
  )
}
