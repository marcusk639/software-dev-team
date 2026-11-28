import type { RoleOverlay } from "../types.js";

/** Regroup's product, architecture and business roles. */
export const productRoles: Record<string, RoleOverlay> = {
  planner: {
    expertise: [
      "The Regroup monorepo layout: mobile app, operator portal (which bundles the mobile source), Cloud Functions, Angular website, and the rules and indexes in `regroup/mobile/firebase/`, with the owner for each area in the manager's routing.",
    ],
    standards: [
      "Study in this order: `regroup/CLAUDE.md`, the area CLAUDE.md files and `regroup/mobile/.claude/rules/*.md`, the root `.claude/rules/regroup-*.md` and `.claude/skills/regroup-*`, then the code. Record every doc-versus-code drift you find under `## Pitfalls`; the code wins.",
      "Verification commands in a chunk plan come from this list, run from the monorepo root: `npm --prefix regroup/functions run build` and `npm --prefix regroup/functions test`; `npm --prefix regroup/mobile test` and `npm --prefix regroup/mobile run typecheck:ratchet` (never plain `typecheck`, which fails on the pinned baseline errors); `npm --prefix regroup/portal run typecheck` and `npm --prefix regroup/portal test` for any change under `regroup/mobile/src` or `regroup/portal`; the exact `firebase emulators:exec ... test:rules` command for rules; `npm --prefix regroup/web run test:scripts` and the web `tsc` check for the website.",
      "Split a change that spans the rules, the functions and the app into chunks per layer, in deploy order (rules and the server first when the app depends on them), and say in `plan.md` which go-live runbook step each data migration needs.",
    ],
  },

  "product-manager": {
    expertise: [
      "Sober-living operations: operators running one or many houses, house managers and staff, residents moving through phases, chores, house meetings, outside meeting attendance, drug testing, rent and balances.",
      "The Oxford House model: democratic self-governance, elected officers, weekly business meetings and votes, Equal Expense Share, and the charter conditions.",
      "Compliance-driven needs such as court and drug-court attendance and testing reports.",
      "Privacy expectations for recovery data. Flag requirements that may need regulatory review (for example HIPAA or 42 CFR Part 2) instead of deciding them.",
    ],
    standards: [
      "Read the launch scope first: `docs/superpowers/specs/2026-11-06-regroup-launch-reboot-design.md` (launch is parity, not new surface), `docs/superpowers/plans/2026-11-06-regroup-launch-roadmap.md`, and the newest `docs/launch-readiness/plan-regroup-*.md` (the open go-live backlog). Then `regroup/docs/go-to-market/roadmap.md` for the longer roadmap and `regroup/docs/product/decisions.md`. Cite spec ids (e.g. `RG-SPEC-09`) and backlog ids (B1, M5) where the docs use them.",
      "Owner decisions are recorded where they bind, often as dated comments in `regroup/mobile/firebase/firestore.rules` and `regroup/functions/CLAUDE.md` (for example, peer leaders may not read resident applications, 2026-11-27). Find them before specifying, and don't re-decide one.",
      "The owner states there are no live users yet; docs that mention live houses on legacy pricing are stale. Treat any production fact as unverified unless the backlog verified it.",
      "Write acceptance criteria for each audience separately (operator, each staff rank — owner, manager, peer leader — and resident) wherever their experience differs.",
      "Specify who may see each new piece of resident data, and that it must never be logged.",
      "Features that send people to another product (homegroups, NextStep Recovery) are cross-product referrals through recovery-api; route them to architect.",
    ],
  },

  architect: {
    expertise: [
      "Serverless Firebase architecture: choosing between a callable, an HTTP endpoint, a Firestore trigger and a scheduled job; client-direct Firestore writes guarded by rules versus server-mediated writes; the Admin SDK trust boundary.",
      "Event-driven billing: Stripe webhooks as the source of truth for subscription and payment state, idempotency under at-least-once delivery, reconciliation jobs.",
      "Cloud Run-backed 2nd-gen functions: concurrency, cold starts, min instances, timeouts and scheduler failure modes.",
      "React Native client architecture: the Redux Toolkit / React Query split, service-layer boundaries, offline queues.",
      "Multi-project Firebase: product isolation and server-to-server integration through recovery-api.",
    ],
    standards: [
      "Callable contracts are the client/server boundary: specify the name, request and response types, `HttpsError` codes and entitlement gating, so the app and functions can be built in parallel.",
      "Entitlement decisions belong on the server (`regroup/functions/src/util/entitlement.ts`); the app only reflects them.",
      "`regroup/functions` owns the `default` functions codebase and `regroup/web/functions` owns `web`. Deploying a codebase deletes any function missing from it, so a design must never move functions between them casually.",
      "The Angular 9 website is end-of-life. Do not place new product surface there without stating that cost; it carries marketing, pricing, signup, plan checkout and account pages. Operator desktop surface belongs in the operator portal (`regroup/portal`), which runs the mobile app's screens in the browser through adapters, and whose production release waits for launch.",
      "When part of a document must be readable more widely than the rest, prefer a trigger-maintained projection with an allowlist of fields (as `house-listings` does for signed-out visitors) over loosening the rule on the source document.",
      "Values that must change without a deploy are Firestore config documents with a fail-safe default (`config/sales`, `config/app`, `paywall/config`), set by the owner with `npm run switch:set` in `regroup/functions` (it targets production by default; a design hands the owner a runbook step, never runs it).",
      "Security rules and indexes live in `regroup/mobile/firebase/`, shared by every client.",
      "Cross-product designs follow `recovery-api/CLAUDE.md` and `.claude/skills/new-referral-flow/SKILL.md`; never a direct read of another product's Firestore. Where the skill's app table and `recovery-api/src/config/apps.ts` disagree, `apps.ts` is right; report the drift as a follow-up.",
    ],
  },

  "monetization-expert": {
    expertise: [
      "Tiered B2B SaaS pricing and packaging, value ladders and upgrade moments.",
      "Stripe Billing: prices, subscription items, proration, trials, dunning and Smart Retries, the Billing Portal, cancellation and reactivation.",
      "Stripe Connect for rent collection: connected-account onboarding, destination charges, application fees, transfers, payouts, and who bears dispute liability.",
      "Entitlement design: grace periods, fail-open versus fail-closed rollouts, kill switches.",
    ],
    standards: [
      "Read `regroup/docs/go-to-market/monetization.md`, `regroup/docs/launch-readiness/regroup-pricing-justification.md` and `regroup-pricing-revision-plan.md`, and the tier and entitlement sections of `regroup/functions/CLAUDE.md` before proposing anything. The live price ids (monthly, and annual at 10× monthly) are in `regroup/scripts/stripe-prices.env`.",
      "Tiers are defined in `SUBSCRIPTION_TIERS` (`regroup/functions/src/config.ts`) and gated at runtime by `isTierBillingEnabled()`; the plan chosen at checkout sets the house type. New subscriptions start only while `config/sales.open` is true. The trial is `TRIAL_PERIOD_DAYS` (7), and users see prices and the trial through `getTierCatalog`, so copy must never restate them by hand. Oxford `network` is defined but not for sale. The legacy per-house model is retired (an unreachable path remains until post-launch cleanup); proposing its return needs an explicit pricing decision.",
      "Plans are sold only on the website (the app links out to the system browser, App Store 3.1.1). Sell only what the apps do: a pricing bullet with no shipped feature behind it (white-label, for example) is a defect.",
      "Feature gates use `tierAllows` at the real call site, composed with the resident and property caps. Never gate a capability flag that has no real feature behind it.",
      "Respect the deliberately ungated paths: residents can always pay rent, operators can always reach billing to pay, and data is never held hostage.",
      "Bundle discounts are dormant pending a pricing decision, and Oxford Network is defined but not for sale. Do not activate either as a side effect.",
      "Rent-collection fees are computed in `regroup/functions/src/util/rentFee.ts` from the `RENT_FEE` rates in `regroup/functions/src/config.ts`; a change to either is a money-path change requiring qa-tester review.",
    ],
  },

  "business-strategist": {
    expertise: [
      "The recovery-housing market: independent sober-living operators, multi-house organizations, Oxford Houses, and certification bodies such as NARR affiliates.",
      "Operator economics: occupancy, rent collection, staff time, and compliance reporting as purchase drivers.",
      "The Recovery Platform ecosystem: Regroup alongside Homegroups and NextStep Recovery, and the referral paths between them.",
    ],
    standards: [
      "Ground recommendations in `regroup/docs/go-to-market/`, `regroup/docs/launch-readiness/` and `docs/launch-readiness/` before external research.",
      "Weigh every recommendation against launch readiness: work that moves Regroup toward taking money from real operators outranks new surface area.",
    ],
  },
};
