import { NextResponse } from 'next/server'
import { fetchSplits, type SplitEvent } from '@/lib/market/yahoo-splits'

/** GET /api/market/splits?symbols=AAPL,SNDK — split history per symbol. */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const symbolsParam = searchParams.get('symbols')
  if (!symbolsParam) {
    return NextResponse.json({ error: 'symbols is required' }, { status: 400 })
  }
  const symbols = Array.from(
    new Set(symbolsParam.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))
  ).slice(0, 300)

  const entries = await Promise.all(
    symbols.map(async (symbol) => {
      try {
        return [symbol, await fetchSplits(symbol)] as const
      } catch {
        return [symbol, [] as SplitEvent[]] as const
      }
    })
  )
  return NextResponse.json({ splits: Object.fromEntries(entries) })
}
