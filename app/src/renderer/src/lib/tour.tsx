import { useEffect, useLayoutEffect, useState } from 'react'

interface Step { nav: string; route: string; title: string; text: string }
const STEPS: Step[] = [
  { nav: 'Dashboard', route: 'dashboard', title: 'Dashboard', text: 'Your overview: new jobs, what needs checking, and applications in progress.' },
  { nav: 'Discover Jobs', route: 'discover', title: 'Discover Jobs', text: 'Run discovery to pull fresh Pakistan jobs from the free sources. The default view is the last 7 days, open jobs only. Use “★ High match” to see the best fits first. Fill in your profile (titles, skills, years) first: scores depend on it.' },
  { nav: 'Company Intelligence', route: 'companies', title: 'Company Intelligence', text: 'Every company from your jobs. Each fact shows the page it came from, and nothing is guessed.' },
  { nav: 'Recruiters & HR', route: 'recruiters', title: 'Recruiters & HR', text: 'Public LinkedIn profiles of recruiters, HR and engineering leads. They are search results, so check each one before you reach out.' },
  { nav: 'Contact & Email Research', route: 'research', title: 'Contact & Email Research', text: 'One click finds the company website, reads it, collects the business emails it publishes and searches public profiles. You do not have to type anything.' },
  { nav: 'Apply Hub', route: 'applyhub', title: 'Apply Hub', text: 'Everything for one job on one page: apply link, HR contacts, CV, cover letter and the email. “Prepare everything” does the work; you approve the documents and the exact email.' },
  { nav: 'Application Workspace', route: 'workspace', title: 'Application Workspace', text: 'A checklist view of one job’s documents, contacts and emails.' },
  { nav: 'CV & Cover Letter', route: 'documents', title: 'CV & Cover Letter', text: 'Tailor your CV and cover letter per job, build the PDF and approve it. Your master CV is never changed.' },
  { nav: 'Email Composer', route: 'composer', title: 'Email Composer', text: 'Write any email from a template or an AI draft. Nothing is sent until you approve that exact message.' },
  { nav: 'Email History', route: 'history', title: 'Email History', text: 'Sent mail and replies (replies need IMAP in Settings).' },
  { nav: 'Applications Tracker', route: 'tracker', title: 'Applications Tracker', text: 'Move each application through its stages: board, table and analytics.' },
  { nav: 'Interview Preparation', route: 'interview', title: 'Interview Preparation', text: 'Talking points and questions for jobs you are interviewing for.' },
  { nav: 'Automation & Scheduler', route: 'automation', title: 'Automation & Scheduler', text: 'Run discovery on a schedule. It only runs while the app is open.' },
  { nav: 'Settings & Integrations', route: 'settings', title: 'Settings & Integrations', text: 'Set your profile here, then add your AI provider (the Claude Code login works), and your SMTP and IMAP details. Secrets are kept in Windows secure storage.' },
  { nav: 'Search everything', route: '', title: 'Search everything', text: 'Press Ctrl+K anywhere to search jobs, companies, contacts and applications at once.' }
]
export const TOUR_KEY = 'tour-done'

export function Tour({ go, open, onClose }: { go: (to: string) => void; open: boolean; onClose: () => void }) {
  const [i, setI] = useState(0); const [rect, setRect] = useState<DOMRect | null>(null)
  const s = STEPS[i]
  useEffect(() => { if (open) setI(0) }, [open])
  useEffect(() => { if (open && s.route) go(s.route) }, [open, i]) // eslint-disable-line
  useLayoutEffect(() => {
    if (!open) return
    const measure = () => setRect(document.querySelector(`button.nav[aria-label="${s.nav}"]`)?.getBoundingClientRect() ?? null)
    measure(); window.addEventListener('resize', measure); return () => window.removeEventListener('resize', measure)
  }, [open, i, s.nav])
  useEffect(() => { if (!open) return; const h = (e: KeyboardEvent) => { if (e.key === 'Escape') finish(); else if (e.key === 'ArrowRight') setI((n) => Math.min(n + 1, STEPS.length - 1)); else if (e.key === 'ArrowLeft') setI((n) => Math.max(n - 1, 0)) }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h) }) // eslint-disable-line
  const finish = () => { localStorage.setItem(TOUR_KEY, '1'); onClose() }
  if (!open) return null
  const last = i === STEPS.length - 1
  return <div className="tour" role="dialog" aria-label="Guided tour">
    {rect && <div className="tour-ring" style={{ top: rect.top - 3, left: rect.left - 3, width: rect.width + 6, height: rect.height + 6 }} />}
    <div className="tour-card" style={rect ? { top: Math.min(Math.max(rect.top - 20, 12), window.innerHeight - 250), left: rect.right + 18 } : { top: 80, left: 260 }}>
      <div className="faint">Step {i + 1} of {STEPS.length}</div><h3 style={{ margin: '2px 0 6px' }}>{s.title}</h3><p style={{ margin: '0 0 12px' }}>{s.text}</p>
      <div className="row"><button className="btn" onClick={finish}>Skip tour</button><span className="grow" />
        <button className="btn" disabled={i === 0} onClick={() => setI(i - 1)}>Back</button>
        <button className="btn primary" onClick={() => (last ? finish() : setI(i + 1))}>{last ? 'Finish' : 'Next'}</button></div>
    </div></div>
}
