import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { CameraIcon, ChevronDownIcon, HomeIcon, Maximize2Icon, Minimize2Icon, MoonIcon, PlayIcon, PowerIcon, RotateCwIcon, SunIcon } from 'lucide-react'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { EmptyState } from './EmptyState'
import { BAR_BUTTON } from './PreviewBrowser'
import { Tip } from './Tip'

export interface SimulatorDevice {
  udid: string
  name: string
  state: string
  runtime: string
  deviceTypeIdentifier: string
  lastUsedAt?: string
}

export interface SimulatorStatus {
  available: boolean
  reason?: string
  devices: SimulatorDevice[]
  activeDevice: SimulatorDevice | null
}

/** Where the iPhone right panel talks to Xcode's local iOS Simulator server. */
export type SimulatorSource =
  | {
      kind: 'companion'
      baseUrl: string
      token: string
    }
  | {
      kind: 'demo'
      deviceName: string
      runtime: string
      screenSrc?: string
    }

type TouchRipple = { id: number; x: number; y: number }

function demoDeviceOf(source: Extract<SimulatorSource, { kind: 'demo' }>): SimulatorDevice {
  return { udid: 'demo-udid', name: source.deviceName, state: 'Booted', runtime: source.runtime, deviceTypeIdentifier: 'iPhone' }
}

function initialStatusOf(source?: SimulatorSource): SimulatorStatus | null {
  if (source?.kind !== 'demo') return null
  const d = demoDeviceOf(source)
  return { available: true, devices: [d], activeDevice: d }
}

function activeDeviceOf(status: SimulatorStatus | null, selectedUdid?: string): SimulatorDevice | null {
  if (!status) return null
  if (selectedUdid) {
    const match = status.devices.find((d) => d.udid === selectedUdid && d.state === 'Booted')
    if (match) return match
  }
  return status.activeDevice
}

function streamUrlOf(source: SimulatorSource, active: SimulatorDevice | null, reloads: number): string | undefined {
  if (source.kind !== 'companion' || !active) return undefined
  return `${source.baseUrl.replace(/\/$/, '')}/api/simulator/stream?udid=${encodeURIComponent(active.udid)}&fps=5&access_token=${encodeURIComponent(source.token)}&r=${reloads}`
}

/**
 * Polls/fetches the booted iOS Simulators from the local companion (or returns the demo device in demo mode)
 * so the New tab index can list each running simulator as its own row, and listens to `/api/live` for agent
 * `simulator` show events to open the iPhone panel automatically.
 */
export function useBootedSimulators(source?: SimulatorSource, onAgentShow?: (udid?: string) => void): SimulatorDevice[] {
  const [devices, setDevices] = useState<SimulatorDevice[]>(() => (source?.kind === 'demo' ? [demoDeviceOf(source)] : []))
  const onShowRef = useRef(onAgentShow)
  onShowRef.current = onAgentShow

  useEffect(() => {
    if (!source) return setDevices([])
    if (source.kind === 'demo') return setDevices([demoDeviceOf(source)])
    let live = true
    const load = async () => {
      try {
        const res = await fetch(`${source.baseUrl.replace(/\/$/, '')}/api/simulator/status`, {
          headers: { Authorization: `Bearer ${source.token}` },
        })
        if (!res.ok) return
        const data = (await res.json()) as SimulatorStatus
        if (live) setDevices(data.devices.filter((d) => d.state === 'Booted'))
      } catch {
        /* companion offline */
      }
    }
    void load()

    const es = new EventSource(`${source.baseUrl.replace(/\/$/, '')}/api/live?access_token=${encodeURIComponent(source.token)}`)
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { t?: string; udid?: string }
        if (msg.t === 'simulator') {
          void load()
          onShowRef.current?.(msg.udid)
        }
      } catch {
        /* ignore non-JSON pings */
      }
    }
    return () => {
      live = false
      es.close()
    }
  }, [source])
  return devices
}

function useCompanionApi(source?: SimulatorSource) {
  return useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (!source || source.kind !== 'companion') throw new Error('No local companion')
      const res = await fetch(`${source.baseUrl.replace(/\/$/, '')}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${source.token}`,
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...init?.headers,
        },
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
        throw new Error(data?.error?.message ?? `Request failed (${res.status})`)
      }
      return (await res.json()) as T
    },
    [source],
  )
}

/**
 * Local macOS iOS Simulator right panel: renders Xcode's booted iPhone simulator inside a real-life-sized iPhone frame,
 * streaming live frames from the local companion server with touch/swipe forwarding, hardware buttons, and screenshots.
 */
export function IosSimulatorView({ source, selectedUdid }: { source?: SimulatorSource; selectedUdid?: string }) {
  const [status, setStatus] = useState<SimulatorStatus | null>(() => initialStatusOf(source))
  const [loading, setLoading] = useState(source?.kind === 'companion')
  const [booting, setBooting] = useState(false)
  const [error, setError] = useState<string>()
  const [reloads, setReloads] = useState(0)
  const [streamReady, setStreamReady] = useState(source?.kind === 'demo')
  const [realSize, setRealSize] = useState(true)
  const [darkAppearance, setDarkAppearance] = useState(false)
  const apiFetch = useCompanionApi(source)

  const refreshStatus = useCallback(async () => {
    if (source?.kind !== 'companion') return
    setLoading(true)
    setError(undefined)
    try {
      setStatus(await apiFetch<SimulatorStatus>('/api/simulator/status'))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reach local iOS Simulator')
    } finally {
      setLoading(false)
    }
  }, [apiFetch, source])

  useEffect(() => {
    if (source?.kind === 'companion') void refreshStatus()
  }, [source, refreshStatus])

  const active = activeDeviceOf(status, selectedUdid)

  const boot = useCallback(
    async (udid?: string) => {
      if (source?.kind !== 'companion') return
      setBooting(true)
      setError(undefined)
      try {
        setStatus(await apiFetch<SimulatorStatus>('/api/simulator/boot', { method: 'POST', body: JSON.stringify(udid ? { udid } : {}) }))
        setStreamReady(false)
        setReloads((n) => n + 1)
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Could not boot simulator')
      } finally {
        setBooting(false)
      }
    },
    [apiFetch, source],
  )

  const shutdown = useCallback(async () => {
    if (source?.kind !== 'companion' || !active) return
    try {
      setStatus(await apiFetch<SimulatorStatus>('/api/simulator/shutdown', { method: 'POST', body: JSON.stringify({ udid: active.udid }) }))
      setStreamReady(false)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not shut down simulator')
    }
  }, [apiFetch, source, active])

  const sendAction = useCallback(
    async (payload: Record<string, unknown>) => {
      if (source?.kind !== 'companion') return
      try {
        await apiFetch('/api/simulator/action', { method: 'POST', body: JSON.stringify({ ...(active ? { udid: active.udid } : {}), ...payload }) })
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Simulator action failed')
      }
    },
    [apiFetch, source, active],
  )

  const takeScreenshot = useCallback(async () => {
    if (!source) return
    if (source.kind === 'demo') return void toast.success('Screenshot saved')
    const qs = new URLSearchParams({ access_token: source.token, ...(active ? { udid: active.udid } : {}) })
    try {
      const res = await fetch(`${source.baseUrl.replace(/\/$/, '')}/api/simulator/screenshot?${qs.toString()}`)
      if (!res.ok) throw new Error(`Screenshot failed (${res.status})`)
      const objectUrl = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = objectUrl
      a.download = `${(active?.name ?? 'iphone').toLowerCase().replace(/\s+/g, '-')}-screenshot.png`
      a.click()
      setTimeout(() => URL.revokeObjectURL(objectUrl), 5000)
      toast.success('Screenshot saved')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not take screenshot')
    }
  }, [source, active])

  if (!source) {
    return <EmptyState face="calm" title="iOS Simulator is local only" description="Open Dorks on macOS with Xcode installed to preview and touch an iOS Simulator here." />
  }
  if (loading && !status) {
    return <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">Checking Xcode Simulators…</div>
  }
  if (error) {
    return (
      <EmptyState face="sad" title="Couldn't reach iOS Simulator" description={error}>
        <Button size="sm" variant="outline" onClick={() => void refreshStatus()}>
          Try again
        </Button>
      </EmptyState>
    )
  }
  if (status && !status.available) {
    return <EmptyState face="asleep" title="Xcode Simulator unavailable" description={status.reason ?? 'Install Xcode on macOS to use iPhone preview.'} />
  }

  const state: 'live' | 'booting' | 'connecting' | 'offline' = booting ? 'booting' : active && streamReady ? 'live' : active ? 'connecting' : 'offline'
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <SimulatorTopBar
        state={state}
        active={active}
        devices={status?.devices ?? []}
        canShutdown={source.kind === 'companion'}
        realSize={realSize}
        darkAppearance={darkAppearance}
        onBoot={(udid) => void boot(udid)}
        onShutdown={() => void shutdown()}
        onToggleSize={() => setRealSize((v) => !v)}
        onHome={() => void sendAction({ action: 'button', button: 'home' })}
        onToggleAppearance={() => {
          const next = !darkAppearance
          setDarkAppearance(next)
          void sendAction({ action: 'appearance', mode: next ? 'dark' : 'light' })
        }}
        onScreenshot={() => void takeScreenshot()}
        onReload={() => {
          setStreamReady(false)
          setReloads((n) => n + 1)
          void refreshStatus()
        }}
      />
      {!active ? (
        <NoRunningPhone devices={status?.devices ?? []} booting={booting} onBoot={(udid) => void boot(udid)} />
      ) : (
        <IphoneChassis
          source={source}
          active={active}
          streamUrl={streamUrlOf(source, active, reloads)}
          realSize={realSize}
          darkAppearance={darkAppearance}
          onStreamReady={setStreamReady}
          onAction={(payload) => void sendAction(payload)}
        />
      )}
    </div>
  )
}

function NoRunningPhone({ devices, booting, onBoot }: { devices: SimulatorDevice[]; booting: boolean; onBoot: (udid?: string) => void }) {
  return (
    <EmptyState face="calm" title="No iPhone running" description={devices.length ? 'Boot an Xcode iOS Simulator to preview, tap, and screenshot it here.' : 'No iPhone simulators found in Xcode.'}>
      {devices.length > 0 && (
        <Button size="sm" disabled={booting} onClick={() => onBoot(devices[0]?.udid)}>
          <PlayIcon className="mr-1.5 size-3.5" />
          {booting ? 'Booting iPhone…' : `Boot ${devices[0]?.name}`}
        </Button>
      )}
    </EmptyState>
  )
}

function SimulatorTopBar({
  state,
  active,
  devices,
  canShutdown,
  realSize,
  darkAppearance,
  onBoot,
  onShutdown,
  onToggleSize,
  onHome,
  onToggleAppearance,
  onScreenshot,
  onReload,
}: {
  state: 'live' | 'booting' | 'connecting' | 'offline'
  active: SimulatorDevice | null
  devices: SimulatorDevice[]
  canShutdown: boolean
  realSize: boolean
  darkAppearance: boolean
  onBoot: (udid: string) => void
  onShutdown: () => void
  onToggleSize: () => void
  onHome: () => void
  onToggleAppearance: () => void
  onScreenshot: () => void
  onReload: () => void
}) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-0.5 border-b px-(--details-edge)">
      <SimStatusDot state={state} />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs font-normal text-muted-foreground hover:text-foreground">
              <span className="max-w-32 truncate">{active ? active.name : 'Select iPhone'}</span>
              <ChevronDownIcon className="size-3 opacity-60" />
            </Button>
          }
        />
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuLabel className="text-xs">Xcode Simulators</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {devices.map((d) => (
            <DropdownMenuItem key={d.udid} onClick={() => onBoot(d.udid)} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium">{d.name}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{d.state === 'Booted' ? 'Live' : d.runtime}</span>
            </DropdownMenuItem>
          ))}
          {active && canShutdown && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onShutdown} className="text-xs text-destructive focus:text-destructive">
                <PowerIcon className="mr-1.5 size-3.5" />
                Shut down {active.name}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="ml-auto flex items-center gap-0.5">
        <Tip side="bottom" label={realSize ? 'Fit to panel' : 'Real-life size (1:1)'}>
          <Button variant="ghost" size="icon-sm" className={BAR_BUTTON} aria-label={realSize ? 'Fit to panel' : 'Real-life size'} aria-pressed={realSize} disabled={!active} onClick={onToggleSize}>
            {realSize ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
        </Tip>
        <Tip side="bottom" label="Home">
          <Button variant="ghost" size="icon-sm" className={BAR_BUTTON} aria-label="Home" disabled={!active} onClick={onHome}>
            <HomeIcon />
          </Button>
        </Tip>
        <Tip side="bottom" label={darkAppearance ? 'Switch to Light Mode' : 'Switch to Dark Mode'}>
          <Button variant="ghost" size="icon-sm" className={BAR_BUTTON} aria-label="Toggle iOS appearance" disabled={!active} onClick={onToggleAppearance}>
            {darkAppearance ? <SunIcon /> : <MoonIcon />}
          </Button>
        </Tip>
        <Tip side="bottom" label="Take screenshot">
          <Button variant="ghost" size="icon-sm" className={BAR_BUTTON} aria-label="Take screenshot" disabled={!active} onClick={onScreenshot}>
            <CameraIcon />
          </Button>
        </Tip>
        <Tip side="bottom" label="Reload stream">
          <Button variant="ghost" size="icon-sm" className={BAR_BUTTON} aria-label="Reload stream" disabled={!active} onClick={onReload}>
            <RotateCwIcon />
          </Button>
        </Tip>
      </div>
    </div>
  )
}

function IphoneChassis({
  source,
  active,
  streamUrl,
  realSize,
  darkAppearance,
  onStreamReady,
  onAction,
}: {
  source: SimulatorSource
  active: SimulatorDevice
  streamUrl?: string
  realSize: boolean
  darkAppearance: boolean
  onStreamReady: (ready: boolean) => void
  onAction: (payload: Record<string, unknown>) => void
}) {
  const [ripples, setRipples] = useState<TouchRipple[]>([])
  const dragStart = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  const screenRef = useRef<HTMLDivElement>(null)

  const addRipple = (x: number, y: number) => {
    const id = Date.now() + Math.random()
    setRipples((prev) => [...prev.slice(-4), { id, x, y }])
    setTimeout(() => setRipples((prev) => prev.filter((r) => r.id !== id)), 450)
  }

  const normalizedCoords = (clientX: number, clientY: number) => {
    const rect = screenRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0 || rect.height === 0) return null
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    }
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const pos = normalizedCoords(e.clientX, e.clientY)
    if (!pos) return
    dragStart.current = { ...pos, px: e.clientX, py: e.clientY }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = dragStart.current
    dragStart.current = null
    if (!start) return
    const end = normalizedCoords(e.clientX, e.clientY)
    if (!end) return
    addRipple(end.x, end.y)
    const dist = Math.hypot(e.clientX - start.px, e.clientY - start.py)
    onAction(dist < 10 ? { action: 'tap', x: end.x, y: end.y } : { action: 'swipe', x: start.x, y: start.y, toX: end.x, toY: end.y })
  }

  return (
    <div className={`flex min-h-0 flex-1 justify-center p-5 ${realSize ? 'items-start overflow-auto' : 'items-center overflow-hidden [container-type:size]'}`}>
      <div
        className={`relative shrink-0 rounded-[54px] bg-[#18181b] p-[12px] shadow-[0_24px_60px_-12px_rgba(0,0,0,0.45),inset_0_0_0_1.5px_rgba(255,255,255,0.14)] ring-1 ring-black/40 transition-[width] duration-200 ${
          realSize ? 'my-auto w-[417px]' : 'w-[min(100cqw,calc(100cqh*417/876))]'
        }`}
      >
        <div className="pointer-events-none absolute top-[118px] -left-[3px] h-[28px] w-[3px] rounded-l-sm bg-[#27272a]" />
        <div className="pointer-events-none absolute top-[162px] -left-[3px] h-[52px] w-[3px] rounded-l-sm bg-[#27272a]" />
        <div className="pointer-events-none absolute top-[224px] -left-[3px] h-[52px] w-[3px] rounded-l-sm bg-[#27272a]" />
        <div className="pointer-events-none absolute top-[184px] -right-[3px] h-[74px] w-[3px] rounded-r-sm bg-[#27272a]" />

        <div
          ref={screenRef}
          role="application"
          aria-label={`${active.name} simulator screen`}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          className="relative aspect-[393/852] w-full cursor-pointer overflow-hidden rounded-[44px] bg-black select-none"
        >
          <div className="pointer-events-none absolute top-[11px] left-1/2 z-10 h-[26px] w-[104px] -translate-x-1/2 rounded-full bg-black shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]" />

          {source.kind === 'demo' ? (
            source.screenSrc ? (
              <img src={source.screenSrc} alt={active.name} className="size-full object-cover" draggable={false} />
            ) : (
              <DemoIosScreen name={active.name} runtime={active.runtime} dark={darkAppearance} />
            )
          ) : (
            <img
              key={streamUrl}
              src={streamUrl}
              alt={`${active.name} live screen`}
              className="size-full object-cover"
              draggable={false}
              onLoad={() => onStreamReady(true)}
              onError={() => onStreamReady(false)}
            />
          )}

          {ripples.map((r) => (
            <span
              key={r.id}
              style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%` }}
              className="pointer-events-none absolute z-20 size-8 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full bg-white/45"
            />
          ))}
        </div>
      </div>
    </div>
  )
}

function SimStatusDot({ state }: { state: 'live' | 'booting' | 'connecting' | 'offline' }) {
  const color = state === 'live' ? 'bg-emerald-500' : state === 'offline' ? 'bg-muted-foreground/40' : 'bg-amber-500 animate-pulse'
  const label = state === 'live' ? 'Simulator live' : state === 'booting' ? 'Booting simulator' : state === 'connecting' ? 'Connecting' : 'Simulator offline'
  return (
    <Tip side="top" label={label}>
      <span className="flex size-6 items-center justify-center">
        <span className={`size-2 rounded-full ${color}`} />
      </span>
    </Tip>
  )
}

function DemoIosScreen({ name, runtime, dark }: { name: string; runtime: string; dark: boolean }) {
  return (
    <div className={`flex size-full flex-col justify-between px-6 pt-14 pb-8 transition-colors ${dark ? 'bg-zinc-950 text-zinc-50' : 'bg-zinc-50 text-zinc-950'}`}>
      <div className="flex items-center justify-between text-xs font-semibold opacity-80">
        <span>9:41</span>
        <span>5G</span>
      </div>
      <div className="my-auto flex flex-col items-center gap-3 text-center">
        <div className="flex size-14 items-center justify-center rounded-2xl bg-blue-500/15 text-lg font-semibold text-blue-500">iOS</div>
        <div className="text-base font-semibold tracking-tight">{name}</div>
        <div className="text-xs opacity-60">Xcode Simulator · {runtime}</div>
        <div className="mt-2 rounded-full border border-current/15 px-3 py-1 text-[11px] opacity-75">Tap or drag to interact</div>
      </div>
      <div className="mx-auto h-1.5 w-32 rounded-full bg-current opacity-25" />
    </div>
  )
}
