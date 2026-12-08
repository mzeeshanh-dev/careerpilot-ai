import { Db } from '../db/database'

export const BUILTIN_TEMPLATES = [
  { name: 'Recruiter outreach', kind: 'recruiter_outreach', subject: 'Application interest: {{job_title}} at {{company}}',
    body: 'Dear {{recipient_name}},\n\nI am writing about the {{job_title}} role at {{company}}. {{candidate_summary}}\n\nI have attached my CV and would welcome the chance to discuss how I can contribute.\n\nKind regards,\n{{candidate_name}}\n{{links}}' },
  { name: 'Job application', kind: 'job_application', subject: 'Application for {{job_title}} - {{candidate_name}}',
    body: 'Dear Hiring Team,\n\nPlease find attached my CV and cover letter for the {{job_title}} position at {{company}}.\n\nKind regards,\n{{candidate_name}}\n{{links}}' },
  { name: 'Follow-up', kind: 'follow_up', subject: 'Following up: {{job_title}} application',
    body: 'Dear {{recipient_name}},\n\nI am following up on my application for the {{job_title}} role at {{company}}, submitted on {{applied_date}}. I remain very interested and would be glad to provide anything further.\n\nKind regards,\n{{candidate_name}}' },
  { name: 'Interview follow-up', kind: 'interview_follow_up', subject: 'Thank you for the interview: {{job_title}}',
    body: 'Dear {{recipient_name}},\n\nThank you for taking the time to speak with me about the {{job_title}} role at {{company}}. I enjoyed learning more about the team and remain very interested.\n\nKind regards,\n{{candidate_name}}' },
  { name: 'Thank-you', kind: 'thank_you', subject: 'Thank you',
    body: 'Dear {{recipient_name}},\n\nThank you for your time and consideration regarding the {{job_title}} role at {{company}}.\n\nKind regards,\n{{candidate_name}}' }
] as const

export const seedTemplates = (db: Db) => {
  for (const t of BUILTIN_TEMPLATES) db.run(`INSERT OR IGNORE INTO email_templates(name,kind,subject,body_text,builtin) VALUES (?,?,?,?,1)`, t.name, t.kind, t.subject, t.body)
}

/** Strict rendering: a variable with no value is an error, so a draft can never go out with a blank or a raw {{placeholder}}. */
export function render(template: string, vars: Record<string, string | undefined>): string {
  const missing = new Set<string>()
  const out = template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k) => { const v = vars[k]; if (v === undefined || v === '') { missing.add(k); return '' } return v })
  if (missing.size) throw new Error(`missing template variable(s): ${[...missing].join(', ')}`)
  return out
}
export const templateVariables = (template: string) => [...new Set([...template.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]))]
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export const textToHtml = (text: string) =>
  `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5">${text.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('')}</div>`
