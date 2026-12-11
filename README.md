# Advertising Engines

**Live site:** https://advertising-engines.onrender.com · owner login: `/login` · client login: `/portal/login`

A commercial intake website with three parts:

| Who | Where | What they get |
|---|---|---|
| **Anyone** | `/` | The questionnaire: business name → description/address/new?/offerings → photos → services wanted → **Contact us!** |
| **You (owner only)** | `/login` → `/dashboard` | Overview, New Leads, Clients, Payments, Campaigns/Advertisement, Settings |
| **Your accepted clients** | `/portal/login` → `/portal` | Their own dashboard: business info, photos, **ads Active/Inactive** (the same switch you flip), ad stats you enter, their plan and payments |

There is no public sign-up. Your login comes from the server settings, and a client account only exists after you accept the business and send them an invite.

## How clients get their dashboard

1. Accept the lead in **New Leads**.
2. Open them in **Clients** → **Client dashboard** → **Create dashboard invite**.
3. Send them the link (or let the site email it if email is set up). They choose a password and land on their dashboard.
4. In their client page, **Ads & stats** → **+ Add ad stats** whenever you have new numbers from Meta Ads Manager.
5. Turning a campaign **Active / Inactive** (in the Campaigns tab or on their client page) updates their dashboard instantly.

Declining a client, or pressing **Turn off access**, locks them out right away.

## Put it online for free (Render + Turso)

Everything below is on free plans. No credit card is needed, and nothing is bought.

**1. Free database on Turso** (stores all leads, clients and photos)
1. Sign up at https://turso.tech (GitHub sign-in works).
2. Create a database (any name, e.g. `advertising-engines`).
3. Copy its **URL** (looks like `libsql://advertising-engines-yourname.turso.io`).
4. Create a **token** for it and copy that too.

**2. Free website on Render**
1. Sign up at https://render.com with your GitHub account.
2. Click **New +** → **Blueprint** → choose the `advertising-engines` repository.
3. Fill in the four values it asks for:
   - `TURSO_DATABASE_URL`: the URL from step 1
   - `TURSO_AUTH_TOKEN`: the token from step 1
   - `OWNER_EMAIL`: your login email
   - `OWNER_PASSWORD`: your login password (10+ characters)
4. Click **Apply**. In a few minutes your site is live at `https://advertising-engines-XXXX.onrender.com`.
5. In your dashboard → **Settings → Branding & public site**, paste that address into **Public website address**.

Good to know about the free plan:
- After 15 minutes with no visitors, Render puts the site to sleep. The next visitor waits about a minute while it wakes up. Upgrading Render removes this; only do that when you're ready to spend.
- Your data is safe while it sleeps, because it lives in Turso, not on Render.
- Every time this code is updated on GitHub, Render redeploys automatically.
- Forgot your password? In Render → your service → Environment, set `OWNER_PASSWORD` to a new one, add `OWNER_RESET` = `true`, and save. Once you can log in, delete `OWNER_RESET`.

You can add your own domain later (Render → Settings → Custom Domains). Domains cost money, so that's an end-of-project decision.

## Run it on your own computer

Requires **Node.js 22.13+** (free, nodejs.org).

```bash
npm install
npm run set-owner -- you@youremail.com "a-strong-password-here"
npm start
```

Then open http://localhost:3000 (questionnaire), http://localhost:3000/login (you) and http://localhost:3000/portal/login (clients).
Without Turso settings it uses a local database file in `data/`.

## Optional services (all off until you add your own keys)

| Feature | What you need | Cost |
|---|---|---|
| Card subscriptions | Stripe secret key → **Payments → Add payment processor** (try `sk_test_` first) | Free account; Stripe takes a fee per payment |
| Grok ads & campaigns | xAI API key from console.x.ai → **Settings → AI / Grok** | xAI bills per use |
| Email (lead alerts, invites, password resets) | Any SMTP login, e.g. Gmail + App Password → **Settings → Email notifications** | Free with Gmail |
| Manual payments | Nothing | Free |
