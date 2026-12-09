import { createClient } from '@/lib/supabase/server'
import { getAuthenticatedUserId } from '@/lib/auth/user'
import { rowToTrade } from '@/types/trade'
import { normalizeTradesForDisplay } from '@/lib/trades'
import { TradesTable } from '@/components/trades/trades-table'

export default async function TradesPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; tz?: string; symbol?: string; q?: string; from?: string; to?: string }>
}) {
  const { date, tz, symbol, from, to } = await searchParams
  const safeDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null
  const safeFrom = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : null
  const safeTo = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : null
  const safeTz = tz && /^[A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?$/.test(tz) ? tz : null
  const safeSymbol = symbol && /^[A-Za-z0-9.^-]{1,10}$/.test(symbol) ? symbol.toUpperCase() : null
  const supabase = await createClient()
  const userId = await getAuthenticatedUserId()

  const [{ data: rows }, { data: navRows }] = await Promise.all([
    supabase
      .from('trades')
      .select('*')
      .eq('user_id', userId)
      .order('entry_time', { ascending: false })
      .limit(1000),
    supabase
      .from('account_nav_daily')
      .select('total')
      .eq('user_id', userId)
      .order('report_date', { ascending: false })
      .limit(1),
  ])
  const accountEquity = navRows?.[0]?.total ?? null

  const trades = normalizeTradesForDisplay((rows ?? [])
    .map(rowToTrade))
    .filter((t) => {
      if (safeSymbol && t.symbol !== safeSymbol) return false
      // Exit-day range (from the Overview Trades card drill-in): closed
      // trades whose exit day — the same UTC day slice the Overview stats
      // window uses — falls inside [from, to]. Takes precedence over the
      // single-day filter.
      if (safeFrom || safeTo) {
        if (!t.exitTime) return false
        const day = t.exitTime.slice(0, 10)
        if (safeFrom && day < safeFrom) return false
        if (safeTo && day > safeTo) return false
        return true
      }
      if (!safeDate) return true
      const tradeDate = t.exitTime
        ? new Intl.DateTimeFormat('en-CA', {
            timeZone: safeTz ?? 'UTC',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(new Date(t.exitTime))
        : null
      return tradeDate === safeDate
    })

  return <TradesTable trades={trades} accountEquity={accountEquity} />
}
