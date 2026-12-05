# Ahmed's Financial Accounting — Personal & Business Finance Manager

**Ahmed's Financial Accounting** is a modern personal & business finance web application for recording income, expenses, account balances, monthly budgets, invoices, inventory, and bill reminders in Bangladeshi taka (৳).

## What it includes

| Area         | Included capability                                                                                                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dashboard    | Total balance, income, expense, net amount, and a six-month income-versus-expense chart                                                                                                                                                            |
| Transactions | Income and expense entry with category, date, payment method, note, filter, and deletion                                                                                                                                                           |
| Accounts     | Cash, bank, and mobile banking accounts with opening and auto-updated running balances. Statements imported via manual CSV/Excel upload (no external banking API integration). |                                                                                                                                                             |
| Budgets      | Per-expense-category monthly budgets with actual-spend progress                                                                                                                                                                                    |
| Bills        | Upcoming bill tracking with a paid/unpaid state                                                                                                                                                                                                    |
| Categories   | Fixed defaults only: income — Salary, Business, Investment; expense — মেয়র স্যার, রছি ভাই, মুক্তার বাড়ির বাজার, ইউটিলিটি বিল, বেতন, বাজারের বাসা খরচ, যাতায়াত খরচ, ঠিকাদারী ব্যবসা, ঠিকাদার লাইসেন্স রেনুয়াল, দেনা পাওনা, রাজনৈতিক খরচ, অনুদান |
| Privacy      | All finance requests use the authenticated user's server-side identifier; records are scoped by `userId` |

## PWA & Offline
| **PWA & Offline** | **Online-only financial transaction submission for initial release; no offline queue support (P1-20: NO — out of initial product scope)** |

## Product Scope
| **Product Scope** | **BDT-only transactions (P1-15): No multi-currency support in initial release. All amounts in Bangladeshi Taka (৳).** |

## Tax Calculator
| **Tax Calculator** | **BDT tax calculator with local regulatory compliance (P1-13=YES): Calculates Bangladeshi Taka tax per current Bangladesh financial regulations.** |                                                                                                                                           |

## Running locally

Install dependencies and start the development server.

```bash
pnpm install
pnpm dev
```

For a production verification run:

```bash
pnpm check
pnpm test
pnpm build
```

For a disposable local MariaDB migration rehearsal:

```bash
ISOLATED_E2E_DATABASE_URL='mysql://root:password@127.0.0.1:3306/money_tracker' pnpm test:migrations
```

The rehearsal creates and removes its own database. If a local `DATABASE_URL` is configured in `.env`, the explicit E2E variable may be omitted. Run it before production migration validation.

### Termux

This project is pinned to pnpm 9.15.4; use pnpm commands. `npm`/`npx` launchers may fail because Termux has no `/usr/bin/env`; invoke `scripts/check-auth-mode.mjs` with `node` if needed. Do not install a `/usr/bin/env` symlink. Playwright browser E2E is unsupported on Android/Termux; run `pnpm test:browser:e2e` in CI or on Linux/macOS/Windows.

## Authentication and data isolation

The application uses Google OAuth 2.0 and email/password sign-in (`AUTH_MODE=google` or `AUTH_MODE=password`; server `AUTH_MODE` and client `VITE_AUTH_MODE` must match). Every database query and write is protected by an authenticated procedure and carries the server-derived user ID; the browser never supplies a user ID for finance records.

## Deployment notes

This source tree deploys to Vercel (`pnpm run build:vercel`), which serves the Vite frontend and the Express API (`api/[...path].js`). Configure `AUTH_MODE`/`VITE_AUTH_MODE`, Google OAuth credentials, `DATABASE_URL`, and session secrets in the hosting provider's environment variables. Keep this repository as the portable source-code backup for future changes.

## Continuous deployment

Pushes to `main` trigger the `CI` workflow, and when its five required checks pass (`verify`, `test`, `worker` (Express architecture guard), `e2e`, `browser-e2e`) the `Deploy to Vercel (CD)` workflow deploys the production build to Vercel. The `main` branch is protected: direct pushes and force-pushes are rejected, so changes land through pull requests with green CI and resolved review conversations. No approving-review or code-owner review is required today — the only active committer is the repository owner, so requiring one would make every PR unmergeable (see `AGENTS.md`). The `worker` check name predates the retirement of the Cloudflare Worker: see [`docs/adr/0001-express-only-runtime.md`](docs/adr/0001-express-only-runtime.md) for why Express is the only runtime and why the legacy check name remains.

## Test coverage

The test suite verifies the fixed category contract, budget percentage behavior, authenticated ownership scoping for finance operations, unauthenticated rejection, and bill/budget mutation routing.
