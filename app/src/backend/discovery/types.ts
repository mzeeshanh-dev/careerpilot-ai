import type { HttpOptions, RobotsGate } from '../net/http'
import type { RawJob } from '../jobs/types'

export interface SearchQuery { query: string; location: string }
export interface AdapterContext { http: HttpOptions; robots: RobotsGate; config: Record<string, unknown>; limit: number }
export type SourceAccess = 'open' | 'api_key' | 'manual_only' | 'blocked'

export interface SourceAdapter {
  name: string
  kind: string
  /** open: usable now. manual_only/blocked: registered so the UI is honest about it, never called automatically. */
  access: SourceAccess
  note?: string
  search(q: SearchQuery, ctx: AdapterContext): Promise<RawJob[]>
}
