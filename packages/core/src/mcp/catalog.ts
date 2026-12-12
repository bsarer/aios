/**
 * MCP3: the online apps Astra knows, for Settings' suggestions and the chat's Connect card.
 * Written by hand: each address is the app's own official MCP address over Streamable HTTP,
 * checked against the app's documentation on 2026-12-12 (see `source`). Only apps whose sign-in
 * works for any client (OAuth with dynamic registration) or needs none are listed; apps that make
 * every client register first (Asana, GitHub, Figma) aren't, and can still be added by address.
 *
 * Suggestions are worked out by code only: the interests the user ticks and the words they type
 * are matched against each app's tags and names here. Nothing a model writes picks an address.
 */
import type { McpAppConfig } from '@aios/shared';

export const APP_INTERESTS = [
  { id: 'notes', label: 'Notes and docs' },
  { id: 'tasks', label: 'Tasks and to-dos' },
  { id: 'projects', label: 'Projects and issues' },
  { id: 'code', label: 'Code' },
  { id: 'design', label: 'Design' },
] as const;
export type AppInterest = (typeof APP_INTERESTS)[number]['id'];

export interface CatalogApp {
  id: string;
  name: string;
  url: string;
  /** What Astra can do with it, in the user's words. */
  blurb: string;
  interests: AppInterest[];
  /** Other words people use for it, lower case. */
  aliases: string[];
  /** Other product names that mean this app (Jira for Atlassian), lower case: these count as naming it. */
  brands?: string[];
  /** The first letter and colour of its tile in Settings (no logos: they are the apps' marks). */
  tile: { letter: string; color: string };
  source: string;
}

export const APP_CATALOG: readonly CatalogApp[] = [
  {
    id: 'notion',
    name: 'Notion',
    url: 'https://mcp.notion.com/mcp',
    blurb: 'Find and read your pages and databases.',
    interests: ['notes', 'tasks', 'projects'],
    aliases: ['notion', 'wiki', 'notes', 'pages'],
    tile: { letter: 'N', color: '#3a3a3a' },
    source: 'https://developers.notion.com/guides/mcp/build-mcp-client',
  },
  {
    id: 'linear',
    name: 'Linear',
    url: 'https://mcp.linear.app/mcp',
    blurb: 'See your issues, projects and cycles.',
    interests: ['projects', 'code'],
    aliases: ['linear', 'issues', 'tickets', 'bugs'],
    tile: { letter: 'L', color: '#5e6ad2' },
    source: 'https://linear.app/docs/mcp',
  },
  {
    id: 'todoist',
    name: 'Todoist',
    url: 'https://ai.todoist.net/mcp',
    blurb: 'Read your tasks and projects alongside Astra’s own to-dos.',
    interests: ['tasks'],
    aliases: ['todoist', 'tasks', 'to-dos', 'todos', 'to do'],
    tile: { letter: 'T', color: '#c0392b' },
    source: 'https://raw.githubusercontent.com/Doist/todoist-mcp/main/README.md',
  },
  {
    id: 'atlassian',
    name: 'Jira and Confluence',
    url: 'https://mcp.atlassian.com/v2/mcp',
    blurb: 'Search your Jira issues and Confluence pages (Atlassian).',
    interests: ['projects', 'notes'],
    aliases: ['jira', 'confluence', 'atlassian', 'tickets'],
    brands: ['jira', 'confluence'],
    tile: { letter: 'A', color: '#1868db' },
    source: 'https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/',
  },
  {
    id: 'canva',
    name: 'Canva',
    url: 'https://mcp.canva.com/mcp',
    blurb: 'Find your designs and see what is in them.',
    interests: ['design'],
    aliases: ['canva', 'designs', 'slides', 'posters'],
    tile: { letter: 'C', color: '#7d2ae8' },
    source: 'https://github.com/jaw9c/awesome-remote-mcp-servers/',
  },
  {
    id: 'huggingface',
    name: 'Hugging Face',
    url: 'https://huggingface.co/mcp',
    blurb: 'Look up AI models, datasets and papers.',
    interests: ['code'],
    aliases: ['hugging face', 'huggingface', 'models', 'datasets'],
    brands: ['hugging face'],
    tile: { letter: 'H', color: '#d9a400' },
    source: 'https://huggingface.co/docs/hub/agents-mcp',
  },
  {
    id: 'deepwiki',
    name: 'DeepWiki',
    url: 'https://mcp.deepwiki.com/mcp',
    blurb: 'Ask about any public code project on GitHub. No sign-in.',
    interests: ['code'],
    aliases: ['deepwiki', 'github', 'repo', 'repository', 'code'],
    tile: { letter: 'D', color: '#2d6a4f' },
    source: 'https://docs.devin.ai/work-with-devin/deepwiki-mcp',
  },
];

export function catalogApp(id: string): CatalogApp | undefined {
  return APP_CATALOG.find((a) => a.id === id);
}

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** The words that name an app: its id, its name and its other product names. */
const appNames = (a: CatalogApp) => [a.id, a.name.toLowerCase(), ...(a.brands ?? [])];

/** The catalog app the user named (by its name or id), or undefined. Aliases that are common words don't count. */
export function namedApp(text: string): CatalogApp | undefined {
  const t = ` ${words(text).join(' ')} `;
  return APP_CATALOG.find((a) => appNames(a).some((n) => t.includes(` ${n} `)));
}

export interface Suggestion {
  app: CatalogApp;
  /** Why it is suggested, written by code: "You named it" or the interest's label. */
  why: string;
}

/**
 * Suggestions for Settings: apps the user named first, then apps matching the ticked interests
 * or words in what they typed, in catalog order. At most `limit`.
 */
export function suggestApps(o: { interests: readonly string[]; text?: string; limit?: number }): Suggestion[] {
  const text = o.text ?? '';
  const said = ` ${words(text).join(' ')} `;
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  const add = (app: CatalogApp, why: string) => {
    if (seen.has(app.id)) return;
    seen.add(app.id);
    out.push({ app, why });
  };
  for (const app of APP_CATALOG) if (appNames(app).some((n) => said.includes(` ${n} `))) add(app, 'You named it');
  for (const app of APP_CATALOG) {
    const interest = APP_INTERESTS.find((i) => o.interests.includes(i.id) && app.interests.includes(i.id));
    if (interest) add(app, interest.label);
  }
  for (const app of APP_CATALOG) {
    const hit = app.aliases.find((x) => said.includes(` ${x} `));
    if (hit) add(app, `You mentioned ${hit}`);
  }
  return out.slice(0, o.limit ?? 6);
}

/** An app from the catalog as config holds it. */
export function catalogConfig(app: CatalogApp, o: { read: string[]; signIn: boolean }): McpAppConfig {
  return { id: app.id, name: app.name, url: app.url, read: o.read, signIn: o.signIn };
}
