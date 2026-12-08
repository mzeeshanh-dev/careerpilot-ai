// Tiny, dependency-free HTML helpers (we only read public pages: title, meta, links, mailto).
export const meta = (html: string, name: string) => {
  const re = new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*>`, 'i'); const tag = re.exec(html)?.[0]
  return tag ? /content=["']([^"']*)["']/i.exec(tag)?.[1]?.trim() || null : null
}
export const title = (html: string) => /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim() || null
export function links(html: string, base: string): { href: string; text: string }[] {
  const out: { href: string; text: string }[] = []
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try { out.push({ href: new URL(m[1], base).toString(), text: m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }) } catch { /* bad href */ }
  }
  return out
}
export function emailsIn(html: string): string[] {
  const set = new Set<string>()
  for (const m of html.matchAll(/mailto:([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi)) set.add(m[1].toLowerCase())
  for (const m of html.replace(/<[^>]+>/g, ' ').matchAll(/\b([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/gi)) set.add(m[1].toLowerCase())
  return [...set].filter((e) => !/\.(png|jpe?g|gif|svg|webp)$/i.test(e))
}
export const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase() } catch { return null } }
export const registrable = (host: string) => host.split('.').slice(-2).join('.')
