import type { SourceAdapter } from '../types'

const never = (name: string) => async () => { throw new Error(`${name} is not searched automatically`) }
// Registered so the UI states plainly why each is unavailable. They are never called by discovery.
export const restricted: SourceAdapter[] = [
  { name: 'Rozee.pk', kind: 'board', access: 'blocked', note: 'robots.txt disallows automated access. Add individual postings with "Add job".', search: never('Rozee.pk') },
  { name: 'LinkedIn Jobs', kind: 'board', access: 'manual_only', note: 'No supported public API; automated scraping violates its terms. Add individual postings with "Add job".', search: never('LinkedIn Jobs') },
  { name: 'Indeed', kind: 'board', access: 'manual_only', note: 'Terms prohibit scraping and the official API is closed to this use. Add postings manually.', search: never('Indeed') },
  { name: 'Wellfound', kind: 'board', access: 'manual_only', note: 'Blocks automated access. Add postings manually.', search: never('Wellfound') }
]
