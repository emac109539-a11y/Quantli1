# Quantli — Cloudflare Pages + Functions

A single-file frontend (`index.html`) that talks **only** to same-origin `/api/*`,
backed by Cloudflare Pages Functions (`/functions`), D1 (database), and Stripe
(billing). No data-provider or Stripe keys ever reach the browser.

## What's here
```
index.html                     # the app (serve as the site root)
functions/
  _middleware.js               # guarantees JSON responses (never an HTML error page)
  api/
    _lib.js                    # auth, sessions, password hashing, signal math,
                               #   market-data adapter, Stripe helpers (import-only)
    auth/{register,login,me,logout}.js
    quote.js  chart.js  news.js  signals.js  signals/scan.js
    calendar/{economic,earnings}.js
    watchlist.js  watchlist/[symbol].js
    portfolio.js  portfolio/[id].js
    alerts.js     alerts/[id].js
    ideas.js      ideas/[id].js
    settings.js
    notifications.js  notifications/[id]/read.js
    billing/{checkout,portal}.js
    stripe/webhook.js
schema.sql                     # D1 tables
wrangler.toml                  # Pages + D1 binding
.dev.vars.example              # local secrets template (copy to .dev.vars)
```

## Demo vs. production
- This file is set for **production**: `const USE_MOCK = false;`. It requires the backend —
  until the API is reachable it shows a clean **"Backend not connected yet"** screen instead
  of breaking, and a user can **never** become Pro except via the Stripe webhook.
- For a local visual check without a backend, flip `USE_MOCK = true` (shows a **Demo Mode**
  banner and sample data, which is never presented as live), or run `wrangler pages dev .`.

## Deploy
```bash
npm install                                   # gets wrangler (dev dependency)

# 1) Database
wrangler d1 create quantli                    # paste the printed database_id into wrangler.toml
wrangler d1 execute quantli --file=./schema.sql            # local
wrangler d1 execute quantli --remote --file=./schema.sql   # production

# 2) Secrets (production)
wrangler pages secret put MARKET_API_KEY
wrangler pages secret put STRIPE_SECRET_KEY
wrangler pages secret put STRIPE_PRICE_ID
wrangler pages secret put STRIPE_WEBHOOK_SECRET

# 3) Run / ship
cp .dev.vars.example .dev.vars                # fill in keys, then:
wrangler pages dev .                          # local dev with Functions + D1
wrangler pages deploy .                       # deploy
```
Then flip `USE_MOCK = false` in `index.html` and redeploy.

## Stripe
- Create a **recurring $15/mo price**; put its id in `STRIPE_PRICE_ID`.
- Add a webhook endpoint pointing at `https://<your-domain>/api/stripe/webhook`
  and subscribe to: `checkout.session.completed`, `customer.subscription.created`,
  `customer.subscription.updated`, `customer.subscription.deleted`,
  `invoice.payment_failed`. Put the signing secret in `STRIPE_WEBHOOK_SECRET`.
- The webhook is the source of truth for `subscription_status`
  (`active` / `trialing` / `past_due` / `canceled`). Pro features are locked
  server-side via `requirePro()` and in the UI via `hasPro()`.

## Swapping the market-data provider
`functions/api/_lib.js` wires Financial Modeling Prep as an example. Replace the
`fetchQuotes / fetchCandles / fetchNews / fetchEconomic / fetchEarnings` bodies for
your provider; the rest of the app only depends on the shapes they return. Signals
are computed server-side from OHLCV (SMA / RSI / volatility / volume) and always
carry citations + a last-updated timestamp.

---

## Testing checklist
- [ ] Desktop and mobile layout render correctly.
- [ ] Refreshing on `#dashboard` and `#chart` loads the right view (hash routing).
- [ ] Sign in, create account, and logout all work; bad input shows inline errors.
- [ ] Checkout button: "Start 7-day free trial" and "Upgrade to Pro now" both reach Stripe.
- [ ] After payment you land back on `#dashboard` and the sidebar shows the plan.
- [ ] Pro feature lock/unlock: signals are gated for Free, open for Trial/Pro.
- [ ] Backend offline state shows the clean "Backend not connected yet" screen.
- [ ] Mobile sidebar/menu opens and closes.
- [ ] All routes load: dashboard, markets, chart, signals, news, calendar, portfolio, alerts, ideas, settings.
- [ ] Form validation: quantity > 0, cost ≥ 0, threshold > 0, note required.
- [ ] CSV import rejects oversized files, too many rows/columns, and formula-injection cells.
- [ ] Empty states show for watchlist, portfolio, alerts, and ideas.
- [ ] Plan states display correctly: Free, Trial, Pro, Past due, Canceled.
- [ ] No API keys in the browser; no `innerHTML` for user input; disclaimers visible in footer.
