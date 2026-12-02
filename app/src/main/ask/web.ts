import { t } from '../../shared/i18n'
import { ToolError, type Tool } from './harness'
import type { Guard } from './toolbox'

/**
 * The only parts of Ask that reach outside this computer (specs/004-ask-tools, HAR-17, HAR-22 to HAR-26): web search
 * (Brave Search API, behind an interface so another service can take its place) and where this computer is from its
 * IP address. Both are off unless turned on. A search sends only its words, and each is shown in Ask; once web
 * results are in an answer, another search or lookup waits for the person to allow it (HAR-36).
 */

export type WebResult = { title: string; url: string; snippet: string }
export type WebSearch = { search(query: string, count: number, signal: AbortSignal): Promise<WebResult[]> }

export const BRAVE_URL = 'https://api.search.brave.com/res/v1/web/search'
export const WEB_QUERY_MAX = 200
const COUNT = 5, COUNT_MAX = 10

/** Brave Search API: the key goes in its header, straight from this computer to Brave */
export function braveSearch(apiKey: string, fetchFn: typeof fetch = fetch): WebSearch {
  return {
    async search(query, count, signal) {
      const url = `${BRAVE_URL}?${new URLSearchParams({ q: query, count: String(count) })}`
      let res: Response
      try { res = await fetchFn(url, { headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey }, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) }) }
      catch (e) { if (signal.aborted) throw e; throw new ToolError('the web search service could not be reached; answer without it') }
      if (res.status === 401 || res.status === 403) throw new ToolError('the web search service refused the key; the person can check it in Settings')
      if (res.status === 429) throw new ToolError('the web search service is busy (too many searches); answer without it')
      if (!res.ok) throw new ToolError(`the web search service failed (HTTP ${res.status}); answer without it`)
      const body = (await res.json().catch(() => ({}))) as { web?: { results?: Array<{ title?: unknown; url?: unknown; description?: unknown }> } }
      return (body.web?.results ?? []).slice(0, count).map((r) => ({ title: String(r.title ?? ''), url: String(r.url ?? ''), snippet: String(r.description ?? '').replace(/<[^>]+>/g, '') }))
    },
  }
}

export const DEFAULT_LOCATION_URL = 'https://ipinfo.io/json'
const LOCATION_FOR_MS = 60 * 60_000

/** city, region and country from the IP address, asked of an HTTPS service at most once an hour (HAR-17) */
export function ipLocator(url: string, fetchFn: typeof fetch = fetch, now: () => number = Date.now) {
  if (!/^https:\/\//i.test(url)) throw new Error('the location service must use HTTPS')
  let kept: { at: number; place: { city?: string; region?: string; country?: string } } | undefined
  return {
    async locate(signal: AbortSignal) {
      if (kept && now() - kept.at < LOCATION_FOR_MS) return kept.place
      const res = await fetchFn(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const b = (await res.json()) as Record<string, unknown>
      const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
      // only the place: never the IP address itself
      const place = Object.fromEntries(Object.entries({ city: str(b.city), region: str(b.region), country: str(b.country) }).filter(([, v]) => v)) as { city?: string; region?: string; country?: string }
      kept = { at: now(), place }
      return place
    },
  }
}
export type IpLocator = ReturnType<typeof ipLocator>

export function webTools(d: { search: WebSearch; guard: Guard }): Tool[] {
  return [{
    name: 'web_search',
    source: 'web',
    description: 'Search the web: titles, addresses and snippets. Only the query leaves this computer; the person sees it.',
    parameters: { type: 'object', properties: { query: { type: 'string' }, count: { type: 'integer', minimum: 1, maximum: COUNT_MAX } }, required: ['query'] },
    step: (a) => t('Searched the web: {query}', { query: String(a.query ?? '') }),
    async run(a, signal) {
      if (typeof a.query !== 'string' || !a.query.trim()) throw new ToolError('query is needed')
      const query = a.query.trim()
      if (query.length > WEB_QUERY_MAX) throw new ToolError(`query is ${query.length} characters; keep it under ${WEB_QUERY_MAX} characters`)
      const count = a.count === undefined ? COUNT : a.count
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > COUNT_MAX) throw new ToolError(`count must be a whole number from 1 to ${COUNT_MAX}`)
      // web results are in this answer: another search goes out only if the person allows it (HAR-36)
      if (d.guard.webSeen && !(await d.guard.approve('web', query, signal))) return 'The person did not allow another web search. Answer from what you have.'
      const results = await d.search.search(query, count, signal)
      d.guard.webSeen = true
      if (!results.length) return 'No results.'
      // no numbers: [n] cites meetings only; a web page is cited by its link (HAR-46)
      return results.map((r) => `${r.title} <${r.url}>\n${r.snippet}`).join('\n\n')
    },
  }]
}
