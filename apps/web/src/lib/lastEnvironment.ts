import type { BuildView } from '@dorks/client'
import type { Environment, EnvironmentBuild } from '../components/EnvironmentPicker'

// The build and repository last used to start a session, remembered in this browser.

export function sessionBuilds(builds: BuildView[] | undefined): EnvironmentBuild[] {
  return (builds ?? []).filter((b) => b.image && b.repos.length > 0).map((b) => ({ id: b.id, name: b.name, repos: b.repos.map((r) => r.repo) }))
}

const KEY = 'dorks.lastEnvironment.v1'

interface Saved {
  last?: Environment
  lastBuild?: Environment
  /** The build last sent with each repository (lowercased), `null` for the base machine. */
  byRepo?: Record<string, string | null>
}

function saved(): Saved {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return v && typeof v === 'object' ? (v as Saved) : {}
  } catch {
    return {}
  }
}

/** Remembers where a session was just sent from, for the next new one. */
export function rememberEnvironment(env: Environment) {
  if (!env.repo.trim()) return
  const s = saved()
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        last: env,
        lastBuild: env.buildId ? env : (s.lastBuild ?? (s.last?.buildId ? s.last : undefined)),
        byRepo: { ...s.byRepo, [env.repo.toLowerCase()]: env.buildId },
      }),
    )
  } catch {
    /* storage full or blocked: the defaults still apply */
  }
}

const holds = (b: EnvironmentBuild, repo: string) => b.repos.find((r) => r.toLowerCase() === repo.toLowerCase())

/** `env` when it can still start: a base-machine repository, or a build that still exists and holds the repository. */
function usable(builds: EnvironmentBuild[], env: Environment | undefined): Environment | undefined {
  if (!env?.repo) return undefined
  if (env.buildId === null) return env
  const build = builds.find((b) => b.id === env.buildId)
  const repo = build && holds(build, env.repo)
  return repo ? { buildId: env.buildId, repo } : undefined
}

type SessionEnvironment = { repo: string; buildId?: string | null }

function recentBuild(builds: EnvironmentBuild[], sessions: SessionEnvironment[]): Environment | undefined {
  for (const { buildId, repo } of sessions) {
    const env = buildId ? usable(builds, { buildId, repo }) : undefined
    if (env) return env
  }
}

/** The last named build used, even after starting a session on the base machine. */
export function lastUsedBuild(builds: EnvironmentBuild[], sessions: SessionEnvironment[] = []): Environment | undefined {
  const { last, lastBuild } = saved()
  return usable(builds, lastBuild ?? (last?.buildId ? last : undefined)) ?? recentBuild(builds, sessions)
}

/**
 * Where a new session starts (`sessions`: the owner's, most recently active first) until the owner picks:
 * - a repository group's + (`initialRepo`): that repository in the build last sent with it (here, else the newest session in it that
 *   has one), else the build that holds it;
 * - otherwise where the last session was sent (here, else the most recently active session with a build), else the default build, else the first build, else the first repository.
 */
export function initialEnvironment(
  builds: EnvironmentBuild[],
  repositories: string[],
  initialRepo: string | undefined,
  defaultBuildId: string | null | undefined,
  sessions: SessionEnvironment[] = [],
  initialBuildId?: string | null,
): Environment {
  if (initialBuildId === null && initialRepo) return { buildId: null, repo: initialRepo }
  const preset = builds.find((b) => b.id === initialBuildId)
  if (preset) return { buildId: preset.id, repo: (initialRepo && holds(preset, initialRepo)) || preset.repos[0]! }

  const s = saved()
  if (initialRepo) {
    const lower = initialRepo.toLowerCase()
    const remembered = s.byRepo && lower in s.byRepo ? usable(builds, { buildId: s.byRepo[lower] ?? null, repo: initialRepo }) : undefined
    if (remembered) return remembered
    const used = sessions.find((d) => d.repo.toLowerCase() === lower && d.buildId && usable(builds, { buildId: d.buildId, repo: initialRepo }))
    if (used) return usable(builds, { buildId: used.buildId!, repo: initialRepo })!
    const build = builds.find((b) => holds(b, initialRepo))
    return build ? { buildId: build.id, repo: holds(build, initialRepo)! } : { buildId: null, repo: initialRepo }
  }
  const last = usable(builds, s.last) ?? recentBuild(builds, sessions)
  if (last) return last
  const preferred = builds.find((b) => b.id === defaultBuildId) ?? builds[0]
  if (preferred) return { buildId: preferred.id, repo: preferred.repos[0]! }
  return { buildId: null, repo: repositories[0] ?? '' }
}
