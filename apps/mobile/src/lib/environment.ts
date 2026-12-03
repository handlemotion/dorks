// Where a new chat starts, as the desktop's one environment chooser has it: a build and one of its repositories, or a repository on the
// base machine. A build holds its repositories, so picking one picks the other and a chat never starts in a repository its machine lacks.

export interface EnvironmentBuild {
  id: string;
  name: string;
  repos: string[];
}

/** `buildId` null: the base machine. `repo` "" : no repository (a nerd). */
export interface Environment {
  buildId: string | null;
  repo: string;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const holds = (b: EnvironmentBuild, repo: string) => b.repos.find((r) => same(r, repo));

/** A repository's environment: the build that holds it, else the base machine. */
export function environmentOf(builds: EnvironmentBuild[], repo: string): Environment {
  const build = builds.find((b) => holds(b, repo));
  return { buildId: build?.id ?? null, repo: (build && holds(build, repo)) || repo };
}

/** `env` when it can still start: no repository, a base-machine repository, or a build that still exists and holds the repository. */
function usable(builds: EnvironmentBuild[], env: Environment | undefined): Environment | undefined {
  if (!env) return undefined;
  if (env.buildId === null) return env;
  const build = builds.find((b) => b.id === env.buildId);
  const repo = build && holds(build, env.repo);
  return repo ? { buildId: env.buildId, repo } : undefined;
}

/**
 * Where a new chat starts until one is picked: where the most recent chat ran (a repository with its build), else the default build and
 * its first repository, else the first build, else the first repository on the base machine.
 */
export function initialEnvironment(builds: EnvironmentBuild[], repositories: string[], defaultBuildId: string | null | undefined, sessions: { repo: string; buildId?: string | null }[]): Environment {
  for (const s of sessions) {
    const env = s.repo ? usable(builds, { buildId: s.buildId ?? null, repo: s.repo }) : undefined;
    if (env) return env;
  }
  const preferred = builds.find((b) => b.id === defaultBuildId) ?? builds[0];
  if (preferred) return { buildId: preferred.id, repo: preferred.repos[0]! };
  return { buildId: null, repo: repositories[0] ?? "" };
}

/** A home page group's +: a build (with the repository its newest chat used), or a repository. */
export type EnvironmentPreset = { repo?: string; buildId?: string };

/**
 * Where a group's + starts. A build group: that build, in the repository its newest chat used when the build still holds it, else its
 * first. A repository group: the build that holds the repository, else the base machine. Undefined until the build named is listed.
 */
export function presetEnvironment(builds: EnvironmentBuild[], preset: EnvironmentPreset): Environment | undefined {
  if (preset.buildId) {
    const build = builds.find((b) => b.id === preset.buildId);
    if (!build) return undefined;
    const repo = preset.repo && build.repos.find((r) => r.toLowerCase() === preset.repo!.toLowerCase());
    return { buildId: build.id, repo: repo || build.repos[0]! };
  }
  return preset.repo ? environmentOf(builds, preset.repo) : undefined;
}

/** The part of `owner/name` after the owner. */
export const repoName = (repo: string) => repo.slice(repo.indexOf("/") + 1);
