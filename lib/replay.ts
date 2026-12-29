import type { Trade } from '@/types/trade'

export interface ReplayPosition {
  symbol: string
  /** Signed net shares at the snapshot close (negative = short). */
  shares: number
  /**
   * Average cost of the remaining position. Opening/adding legs blend in
   * share-weighted; reducing legs leave the average cost unchanged (the
   * realized part drops out); a leg that flips the position through zero
   * resets the cost of the remainder to that leg's price.
   */
  avgCost: number
}

/** Market-timezone (ET) calendar date for an ISO timestamp, YYYY-MM-DD. */
export function etDateKey(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso))
}

interface Leg {
  symbol: string
  date: string
  time: string
  /** Signed share delta: BUY positive, SELL negative. */
  delta: number
  price: number
}

function collectLegs(trades: Trade[]): Leg[] {
  const legs: Leg[] = []
  for (const trade of trades) {
    if (trade.executionLegs && trade.executionLegs.length > 0) {
      for (const leg of trade.executionLegs) {
        legs.push({
          symbol: trade.symbol,
          date: etDateKey(leg.time),
          time: leg.time,
          delta: leg.action === 'BUY' ? leg.shares : -leg.shares,
          price: leg.price,
        })
      }
    } else if (trade.entryTime && trade.shares && trade.entryPrice != null) {
      // Fallback for legacy rows without legs: synthesize open/close legs.
      const openDelta = trade.side === 'short' ? -trade.shares : trade.shares
      legs.push({
        symbol: trade.symbol,
        date: etDateKey(trade.entryTime),
        time: trade.entryTime,
        delta: openDelta,
        price: trade.entryPrice,
      })
      if (trade.exitTime && trade.exitPrice != null) {
        legs.push({
          symbol: trade.symbol,
          date: etDateKey(trade.exitTime),
          time: trade.exitTime,
          delta: -openDelta,
          price: trade.exitPrice,
        })
      }
    }
  }
  return legs.sort((a, b) => a.time.localeCompare(b.time))
}

/**
 * Net-share dust below this is treated as flat. Fractional-share residuals
 * (e.g. 0.004 shares left after a close-out) would otherwise render as a
 * 0-share row with $0 market value; 0.005 matches formatShares' display
 * normalization, so anything that would display as 0 shares is dropped.
 */
const ZERO_SHARES_EPS = 0.005

export interface SplitEvent {
  /** First trading day on the post-split basis (ex-date), YYYY-MM-DD. */
  date: string
  /** Share multiplier: 8 for an 8:1 forward split, 0.1 for a 1:10 reverse. */
  factor: number
}

/**
 * Reconstruct open stock positions at the close of `dateKey` (YYYY-MM-DD, ET)
 * by replaying every execution leg on or before that date.
 *
 * Split handling — as-traded basis: legs carry the share count and price of
 * their own day, so each leg is first restated into snapshot-date share
 * units by every split with ex-date in (leg date, snapshot date]: shares
 * multiply by the factor, price divides by it. A position bought before an
 * 8:1 split therefore shows pre-split shares/cost on pre-split snapshot
 * dates and 8x shares at 1/8 cost afterwards, matching the unadjusted
 * close the price API returns; market value is continuous across the split.
 */
export function positionsAtClose(
  trades: Trade[],
  dateKey: string,
  splitsBySymbol: Record<string, SplitEvent[]> = {}
): ReplayPosition[] {
  const book = new Map<string, { shares: number; avgCost: number }>()
  for (const rawLeg of collectLegs(trades)) {
    if (rawLeg.date > dateKey) break
    let factor = 1
    for (const s of splitsBySymbol[rawLeg.symbol] ?? []) {
      if (s.date > rawLeg.date && s.date <= dateKey) factor *= s.factor
    }
    const leg =
      factor === 1
        ? rawLeg
        : { ...rawLeg, delta: rawLeg.delta * factor, price: rawLeg.price / factor }
    const cur = book.get(leg.symbol) ?? { shares: 0, avgCost: 0 }
    const next = cur.shares + leg.delta
    if (cur.shares === 0 || Math.sign(leg.delta) === Math.sign(cur.shares)) {
      // Opening or adding in the same direction: blend cost share-weighted.
      const totalAbs = Math.abs(cur.shares) + Math.abs(leg.delta)
      cur.avgCost =
        totalAbs > 0
          ? (Math.abs(cur.shares) * cur.avgCost + Math.abs(leg.delta) * leg.price) / totalAbs
          : leg.price
    } else if (next !== 0 && Math.sign(next) !== Math.sign(cur.shares)) {
      // Flipped through zero: remainder is a fresh position at this price.
      cur.avgCost = leg.price
    }
    // Pure reduction: avgCost of the remainder is unchanged.
    cur.shares = next
    if (Math.abs(cur.shares) < ZERO_SHARES_EPS) book.delete(leg.symbol)
    else book.set(leg.symbol, cur)
  }
  return [...book.entries()]
    .filter(([, v]) => Math.abs(v.shares) >= ZERO_SHARES_EPS)
    .map(([symbol, v]) => ({ symbol, shares: v.shares, avgCost: v.avgCost }))
}
