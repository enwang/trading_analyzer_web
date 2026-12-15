'use client'

interface Props {
  date: string | null
  className?: string
  dateOnly?: boolean
  timeOnly?: boolean
}

export function LocalTime({ date, className, dateOnly = false, timeOnly = false }: Props) {
  if (!date) return <span className={className}>—</span>
  const formatted = timeOnly
    ? new Date(date).toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : dateOnly
    ? new Date(date).toLocaleDateString('en-US', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
    : (() => {
        const d = new Date(date)
        const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        const time = d.toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
        return `${day} · ${time}`
      })()
  return <span className={className}>{formatted}</span>
}
