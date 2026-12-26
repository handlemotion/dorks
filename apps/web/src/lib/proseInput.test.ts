import { describe, expect, test } from 'vite-plus/test'
import { composerAutoCorrect, isMacOS } from './proseInput'

const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

describe('isMacOS', () => {
  test('matches desktop macOS', () => {
    expect(isMacOS(MAC_SAFARI, 0)).toBe(true)
  })

  test('excludes iPhone, iPad desktop UA, and Linux', () => {
    expect(isMacOS(IPHONE, 5)).toBe(false)
    expect(isMacOS(IPAD_DESKTOP, 5)).toBe(false)
    expect(isMacOS(LINUX, 0)).toBe(false)
  })
})

describe('composerAutoCorrect', () => {
  test('turns off autocorrect on the desktop app and Mac browsers', () => {
    expect(composerAutoCorrect({ desktop: true, userAgent: LINUX })).toBe('off')
    expect(composerAutoCorrect({ desktop: false, userAgent: MAC_SAFARI, maxTouchPoints: 0 })).toBe('off')
  })

  test('keeps autocorrect on phones and non-Mac browsers', () => {
    expect(composerAutoCorrect({ phone: true, desktop: true, userAgent: MAC_SAFARI })).toBe('on')
    expect(composerAutoCorrect({ desktop: false, userAgent: IPHONE, maxTouchPoints: 5 })).toBe('on')
    expect(composerAutoCorrect({ desktop: false, userAgent: IPAD_DESKTOP, maxTouchPoints: 5 })).toBe('on')
    expect(composerAutoCorrect({ desktop: false, userAgent: LINUX, maxTouchPoints: 0 })).toBe('on')
  })
})
