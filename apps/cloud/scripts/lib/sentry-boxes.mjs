// The configured Sentry project for test boxes, for the prod-like traces e2e: the same project production
// points PRODLIKE_SENTRY_* at. Nothing is created: each run reports under fresh box environments (random session ids), which are only
// tags. Never prints the token.
export async function boxesProject({ token, org, project = "dorks-boxes", api = "https://sentry.io" }) {
  const sentry = async (path) => {
    const res = await fetch(`${api}/api/0${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
    const text = await res.text();
    if (!res.ok) throw new Error(`Sentry GET ${path.replace(org, "<org>")}: ${res.status} ${text.slice(0, 200)}`);
    return JSON.parse(text);
  };
  const p = await sentry(`/projects/${org}/${project}/`);
  const keys = await sentry(`/projects/${org}/${project}/keys/`);
  const key = keys.find((k) => k.isActive !== false);
  if (!key) throw new Error(`${project} has no active DSN`);
  return { slug: project, id: String(p.id), dsn: key.dsn.public };
}
