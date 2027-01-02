// US regular trading session: Monday–Friday, 09:30–16:00 America/New_York,
// excluding NYSE holidays; early-close days end at 13:00 ET.
// Evaluated against an absolute instant, so the device's own timezone is
// irrelevant — Intl does the ET conversion. Pre/post-market counts as
// outside the session. Any failure (no Intl, unparseable parts) returns
// false so callers fall back to the non-session behavior.

function nthWeekdayOfMonth(year: number, month: number, weekday: number, n: number): number {
  // month 1-12, weekday 0=Sun..6=Sat, n 1-based; returns day of month.
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7
}

function lastWeekdayOfMonth(year: number, month: number, weekday: number): number {
  const lastDay = new Date(Date.UTC(year, month, 0))
  return lastDay.getUTCDate() - ((lastDay.getUTCDay() - weekday + 7) % 7)
}

// Observed date for a fixed-date holiday: Saturday -> Friday before,
// Sunday -> Monday after. Returns [year, month, day].
function observed(year: number, month: number, day: number): [number, number, number] {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  const shift = dow === 6 ? -1 : dow === 0 ? 1 : 0
  const d = new Date(Date.UTC(year, month - 1, day + shift))
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]
}

function goodFriday(year: number): [number, number, number] {
  // Anonymous Gregorian computus for Easter Sunday, minus two days.
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  const gf = new Date(Date.UTC(year, month - 1, day - 2))
  return [gf.getUTCFullYear(), gf.getUTCMonth() + 1, gf.getUTCDate()]
}

function isNyseHoliday(year: number, month: number, day: number): boolean {
  const same = ([y, m, d]: [number, number, number]) => y === year && m === month && d === day
  // Fixed-date holidays (observed). Next year's Jan 1 can be observed on
  // this year's Dec 31, so check that too.
  if (
    same(observed(year, 1, 1)) ||
    same(observed(year + 1, 1, 1)) ||
    same(observed(year, 6, 19)) ||
    same(observed(year, 7, 4)) ||
    same(observed(year, 12, 25))
  ) {
    return true
  }
  if (month === 1 && day === nthWeekdayOfMonth(year, 1, 1, 3)) return true // MLK Day
  if (month === 2 && day === nthWeekdayOfMonth(year, 2, 1, 3)) return true // Presidents Day
  if (same(goodFriday(year))) return true
  if (month === 5 && day === lastWeekdayOfMonth(year, 5, 1)) return true // Memorial Day
  if (month === 9 && day === nthWeekdayOfMonth(year, 9, 1, 1)) return true // Labor Day
  if (month === 11 && day === nthWeekdayOfMonth(year, 11, 4, 4)) return true // Thanksgiving
  return false
}

function isEarlyClose(year: number, month: number, day: number): boolean {
  if (month === 7 && day === 3) return true
  if (month === 12 && day === 24) return true
  // Day after Thanksgiving.
  if (month === 11 && day === nthWeekdayOfMonth(year, 11, 4, 4) + 1) return true
  return false
}

export function isUsRegularMarketHours(now: Date): boolean {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now)
    const value = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
    const weekday = value('weekday')
    if (weekday === 'Sat' || weekday === 'Sun') return false
    const year = Number(value('year'))
    const month = Number(value('month'))
    const day = Number(value('day'))
    if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return false
    if (isNyseHoliday(year, month, day)) return false
    const minutes = Number(value('hour')) * 60 + Number(value('minute'))
    if (!Number.isFinite(minutes)) return false
    const close = isEarlyClose(year, month, day) ? 13 * 60 : 16 * 60
    return minutes >= 9 * 60 + 30 && minutes < close
  } catch {
    return false
  }
}

/** True when the YYYY-MM-DD date is an NYSE trading day (not weekend/holiday). */
export function isTradingDay(dateKey: string): boolean {
  const [y, m, d] = dateKey.split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  if (dow === 0 || dow === 6) return false
  return !isNyseHoliday(y, m, d)
}
