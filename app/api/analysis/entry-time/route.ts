import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

type Row = {
  symbol: string
  side: string | null
  entry_time: string | null
  exit_time: string | null
  pnl: number | null
  r_multiple: number | null
}

function ptParts(iso: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso))
  const v = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return { date: `${v('year')}-${v('month')}-${v('day')}`, minutes: Number(v('hour')) * 60 + Number(v('minute')) }
}

function stats(rows: Row[]) {
  const closed = rows.filter((r) => r.exit_time && r.pnl != null)
  const wins = closed.filter((r) => (r.pnl ?? 0) > 0)
  const losses = closed.filter((r) => (r.pnl ?? 0) < 0)
  const grossWin = wins.reduce((s, r) => s + (r.pnl ?? 0), 0)
  const grossLoss = losses.reduce((s, r) => s + (r.pnl ?? 0), 0)
  const rs = closed.map((r) => r.r_multiple).filter((x): x is number => x != null).sort((a, b) => a - b)
  const totalPnl = closed.reduce((s, r) => s + (r.pnl ?? 0), 0)
  return {
    n: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: closed.length ? +((wins.length / closed.length) * 100).toFixed(1) : null,
    totalPnl: Math.round(totalPnl),
    avgPnl: closed.length ? Math.round(totalPnl / closed.length) : null,
    avgWin: wins.length ? Math.round(grossWin / wins.length) : null,
    avgLoss: losses.length ? Math.round(grossLoss / losses.length) : null,
    profitFactor: grossLoss < 0 ? +(grossWin / -grossLoss).toFixed(2) : null,
    rCount: rs.length,
    avgR: rs.length ? +(rs.reduce((s, x) => s + x, 0) / rs.length).toFixed(3) : null,
    medianR: rs.length ? +rs[Math.floor(rs.length / 2)].toFixed(3) : null,
    totalR: rs.length ? +rs.reduce((s, x) => s + x, 0).toFixed(2) : null,
    pnlExTop1: closed.length ? Math.round(totalPnl - Math.max(...closed.map((r) => r.pnl ?? 0))) : null,
    pnlExTop2: closed.length > 1 ? Math.round(totalPnl - [...closed.map((r) => r.pnl ?? 0)].sort((a, b) => b - a).slice(0, 2).reduce((s, x) => s + x, 0)) : null,
  }
}

export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const url = new URL(request.url)
  const from = url.searchParams.get('from') ?? '2026-08-01'
  const to = url.searchParams.get('to') ?? '2026-12-31'

  const { data, error } = await supabase
    .from('trades')
    .select('symbol, side, entry_time, exit_time, pnl, r_multiple')
    .eq('user_id', user.id)
    .order('entry_time', { ascending: true })
    .limit(2000)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const rows = ((data ?? []) as Row[]).filter((r) => {
    if (!r.entry_time) return false
    const d = ptParts(r.entry_time).date
    return d >= from && d <= to
  })
  const mins = (r: Row) => ptParts(r.entry_time!).minutes
  const OPEN = 6 * 60 + 30
  const buckets: Record<string, Row[]> = {
    premarket_before_0630: rows.filter((r) => mins(r) < OPEN),
    first_2h_0630_0830: rows.filter((r) => mins(r) >= OPEN && mins(r) < OPEN + 120),
    after_0830: rows.filter((r) => mins(r) >= OPEN + 120),
    first_30m_0630_0700: rows.filter((r) => mins(r) >= OPEN && mins(r) < OPEN + 30),
    h_0700_0830: rows.filter((r) => mins(r) >= OPEN + 30 && mins(r) < OPEN + 120),
    h_0830_1030: rows.filter((r) => mins(r) >= OPEN + 120 && mins(r) < OPEN + 240),
    after_1030: rows.filter((r) => mins(r) >= OPEN + 240),
    long_first_2h: rows.filter((r) => r.side === 'long' && mins(r) >= OPEN && mins(r) < OPEN + 120),
    short_first_2h: rows.filter((r) => r.side === 'short' && mins(r) >= OPEN && mins(r) < OPEN + 120),
    long_0630_0700: rows.filter((r) => r.side === 'long' && mins(r) >= OPEN && mins(r) < OPEN + 30),
    long_0700_0830: rows.filter((r) => r.side === 'long' && mins(r) >= OPEN + 30 && mins(r) < OPEN + 120),
    long_0830_1030: rows.filter((r) => r.side === 'long' && mins(r) >= OPEN + 120 && mins(r) < OPEN + 240),
    long_after_1030: rows.filter((r) => r.side === 'long' && mins(r) >= OPEN + 240),
    short_0630_0700: rows.filter((r) => r.side === 'short' && mins(r) >= OPEN && mins(r) < OPEN + 30),
    short_0700_0830: rows.filter((r) => r.side === 'short' && mins(r) >= OPEN + 30 && mins(r) < OPEN + 120),
    short_0830_1030: rows.filter((r) => r.side === 'short' && mins(r) >= OPEN + 120 && mins(r) < OPEN + 240),
    short_after_1030: rows.filter((r) => r.side === 'short' && mins(r) >= OPEN + 240),
    long_after_0830: rows.filter((r) => r.side === 'long' && mins(r) >= OPEN + 120),
    short_after_0830: rows.filter((r) => r.side === 'short' && mins(r) >= OPEN + 120),
  }
  const byMonth: Record<string, { first2h: ReturnType<typeof stats>; after: ReturnType<typeof stats> }> = {}
  for (const m of ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12']) {
    const mr = rows.filter((r) => ptParts(r.entry_time!).date.startsWith(m))
    byMonth[m] = {
      first2h: stats(mr.filter((r) => mins(r) >= OPEN && mins(r) < OPEN + 120)),
      after: stats(mr.filter((r) => mins(r) >= OPEN + 120)),
    }
  }
  return NextResponse.json({
    from, to,
    totalInRange: rows.length,
    openInRange: rows.filter((r) => !r.exit_time).length,
    buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, stats(v)])),
    byMonth,
  })
}
