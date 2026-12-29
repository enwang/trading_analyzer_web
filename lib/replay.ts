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
 * Net-share dust below this is treated as flat. Split-restated legs carry
 * rounded fractional shares (e.g. ETHA's reverse-split legs net to 0.01
 * shares after a full close-out), which would otherwise render as a
 * near-0-share phantom row; a genuine sub-0.05-share remainder is worth
 * a few dollars at most and is not a position Wilson manages.
 */
const ZERO_SHARES_EPS = 0.05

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
 * Split handling — as-traded basis, but note the legs themselves are NOT
 * as-traded: IBKR Flex restates historical executions to today's split
 * basis (verified 2026-12-28 against ETHA's 1:3 reverse split and CRWD's
 * 4:1 split — leg share counts/prices before and after the ex-date are on
 * one consistent, current basis and net to zero). So each leg is converted
 * from today's basis back to the snapshot date's basis by every split with
 * ex-date AFTER the snapshot date: shares divide by the factor, price
 * multiplies by it. A position bought before an 8:1 split therefore shows
 * pre-split shares/cost on pre-split snapshot dates and 8x shares at 1/8
 * cost afterwards, matching the unadjusted close the price API returns;
 * market value is continuous across the split. (Applying the factor the
 * other way double-adjusts and manufactures phantom positions.)
 */
export function positionsAtClose(
  trades: Trade[],
  dateKey: string,
  splitsBySymbol: Record<string, SplitEvent[]> = {}
): ReplayPosition[] {
  const book = new Map<string, { shares: number; avgCost: number }>()
  for (const rawLeg of collectLegs(trades)) {
    if (rawLeg.date > dateKey) break
    // Legs are on today's split basis; restate to the snapshot date's basis
    // via splits whose ex-date is still in the snapshot's future.
    let factor = 1
    for (const s of splitsBySymbol[rawLeg.symbol] ?? []) {
      if (s.date > dateKey) factor *= s.factor
    }
    const leg =
      factor === 1
        ? rawLeg
        : { ...rawLeg, delta: rawLeg.delta / factor, price: rawLeg.price * factor }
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
