'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { isUsRegularMarketHours } from '@/lib/market-hours'
import { LANDING_SESSION_KEY } from '@/components/layout/pwa-landing-bounce'

// Landing decision for the app root (and the PWA start_url): during US
// regular market hours Wilson wants Themes first, otherwise the Overview.
// Runs once on mount against the device clock; any failure falls back to
// Overview. Renders nothing — no extra loading screen, the replace happens
// immediately on mount.
export function LandingRedirect() {
  const router = useRouter()
  useEffect(() => {
    try {
      window.sessionStorage.setItem(LANDING_SESSION_KEY, '1')
    } catch {
      // Session flag is best-effort; the redirect itself is what matters.
    }
    router.replace(isUsRegularMarketHours(new Date()) ? '/themes' : '/overview')
  }, [router])
  return null
}
