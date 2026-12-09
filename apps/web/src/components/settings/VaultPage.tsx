import { useState } from 'react'
import { Trash2Icon } from 'lucide-react'
import { VAULT_KIND_LABEL, VAULT_KINDS, VAULT_TEMPLATES, type VaultField, type VaultItemView, type VaultKind, type VaultScope } from '@dorks/shared'
import { useDorksClient, useStoreValue } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Field, FieldDescription, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { NativeSelect, NativeSelectOption } from '@dorks/ui/native-select'
import { usePending } from '../../lib/pending'
import { VAULT_KIND_ICON } from '../VaultRequest'
import { SettingsAddRow, SettingsDialog, SettingsGroup, SettingsLoadError, SettingsRow, SettingsSection, SettingsSections, SettingsSelectRow, SettingsSkeletonGroup } from './kit'

// Settings › Vault (docs/vault.md): the logins, keys, cards and notes agents may ask to use, at two levels: yours alone, and the
// team's. Values go in once and never come back to the app; agents never see them either. Each use is an Allow / Deny card in the chat.

type Filter = VaultKind | 'all'
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'Everything' },
  { value: 'login', label: 'Logins' },
  { value: 'secret', label: 'Secrets' },
  { value: 'card', label: 'Cards' },
  { value: 'note', label: 'Notes' },
]
const KIND_ORDER: Record<VaultKind, number> = { login: 0, secret: 1, card: 2, note: 3 }

export function VaultPage() {
  const client = useDorksClient()
  const items = useStoreValue(client.vault())
  const [filter, setFilter] = useState<Filter>('all')
  const [adding, setAdding] = useState<VaultScope | null>(null)
  const [editing, setEditing] = useState<VaultItemView | null>(null)
  const shown = (items.data ?? []).filter((i) => filter === 'all' || i.kind === filter).sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.title.localeCompare(b.title))
  const loading = items.data === undefined && items.status !== 'error'
  const scope = (s: VaultScope) => shown.filter((i) => i.scope === s)
  return (
    <SettingsSections>
      <SettingsSection title="Filter" description="Logins, keys and cards your agents can ask for. They ask before every use and never see a value.">
        <SettingsGroup>
          <SettingsSelectRow label="Kind" value={filter} options={FILTERS} onValueChange={setFilter} />
        </SettingsGroup>
      </SettingsSection>
      {(['personal', 'shared'] as const).map((s) => (
        <SettingsSection
          key={s}
          title={s === 'personal' ? 'My vault' : 'Team vault'}
          count={items.data ? scope(s).length : undefined}
          description={s === 'personal' ? 'Only you see these, and only you can let an agent use one.' : 'Everyone on the team sees these and can let their agents use one.'}
        >
          {loading ? (
            <SettingsSkeletonGroup rows={2} />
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
      <AddDialog scope={adding} onClose={() => setAdding(null)} initialKind={filter === 'all' ? 'login' : filter} />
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
  if (!t) return 'never used'
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return 'used just now'
  if (s < 3600) return `used ${Math.round(s / 60)} min ago`
  if (s < 86400) return `used ${Math.round(s / 3600)} h ago`
  return `used ${Math.round(s / 86400)} d ago`
}

function ItemRow({ item, onEdit }: { item: VaultItemView; onEdit: () => void }) {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  const host = hostOf(item.url)
  return (
    <SettingsRow
      icon={VAULT_KIND_ICON[item.kind]}
      label={item.title}
      description={
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5" title={item.refs.join(', ')}>
          <span>{VAULT_KIND_LABEL[item.kind]}</span>
          <span aria-hidden>·</span>
          <code className="font-mono">{item.name}</code>
          {host && (
            <>
              <span aria-hidden>·</span>
              <span>{host}</span>
            </>
          )}
          <span aria-hidden>·</span>
          <span>{ago(item.lastUsedAt)}</span>
        </span>
      }
      control={
        item.canEdit && (
          <>
            <Button type="button" variant="outline" size="sm" disabled={pending} onClick={onEdit}>
              Edit
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Delete ${item.title}`} disabled={pending} onClick={() => void run(() => actions.deleteVaultItem(item.id))}>
              <Trash2Icon />
            </Button>
          </>
        )
      }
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
          reset() // never hold a value longer than it takes to send it
          onClose()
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
