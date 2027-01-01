'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Turnstile } from '@/components/turnstile'

// CAPTCHA is enabled only when a Turnstile site key is configured
// (NEXT_PUBLIC_TURNSTILE_SITE_KEY) AND the matching secret is set in
// Supabase Auth (Authentication -> Bot and Abuse Protection).
// Without the key, sign-in behaves exactly as before.
const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY

export default function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const [captchaReset, setCaptchaReset] = useState(0)
  // If the Turnstile script cannot load, don't brick the login form:
  // allow submitting anyway. When CAPTCHA protection is enabled in
  // Supabase, the server still rejects token-less sign-ins.
  const [captchaUnavailable, setCaptchaUnavailable] = useState(false)
  const router = useRouter()
  const supabase = createClient()

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault()
    if (TURNSTILE_SITE_KEY && !captchaToken && !captchaUnavailable) {
      setError('Please complete the CAPTCHA verification.')
      return
    }
    setLoading(true)
    setError('')
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
      ...(TURNSTILE_SITE_KEY && captchaToken
        ? { options: { captchaToken } }
        : {}),
    })
    if (error) {
      setError(error.message)
      setLoading(false)
      // Turnstile tokens are single-use; get a fresh one for the retry.
      if (TURNSTILE_SITE_KEY) setCaptchaReset(n => n + 1)
    } else {
      router.push('/overview')
      router.refresh()
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-2xl">Trading Journal</CardTitle>
          <CardDescription>Sign in to your account</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleLogin} className="space-y-4">
            <Input
              type="email"
              placeholder="Email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              required
            />
            <Input
              type="password"
              placeholder="Password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
            />
            {TURNSTILE_SITE_KEY && (
              <Turnstile
                siteKey={TURNSTILE_SITE_KEY}
                onToken={setCaptchaToken}
                onLoadError={() => setCaptchaUnavailable(true)}
                resetSignal={captchaReset}
              />
            )}
            {captchaUnavailable && (
              <p className="text-sm text-amber-600">
                CAPTCHA could not load. You can still try signing in.
              </p>
            )}
            {error && <p className="text-sm text-red-500">{error}</p>}
            <Button
              type="submit"
              className="w-full"
              disabled={
                loading ||
                (!!TURNSTILE_SITE_KEY && !captchaToken && !captchaUnavailable)
              }
            >
              {loading ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
