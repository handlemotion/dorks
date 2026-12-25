// The settings kit's "don'ts" that types and @shadcn/lint cannot see (apps/web/src/components/settings/README.md). Fails with the fix
// for each finding.
//
//   node apps/web/scripts/check-settings-kit.mjs        (also run by the web package's `pnpm test`)
//
// Scans the pages built on the kit: src/components/settings and src/components/builds (kit.tsx, kit/ and the sidebar's chrome excepted)
// and the settings route. A line carrying `settings-kit: allow` is skipped, with the reason beside it.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCAN = ['src/components/settings', 'src/components/builds', 'src/routes/_conn/settings']
// Automations and Plugins are pages of their own that moved under Settings (docs/modes.md, "App"), not settings built on the kit.
const SKIP = [/settings\/kit\.tsx$/, /settings\/kit\//, /SettingsSidebar\.tsx$/, /routes\/_conn\/settings\/(automations|plugins)\.tsx$/]

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) yield* walk(full)
    else if (name.endsWith('.tsx') && !SKIP.some((r) => r.test(relative(web, full)))) yield full
  }
}

/** Every opening tag of `tag` (`<Button …>` or `<Button … />`), read past `{…}` expressions so `=>` and nested JSX do not end it. */
function* openingTags(src, tag) {
  const re = new RegExp(`<${tag}(?=[\\s/>])`, 'g')
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 0
    let k = m.index + tag.length + 1
    for (; k < src.length; k++) {
      const c = src[k]
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (depth === 0 && c === '>') break
    }
    yield { at: m.index, text: src.slice(m.index, k + 1) }
  }
}

/** The text between a section's opening tag and its matching close, sections nested in it included. */
function* sections(src) {
  for (const open of openingTags(src, 'SettingsSection')) {
    if (open.text.endsWith('/>')) continue
    let depth = 1
    let i = open.at + open.text.length
    const re = /<SettingsSection(?=[\s>])|<\/SettingsSection>/g
    re.lastIndex = i
    for (let m = re.exec(src); m; m = re.exec(src)) {
      depth += m[0].startsWith('</') ? -1 : 1
      if (depth === 0) {
        yield { at: open.at, open: open.text, body: src.slice(i, m.index) }
        break
      }
    }
  }
}

const lineOf = (src, at) => src.slice(0, at).split('\n').length
const allowed = (src, at) => src.split('\n')[lineOf(src, at) - 1].includes('settings-kit: allow')
/** What a section's body may hold around its one row and still be one row. */
const SHELL = new Set(['SettingsGroup', 'SettingsFormGroup', 'SettingsStatus'])
/** The body with every row element (its controls included) cut out. */
function withoutRows(body) {
  let out = body
  for (const m of [...body.matchAll(ROWS)].reverse()) {
    const open = openingTags(body.slice(m.index), m[1]).next().value
    let end = m.index + open.text.length
    if (!open.text.endsWith('/>')) {
      const close = body.indexOf(`</${m[1]}>`, end)
      end = close < 0 ? end : close + m[1].length + 3
    }
    out = out.slice(0, m.index) + out.slice(end)
  }
  return out
}
const ROWS =
  /<(SettingsRow|SettingsActionRow|SettingsButtonRow|SettingsValueRow|SettingsInputRow|SettingsSelectRow|SettingsThemeRow|SettingsToggleRow|SettingsProfileRow|SettingsAddRow|SettingsMeterRow|PictureRow|SettingsAddPicker)\b/g

const found = []
const flag = (file, src, at, what, fix) => !allowed(src, at) && found.push(`${relative(web, file)}:${lineOf(src, at)}  ${what}\n    fix: ${fix}`)

for (const base of SCAN) {
  for (const file of walk(join(web, base))) {
    const src = readFileSync(file, 'utf8')
    if (file.includes('components/settings/') || file.includes('routes/_conn/settings/')) {
      for (const e of openingTags(src, 'EmptyState')) flag(file, src, e.at, 'an unframed settings empty state', 'SettingsEmptyState for an empty page or standalone section')
    }
    for (const b of openingTags(src, 'Button')) {
      const variant = /variant=(?:"|\{')(ghost|link)/.exec(b.text)?.[1]
      if (variant && !/size=(?:"|\{')icon/.test(b.text))
        flag(file, src, b.at, `a text-only (${variant}) button`, 'variant="outline" (or default for the one thing a row is for); ghost is only for icon-only buttons')
    }
    for (const m of src.matchAll(/className=[^>\n]*?(?<![\w:-])fixed(?![\w-])/g))
      flag(file, src, m.index, 'a hand-made floating bar or toast', "the app's toast: toast() from sonner (the unsaved-changes one is SettingsSaveBar)")
    for (const h of openingTags(src, 'PageHeader'))
      if (/\bactions=/.test(h.text) && file.includes('routes/_conn/settings'))
        flag(file, src, h.at, 'controls in a settings page header', 'saving is the bottom-right toast (useSettingsForm); actions are rows in their group')
    for (const s of sections(src)) {
      const rows = [...s.body.matchAll(ROWS)].length
      // A list (.map), a nested section, a slot ({children}, {tail}) or another component in it may hold more rows: not one row.
      const rest = withoutRows(s.body)
      if (rows !== 1 || /\.map\(|(^|>|\n)\s*\{[a-z]\w*\}/.test(rest) || [...rest.matchAll(/<([A-Z]\w*)/g)].some((m) => !SHELL.has(m[1]))) continue
      flag(
        file,
        src,
        s.at,
        `a section for one row (${/title="([^"]+)"/.exec(s.open)?.[1] ?? 'untitled'})`,
        'end the related group with the row (sign out with the account, leave with the organization); no description when the label says it',
      )
    }
  }
}

if (found.length) {
  console.error(`settings kit: ${found.length} finding${found.length === 1 ? '' : 's'} (apps/web/src/components/settings/README.md)\n\n${found.join('\n\n')}`)
  process.exit(1)
}
console.log('settings kit: no text-only buttons, hand-made toasts, header controls, one-row sections or unframed empty pages')
