import { relative, resolve, sep } from "node:path";
import { findRecoveryPlatformRoot } from "../recovery-platform.js";
import type { ProjectProfile } from "../types.js";
import { clientRoles } from "./client.js";
import { productRoles } from "./product.js";
import { serverRoles } from "./server.js";

/** True when `cwd` is `regroup/` inside the monorepo, or anywhere below it. */
function insideRegroup(cwd: string): boolean {
  const root = findRecoveryPlatformRoot(cwd);
  if (root === null) return false;
  const [first] = relative(root, resolve(cwd)).split(sep);
  return first === "regroup";
}

export const regroup: ProjectProfile = {
  id: "regroup",
  name: "Regroup (Recovery Platform)",
  summary:
    "Regroup sober-living product: React Native app (also run in the browser as the operator portal), Firebase Cloud Functions + Stripe backend, Angular 9 website.",
  extends: "recovery-platform",
  detect: insideRegroup,
  plansDir: "regroup/docs/superpowers/plans/dev-team",
  context: `### Regroup

Regroup is a sober living house management platform for operators, house staff and residents (residents are called "guests" in code). Firebase projects: production \`phoenix-cleanhouse\`, staging \`regroup-e2e\`.

| Area | Path | Stack |
| --- | --- | --- |
| Mobile app | \`regroup/mobile/\` | React Native 0.88.1 (bare, not Expo), React 19, TypeScript 6, Redux Toolkit 2 with react-redux 9, TanStack React Query 5, React Navigation 7, @react-native-firebase 26 (modular API only), @stripe/stripe-react-native 0.83, Sentry 8 |
| Operator portal | \`regroup/portal/\` | The mobile app's own \`src/\` run in the browser: \`tools/bundle.mjs\` bundles mobile code in place and \`src/adapter/\` swaps native modules and \`firebase-setup\` for web versions (Firebase JS SDK 12). React 19, Vitest, Playwright. Emulator-only by design; its production release waits for launch. |
| Cloud Functions | \`regroup/functions/\` | Firebase Cloud Functions v2 only (firebase-functions 7; the v1 triggers were migrated, whatever \`regroup/CLAUDE.md\` says) on Node 22, TypeScript, firebase-admin 13, Stripe incl. Connect, zod 4, SendGrid |
| Website | \`regroup/web/\` | Angular 9 (end-of-life) with Angular Universal SSR, @angular/fire 6, ngx-stripe: marketing, pricing, signup and plan checkout, account pages, the \`/connect\` and checkout hand-backs, and the app-link files |
| Rules and indexes | \`regroup/mobile/firebase/\` | Firestore and Storage security rules, \`firestore.indexes.json\`, rules tests |

Read \`regroup/CLAUDE.md\` first, then the CLAUDE.md for the area you touch: \`regroup/mobile/CLAUDE.md\` with \`regroup/mobile/.claude/rules/*.md\`, \`regroup/functions/CLAUDE.md\`, or \`regroup/web/CLAUDE.md\`. The portal has no CLAUDE.md; read \`regroup/portal/tools/bundle.mjs\`, \`regroup/portal/src/adapter/\` and \`docs/superpowers/plans/2026-11-08-regroup-portal-roadmap.md\`. Launch scope is \`docs/superpowers/specs/2026-11-06-regroup-launch-reboot-design.md\` and \`docs/superpowers/plans/2026-11-06-regroup-launch-roadmap.md\`; the open go-live backlog is the newest \`docs/launch-readiness/plan-regroup-*.md\`.

Where a CLAUDE.md or rule file disagrees with the code, the code is right: report the drift instead of following the doc. Known drift: \`regroup/functions/CLAUDE.md\` and \`.claude/rules/regroup-paywall.md\` still say "Phase A" grants a house with no \`subscriptionStatus\`; \`evaluateEntitlement\` in \`regroup/functions/src/util/entitlement.ts\` denies it (\`absent_status\`).

Regroup invariants:
- Stripe amounts are integer US cents (\`50000\` = $500.00); convert only at the UI boundary. Watch the exceptions: \`house.monthlyRent\` and \`house.weeklyRent\` are dollars, while \`guests.rentOwed\` and \`guests.choreFees\` are cents (\`regroup/mobile/src/util/money.ts\` brands them). New \`payments.amount\` writes are cents, but documents from before #82 may hold dollars, mixed and with no unit field, until \`migratePaymentAmountsToCents\` has run: never assume one unit when aggregating payment history, and read that script's header first.
- The server is the only authority on access: \`enforceHouseEntitlement\` in \`regroup/functions/src/util/entitlement.ts\` enforces subscription status (a house with no status is denied; the \`paywall/config\` kill switch fails closed), and \`tierAllows\` in \`regroup/functions/src/util/tierPricing.ts\` gates tier features. The mobile paywall is user experience, not enforcement. Some paths are deliberately ungated (rent payment, claim revocations, \`redeemInvitation\`, billing escape hatches, reads): don't "fix" them.
- Operator billing is a flat 6-tier subscription model (\`SUBSCRIPTION_TIERS\` in \`regroup/functions/src/config.ts\`; traditional \`starter\`/\`professional\`/\`enterprise\`, Oxford \`standard\`/\`plus\`/\`network\`). Oxford \`network\` is defined but not for sale (\`availableForSale: false\`): never offer it. The legacy per-house/per-guest model is retired: its quantity callables are gone, and its unreachable create path in \`callable/subscriptions.ts\` stays only until post-launch cleanup; do not revive or extend it. New subscriptions start only while \`config/sales.open\` is true (\`util/salesSwitch.ts\`, read uncached on every checkout). Prices and trial length reach users from \`getTierCatalog\` (Stripe prices, \`TRIAL_PERIOD_DAYS\`): never hard-code a price or trial length in copy, and never sell a feature that has no code behind it.
- Operator plans are bought and managed only on the website, in the system browser (\`regroup/mobile/src/services/webBilling.ts\`, App Store 3.1.1): no app screen collects card details for a plan. Residents pay rent in the app with PaymentSheet.
- House authority comes from the server-only role records \`house-roles/{houseId}_{uid}\` (primary owner > co-owner > manager > peer leader > resident) and the account's live claims, never from \`houses.ownerId\` or a client token. Every custom-claims write goes through \`setUserClaims\` (\`regroup/functions/src/util/userClaims.ts\`), which stamps \`claims-updates/{uid}\` so the app refreshes its token; the demo restore in \`util/demoAccountState.ts\` is the only sanctioned exception.
- The shared App Review demo account is identified only by its server-set \`demo: true\` claim. Every callable that changes state or costs money calls \`refuseDemoAccount\` first, and \`__tests__/callable/demoAccountGuard.test.ts\` fails until a new callable is classified.
- \`house-listings/{houseId}\` is the only house data a prospective resident may read; it is written from an allowlist of public fields (\`houses/houseListing.ts\`). "Signed out" means the app's anonymous Firebase session: the rule still requires \`signedIn()\`, so a client with no session at all is denied.
- Drug tests, sobriety dates, phases, staff notes, meeting attendance, legal status, insurance and intake notes are sensitive resident data. Never log them, never expose one resident's data to another beyond what the owner has decided, and log only ids and aggregate counts. Until launch item M5 lands, the rules don't enforce this for guest docs (\`firestore.rules\`: any resident of a house reads every housemate's whole \`guests\` doc), so never rely on the rules for it and never widen that read.
- Deploys and any write to production need the owner's approval. Admin scripts that import \`regroup/functions/src/scripts/scriptBootstrap.ts\` (every \`backfill:*\`, most \`migrate:*\`, \`switch:set\`) target production \`phoenix-cleanhouse\` by default: run one only against the emulator (\`FIRESTORE_EMULATOR_HOST\` set).
- \`regroup/app-links.json\` is the single source for the universal-link and App Links files and the app's link registrations. A web billing page must never be claimed by it.
- The mobile app's internal codename \`rats\` is tied to store and Firebase configuration; never rename it.
- \`regroup/_legacy/\` and \`regroup/mobile/_legacy/\` are archived; never edit them.
- In the mobile app, log only through \`logException\` (Sentry is the only error sink): never \`console.*\`. The old \`debug-logger.ts\` was deleted as a PII leak; never recreate it.`,
  routing: [
    "React Native app features — screens, components, Redux and React Query state, calling Cloud Functions from the client, Stripe payment UI — go to frontend-engineer. mobile-developer takes only the native layer: iOS/Android build configuration, CocoaPods, native modules, permissions, push notifications, patch-package and release configuration.",
    "Anything under regroup/web/ (Angular) goes to web-engineer, never to frontend-engineer.",
    "regroup/portal/ goes to frontend-engineer: the portal runs the mobile app's own screens and services in the browser, so a mobile change is a portal change too, and frontend-engineer verifies both.",
    "Cloud Functions, server-side Stripe, webhooks and scheduled jobs go to backend-engineer. Firestore data modeling, composite indexes, security rules and data migrations go to database-specialist.",
    "For a feature spanning the app and Cloud Functions, have architect fix the callable contract first (name, request and response types, error codes, entitlement gating); backend-engineer and frontend-engineer can then build against it in parallel.",
    "Pricing, tiers, feature gating and entitlement: monetization-expert designs, backend-engineer implements, qa-tester verifies.",
  ],
  allow: [
    "Bash(npm --prefix regroup/functions test:*)",
    "Bash(npm --prefix regroup/functions run build)",
    "Bash(npm --prefix regroup/functions run lint)",
    "Bash(npm --prefix regroup/functions run test:coverage)",
    "Bash(npm --prefix regroup/mobile test:*)",
    "Bash(npm --prefix regroup/mobile run typecheck:*)",
    "Bash(npm --prefix regroup/mobile run lint)",
    "Bash(npm --prefix regroup/e2e test:*)",
    "Bash(npm --prefix regroup/portal test:*)",
    "Bash(npm --prefix regroup/portal run typecheck)",
    "Bash(regroup/web/node_modules/.bin/tsc --noEmit -p regroup/web/tsconfig.spec.json)",
    "Bash(npm --prefix regroup/web run test:scripts)",
    // Exact, not a prefix: emulators:exec runs whatever script it is given.
    'Bash(firebase emulators:exec --config regroup/mobile/firebase/firebase.json --only firestore,storage,auth --project demo-test "npm --prefix regroup/mobile run test:rules")',
    'Bash(firebase emulators:exec --config regroup/mobile/firebase/firebase.json --only firestore,auth --project demo-test "npm --prefix regroup/mobile run test:integration -- --forceExit")',
  ],
  roles: { ...productRoles, ...clientRoles, ...serverRoles },
};
