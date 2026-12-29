import { notFound } from 'next/navigation'
import { ReplayContent } from '@/components/replay/replay-content'
import type { Trade } from '@/types/trade'

// Dev-only harness for the Replay page layout (fixture data, no login).
// Disabled unless ENABLE_DEV_HARNESS=1 (never set on Vercel).
export const dynamic = 'force-dynamic'

function fixtureTrade(symbol: string, legs: Trade['executionLegs']): Trade {
  return {
    id: symbol,
    userId: 'fixture',
    symbol,
    entryTime: legs?.[0]?.time ?? null,
    exitTime: null,
    side: 'long',
    shares: null,
    entryPrice: null,
    exitPrice: null,
    pnl: null,
    pnlPct: null,
    outcome: 'open',
    holdDays: null,
    holdTimeMin: null,
    hourOfDay: null,
    dayOfWeek: null,
    stopLoss: null,
    currentStopLoss: null,
    stopLossLocked: false,
    initialRiskAmount: null,
    rMultiple: null,
    needsReview: false,
    setupTag: '',
    notes: '',
    executionLegs: legs,
    mfe: null,
    mae: null,
    source: 'ibkr',
    createdAt: '2026-12-21T00:00:00Z',
  }
}

const TRADES: Trade[] = [
  fixtureTrade('ANT', [
    { time: '2026-12-21T16:28:00Z', action: 'BUY', shares: 1000, price: 140.2 },
    { time: '2026-12-21T18:00:00Z', action: 'SELL', shares: 200, price: 141.7 },
    { time: '2026-12-21T19:00:00Z', action: 'SELL', shares: 200, price: 147.9 },
  ]),
  fixtureTrade('SOXX', [
    { time: '2026-12-22T15:00:00Z', action: 'SELL', shares: 1000, price: 141.0 },
    { time: '2026-12-22T17:00:00Z', action: 'BUY', shares: 400, price: 140.0 },
  ]),
]

const NAV = [
  { report_date: '2026-12-19', total: 540000 },
  { report_date: '2026-12-22', total: 549627 },
  { report_date: '2026-12-23', total: 552000 },
]

export default function DevHarnessReplayPage() {
  if (process.env.ENABLE_DEV_HARNESS !== '1') notFound()
  return (
    <div className="min-h-screen bg-background p-4 text-foreground md:p-6">
      <ReplayContent trades={TRADES} navData={NAV} />
    </div>
  )
}
