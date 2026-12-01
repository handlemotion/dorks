import type { McpServerInput } from '@dorks/client'
import {
  siAirtable,
  siAtlassian,
  siBrave,
  siClickup,
  siCloudflare,
  siDatadog,
  siFigma,
  siGithub,
  siGitlab,
  siGrafana,
  siLinear,
  siMongodb,
  siNeon,
  siNotion,
  siPosthog,
  siRailway,
  siRender,
  siSentry,
  siStripe,
  siSupabase,
  siVercel,
} from 'simple-icons'

export type Connector = KeyConnector | RemoteConnector

/** The sections the catalog is shown in, in order. */
export const KINDS = [
  { id: 'deployment', title: 'Deployment' },
  { id: 'design', title: 'Design' },
  { id: 'engineering', title: 'Engineering' },
  { id: 'research', title: 'Web and docs' },
  { id: 'planning', title: 'Planning' },
  { id: 'files', title: 'Docs and files' },
  { id: 'customers', title: 'Customers' },
] as const
export type Kind = (typeof KINDS)[number]['id']

interface Base {
  id: string
  kind: Kind
  name: string
  by: string
  description: string
  /** Keep less common presets discoverable through search. */
  featured?: false
  /** A 24×24 path (simple-icons, or our own below) and brand colour; a monogram when there is none. */
  icon?: { path: string; hex: string; evenodd?: boolean }
}
export interface KeyConnector extends Base {
  keyLabel: string
  keyUrl: string
  /** The server to save for a key. */
  server: (key: string) => McpServerInput
}
export type RemoteConnector = Base & { url: string } & ({ localOnly?: undefined; setupUrl?: undefined } | { localOnly: true; setupUrl: string })

const bearer =
  (url: string, scheme = 'Bearer') =>
  (key: string): McpServerInput => ({ transport: 'http', url, headers: { Authorization: `${scheme} ${key}` } })
const npx =
  (pkg: string, envName: string, args: string[] = []) =>
  (key: string): McpServerInput => ({ transport: 'stdio', command: 'npx', args: ['-y', pkg, ...args], env: { [envName]: key } })
const icon = (s: { path: string; hex: string }) => ({ path: s.path, hex: s.hex })

// Marks simple-icons lacks. Firecrawl's flame is from @lobehub/icons; Context7's is its tile with the bracket glyph cut out.
const FIRECRAWL = {
  hex: 'FF4D00',
  path: 'M18.183 7.67c-.939.278-1.647.905-2.166 1.586-.11.146-.343.036-.299-.143.993-4.058-.318-7.432-4.407-9.092a.272.272 0 00-.368.317C12.803 7.76 4.98 7.135 5.969 15.55a.17.17 0 01-.266.159c-.37-.265-.784-.817-1.068-1.205a.17.17 0 00-.302.054A8.631 8.631 0 004 16.9a8.43 8.43 0 003.843 7.07c.133.086.303-.038.258-.189a4.533 4.533 0 01-.133-2.041c.097-.637.32-1.244.694-1.797 1.283-1.914 3.854-3.763 3.443-6.273-.026-.16.162-.264.281-.155 1.812 1.645 2.17 3.858 1.873 5.844-.026.172.192.264.302.129.277-.345.615-.647.983-.875a.17.17 0 01.25.088c.204.592.508 1.148.796 1.704a4.528 4.528 0 01.307 3.375.17.17 0 00.257.192A8.43 8.43 0 0021 16.9a8.746 8.746 0 00-.524-2.98c-.718-1.982-2.54-3.47-2.08-6.053a.17.17 0 00-.213-.195z',
}
const CONTEXT7 = {
  hex: '000000',
  evenodd: true,
  path:
    'M6 1h12a5 5 0 015 5v12a5 5 0 01-5 5H6a5 5 0 01-5-5V6a5 5 0 015-5z' +
    'M6 6h5v1.2L9.6 9v3H7.4V9L6 7.2zM7.4 13h2.2v3l1.4 1.8V19H6v-1.2L7.4 16z' +
    'M13 6h5v1.2L16.6 9v3h-2.2V9L13 7.2zM14.4 13h2.2v3l1.4 1.8V19h-5v-1.2l1.4-1.8z',
}

const EXA = {
  hex: '1F40ED',
  evenodd: true,
  path: 'M3 0h19v1.791L13.892 12 22 22.209V24H3V0zm9.62 10.348l6.589-8.557H6.03l6.59 8.557zM5.138 3.935v7.17h5.52l-5.52-7.17zm5.52 8.96h-5.52v7.17l5.52-7.17zM6.03 22.21l6.59-8.557 6.589 8.557H6.03z',
}

const APIFY = {
  hex: '246DFF',
  path: 'M13.51 1.74H21.95C22.12 1.74 22.26 1.88 22.26 2.05V14.95C22.26 15.26 21.86 15.38 21.69 15.12L13.25 2.22C13.11 2.01 13.26 1.74 13.51 1.74ZM10.49 1.74H2.05C1.88 1.74 1.74 1.88 1.74 2.05V14.95C1.74 15.26 2.14 15.38 2.31 15.12L10.75 2.22C10.89 2.01 10.74 1.74 10.49 1.74ZM11.86 12.07L2.26 21.73C2.07 21.93 2.21 22.26 2.49 22.26H21.52C21.8 22.26 21.94 21.93 21.75 21.73L12.3 12.07C12.18 11.95 11.98 11.95 11.86 12.07Z',
}

export const CONNECTORS: Connector[] = [
  {
    id: 'aws',
    kind: 'deployment',
    name: 'AWS',
    by: 'Amazon Web Services',
    description: 'Inspect and manage AWS resources with IAM permissions',
    url: 'https://aws-mcp.us-east-1.api.aws/mcp?oauth=initialize',
  },
  {
    id: 'vercel',
    kind: 'deployment',
    name: 'Vercel',
    by: 'Vercel',
    description: 'Inspect projects, deployments and logs',
    icon: icon(siVercel),
    url: 'https://mcp.vercel.com',
  },
  {
    id: 'railway',
    kind: 'deployment',
    name: 'Railway',
    by: 'Railway',
    description: 'Manage projects, services and deployments',
    icon: icon(siRailway),
    url: 'https://mcp.railway.com',
  },
  {
    id: 'figma',
    kind: 'design',
    name: 'Figma Desktop',
    by: 'Figma',
    description: 'Read design context from Figma on this computer',
    icon: icon(siFigma),
    url: 'http://127.0.0.1:3845/mcp',
    localOnly: true,
    setupUrl: 'https://developers.figma.com/docs/figma-mcp-server/local-server-installation/',
  },
  {
    id: 'paper',
    kind: 'design',
    name: 'Paper',
    by: 'Paper',
    description: 'Read and edit Paper designs',
    url: 'https://mcp.paper.design',
  },
  {
    id: 'github',
    kind: 'engineering',
    name: 'GitHub',
    by: 'GitHub',
    description: 'Work with repositories, issues and pull requests',
    icon: icon(siGithub),
    keyLabel: 'Personal access token',
    keyUrl: 'https://github.com/settings/personal-access-tokens',
    server: bearer('https://api.githubcopilot.com/mcp/'),
  },
  // Engineering
  {
    id: 'gitlab',
    kind: 'engineering',
    name: 'GitLab',
    by: 'GitLab',
    description: 'Work with projects, issues and merge requests on GitLab.com',
    icon: icon(siGitlab),
    url: 'https://gitlab.com/api/v4/mcp',
  },
  {
    id: 'sentry',
    kind: 'engineering',
    name: 'Sentry',
    by: 'Sentry',
    description: 'Read issues, stack traces and releases to debug production errors',
    icon: icon(siSentry),
    keyLabel: 'User auth token',
    keyUrl: 'https://sentry.io/settings/account/api/auth-tokens/',
    server: bearer('https://mcp.sentry.dev/mcp', 'Sentry-Bearer'),
  },
  {
    id: 'grafana',
    kind: 'engineering',
    name: 'Grafana Cloud',
    by: 'Grafana Labs',
    description: 'Query metrics and logs, and inspect dashboards and alerts',
    icon: icon(siGrafana),
    url: 'https://mcp.grafana.com/mcp',
  },
  {
    id: 'mongodb',
    kind: 'engineering',
    name: 'MongoDB',
    by: 'MongoDB',
    description: 'Inspect collections and query documents in read-only mode',
    icon: icon(siMongodb),
    keyLabel: 'Connection string',
    keyUrl: 'https://www.mongodb.com/docs/mcp-server/local-mcp/configuration/methods/',
    server: npx('mongodb-mcp-server@3.4.0', 'MDB_MCP_CONNECTION_STRING', ['--readOnly']),
  },
  {
    id: 'datadog',
    kind: 'engineering',
    name: 'Datadog (US1)',
    by: 'Datadog',
    description: 'Investigate logs, metrics and traces on Datadog US1',
    icon: icon(siDatadog),
    keyLabel: 'Personal or service access token',
    keyUrl: 'https://docs.datadoghq.com/mcp_server/setup/#personal-or-service-access-token',
    server: bearer('https://mcp.datadoghq.com/v1/mcp'),
  },
  {
    id: 'posthog',
    featured: false,
    kind: 'engineering',
    name: 'PostHog',
    by: 'PostHog',
    description: 'Query product analytics, feature flags and experiments',
    icon: icon(siPosthog),
    keyLabel: 'Personal API key',
    keyUrl: 'https://app.posthog.com/settings/user-api-keys',
    server: bearer('https://mcp.posthog.com/mcp'),
  },
  {
    id: 'cloudflare',
    kind: 'deployment',
    name: 'Cloudflare',
    by: 'Cloudflare',
    description: 'Workers, DNS, R2, D1 and the rest of the Cloudflare API',
    icon: icon(siCloudflare),
    keyLabel: 'API token',
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    server: bearer('https://mcp.cloudflare.com/mcp'),
  },
  {
    id: 'render',
    featured: false,
    kind: 'deployment',
    name: 'Render',
    by: 'Render',
    description: 'Services, deploys, logs and metrics on Render',
    icon: icon(siRender),
    keyLabel: 'API key',
    keyUrl: 'https://dashboard.render.com/u/settings?add-api-key',
    server: bearer('https://mcp.render.com/mcp'),
  },
  {
    id: 'supabase',
    kind: 'engineering',
    name: 'Supabase',
    by: 'Supabase',
    description: 'Manage databases, run SQL, and read logs and project settings',
    icon: icon(siSupabase),
    keyLabel: 'Personal access token',
    keyUrl: 'https://supabase.com/dashboard/account/tokens',
    server: npx('@supabase/mcp-server-supabase@latest', 'SUPABASE_ACCESS_TOKEN'),
  },
  {
    id: 'neon',
    kind: 'engineering',
    name: 'Neon',
    by: 'Neon',
    description: 'Create branches, run SQL and manage Postgres projects',
    icon: icon(siNeon),
    keyLabel: 'API key',
    keyUrl: 'https://console.neon.tech/app/settings/api-keys',
    server: bearer('https://mcp.neon.tech/mcp'),
  },
  // Web and docs
  {
    id: 'context7',
    kind: 'research',
    name: 'Context7',
    by: 'Upstash',
    description: 'Current documentation and code examples for any library',
    icon: CONTEXT7,
    keyLabel: 'API key',
    keyUrl: 'https://context7.com/dashboard',
    server: (key) => ({ transport: 'http', url: 'https://mcp.context7.com/mcp', headers: { CONTEXT7_API_KEY: key } }),
  },
  {
    id: 'firecrawl',
    kind: 'research',
    name: 'Firecrawl',
    by: 'Firecrawl',
    description: 'Search the web and scrape pages into clean markdown',
    icon: FIRECRAWL,
    keyLabel: 'API key',
    keyUrl: 'https://www.firecrawl.dev/app/api-keys',
    server: bearer('https://mcp.firecrawl.dev/v2/mcp'),
  },
  {
    id: 'exa',
    featured: false,
    kind: 'research',
    name: 'Exa',
    by: 'Exa',
    description: 'Search the web and code, and fetch pages',
    icon: EXA,
    keyLabel: 'API key',
    keyUrl: 'https://dashboard.exa.ai/api-keys',
    server: (key) => ({ transport: 'http', url: 'https://mcp.exa.ai/mcp', headers: { 'x-api-key': key } }),
  },
  {
    id: 'brave-search',
    featured: false,
    kind: 'research',
    name: 'Brave Search',
    by: 'Brave',
    description: 'Web, news, image and local search',
    icon: icon(siBrave),
    keyLabel: 'API key',
    keyUrl: 'https://api-dashboard.search.brave.com/app/keys',
    server: npx('@brave/brave-search-mcp-server', 'BRAVE_API_KEY'),
  },
  {
    id: 'apify',
    featured: false,
    kind: 'research',
    name: 'Apify',
    by: 'Apify',
    description: 'Run scrapers and crawlers from the Apify Store',
    icon: APIFY,
    keyLabel: 'API token',
    keyUrl: 'https://console.apify.com/settings/integrations',
    server: bearer('https://mcp.apify.com'),
  },
  // Planning
  {
    id: 'linear',
    kind: 'planning',
    name: 'Linear',
    by: 'Linear',
    description: 'Find, create and update issues, projects and comments',
    icon: icon(siLinear),
    keyLabel: 'API key',
    keyUrl: 'https://linear.app/settings/account/security',
    server: bearer('https://mcp.linear.app/mcp'),
  },
  {
    id: 'atlassian',
    kind: 'planning',
    name: 'Atlassian',
    by: 'Atlassian',
    description: 'Search Jira work items and Confluence pages',
    icon: icon(siAtlassian),
    url: 'https://mcp.atlassian.com/v2/mcp',
  },
  {
    id: 'clickup',
    featured: false,
    kind: 'planning',
    name: 'ClickUp',
    by: 'ClickUp',
    description: 'Tasks, lists and docs',
    icon: icon(siClickup),
    url: 'https://mcp.clickup.com/mcp',
  },
  // Docs and files
  {
    id: 'notion',
    featured: false,
    kind: 'files',
    name: 'Notion',
    by: 'Notion',
    description: 'Search, read and update pages and databases in your workspace',
    icon: icon(siNotion),
    keyLabel: 'Integration secret',
    keyUrl: 'https://www.notion.so/profile/integrations',
    server: npx('@notionhq/notion-mcp-server', 'NOTION_TOKEN'),
  },
  {
    id: 'airtable',
    featured: false,
    kind: 'files',
    name: 'Airtable',
    by: 'Airtable',
    description: 'Bases, tables and records',
    icon: icon(siAirtable),
    url: 'https://mcp.airtable.com/mcp',
  },
  // Customers
  {
    id: 'stripe',
    featured: false,
    kind: 'customers',
    name: 'Stripe',
    by: 'Stripe',
    description: 'Customers, payments, subscriptions and the Stripe docs',
    icon: icon(siStripe),
    keyLabel: 'Restricted API key',
    keyUrl: 'https://dashboard.stripe.com/apikeys',
    server: bearer('https://mcp.stripe.com'),
  },
]

/** The catalog connector saved under this server name, if any. */
export const connectorById = (id: string) => CONNECTORS.find((c) => c.id === id)
