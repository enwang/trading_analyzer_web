This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Auth Hardening

This is a single-user app: there is no public sign-up page (`/signup` was
removed 2026-12-31). Create/reset the one account from the Supabase
dashboard (Authentication → Users) if ever needed.

Recommended Supabase dashboard settings:

- Authentication → Sign In / Providers: disable new user sign-ups
  ("Allow new users to sign up" off), so the anon key cannot create accounts.
- Enable MFA on the Supabase organization account itself.
- Login CAPTCHA (Cloudflare Turnstile): the login page renders Turnstile
  and passes the token to Supabase Auth when
  `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is set (see `.env.example`). To turn it
  on: create a Turnstile widget in Cloudflare, enable CAPTCHA protection
  under Supabase Authentication → Bot and Abuse Protection with the widget
  secret, and set the site key in Vercel env vars. Set the site key before
  enabling protection in Supabase, or sign-in will be rejected.

## IBKR Open Stop Orders

`Sync now` can copy active IBKR stop orders into matching open trades. When `Initial SL` is empty, the first matched order initializes both `Initial SL` and `Current SL`. Later order changes update only `Current SL` and never overwrite an existing `Initial SL`.

In TWS, enable **API > Settings > Enable ActiveX and Socket Clients** and allow `127.0.0.1`. The standard ports are `7496` for live TWS and `7497` for paper TWS. Then install the local bridge once:

```bash
npm run ibkr:stop-bridge:install
```

The bridge runs only on `127.0.0.1` and starts automatically at login. Keep TWS logged in when pressing `Sync now`.

The bridge also syncs stops on its own every 10 minutes (backing off to hourly while IBKR Desktop is unreachable), so stop values stay fresh whenever the Mac is awake and IBKR Desktop is open — no matter which device triggered the trade sync. The user id is learned from the first browser-triggered sync (or from `user_settings`) and stored in `~/Library/Application Support/Trading Analyzer/ibkr-stop-bridge-config.json`. Set `IBKR_STOP_BRIDGE_AUTO_SYNC_MS=0` to disable the timer. After pulling bridge changes, restart it with `launchctl kickstart -k gui/$(id -u)/com.welsnake.trading-analyzer.ibkr-stop-bridge`.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
