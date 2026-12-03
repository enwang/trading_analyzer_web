'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { isUsRegularMarketHours } from '@/lib/market-hours'
import { LANDING_SESSION_KEY } from '@/lib/landing-session'

export { LANDING_SESSION_KEY }

// iOS keeps the launch URL a home-screen web app was added with, so installs
// from before the manifest start_url change still cold-open straight on
// /overview and never pass through the root landing redirect. In the
// installed (standalone) app only, apply the same time-based landing once
// per app session: a cold open on Overview during US market hours goes to
// Themes. In-app navigation later in the session (flag already set) and
// regular browser tabs are never bounced, so deep links behave as designed.
export function PwaLandingBounce() {
  const router = useRouter()
  useEffect(() => {
    try {
      const standalone =
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as Navigator & { standalone?: boolean }).standalone === true
      if (!standalone) return
      if (window.sessionStorage.getItem(LANDING_SESSION_KEY)) return
      window.sessionStorage.setItem(LANDING_SESSION_KEY, '1')
      if (isUsRegularMarketHours(new Date())) router.replace('/themes')
    } catch {
      // Any failure falls back to staying on Overview.
    }
  }, [router])
  return null
}
