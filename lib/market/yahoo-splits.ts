/**
 * Stock split history from Yahoo's chart API (events=split).
 *
 * Yahoo's daily `quote.close` series is split-adjusted to TODAY's share
 * basis: a close from before an 8:1 split is reported at 1/8 of the price
 * actually traded that day. Account Replay works in as-traded terms (the
 * shares and price seen on the snapshot date), so it needs the split
 * events to convert both historical closes and execution legs.
 */

export interface SplitEvent {
  /** First trading day on the post-split basis (ex-date), YYYY-MM-DD (ET). */
  date: string
  /** Share multiplier: 8 for an 8:1 forward split, 0.1 for a 1:10 reverse. */
  factor: number
}

const cache = new Map<string, { value: SplitEvent[]; at: number }>()
const CACHE_TTL_MS = 24 * 60 * 60 * 1000

function etDateKey(tsSeconds: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(tsSeconds * 1000))
}

/** All known splits for a symbol, ascending by ex-date. Cached for a day. */
export async function fetchSplits(symbol: string): Promise<SplitEvent[]> {
  const hit = cache.get(symbol)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value

  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?range=max&interval=1mo&events=split&includePrePost=false`
  const res = await fetch(url, {
    next: { revalidate: 86400 },
    headers: { 'User-Agent': 'Mozilla/5.0' },
  })
  if (!res.ok) throw new Error(`Yahoo chart error for ${symbol}`)
  const json = await res.json()
  const raw = json?.chart?.result?.[0]?.events?.splits ?? {}

  const splits: SplitEvent[] = Object.values(raw)
    .map((e: any) => ({
      date: etDateKey(e.date),
      factor: e.numerator / e.denominator,
    }))
    .filter((s: SplitEvent) => Number.isFinite(s.factor) && s.factor > 0 && s.factor !== 1)
    .sort((a: SplitEvent, b: SplitEvent) => a.date.localeCompare(b.date))

  cache.set(symbol, { value: splits, at: Date.now() })
  return splits
}

/**
 * Convert a Yahoo split-adjusted close back to the price actually traded
 * on `closeDate`: multiply by every split whose ex-date is after that day
 * (those are the splits Yahoo divided the historical price by).
 */
export function unadjustClose(close: number, closeDate: string, splits: SplitEvent[]): number {
  let factor = 1
  for (const s of splits) {
    if (s.date > closeDate) factor *= s.factor
  }
  return close * factor
}
