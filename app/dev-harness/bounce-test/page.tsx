import { notFound } from 'next/navigation'
import { PwaLandingBounce } from '@/components/layout/pwa-landing-bounce'
import { PwaLandingBounceScript } from '@/components/layout/pwa-landing-bounce-script'

// Dev-only harness for the standalone cold-open landing bounce: renders the
// same script + effect pair as the real Overview page, followed by a marker
// element, so tests can prove the pre-paint script navigates away before the
// marker is ever parsed (no Overview flash) under a stubbed standalone
// display mode and mocked clock.
// Disabled unless ENABLE_DEV_HARNESS=1 (never set on Vercel), else 404.
export const dynamic = 'force-dynamic'

export default function BounceTestPage() {
  if (process.env.ENABLE_DEV_HARNESS !== '1') notFound()
  return (
    <div className="space-y-6">
      <PwaLandingBounceScript />
      <PwaLandingBounce />
      <h1 id="overview-marker" className="text-xl font-semibold">
        Overview
      </h1>
      <p>Fixture content below the bounce decision point.</p>
    </div>
  )
}
