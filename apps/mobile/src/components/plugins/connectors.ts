import type { McpServerInput, McpServerView } from "@dorks/shared";

export type Connector = KeyConnector | RemoteConnector;

export const KINDS = [
  { id: "deployment", title: "Deployment" },
  { id: "design", title: "Design" },
  { id: "engineering", title: "Engineering" },
  { id: "research", title: "Web and docs" },
  { id: "planning", title: "Planning" },
  { id: "files", title: "Docs and files" },
  { id: "customers", title: "Customers" },
] as const;

export type Kind = (typeof KINDS)[number]["id"];

interface Base {
  id: string;
  kind: Kind;
  name: string;
  by: string;
  description: string;
  accent: string;
  featured?: false;
}

export interface KeyConnector extends Base {
  keyLabel: string;
  keyUrl: string;
  server: (key: string) => McpServerInput;
}

export type RemoteConnector = Base & { url: string };

const bearer =
  (url: string, scheme = "Bearer") =>
  (key: string): McpServerInput => ({ transport: "http", url, headers: { Authorization: `${scheme} ${key}` } });

const npx =
  (pkg: string, envName: string, args: string[] = []) =>
  (key: string): McpServerInput => ({ transport: "stdio", command: "npx", args: ["-y", pkg, ...args], env: { [envName]: key } });

export const CONNECTORS: readonly Connector[] = [
  {
    id: "aws",
    kind: "deployment",
    name: "AWS",
    by: "Amazon Web Services",
    description: "Inspect and manage AWS resources with IAM permissions",
    accent: "#FF9900",
    url: "https://aws-mcp.us-east-1.api.aws/mcp?oauth=initialize",
  },
  {
    id: "vercel",
    kind: "deployment",
    name: "Vercel",
    by: "Vercel",
    description: "Inspect projects, deployments and logs",
    accent: "#52525B",
    url: "https://mcp.vercel.com",
  },
  {
    id: "railway",
    kind: "deployment",
    name: "Railway",
    by: "Railway",
    description: "Manage projects, services and deployments",
    accent: "#7C3AED",
    url: "https://mcp.railway.com",
  },
  {
    id: "cloudflare",
    kind: "deployment",
    name: "Cloudflare",
    by: "Cloudflare",
    description: "Workers, DNS, R2, D1 and the rest of the Cloudflare API",
    accent: "#F38020",
    keyLabel: "API token",
    keyUrl: "https://dash.cloudflare.com/profile/api-tokens",
    server: bearer("https://mcp.cloudflare.com/mcp"),
  },
  {
    id: "render",
    featured: false,
    kind: "deployment",
    name: "Render",
    by: "Render",
    description: "Services, deploys, logs and metrics on Render",
    accent: "#6366F1",
    keyLabel: "API key",
    keyUrl: "https://dashboard.render.com/u/settings?add-api-key",
    server: bearer("https://mcp.render.com/mcp"),
  },
  {
    id: "paper",
    kind: "design",
    name: "Paper",
    by: "Paper",
    description: "Read and edit Paper designs",
    accent: "#3B82F6",
    url: "https://mcp.paper.design",
  },
  {
    id: "github",
    kind: "engineering",
    name: "GitHub",
    by: "GitHub",
    description: "Work with repositories, issues and pull requests",
    accent: "#52525B",
    keyLabel: "Personal access token",
    keyUrl: "https://github.com/settings/personal-access-tokens",
    server: bearer("https://api.githubcopilot.com/mcp/"),
  },
  {
    id: "gitlab",
    kind: "engineering",
    name: "GitLab",
    by: "GitLab",
    description: "Work with projects, issues and merge requests on GitLab.com",
    accent: "#FC6D26",
    url: "https://gitlab.com/api/v4/mcp",
  },
  {
    id: "sentry",
    kind: "engineering",
    name: "Sentry",
    by: "Sentry",
    description: "Read issues, stack traces and releases to debug production errors",
    accent: "#6C5FC7",
    keyLabel: "User auth token",
    keyUrl: "https://sentry.io/settings/account/api/auth-tokens/",
    server: bearer("https://mcp.sentry.dev/mcp", "Sentry-Bearer"),
  },
  {
    id: "grafana",
    kind: "engineering",
    name: "Grafana Cloud",
    by: "Grafana Labs",
    description: "Query metrics and logs, and inspect dashboards and alerts",
    accent: "#F46800",
    url: "https://mcp.grafana.com/mcp",
  },
  {
    id: "mongodb",
    kind: "engineering",
    name: "MongoDB",
    by: "MongoDB",
    description: "Inspect collections and query documents in read-only mode",
    accent: "#00A35C",
    keyLabel: "Connection string",
    keyUrl: "https://www.mongodb.com/docs/mcp-server/local-mcp/configuration/methods/",
    server: npx("mongodb-mcp-server@3.4.0", "MDB_MCP_CONNECTION_STRING", ["--readOnly"]),
  },
  {
    id: "datadog",
    kind: "engineering",
    name: "Datadog (US1)",
    by: "Datadog",
    description: "Investigate logs, metrics and traces on Datadog US1",
    accent: "#632CA6",
    keyLabel: "Personal or service access token",
    keyUrl: "https://docs.datadoghq.com/mcp_server/setup/#personal-or-service-access-token",
    server: bearer("https://mcp.datadoghq.com/v1/mcp"),
  },
  {
    id: "posthog",
    featured: false,
    kind: "engineering",
    name: "PostHog",
    by: "PostHog",
    description: "Query product analytics, feature flags and experiments",
    accent: "#1D4AFF",
    keyLabel: "Personal API key",
    keyUrl: "https://app.posthog.com/settings/user-api-keys",
    server: bearer("https://mcp.posthog.com/mcp"),
  },
  {
    id: "supabase",
    kind: "engineering",
    name: "Supabase",
    by: "Supabase",
    description: "Manage databases, run SQL, and read logs and project settings",
    accent: "#3ECF8E",
    keyLabel: "Personal access token",
    keyUrl: "https://supabase.com/dashboard/account/tokens",
    server: npx("@supabase/mcp-server-supabase@latest", "SUPABASE_ACCESS_TOKEN"),
  },
  {
    id: "neon",
    kind: "engineering",
    name: "Neon",
    by: "Neon",
    description: "Create branches, run SQL and manage Postgres projects",
    accent: "#00E599",
    keyLabel: "API key",
    keyUrl: "https://console.neon.tech/app/settings/api-keys",
    server: bearer("https://mcp.neon.tech/mcp"),
  },
  {
    id: "context7",
    kind: "research",
    name: "Context7",
    by: "Upstash",
    description: "Current documentation and code examples for any library",
    accent: "#0EA5E9",
    keyLabel: "API key",
    keyUrl: "https://context7.com/dashboard",
    server: (key) => ({ transport: "http", url: "https://mcp.context7.com/mcp", headers: { CONTEXT7_API_KEY: key } }),
  },
  {
    id: "firecrawl",
    kind: "research",
    name: "Firecrawl",
    by: "Firecrawl",
    description: "Search the web and scrape pages into clean markdown",
    accent: "#FF4D00",
    keyLabel: "API key",
    keyUrl: "https://www.firecrawl.dev/app/api-keys",
    server: bearer("https://mcp.firecrawl.dev/v2/mcp"),
  },
  {
    id: "exa",
    featured: false,
    kind: "research",
    name: "Exa",
    by: "Exa",
    description: "Search the web and code, and fetch pages",
    accent: "#1F40ED",
    keyLabel: "API key",
    keyUrl: "https://dashboard.exa.ai/api-keys",
    server: (key) => ({ transport: "http", url: "https://mcp.exa.ai/mcp", headers: { "x-api-key": key } }),
  },
  {
    id: "brave-search",
    featured: false,
    kind: "research",
    name: "Brave Search",
    by: "Brave",
    description: "Web, news, image and local search",
    accent: "#FB542B",
    keyLabel: "API key",
    keyUrl: "https://api-dashboard.search.brave.com/app/keys",
    server: npx("@brave/brave-search-mcp-server", "BRAVE_API_KEY"),
  },
  {
    id: "apify",
    featured: false,
    kind: "research",
    name: "Apify",
    by: "Apify",
    description: "Run scrapers and crawlers from the Apify Store",
    accent: "#246DFF",
    keyLabel: "API token",
    keyUrl: "https://console.apify.com/settings/integrations",
    server: bearer("https://mcp.apify.com"),
  },
  {
    id: "linear",
    kind: "planning",
    name: "Linear",
    by: "Linear",
    description: "Find, create and update issues, projects and comments",
    accent: "#5E6AD2",
    keyLabel: "API key",
    keyUrl: "https://linear.app/settings/account/security",
    server: bearer("https://mcp.linear.app/mcp"),
  },
  {
    id: "atlassian",
    kind: "planning",
    name: "Atlassian",
    by: "Atlassian",
    description: "Search Jira work items and Confluence pages",
    accent: "#0052CC",
    url: "https://mcp.atlassian.com/v2/mcp",
  },
  {
    id: "clickup",
    featured: false,
    kind: "planning",
    name: "ClickUp",
    by: "ClickUp",
    description: "Tasks, lists and docs",
    accent: "#7B68EE",
    url: "https://mcp.clickup.com/mcp",
  },
  {
    id: "notion",
    featured: false,
    kind: "files",
    name: "Notion",
    by: "Notion",
    description: "Search, read and update pages and databases in your workspace",
    accent: "#52525B",
    keyLabel: "Integration secret",
    keyUrl: "https://www.notion.so/profile/integrations",
    server: npx("@notionhq/notion-mcp-server", "NOTION_TOKEN"),
  },
  {
    id: "airtable",
    featured: false,
    kind: "files",
    name: "Airtable",
    by: "Airtable",
    description: "Bases, tables and records",
    accent: "#18BFFF",
    url: "https://mcp.airtable.com/mcp",
  },
  {
    id: "stripe",
    featured: false,
    kind: "customers",
    name: "Stripe",
    by: "Stripe",
    description: "Customers, payments, subscriptions and the Stripe docs",
    accent: "#635BFF",
    keyLabel: "Restricted API key",
    keyUrl: "https://dashboard.stripe.com/apikeys",
    server: bearer("https://mcp.stripe.com"),
  },
];

export const connectorById = (id: string) => CONNECTORS.find((c) => c.id === id);

export function isPresetServer(s: McpServerView): boolean {
  const c = connectorById(s.name);
  if (!c) return false;
  if ("url" in c) {
    const expectedUrl = s.oauth && c.url.includes("?") ? `${c.url.slice(0, c.url.indexOf("?"))}?…` : c.url;
    return s.transport === "http" && (s.url === c.url || s.url === expectedUrl) && s.headerNames.length === 0 && !s.localOnly;
  }
  const p = c.server("");
  if (p.transport !== s.transport) return false;
  return p.transport === "http" ? p.url === s.url : p.command === s.command && JSON.stringify(p.args) === JSON.stringify(s.args);
}
