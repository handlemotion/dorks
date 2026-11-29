import type { Environment, EnvironmentBuild } from '../components/EnvironmentPicker'

// The new session's build and repository, as the owner last sent one (remembered in this browser, with no expiry): the next new
// session starts there, and a repository group's + starts in the build last used with that repository.

const KEY = 'dorks.lastEnvironment.v1'

interface Saved {
  last?: Environment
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
    localStorage.setItem(KEY, JSON.stringify({ last: env, byRepo: { ...s.byRepo, [env.repo.toLowerCase()]: env.buildId } }))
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
  sessions: { repo: string; buildId?: string | null }[] = [],
): Environment {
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
  const last = usable(builds, s.last) ?? sessions.flatMap((d) => usable(builds, d.buildId ? { buildId: d.buildId, repo: d.repo } : undefined) ?? [])[0]
  if (last) return last
  const preferred = builds.find((b) => b.id === defaultBuildId) ?? builds[0]
  if (preferred) return { buildId: preferred.id, repo: preferred.repos[0]! }
  return { buildId: null, repo: repositories[0] ?? '' }
}
