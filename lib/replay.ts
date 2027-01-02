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
  /**
   * ISO timestamp of the leg that opened the current episode: the first
   * leg from flat, or the leg that flipped the position through zero.
   * Adds and partial reductions do not move it.
   */
  openTime: string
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

/** Cumulative split factor F(t): product of factors with ex-date <= t. */
function cumulativeFactor(splits: SplitEvent[], dateKey: string): number {
  let f = 1
  for (const s of splits) if (s.date <= dateKey) f *= s.factor
  return f
}

/**
 * Leg-day unadjusted closes used to judge each leg's stored split basis,
 * keyed `${symbol}|${legDate}`. Fetched from /api/market/leg-closes.
 */
export type LegCloses = Record<string, number | null>

/**
 * Which (symbol, leg date) pairs need a leg-day close to judge basis:
 * legs of symbols that split after the leg date, by a factor big enough
 * to judge reliably. Everything else converts unambiguously.
 */
export function legsNeedingBasisCheck(
  trades: Trade[],
  splitsBySymbol: Record<string, SplitEvent[]>
): Array<{ symbol: string; date: string }> {
  const seen = new Set<string>()
  const out: Array<{ symbol: string; date: string }> = []
  for (const leg of collectLegs(trades)) {
    const splits = splitsBySymbol[leg.symbol] ?? []
    if (splits.length === 0) continue
    const afterLeg = cumulativeFactor(splits, '9999-12-31') / cumulativeFactor(splits, leg.date)
    if (afterLeg < 1.5 && afterLeg > 1 / 1.5) continue
    const key = `${leg.symbol}|${leg.date}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ symbol: leg.symbol, date: leg.date })
  }
  return out
}

/**
 * Is this leg stored on the as-traded basis (pre-split shares AND price)?
 * Judged by leg price vs that day's unadjusted close (`legCloses`):
 * price / close ≈ 1 → as-traded; ≈ 1/F(splits after the leg) → already
 * restated to today's basis. The nearer match in log space wins — intraday
 * fills sit within a few percent of the close, while split factors are
 * usually ≥2 or ≤0.5, so the two hypotheses are orders apart. When the
 * post-leg factor is near 1 (e.g. 5:4) or no close is available, default
 * to today's basis (the sync parser's stored scale for known splits).
 */
export function legIsAsTraded(
  symbol: string,
  legDate: string,
  legPrice: number,
  splitsBySymbol: Record<string, SplitEvent[]>,
  legCloses: LegCloses
): boolean {
  const splits = splitsBySymbol[symbol] ?? []
  if (splits.length === 0) return false
  const afterLeg = cumulativeFactor(splits, '9999-12-31') / cumulativeFactor(splits, legDate)
  if (afterLeg < 1.5 && afterLeg > 1 / 1.5) return false
  const close = legCloses[`${symbol}|${legDate}`]
  if (close == null || close <= 0 || legPrice <= 0) return false
  const ratio = legPrice / close
  return Math.abs(Math.log(ratio)) < Math.abs(Math.log(ratio * afterLeg))
}

/** Split factor still to come after `dateKey` (1 when none). */
export function splitFactorAfter(
  symbol: string,
  dateKey: string,
  splitsBySymbol: Record<string, SplitEvent[]>
): number {
  const splits = splitsBySymbol[symbol] ?? []
  if (splits.length === 0) return 1
  return cumulativeFactor(splits, '9999-12-31') / cumulativeFactor(splits, dateKey)
}

/**
 * Reconstruct open stock positions at the close of `dateKey` (YYYY-MM-DD, ET)
 * by replaying every execution leg on or before that date.
 *
 * Split handling — everything is shown on TODAY'S post-split basis (same
 * scale the Trades page stores), whatever the snapshot date. Stored legs
 * are on mixed bases: splits registered in KNOWN_STOCK_SPLITS (CRWD, ETHA)
 * were restated at sync, unregistered ones (SNDK 8:1, ex 2026-11-20) kept
 * as-traded shares and price — e.g. SNDK 2026-04-02 stored 40 @ $697.96,
 * which is 320 @ $87.25 on today's basis. Each leg's basis is judged by
 * price vs leg-day close (see legIsAsTraded); as-traded legs scale shares
 * by F(splits after the leg) and price by its inverse, restated legs pass
 * through. Market value is unchanged either way.
 */
export function positionsAtClose(
  trades: Trade[],
  dateKey: string,
  splitsBySymbol: Record<string, SplitEvent[]> = {},
  legCloses: LegCloses = {}
): ReplayPosition[] {
  const book = new Map<string, { shares: number; avgCost: number; openTime: string }>()
  for (const rawLeg of collectLegs(trades)) {
    if (rawLeg.date > dateKey) break
    let shareScale = 1
    let priceScale = 1
    if (legIsAsTraded(rawLeg.symbol, rawLeg.date, rawLeg.price, splitsBySymbol, legCloses)) {
      const afterLeg = splitFactorAfter(rawLeg.symbol, rawLeg.date, splitsBySymbol)
      shareScale = afterLeg
      priceScale = 1 / afterLeg
    }
    const leg =
      shareScale === 1 && priceScale === 1
        ? rawLeg
        : { ...rawLeg, delta: rawLeg.delta * shareScale, price: rawLeg.price * priceScale }
    const cur = book.get(leg.symbol) ?? { shares: 0, avgCost: 0, openTime: leg.time }
    const next = cur.shares + leg.delta
    if (cur.shares === 0) cur.openTime = leg.time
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
      cur.openTime = leg.time
    }
    // Pure reduction: avgCost of the remainder is unchanged.
    cur.shares = next
    if (Math.abs(cur.shares) < ZERO_SHARES_EPS) book.delete(leg.symbol)
    else book.set(leg.symbol, cur)
  }
  return [...book.entries()]
    .filter(([, v]) => Math.abs(v.shares) >= ZERO_SHARES_EPS)
    .map(([symbol, v]) => ({ symbol, shares: v.shares, avgCost: v.avgCost, openTime: v.openTime }))
}
