import type { ReactNode } from 'react'
export function Page({ title, subtitle, actions, children }: { title: string; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <>
    <div className="topbar"><div><h1>{title}</h1>{subtitle && <div className="muted" style={{ fontSize: 12 }}>{subtitle}</div>}</div><span className="spacer" /><div className="row">{actions}</div></div>
    <div className="content">{children}</div>
  </>
}
