// Every IPC channel the renderer may call. The preload exposes only these; the main process rejects anything else.
export const CHANNELS = [
  'dashboard.summary',
  'jobs.list', 'jobs.get', 'jobs.setStatus', 'jobs.addManual', 'jobs.rank', 'jobs.aiRank', 'jobs.extractRequirements',
  'discovery.run', 'discovery.runs', 'discovery.sources', 'discovery.updateSource', 'discovery.queries', 'discovery.addQuery', 'discovery.removeQuery',
  'company.get', 'company.setWebsite', 'company.setLinkedIn', 'company.suggestWebsite', 'company.research', 'company.suggestLinkedIn', 'company.autoResearch', 'search.all', 'jobs.rescore', 'apply.queue', 'apply.package', 'apply.prepare', 'apply.draftEmail', 'profile.status', 'company.publicEmails', 'company.summarize', 'company.list',
  'contacts.list', 'contacts.discover', 'contacts.addManual', 'contacts.confirm', 'contacts.delete',
  'emails.list', 'emails.discover', 'emails.verify', 'emails.addManual', 'emails.suggestPatterns', 'emails.exportCsv',
  'mail.templates', 'mail.saveTemplate', 'mail.compose', 'mail.aiDraft', 'mail.createDraft', 'mail.update', 'mail.approve', 'mail.send', 'mail.testConnection', 'mail.sendTest', 'mail.history', 'mail.sync', 'mail.link',
  'documents.list', 'documents.generate', 'documents.edit', 'documents.build', 'documents.approve', 'documents.get', 'documents.pdf', 'documents.export',
  'applications.list', 'applications.create', 'applications.get', 'applications.setStatus', 'applications.update', 'applications.addFollowUp', 'applications.completeFollowUp',
  'applications.addInterview', 'applications.completeInterview', 'applications.addAssessment', 'applications.analytics', 'applications.interviewPrep',
  'automation.state', 'automation.configure', 'automation.run', 'automation.history',
  'settings.get', 'settings.save', 'settings.setSecret', 'settings.deleteSecret', 'settings.testAi',
  'profile.get', 'profile.save', 'profile.import',
  'system.info', 'system.backup', 'system.backups', 'system.importLegacy', 'system.openExternal'
] as const
export type Channel = (typeof CHANNELS)[number]
export type ApiResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string }
