import { useEffect, useState } from 'react'
import { Connecting, DesktopShellUpdate, SignInScreen } from '#/components/ConnectionGate'

/**
 * The connection gate's full-screen pages, for review (`/#/dev/gate?screen=loader`): `loader` (Connecting) and `signin` (the desktop's sign-in). The theme follows the system's;
 * `&t=<ms>` holds every animation at that moment (frames of the motion).
 */
export function Gate() {
  const params = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
  const screen = params.get('screen') ?? 'loader'
  const t = params.get('t')
  const [opened, setOpened] = useState(false)
  useEffect(() => {
    const dark = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = () => document.documentElement.classList.toggle('dark', dark.matches)
    sync()
    dark.addEventListener('change', sync)
    return () => dark.removeEventListener('change', sync)
  }, [])
  useEffect(() => {
    if (t === null) return
    const id = requestAnimationFrame(() =>
      document.getAnimations().forEach((a) => {
        a.pause()
        a.currentTime = Number(t)
      }),
    )
    return () => cancelAnimationFrame(id)
  }, [t])
  if (screen === 'signin') return <SignInScreen opened={opened} onSignIn={() => setOpened(true)} />
  if (screen === 'update') return <DesktopShellUpdate />
  return <Connecting />
}
