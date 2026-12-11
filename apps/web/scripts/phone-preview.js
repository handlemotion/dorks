// The phone thread in a browser, for the mock dev server (vite.config.ts injects this before the app when the URL has ?phone=<dork id>).
// It stands in for the iPhone app around the thread: window.__DORKS_PHONE__, a host that answers the thread's fetches from the mock, and
// a drawing of the app's native chrome (status bar, the glass bar, the composer and a pending attachment) at iPhone sizes, so the thread's
// own edges can be checked at a phone width. The chrome is a static picture of the native one, not the native code.
//   ?phone=<id or name>    the dork's thread, by id or by title (Dove, seeded with MOCK_PHONE_DEMO=1)
//   &dark                  dark appearance
//   &attach                a pending attachment above the field
//   &before                the chrome as it was before the soft scroll edges (the old gradient overlays, the old attachment layout)
//   &up=<px>               the chat's transcript scrolled that far up from its end, so messages sit under the composer too
//   &draft=<text>          a draft in the field, \n between its lines (up to six), so the field grows as it does in the app
// The page's load event waits until the transcript has drawn (and scrolled), so a screenshot taken at load shows the thread, however
// slowly the dev server serves it: an image in the page is held by the dev server (/__preview/hold) until this script says it is ready.
;(() => {
  const params = new URLSearchParams(location.search)
  const asked = params.get('phone')
  if (!asked) return
  const dark = params.has('dark')
  const attach = params.has('attach')
  const before = params.has('before')
  const up = Number(params.get('up') || 0)
  const { draft, rows } = draftLines(params.get('draft'))
  const SAFE_TOP = 47
  const BAR_ROW = 56
  const REST = 18
  const GAP = 6
  // The field: one 22pt line with 11pt above and below, growing a line at a time.
  const ROW = 44 + (rows - 1) * 22
  // The tray: before, 56pt thumbnails in the field's column (6pt gap); now 64pt thumbnails, their remove badges hanging 7pt above, 8pt gap.
  const BADGE_OUT = 7
  const tray = attach ? (before ? 56 + 6 : BADGE_OUT + 64 + 8) : 0
  const insets = { top: SAFE_TOP + BAR_ROW, bottom: ROW + tray + REST + GAP }
  const page = dark ? '#0a0a0a' : '#ffffff'
  const rgb = dark ? '10,10,10' : '255,255,255'

  // The page's colour from the first frame, as the app's web view has it, not white until the theme loads.
  const root = document.documentElement
  root.style.background = page
  root.style.colorScheme = dark ? 'dark' : 'light'

  // Hold the load event until the thread is drawn.
  const ticket = Math.random().toString(36).slice(2)
  const hold = document.createElement('img')
  hold.alt = ''
  hold.style.cssText = 'position:absolute;width:0;height:0;opacity:0'
  hold.src = '/__preview/hold/' + ticket
  document.head.appendChild(hold)
  const ready = () => fetch('/__preview/ready/' + ticket).catch(() => {})

  const token = window.__DORKS__ && window.__DORKS__.ownerToken
  // ?phone=<name>: the dork with that title (the seeded Dove, scripts/phone-demo.mjs), so a link survives the mock's restarts. Synchronous:
  // the thread needs its session before it starts, and this runs before the app's scripts.
  let session = asked
  if (!/^[0-9a-f-]{36}$/i.test(asked)) {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', '/api/dorks', false)
    xhr.setRequestHeader('authorization', 'Bearer ' + token)
    xhr.send()
    const named = xhr.status === 200 ? JSON.parse(xhr.responseText).filter((d) => d.title.toLowerCase() === asked.toLowerCase()) : []
    session = (named.find((d) => d.mode === 'nerd') ?? named[0] ?? { id: asked }).id
  }
  window.__DORKS__ = undefined
  window.__DORKS_PHONE__ = { channel: 'preview', session, baseUrl: location.origin, appearance: dark ? 'dark' : 'light', insets }
  const reply = (m) => window.receiveDorksPhoneMessage && window.receiveDorksPhoneMessage(m)
  const textual = (type) => !type || /json|text|event-stream|javascript|xml/.test(type)
  const toBase64 = (bytes) => {
    let s = ''
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
    return btoa(s)
  }
  async function proxy(m) {
    try {
      const body = m.body === undefined ? undefined : m.binary ? Uint8Array.from(atob(m.body), (c) => c.charCodeAt(0)) : m.body
      const res = await fetch(m.url, { method: m.method, headers: { ...m.headers, authorization: 'Bearer ' + token }, body })
      const type = res.headers.get('content-type') || undefined
      reply({ kind: 'head', id: m.id, status: res.status, contentType: type })
      if (res.body) {
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          reply(textual(type) ? { kind: 'chunk', id: m.id, text: decoder.decode(value, { stream: true }) } : { kind: 'chunk', id: m.id, text: toBase64(value), binary: true })
        }
      }
      reply({ kind: 'end', id: m.id })
    } catch {
      reply({ kind: 'error', id: m.id })
    }
  }
  window.ReactNativeWebView = {
    postMessage(data) {
      const m = JSON.parse(data)
      if (m.kind === 'fetch') void proxy(m)
      // The app fades its bar and composer while a message's focus menu is open (ChatPage, FloatingBar).
      if (m.kind === 'messageMenu') {
        const drawn = document.querySelector('[data-preview-chrome]')
        if (drawn) {
          drawn.style.transition = 'opacity 180ms ease-out'
          drawn.style.opacity = m.open ? '0' : '1'
        }
      }
    },
  }

  const ink = dark ? '#f5f5f5' : '#111'
  const glass = dark ? 'background:rgba(44,44,46,.6);border:.5px solid rgba(255,255,255,.16);' : 'background:rgba(255,255,255,.6);border:.5px solid rgba(255,255,255,.8);'
  const glassFx = glass + '-webkit-backdrop-filter:blur(14px) saturate(1.8);backdrop-filter:blur(14px) saturate(1.8);box-shadow:0 4px 16px rgba(0,0,0,' + (dark ? '.3' : '.08') + ');'
  const accent = '#1f6b46'
  function picture() {
    const c = document.createElement('canvas')
    c.width = 390
    c.height = 844
    const g = c.getContext('2d')
    g.fillStyle = '#f4f4f5'
    g.fillRect(0, 0, 390, 844)
    g.fillStyle = '#fff'
    g.beginPath()
    g.roundRect(120, 60, 150, 44, 22)
    g.fill()
    g.fillStyle = accent
    g.beginPath()
    g.arc(146, 82, 14, 0, 7)
    g.fill()
    g.fillStyle = '#111'
    g.font = '500 17px sans-serif'
    g.fillText('Dove', 170, 88)
    for (let i = 0; i < 7; i++) {
      const mine = i % 2 === 1
      g.fillStyle = mine ? accent : '#e4e4e7'
      g.beginPath()
      g.roundRect(mine ? 150 : 20, 150 + i * 90, 220, 60, 18)
      g.fill()
    }
    return c.toDataURL('image/png')
  }
  const div = (style, inner = '') => '<div style="' + style + '">' + inner + '</div>'
  const circle = (inner) => div('width:44px;height:44px;border-radius:22px;display:grid;place-items:center;' + glassFx, inner)
  function chrome() {
    const host = document.createElement('div')
    host.setAttribute('data-preview-chrome', '')
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;font:500 15px -apple-system,system-ui,sans-serif;color:' + ink
    const topFade = SAFE_TOP + BAR_ROW + 14
    const oldFades = before
      ? div(
          'position:absolute;left:0;right:0;top:0;height:' +
            topFade +
            'px;background:linear-gradient(to bottom,rgba(' +
            rgb +
            ',.96) 0%,rgba(' +
            rgb +
            ',.94) ' +
            (100 * (1 - 18 / topFade)).toFixed(1) +
            '%,rgba(' +
            rgb +
            ',0) 100%)',
        ) +
        div(
          'position:absolute;left:0;right:0;bottom:0;height:' +
            (insets.bottom + 20) +
            'px;background:linear-gradient(to top,rgba(' +
            rgb +
            ',.96) 0%,rgba(' +
            rgb +
            ',.78) 45%,rgba(' +
            rgb +
            ',0) 100%)',
        )
      : ''
    const shot = attach ? picture() : ''
    const img = '<img src="' + shot + '" style="width:100%;height:100%;object-fit:cover;display:block">'
    const thumb = before
      ? div('width:56px;height:56px;border-radius:12px;overflow:hidden;opacity:.5', img)
      : div(
          'position:relative;width:64px;height:64px',
          div('width:64px;height:64px;border-radius:14px;overflow:hidden;box-shadow:0 0 0 .5px ' + (dark ? 'rgba(255,255,255,.18)' : 'rgba(0,0,0,.12)'), img) +
            div(
              'position:absolute;top:-' +
                BADGE_OUT +
                'px;right:-' +
                BADGE_OUT +
                'px;width:22px;height:22px;box-sizing:border-box;border-radius:11px;border:2px solid ' +
                page +
                ';background:' +
                ink +
                ';color:' +
                page +
                ';display:grid;place-items:center;font-size:10px;font-weight:700',
              '✕',
            ),
        )
    // The old composer (`&before`): a + of its own beside the field, Send inside it.
    const field = div(
      'flex:1;min-width:0;height:44px;box-sizing:border-box;border-radius:22px;display:flex;align-items:center;padding:0 5px 0 16px;' + glassFx,
      '<span style="flex:1;opacity:.45;font-weight:400;font-size:16px">Message Dove</span>' +
        div('width:34px;height:34px;border-radius:17px;background:' + accent + ';color:#fff;display:grid;place-items:center', '↑'),
    )
    const row = (inner) => div('display:flex;align-items:flex-end;gap:8px', inner)
    // The app's composer (Composer.tsx, NativeField): one glass pill, + at its far left and Send at its far right inside it, each a 36pt
    // circle centred in a 44pt slot; they stay on the last line as the draft grows.
    const knob = (fill, color, glyph) =>
      div(
        'flex:none;width:44px;height:44px;display:grid;place-items:center',
        div('width:36px;height:36px;border-radius:18px;display:grid;place-items:center;font-size:18px;font-weight:600;background:' + fill + ';color:' + color, glyph),
      )
    const words = draft ? draft.map((line) => line.replace(/&/g, '&amp;').replace(/</g, '&lt;')).join('<br>') : 'Message Dove'
    const pill = div(
      'display:flex;align-items:flex-end;min-height:44px;box-sizing:border-box;border-radius:22px;' + glassFx,
      knob(dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.07)', ink, '+') +
        '<span style="flex:1;min-width:0;padding:11px 4px;font-weight:400;font-size:16px;line-height:22px' +
        (draft ? '' : ';opacity:.45') +
        '">' +
        words +
        '</span>' +
        knob(accent, '#fff', '↑'),
    )
    const composer = before
      ? row(circle('+') + div('flex:1;display:flex;flex-direction:column;gap:6px', (attach ? div('display:flex;gap:6px;padding:0 6px', thumb) : '') + field))
      : (attach ? div('display:flex;gap:12px;padding:' + BADGE_OUT + 'px 0 0;margin-bottom:8px', thumb) : '') + pill
    host.innerHTML =
      oldFades +
      div(
        'position:absolute;top:0;left:0;right:0;height:' + SAFE_TOP + 'px;display:flex;align-items:center;justify-content:space-between;padding:6px 34px 0;font-weight:600;font-size:16px',
        '<span>9:41</span><span style="letter-spacing:2px">▂▄▆ ▮</span>',
      ) +
      div(
        'position:absolute;top:' + (SAFE_TOP + 6) + 'px;left:12px;right:12px;display:flex;align-items:center;justify-content:space-between',
        div('width:44px;height:44px;border-radius:22px;background:#8b5cf6;color:#fff;display:grid;place-items:center', 'A') +
          div(
            'height:44px;box-sizing:border-box;border-radius:22px;display:flex;align-items:center;gap:8px;padding:0 16px 0 7px;' + glassFx,
            div('width:30px;height:30px;border-radius:15px;background:' + accent) + 'Dove',
          ) +
          circle('•••'),
      ) +
      div('position:absolute;left:12px;right:12px;bottom:' + (REST + GAP) + 'px', composer)
    document.body.appendChild(host)
    if (before) {
      const style = document.createElement('style')
      style.textContent = '[data-phone-edge]{display:none!important}'
      document.head.appendChild(style)
    }
  }
  if (document.body) chrome()
  else document.addEventListener('DOMContentLoaded', chrome)

  // Ready: the chat's transcript has messages drawn, then (with &up) is scrolled up from its end and has settled.
  const transcript = () => [...document.querySelectorAll('[data-slot="message-scroller-viewport"]')].sort((a, b) => b.scrollHeight - a.scrollHeight)[0]
  const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  void (async () => {
    const start = Date.now()
    let v
    while (Date.now() - start < 20000) {
      v = transcript()
      if (v && v.querySelector('[data-slot="message-scroller-item"]') && v.scrollHeight > v.clientHeight) break
      await wait(100)
    }
    await wait(400)
    if (up && v) {
      // A wheel first, so the transcript takes it as the reader's own scroll and stops following its end.
      for (let i = 0; i < 3; i++) {
        v.dispatchEvent(new WheelEvent('wheel', { deltaY: -up, bubbles: true }))
        v.scrollTop = v.scrollHeight - v.clientHeight - up
        await wait(250)
      }
    }
    await frames()
    void ready()
  })()
})()

/** `&draft=`: its lines (a literal \n between them, at most six) and how many rows the field has. */
function draftLines(value) {
  const draft = value ? value.split('\\n').slice(0, 6) : null
  return { draft, rows: draft ? draft.length : 1 }
}
