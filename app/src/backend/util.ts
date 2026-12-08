import { createHash } from 'node:crypto'

export const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')
export function slug(s: string, max = 60): string {
  const out = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return out.slice(0, max).replace(/-+$/, '')
}
export const normName = (s: string) => slug(s.replace(/\b(pvt|private|ltd|limited|llc|inc|co|corp|corporation|smc)\b\.?/gi, ''), 80)
/** Canonical dedupe key: company + title; long titles get a hash so truncation never collides. */
export function dedupeKey(company: string, title: string): string {
  const c = normName(company).slice(0, 40).replace(/-+$/, '') || 'unknown'
  const full = slug(title, 200) || sha1(title).slice(0, 8)
  const t = full.length > 60 ? `${full.slice(0, 53).replace(/-+$/, '')}-${sha1(full).slice(0, 6)}` : full
  return `${c}_${t}`
}
export const stripHtml = (h: string) =>
  h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/li>|<\/div>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim()
/** Remove zero-width / bidi control characters used to hide prompt-injection text. */
export const stripInvisible = (s: string) => s.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, '')
export const today = () => new Date().toISOString().slice(0, 10)
