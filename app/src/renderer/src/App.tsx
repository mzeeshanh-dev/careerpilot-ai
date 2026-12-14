import { useEffect, useState } from 'react'
import { call, useCall, useRoute } from './lib/api'
import { Toasts } from './lib/ui'
import { GlobalSearch } from './lib/search'
import { Tour, TOUR_KEY } from './lib/tour'
import { Dashboard } from './pages/Dashboard'
import { Discover } from './pages/Discover'
import { JobDetail } from './pages/JobDetail'
import { Companies } from './pages/Companies'
import { Recruiters, EmailResearch } from './pages/Contacts'
import { ApplyHub } from './pages/ApplyHub'
import { Workspace, DocumentsEditor } from './pages/Workspace'
import { Composer, EmailHistory } from './pages/Mail'
import { Tracker, InterviewPrep } from './pages/Tracker'
import { Automation, Settings } from './pages/Settings'

const NAV: { group: string; items: { id: string; label: string; icon: string }[] }[] = [
  { group: 'Overview', items: [{ id: 'dashboard', label: 'Dashboard', icon: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z' }] },
  { group: 'Find', items: [
    { id: 'discover', label: 'Discover Jobs', icon: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3' },
    { id: 'companies', label: 'Company Intelligence', icon: 'M4 21V7l8-4 8 4v14M9 21v-6h6v6' },
    { id: 'recruiters', label: 'Recruiters & HR', icon: 'M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21c0-4 4-6 8-6s8 2 8 6' },
    { id: 'research', label: 'Contact & Email Research', icon: 'M4 6h16v12H4zM4 7l8 6 8-6' }] },
  { group: 'Apply', items: [
    { id: 'applyhub', label: 'Apply Hub', icon: 'M5 12l5 5L20 7' },
    { id: 'workspace', label: 'Application Workspace', icon: 'M5 4h14v16H5zM9 9h6M9 13h6' },
    { id: 'documents', label: 'CV & Cover Letter', icon: 'M7 3h8l4 4v14H7zM15 3v4h4' },
    { id: 'composer', label: 'Email Composer', icon: 'M3 20l18-8L3 4v6l12 2-12 2z' },
    { id: 'history', label: 'Email History', icon: 'M12 8v5l3 2M21 12a9 9 0 1 1-3-6.7' }] },
  { group: 'Track', items: [
    { id: 'tracker', label: 'Applications Tracker', icon: 'M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v6h-4z' },
    { id: 'interview', label: 'Interview Preparation', icon: 'M4 5h16v11H9l-5 4z' }] },
  { group: 'System', items: [
    { id: 'automation', label: 'Automation & Scheduler', icon: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z' },
    { id: 'settings', label: 'Settings & Integrations', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-2-4-2 1-2-1V5h-4v2l-2 1-2-1-2 4 2 1v2l-2 1 2 4 2-1 2 1v2h4v-2l2-1 2 1 2-4-2-1z' }] }
]
const Icon = ({ d }: { d: string }) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>

export function App() {
  const [route, go] = useRoute()
  const [theme, setTheme] = useState<string>(() => localStorage.getItem('theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('theme', theme) }, [theme])
  const [collapsed, setCollapsed] = useState<boolean>(() => localStorage.getItem('sidebar') === 'collapsed')
  useEffect(() => { localStorage.setItem('sidebar', collapsed ? 'collapsed' : 'expanded') }, [collapsed])
  const [tour, setTour] = useState<boolean>(() => !localStorage.getItem(TOUR_KEY))
  const dash = useCall<any>('dashboard.summary')
  const page = route[0]; const arg = Number(route[1]) || null

  let view
  switch (page) {
    case 'discover': view = <Discover go={go} />; break
    case 'job': view = arg ? <JobDetail id={arg} go={go} /> : <Discover go={go} />; break
    case 'companies': view = <Companies initialId={arg} go={go} />; break
    case 'recruiters': view = <Recruiters initialCompany={arg} />; break
    case 'research': view = <EmailResearch initialCompany={arg} />; break
    case 'applyhub': view = <ApplyHub initialJob={arg} go={go} />; break
    case 'workspace': view = <Workspace initialJob={arg} go={go} />; break
    case 'documents': view = <DocumentsEditor initialJob={arg} />; break
    case 'composer': view = <Composer initialJob={arg} />; break
    case 'history': view = <EmailHistory />; break
    case 'tracker': view = <Tracker initialId={arg} go={go} />; break
    case 'interview': view = <InterviewPrep initialJob={arg} />; break
    case 'automation': view = <Automation />; break
    case 'settings': view = <Settings />; break
    default: view = <Dashboard go={go} data={dash.data} loading={dash.loading} error={dash.error} reload={dash.reload} />
  }
  const active = page === 'job' ? 'discover' : page
  return (
    <div className={`shell ${collapsed ? 'collapsed' : ''}`}>
      <nav className="side" aria-label="Main">
        <button className="brand" aria-expanded={!collapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setCollapsed(!collapsed)}><span className="brand-mark">C</span><span className="label">CareerPilot</span></button>
        {NAV.map((g) => <div key={g.group}><div className="nav-group"><span className="label">{g.group}</span></div>{g.items.map((i) =>
          <button key={i.id} className="nav" title={collapsed ? i.label : undefined} aria-label={i.label} aria-current={active === i.id ? 'page' : undefined} onClick={() => go(i.id)}><Icon d={i.icon} /><span className="label">{i.label}</span>
            {i.id === 'discover' && dash.data?.needsVerification ? <span className="count" title="Jobs needing manual verification">{dash.data.needsVerification}</span> : null}</button>)}</div>)}
        <button className="nav search-btn" title={collapsed ? 'Search everything (Ctrl+K)' : undefined} aria-label="Search everything" onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))}><Icon d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3" /><span className="label">Search everything</span><kbd>Ctrl K</kbd></button>
        <button className="nav" title={collapsed ? 'Take a tour' : undefined} aria-label="Take a tour" onClick={() => setTour(true)}><Icon d="M12 17h.01M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z" /><span className="label">Take a tour</span></button>
        <div style={{ flex: 1 }} />
        <button className="nav" title={collapsed ? 'Toggle theme' : undefined} aria-label="Toggle theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><Icon d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /><span className="label">{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span></button>
      </nav>
      <main className="main">{view}</main>
      <GlobalSearch go={go} />
      <Tour go={go} open={tour} onClose={() => setTour(false)} />
      <Toasts />
    </div>
  )
}
void call
