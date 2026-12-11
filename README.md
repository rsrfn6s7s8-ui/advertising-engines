# Advertising Engines

A commercial intake website + private owner dashboard.

- **Public site** (`/`): anyone can fill out the 4-question questionnaire plus the **Contact us!** page.
  1. Business name
  2. Description, address, new business?, services/goods/both and what they offer
  3. Photos of the business
  4. Services wanted from you (advertising, website, etc.)
  5. Contact us! Name, business name, email, and an optional phone number
- **Owner login** (`/login`): only one account exists (yours). There is no sign-up page.
- **Dashboard** (`/dashboard`): tabs on the left:
  - **Overview**: revenue, new leads, clients, payments, campaigns, and recent activity
  - **New Leads**: each submission, named by business. Click one to see everything, then **Accept / Reviewing / Decline**
  - **Clients**: accepted businesses. Click a name to see all of its info
  - **Payments**: connect Stripe, set up monthly subscriptions, record manual payments, see total paid / monthly / who needs to pay / cancelled, and cancel a client (with an "Are you sure you want to cancel …?" confirmation)
  - **Campaigns/Advertisement**: paste or auto-fill a business's name, description and photos. Grok writes Meta ads plus a campaign plan, and a status box shows Active / Inactive for each business
  - **Settings**: account/password, branding, questionnaire options, email notifications, payment defaults, Grok/AI, security, and data export

## Run it on your computer

Requires **Node.js 22.13 or newer** (free, from https://nodejs.org).

```bash
cd advertising-engines
npm install
npm run set-owner -- you@youremail.com "a-strong-password-here"
npm start
```

Open http://localhost:3000 for the public questionnaire and http://localhost:3000/login for your dashboard.

To reset your password later, run `npm run set-owner` again with the new password.

## Connecting the paid/optional services (all optional, nothing is bought automatically)

| Feature | What you need | Cost |
|---|---|---|
| Card subscriptions | Stripe account → Developers → API keys → paste the secret key in **Payments → Add payment processor**. Use a `sk_test_` key first to try it. | Free account. Stripe takes a fee per successful payment |
| Grok ads & campaigns | xAI API key from console.x.ai → **Settings → AI / Grok** | xAI bills per use on your xAI account |
| Email alerts | Any SMTP login (e.g. Gmail + App Password) → **Settings → Email notifications** | Free with Gmail |
| Manual payments | Nothing. Record cash/Zelle/Cash App/check payments yourself | Free |

## Putting it online

The app is a single Node.js server that stores everything in `data/` (a SQLite database plus uploaded photos).
Any host that runs Node and keeps a persistent disk works (a VPS, Render/Railway with a disk, or your own computer).
Set `PORT` if the host needs it, and set **Settings → Public website address** so payment links point to your domain.
**Back up the `data/` folder.** It holds all your leads, clients and photos.

Environment variables (optional, put them in a `.env` file):

```
PORT=3000
OWNER_EMAIL=you@example.com       # only used on the very first start if no owner exists
OWNER_PASSWORD=change-me-please
DATA_DIR=/path/to/persistent/data # defaults to ./data
```
