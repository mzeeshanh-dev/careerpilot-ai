import { useMemo } from 'react'
import { useCall } from './api'
import { Combo } from './combo'

/** Select a job by typing (shortlisted first). */
export function JobPicker({ value, onChange, label = 'Job' }: { value: number | null; onChange: (id: number | null) => void; label?: string }) {
  const { data } = useCall<any[]>('jobs.list', { limit: 500, sort: 'score' })
  const options = useMemo(() => [...(data ?? [])].sort((a, b) => Number(b.status === 'shortlisted') - Number(a.status === 'shortlisted')).map((j) => ({ value: j.id as number, label: `${j.status === 'shortlisted' ? '★ ' : ''}${j.title}`, hint: j.company_name as string })), [data])
  return <Combo id="jobpick" label={label} value={value} onChange={onChange} options={options} placeholder="Type a job title or company…" minWidth={320} />
}
