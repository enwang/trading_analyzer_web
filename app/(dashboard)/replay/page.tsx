import { createClient } from '@/lib/supabase/server'
import { getAuthenticatedUserId } from '@/lib/auth/user'
import { rowToTrade } from '@/types/trade'
import { ReplayContent } from '@/components/replay/replay-content'

export default async function ReplayPage() {
  const supabase = await createClient()
  const userId = await getAuthenticatedUserId()

  const [{ data: rows }, { data: navRows }] = await Promise.all([
    supabase.from('trades').select('*').eq('user_id', userId).order('entry_time', { ascending: true }),
    supabase
      .from('account_nav_daily')
      .select('report_date,total')
      .eq('user_id', userId)
      .order('report_date', { ascending: true }),
  ])

  const trades = (rows ?? []).map(rowToTrade)
  const navData = (navRows ?? []).map((r) => ({
    report_date: r.report_date as string,
    total: Number(r.total),
  }))

  return <ReplayContent trades={trades} navData={navData} />
}
