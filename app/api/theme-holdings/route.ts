import { NextResponse } from 'next/server'
import {
  fetchEtfHoldings,
  isThemeEtf,
  type EtfHolding,
} from '@/lib/theme-holdings'

export const dynamic = 'force-dynamic'

// Holdings change slowly (funds rebalance quarterly at most), so cache a
// successful read for 12 hours per ETF. Failures are not cached, so a later
// click retries.
const CACHE_TTL_MS = 12 * 60 * 60 * 1000

const cache = new Map<string, { at: number; holdings: EtfHolding[] }>()
const inflight = new Map<string, Promise<EtfHolding[] | null>>()

async function getHoldings(etf: string): Promise<EtfHolding[] | null> {
  const hit = cache.get(etf)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.holdings

  let pending = inflight.get(etf)
  if (!pending) {
    pending = fetchEtfHoldings(etf)
      .then((holdings) => {
        if (holdings) cache.set(etf, { at: Date.now(), holdings })
        return holdings
      })
      .finally(() => {
        inflight.delete(etf)
      })
    inflight.set(etf, pending)
  }
  return pending
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const etf = (searchParams.get('etf') ?? '').toUpperCase()

  if (!isThemeEtf(etf)) {
    return NextResponse.json({ error: 'unknown_etf' }, { status: 400 })
  }

  const holdings = await getHoldings(etf)
  if (!holdings) {
    return NextResponse.json(
      { error: 'holdings_unavailable' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    )
  }

  return NextResponse.json(
    {
      etf,
      holdings,
      updatedAt: new Date(cache.get(etf)?.at ?? Date.now()).toISOString(),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  )
}
