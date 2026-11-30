// US regular trading session: Monday–Friday, 09:30–16:00 America/New_York.
// Evaluated against an absolute instant, so the device's own timezone is
// irrelevant — Intl does the ET conversion. Pre/post-market counts as
// outside the session. Any failure (no Intl, unparseable parts) returns
// false so callers fall back to the non-session behavior.
export function isUsRegularMarketHours(now: Date): boolean {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now)
    const value = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
    const weekday = value('weekday')
    if (weekday === 'Sat' || weekday === 'Sun') return false
    const minutes = Number(value('hour')) * 60 + Number(value('minute'))
    if (!Number.isFinite(minutes)) return false
    return minutes >= 9 * 60 + 30 && minutes < 16 * 60
  } catch {
    return false
  }
}
