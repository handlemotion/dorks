// The phone thread in a browser, for the mock dev server (vite.config.ts injects this before the app when the URL has ?phone=<dork id>).
// It stands in for the iPhone app around the thread: window.__DORKS_PHONE__, a host that answers the thread's fetches from the mock, and
// a drawing of the app's native chrome (status bar, the glass bar, the composer and a pending attachment) at iPhone sizes, so the thread's
// own edges can be checked at a phone width. The chrome is a static picture of the native one, not the native code.
//   ?phone=<id>&dark       dark appearance
//   &attach                a pending attachment above the field
//   &before                the chrome as it was before the soft scroll edges (the old gradient overlays, the old attachment layout)
//   &up=<px>               the chat's transcript scrolled that far up from its end, so messages sit under the composer too
;(() => {
  const params = new URLSearchParams(location.search)
  const session = params.get('phone')
  if (!session) return
  const dark = params.has('dark')
  const attach = params.has('attach')
  const before = params.has('before')
  const SAFE_TOP = 47
  const BAR_ROW = 56
  const REST = 18
  const GAP = 6
  const ROW = 44
  const tray = attach ? (before ? 56 + 6 : 64 + 8) : 0
  const insets = { top: SAFE_TOP + BAR_ROW, bottom: ROW + tray + REST + GAP }
  const token = window.__DORKS__ && window.__DORKS__.ownerToken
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
    },
  }

  const ink = dark ? '#f5f5f5' : '#111'
  const glass = dark ? 'background:rgba(44,44,46,.55);border:.5px solid rgba(255,255,255,.14);' : 'background:rgba(255,255,255,.6);border:.5px solid rgba(255,255,255,.8);'
  const glassFx = glass + '-webkit-backdrop-filter:blur(14px) saturate(1.8);backdrop-filter:blur(14px) saturate(1.8);box-shadow:0 4px 16px rgba(0,0,0,.08);'
  const accent = '#1f6b46'
  const rgb = dark ? '10,10,10' : '255,255,255'
  function screenshot() {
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
  function chrome() {
    const host = document.createElement('div')
    host.setAttribute('data-preview-chrome', '')
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;font:500 15px -apple-system,system-ui,sans-serif;color:' + ink
    const circle = (inner) => '<div style="width:44px;height:44px;border-radius:22px;display:grid;place-items:center;' + glassFx + '">' + inner + '</div>'
    const composerHeight = insets.bottom
    const oldFades = before
      ? '<div style="position:absolute;left:0;right:0;top:0;height:' +
        (SAFE_TOP + BAR_ROW + 14) +
        'px;background:linear-gradient(to bottom,rgba(' +
        rgb +
        ',.96) 0%,rgba(' +
        rgb +
        ',.94) ' +
        (100 * (1 - 18 / (SAFE_TOP + BAR_ROW + 14))).toFixed(1) +
        '%,rgba(' +
        rgb +
        ',0) 100%)"></div>' +
        '<div style="position:absolute;left:0;right:0;bottom:0;height:' +
        (composerHeight + 20) +
        'px;background:linear-gradient(to top,rgba(' +
        rgb +
        ',.96) 0%,rgba(' +
        rgb +
        ',.78) 45%,rgba(' +
        rgb +
        ',0) 100%)"></div>'
      : ''
    const shot = attach ? screenshot() : ''
    const thumb = before
      ? '<img src="' + shot + '" style="width:56px;height:56px;border-radius:12px;object-fit:cover;opacity:.5">'
      : '<div style="position:relative;width:64px;height:64px;border-radius:14px;overflow:hidden;box-shadow:0 0 0 .5px rgba(' +
        (dark ? '255,255,255,.18' : '0,0,0,.12') +
        ')"><img src="' +
        shot +
        '" style="width:100%;height:100%;object-fit:cover"><div style="position:absolute;top:4px;right:4px;width:22px;height:22px;border-radius:11px;background:rgba(0,0,0,.55);display:grid;place-items:center;color:#fff;font-size:12px">✕</div></div>'
    const field =
      '<div style="flex:1;min-width:0;height:44px;border-radius:22px;display:flex;align-items:center;padding:0 5px 0 16px;' +
      glassFx +
      '"><span style="flex:1;opacity:.45;font-weight:400;font-size:16px">Message Dove</span><div style="width:34px;height:34px;border-radius:17px;background:' +
      accent +
      ';color:#fff;display:grid;place-items:center">↑</div></div>'
    const composer = before
      ? '<div style="display:flex;align-items:flex-end;gap:8px">' +
        circle('+') +
        '<div style="flex:1;display:flex;flex-direction:column;gap:6px">' +
        (attach ? '<div style="display:flex;gap:6px;padding:0 6px">' + thumb + '</div>' : '') +
        field +
        '</div></div>'
      : (attach ? '<div style="display:flex;gap:8px;padding-left:52px;margin-bottom:8px">' + thumb + '</div>' : '') +
        '<div style="display:flex;align-items:flex-end;gap:8px">' +
        circle('+') +
        field +
        '</div>'
    host.innerHTML =
      oldFades +
      '<div style="position:absolute;top:0;left:0;right:0;height:' +
      SAFE_TOP +
      'px;display:flex;align-items:center;justify-content:space-between;padding:6px 34px 0;font-weight:600;font-size:16px"><span>9:41</span><span style="letter-spacing:2px">▂▄▆ ▮</span></div>' +
      '<div style="position:absolute;top:' +
      (SAFE_TOP + 6) +
      'px;left:12px;right:12px;display:flex;align-items:center;justify-content:space-between">' +
      '<div style="width:44px;height:44px;border-radius:22px;background:#8b5cf6;color:#fff;display:grid;place-items:center">A</div>' +
      '<div style="height:44px;border-radius:22px;display:flex;align-items:center;gap:8px;padding:0 16px 0 7px;' +
      glassFx +
      '"><div style="width:30px;height:30px;border-radius:15px;background:' +
      accent +
      '"></div>Dove</div>' +
      circle('•••') +
      '</div>' +
      '<div style="position:absolute;left:12px;right:12px;bottom:' +
      (REST + GAP) +
      'px">' +
      composer +
      '</div>'
    document.body.appendChild(host)
    if (before) {
      const style = document.createElement('style')
      style.textContent = '[data-phone-edge]{display:none!important}'
      document.head.appendChild(style)
    }
  }
  const up = Number(params.get('up') || 0)
  const scrollUp = () => {
    const v = [...document.querySelectorAll('[data-slot="message-scroller-viewport"]')].sort((a, b) => b.scrollHeight - a.scrollHeight)[0]
    if (!v) return
    // A wheel first, so the transcript takes it as the reader's own scroll and stops following its end.
    v.dispatchEvent(new WheelEvent('wheel', { deltaY: -up, bubbles: true }))
    v.scrollTop = v.scrollHeight - v.clientHeight - up
  }
  if (up) for (const ms of [2500, 4000, 6000, 8000]) setTimeout(scrollUp, ms)
  if (document.body) chrome()
  else document.addEventListener('DOMContentLoaded', chrome)
})()
