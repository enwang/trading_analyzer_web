import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { LandingRedirect } from '@/components/layout/landing-redirect'

export default async function Home() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  // Authenticated root entry: the landing page is time-dependent (Themes
  // during US market hours, Overview otherwise), decided client-side from
  // the device clock — see components/layout/landing-redirect.tsx.
  return <LandingRedirect />
}
