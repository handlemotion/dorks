# iPhone app and the cloud relay

The iPhone app uses Dorks Cloud's organization API directly ([the iPhone app](#iphone-app-appsmobile)). The **relay** links a Mac to
Dorks Cloud: the Worker reaches the Mac app's companion through it for local access ([local access](local-access.md)) and local
workers' boxes ([local workers](local-dorks.md)).

```
 iPhone (apps/mobile) ──HTTPS──► dorks-cloud Worker ──► s2 (live reads)
                                      │
                                      └─ MacRelay (one Durable Object per Mac) ◄──WS, dialed by the Mac── apps/server (companion)
                                                                                       relay link (services/phoneLink.ts)
```

## Decisions

- **The Mac dials out.** The relay carries requests to the Mac over a socket the Mac opens itself, so the Mac opens no inbound port
  and needs no public URL. The Mac must be awake and running Dorks for local access and local workers; cloud workers run on Boat
  either way.
- **The Mac decides.** The relay only forwards. The companion runs a relayed request only when its `x-dorks-actor` token (checked
  against the cloud's keys) names the computer's owner, and only on its relay paths ([cloud](cloud.md), "The companion"). A
  compromised relay can do no more than that person could.
- **The relay runs in the Worker.** Its implementation is in [`apps/cloud/src/relay.ts`](../apps/cloud/src/relay.ts) in this workspace.
  The protocol between the Mac and the relay is specified below.
- **Sign-in on the phone** starts from Wok's (handlemotion/omni `apps/ios`), in Inter: Continue with Google, Sign in with Apple, or
  Continue with email, which pushes an email page and then a code page (six boxes, autofill, Resend after 30 s; swipe back between
  them). Apple stays native (`expo-apple-authentication`, Better Auth's `apple` provider with the ID token), which satisfies App Review
  guideline 4.8; Google is Better Auth's web OAuth through `ASWebAuthenticationSession` back to `dorks://`; the code is Better Auth's
  `emailOTP` plugin. `GET /v1/sign-in-methods` says which ones are configured, and the app disables the others.

## Pairing

The companion pairs itself when the Mac app signs in to Dorks Cloud (`cloudAccount.linkComputer`, run at start, after a sign-in and
every few minutes):

1. `POST /v1/pair/start` with the Mac's name answers a code, a pair id and a poll token. The companion claims the code itself with
   the account's worker (`POST /v1/pair/claim {code, orgId}`, the account's personal org).
2. It polls `POST /v1/pair/poll` every 2 s until claimed, receives `{macId, macToken, orgId}` once, stores the token encrypted in
   settings (`cloud_mac_token_enc`) and opens the link. Each time the link opens it calls `PATCH /v1/mac` and keeps the `orgId` and
   `pairedBy` it answers ([cloud](cloud.md), "Workspace routing").
3. Signing out unpairs it (`DELETE /v1/mac`); a link left by another account is replaced. A revoked token closes the link with 4401
   and the companion forgets it.

`GET /api/phone` on the companion answers `{cloudUrl, paired, macId, name, link: "off"|"connecting"|"online"|"offline", pairing}`
(Settings › This computer). `DORKS_CLOUD_URL` (default `https://api.dorks.build`; empty turns the feature off) is the relay's origin
([env](env.md)).

## Link protocol (WebSocket, dialed by the Mac)

`GET wss://<cloud>/v1/mac/connect` with `Authorization: Bearer <macToken>`. One socket per Mac; a newer one replaces the older
(closed with 4000). Frames are JSON text; bodies are base64.

| Direction | Frame | Meaning |
|---|---|---|
| relay → Mac | `{t: "req", id, method, path, headers, body?}` | One request. `path` includes the query (`access_token` stripped). `headers` carries only `content-type`, `accept` and `x-dorks-actor`: the caller's identity token ([cloud](cloud.md), "Identity") |
| relay → Mac | `{t: "cancel", id}` | The caller went away: abort it |
| Mac → relay | `{t: "head", id, status, headers}` | Response status and `content-type` |
| Mac → relay | `{t: "chunk", id, data}` | Part of the body (any number; SSE sends one per message) |
| Mac → relay | `{t: "end", id}` | The response is complete |
| either | `{t: "ping"}` / `{t: "pong"}` | Every 25 s; a socket silent for 70 s is dropped |

- The Mac answers a request it refuses with `head` 403 and an `AppError` body (`forbidden`, with a message saying why).
- Limits: 64 requests in flight per Mac, request bodies up to 10 MB, 30 s to the first `head`. The relay answers 503 `{error: {code: "offline"}}` while no Mac socket is connected.
- The Mac reconnects with backoff from 1 s to 30 s. A close with 4401 (token revoked) unpairs it.

## Relay (`dorks-cloud`)

Hono on Cloudflare Workers, Better Auth on D1, one Durable Object per Mac (`MacRelay` in `apps/cloud/src/relay.ts`,
`idFromName(macId)`) that holds the Mac's socket (hibernatable WebSockets) and multiplexes requests over it.

| Method and path | Auth | Result |
|---|---|---|
| `/api/auth/*` | | Better Auth (Apple ID token, Google OAuth, email code (`emailOTP`), `bearer`, `expo`, `organization` and `jwt` plugins) |
| `GET /api/auth/jwks` | none | The keys identity tokens are signed with (EdDSA, Ed25519) |
| `GET /api/auth/token` | worker | An identity token for the worker's active org |
| `/api/auth/organization/*` | worker | Teams: `create`, `invite-member`, `accept-invitation` (only the invited address), `update-member-role`, `remove-member`, `leave`, `set-active`, `delete`, `list-members`. Members plus open invitations up to the plan's `memberLimit` (`403 MEMBER_LIMIT_REACHED`; a fair-use cap on Teams) |
| `GET /v1/orgs` | worker | `{id, name, slug, logo, personal, role, active, plan}[]`: my orgs |
| `GET /v1/orgs/:orgId/entitlements` | worker, member | The org's plan ([cloud](cloud.md), "Plans") |
| `GET /v1/sign-in-methods` | none | `{google, apple, email}`: which sign-in methods are configured |
| `POST /v1/pair/start` | none | `{pairId, pollToken, code, expiresAt}` (rate limited per IP) |
| `POST /v1/pair/poll` | `pollToken` | `{status: "pending"}`, or once `{status: "claimed", macId, macToken, orgId}`; 404 when expired |
| `POST /v1/pair/claim` | worker, owner or admin of the org | `{code, orgId?}` → `{macId, name, orgId}` |
| `GET /v1/macs` | worker | `{id, name, online, lastSeenAt, kind: "mac"\|"hosted", orgId, org: {id, name, logo, personal}, role}[]`: the servers of every org I am in, personal first |
| `DELETE /v1/macs/:id` | worker, admin | `{}`: revokes the Mac's token, closes its socket |
| `PATCH /v1/mac` | Mac token | `{macId, name, orgId, kind, pairedBy?: {id, name, email}}`: which org owns this server and who paired it (empty body) |
| `DELETE /v1/mac` | Mac token | `{}`: the Mac unpairs itself |
| `GET /v1/mac/connect` | Mac token | WebSocket upgrade into the Mac's `MacRelay` |
| `* /v1/macs/:id/api/*` | worker, member of the Mac's org | Relayed to the Mac as `/api/*` with the caller's `x-dorks-actor`; the response streams back |

Mac tokens and poll tokens are 32 random bytes, stored as SHA-256 hashes. A caller's own bearer token never reaches the Mac; the
`x-dorks-actor` token tells it the user's id, name, email, org, role and plan. Deleting an org closes its Macs' sockets with 4401.

An invitation email links `dorks://invite/<id>` (and shows the id as a code); the app accepts it with
`POST /api/auth/organization/accept-invitation {invitationId}`.

Privacy: the relay sees the traffic it forwards (TLS ends at Cloudflare) but stores none of it: no request or response body is
logged or kept. 

## iPhone app (`apps/mobile`)

The home page's switcher lists the signed-in account’s organizations from `GET /v1/orgs`. An organization running on the Worker uses
`/v1/orgs/:orgId/api/*` for API calls and `/v1/realtime/orgs/:orgId/*` to obtain s2 read grants. The phone’s Better Auth session
authorizes both. The selection is remembered per account, and each workspace has its own client and navigation state.

Expo SDK 58, Expo Router, iOS 26+ look (Liquid Glass through native components), following the phone's light or dark setting.

The app icon is the desktop's dork face (`AppIconExport` in `apps/web/src/routes/-dev-app-icon.tsx`) as a full-bleed square, which iOS
masks itself: with the web dev server running, screenshot `/#/dev/app-icon-export?canvas=1024&tile=1024&square=1` to `assets/icon.png`
and `icon-dark.png` (the tile is already dark), add `&gray=1` for `icon-tinted.png`, and `?canvas=512&tile=512` on a transparent
background for `splash.png` and `splash-dark.png`.

- **Navigation**: the app is the dorks' threads, with no inbox (docs/research/dork-product-model-2026.md, "UI"). Home
  (`app/(app)/index.tsx`) is a native paging scroll view with one page per dork, the primary first and the rest in the order they
  were made. A swipe left or right goes to the next dork, with a light haptic; vertical scrolling stays the thread's, since UIKit locks
  a drag to one axis. A swipe that starts puts the keyboard away. Each page is its own thread (`ThreadPage`). The current one, its
  neighbours once it settles, and the last few visited stay loaded, so each keeps its place and its draft. Workers are not pages:
  they open from their references in a dork's thread and from its Details. A link to a dork (`chat/[id]`) goes back to Home on its page.
- **Chrome**: no page draws a filled bar. Home and a worker's thread float glass circles at the top corners over content that scrolls
  under them (`FloatingBar`). Where the thread runs under the bar and the composer it softens into iOS 26's soft scroll edge: a
  progressive blur that keeps the content's colours, with no tint or hard line. It starts behind the bar's glass and the composer's top, so
  a message stays sharp until it passes under them. The thread scrolls in its web view, out of UIKit's reach,
  so the thread draws it (`apps/web/src/phone/edges.tsx`). To see the thread at a phone width in a browser, run
  `MOCK_PHONE_DEMO=1 pnpm --filter @dorks/web dev:mock` (it seeds a dork named Dove) and open `/?phone=Dove&attach` (add `&dark`,
  `&before`, `&up=300`; `apps/web/scripts/phone-preview.js` draws a stand-in for the native chrome and holds the page's load event
  until the thread has drawn). Send Dove "worst case" to see every card, a wide table, a long code line and words and links with no
  spaces, each too wide for a phone: none may push the thread sideways. Glass is Liquid Glass on iOS 26 and the system's blur material
  before it (`GlassSurface`); the glyphs are SF Symbols. The round buttons and menus are SwiftUI's own (`NativeControls`: the glass
  button style on iOS 26, bordered before it), and so is the composer's field (`NativeField`: a TextField that grows from one line, with the + and Send inside its pill).
  React Native fallbacks draw the same controls where SwiftUI is not there (the web preview). At Home, your avatar sits alone at the
  left, with no glass. Your account is the pager's last page, right of your last dork (`AccountPage`), dressed like a dork's Details
  sheet: your picture, name and email, your workspaces (the current one ticked), Automations for a team, Plugins, GitHub, Vault,
  Plan, Invitations, Settings and Sign out. GitHub, Vault and Plan are the desktop's settings pages on the phone, from the same
  endpoints: GitHub lists the Dorks Agents app's installations (Manage, and Connect or Add for an owner or admin) and your own GitHub
  account (Authorize), each opening GitHub in the in-app browser with no return address, so closing it reads the connection again;
  Vault lists your items and the team's (kind, name, site, last use, never a value) with Add, Edit and Delete, the values typed into
  SwiftUI's SecureField in a sheet (`vault-item`); Plan shows the plan, what it includes and a Teams workspace's trial, renewal and
  members (`GET /v1/orgs/:id/entitlements`). Plan is read only: no price, Checkout or billing portal, as the App Store asks of an app
  that does not sell through it. Swipe past your last dork to reach it and back to leave it; the avatar goes straight there, a one-page slide
  from the last dork and a cut from any other, never a pass through the dorks between. The floating bar fades out on it. Before you
  have a dork (the welcome screen) the avatar pushes the same page as `/account`. Search (`SearchOverlay`) lives to the left of your dorks: pull the first dork to the right past a
  magnifying glass and let go (the pager's own overscroll, not an edge swipe), or tap More › Search. The page blurs behind a focused
  field (SwiftUI's TextField, as the composer's), your dorks' faces, recent searches and the app's pages show before you type, and each key matches
  dorks, workers, pull requests and pages (Account, Plugins, Automations, GitHub, Vault, Plan, Invitations, Settings, found by what people call
  them too: "skills", "mcp", "routines", "repos", "secrets", "billing", "workspace") from what the app holds, the group with the best match first, with matching messages from the workspace's search a moment later
  (`GET /api/search`: what people wrote and the reply each turn ended on, in a D1 full-text index, `apps/cloud/src/runtime/messageSearch.ts`).
  Return opens the top hit. The
  centre is the dork switcher (`DorkSwitcher`): the dorks as tabs in one glass capsule. The current one shows its face and name;
  tapping it opens a native menu of every dork plus New dork. The others are small faces, with a dot while one has something unread.
  Tapping a face goes to that dork. More at the right holds Search, Details, New dork and Mark done (not for the primary). A worker's thread
  has Back at the left, its title in a glass pill and New tab at the right, so it stays in reach while the tab strip scrolls below.
  The composer floats at the bottom: one glass pill, as in Messages, with + (Camera, Photos) at its far left and Send at its far
  right, inside it. Each is a 36pt circle in a 44pt tap slot, 4pt from the pill's edge on both sides, centred on a single line and
  on the last line as the field grows. There is no model picker (the dork picks its model, or is told in the chat). Picked photos
  wait in a row right above the field, lined up with the pill's edge: 64pt rounded thumbnails cropped to fill, each with a remove button and a spinner while it uploads. The
  thread is told the bar's and the composer's heights (`insets` in the thread protocol) and keeps its first and last messages clear
  of them. Settings, Plugins, Automations and Invitations keep the native header, transparent.
- **Details**: a dork's Details is a native sheet (half height, pulled up to full): its face, name and state, the workers it started
  (each opens its own thread) and Mark done. In a worker's thread the thread tab shows the chat title, truncated to fit. The
  selected tab has a solid fill. Each pull request has its own closable tab, labeled by number. New tab lists the worker’s pull
  requests and can reopen a closed tab.
- **Chat**: the home composer picks the agent, model, repository and build from native menus, and attaches from the photo library. An open worker loads the same transcript,
  cards and Chat details as desktop from a bundled local document. Chat details opens full-screen at phone widths and always spans the
  screen; transcripts keep their text 16px from the edges, with cards 8px from them (`[data-phone-thread]` in `apps/web/src/styles.css`). Progress, previews,
  Verification, files and pull request panels use the desktop controls. Home and a chat share one native composer
  (`Composer.tsx`), so both ride the keyboard the same way: + (Photos) and the model pill (with the thinking level; a sheet for both)
  on the left, Send on the right; while a turn runs, Send steers it, a long press queues the message, and Stop shows when the field is
  empty. The keyboard never resizes the thread: the composer rides it by a transform on the UI thread (`KeyboardStickyView` in
  `ChatPage.tsx`), and the thread is told the keyboard's height once as it starts to move (`keyboard` in the thread protocol), so
  its transcripts ease their bottom room over the keyboard's duration and stay pinned to their end only when they were at it
  (`apps/web/src/phone/viewport.ts`). A drag down the chat's transcript puts the keyboard away. More than a screen from the end, a
  native glass scroll-to-latest button floats over the composer (`scroll` and `scrollToEnd`, `apps/web/src/phone/jump.tsx`). In a chat the box is native but the
  worker logic stays in the thread (`SessionChat`: replies, `/btw`, the queue, steering, model switching): the thread tells the app
  what the box offers, the draft is kept equal both ways (Chat details' "Ask for…" lands in the native field), and the queued messages
  and the reply being written stay at the bottom of the thread (`apps/web/src/phone/composer.tsx`, `ThreadComposer.tsx`). Dictation is
  the keyboard's own.
- **Message actions**: no hover toolbar on the phone. A long press on a message (or its hidden Message actions button, for VoiceOver
  and a keyboard) opens its focus menu, as in Messages: the thread blurs and dims, a copy of the message lifts in place with Good / Bad
  response in a tapback capsule over it (a final answer), and a 250pt context menu of 44pt rows sits below it, or above it near the
  bottom of the screen: Copy, Select Text (the message becomes selectable, all of it selected, until a tap outside), Reply and the
  short/full switch, with the message's time in its footer. A message too tall to fit shrinks (to 70% at most) and scrolls past that
  (`message-actions/MessageFocus.tsx`). The
  message lives in the web view, so this is drawn there rather than by a native context menu; the thread tells the app
  (`messageMenu`), which plays the haptic and fades its bar and composer so the blur reaches the screen's edges.
- **Worker transport**: the shared `@dorks/client` in the thread reads the newest history first and follows the same s2 streams.
  A scoped bridge uses Expo fetch for workspace requests, protected images and s2 reads. It passes stream chunks as they arrive, keeps
  account credentials native and reopens the streams when the app returns to the foreground. Previews run in sandboxed iframes.
- **Pull requests**: a native tab shows the title, branches, checks, changed files with stats, and **Slide to merge** (the repository’s
  preferred merge method, or **Merge stack** for a stacked PR). The action is pinned to the head SHA shown.
- **Customize**: skills (install from a source, update, remove), MCP servers and connected apps (read only for v1).
- **Settings**: SwiftUI's grouped form: the current organization, invitations and sign out.
- **Native first**: buttons, menus, context menus, the settings form and haptics are native components (`@expo/ui`,
  `expo-glass-effect`, `expo-symbols`; `Button.tsx` is SwiftUI's glass button on iOS), and Sign in with Apple is Apple's own button.
  Still React Native, each for a reason: Google, GitHub and email sign-in (brand marks a SwiftUI button cannot draw), text-only
  buttons (an @expo/ui Host sized to its content can overflow, expo/expo#54680), the six-box code field, the image viewer's gestures,
  and rows that draw a dork's animated face. Open workers use the same WebView UI as desktop.
- **Warm threads**: a worker's chat borrows an already loaded thread document instead of loading its own (`ThreadPool.tsx`). The
  thread WebViews live offscreen at the app's root, and `react-native-teleport` moves the claimed one into the chat screen and back
  (re-parenting the native view, so nothing reloads). One spare loads a moment after launch on the worker active last; a chat that is
  not the one a spare shows switches to it in the loaded document, behind a cover in the thread's colour.

### Notifications

Only a dork notifies you: when one of your dorks ends a turn that says something (its reply, a question card, a card such as Ready to
merge), Dorks Cloud pushes one notification for that turn to each iPhone you are signed in on. A worker's turns, its reports to its dork
and tool activity never push, and nor does a turn that only said `(pass)`. The title is the dork's name and the body its message as
plain text, cut to 180 characters (a picture reads "Sent a picture: <caption>"; a card it showed is the subtitle, or the body when it
said nothing else). iOS groups them per dork (`threadId`), and a tap opens that dork's page, switching workspace first when needed.

- **Sending** (`apps/cloud/src/runtime/push.ts`): the bridge's `turn_idle` (a box's or a pi dork's brain) calls `pushTurn`. It goes
  only to the dork's owner (`created_by`), never while they turned notifications off or muted that dork, and never while any of their
  clients shows that dork's chat. `push_seq` keeps the turn it pushed, so a retried `turn_idle` sends nothing twice. Messages go
  through Expo's push service (`exp.host/--/api/v2/push/send`, `EXPO_ACCESS_TOKEN` when the Expo project requires one); a token
  Expo answers `DeviceNotRegistered` for is forgotten.
- **Who is watching**: the phone's Home says which dork's page is on screen while the app is in front, and the desktop and web chat
  say it while their window is visible and focused: `POST /v1/orgs/:orgId/api/dorks/:id/viewing {clientId, viewing}` every 20 s.
  A heartbeat counts for 45 s.
- **The phone** (`apps/mobile/src/lib/push.ts`) asks for permission the first time a dork finishes a reply while you watch, never at
  launch. Allowed, it registers this install's Expo push token (`PUT /v1/push/devices/:deviceId`, the install's id kept in the
  keychain) at sign-in, each time the app comes to the front and when the token changes, and Sign out removes it first
  (`DELETE /v1/push/devices/:deviceId`). A token moves with its phone to the account signed in on it.
- **Settings**: Account › Notifications has the switch for every device (`enabled`) and one per dork of the workspace (muted when
  off): `GET` and `PATCH /v1/push/settings` `{enabled, muted}`. When iOS has notifications off for Dorks, the page opens Settings.
- **Apple and Expo**: the app has the Push Notifications capability and the `aps-environment` entitlement (`expo-notifications`'s
  config plugin; the App Store profile carries it, [ios-builds](ios-builds.md)). Expo sends to APNs with the team's APNs key, uploaded
  to the Expo project (`eas credentials -p ios`, Push Notifications).

### Widgets and Live Activities

A local SwiftUI WidgetKit + ActivityKit extension (`apps/mobile/modules/widgets`, target `DorksWidgetsExtension`, bundle `build.dorks.ios.widgets`, App Group `group.build.dorks.ios`) runs with no JavaScript runtime:

- **Sessions widget** (`apps/mobile/modules/widgets/ios/Extension/DorksSessionsWidget.swift`): Small (3 rows), Medium (4 rows) and Large (8 rows) Home Screen widget listing recent top-level sessions with their status (working, unread, attention, error, PR open/merged/closed) and PR number. Tapping a row in Medium or Large opens `dorks://chat/<id>`.
- **Usage widget** (`apps/mobile/modules/widgets/ios/Extension/DorksUsageWidget.swift`): Small (2×2 circles), Medium (4 circles in a row), and Lock Screen circular/rectangular widgets displaying remaining Claude, Antigravity, and compute limits with pace markers. Tapping opens `dorks://usage`.
- **Live Activity** (`apps/mobile/modules/widgets/ios/Extension/DorksSessionLiveActivity.swift`): Lock Screen banner and Dynamic Island (compact, minimal, expanded) for active runs with a native SwiftUI elapsed timer, extra running count, and deep link to the active session. When active work finishes, it shows the result briefly before dismissing. Controlled from Account › Notifications (Live Activities switch, on by default).

### Updates and releases

- Build profiles `development`, `preview` (internal) and `production` (TestFlight). Production builds run on our GitHub macOS runner
  (`eas build --local`, no EAS build credits) and go to TestFlight with `altool`: [ios-builds.md](ios-builds.md).
- EAS Update: `expo-updates` with a channel per profile and `runtimeVersion: {policy: "fingerprint"}`, so JS-only changes ship as
  updates and a native change makes a new build.
- The iPhone app has its own version. The [iOS workflow](../.github/workflows/ios.yml) runs independently on `main`. It publishes
  an update when a compatible production build has been uploaded to Apple, or builds on a GitHub macOS runner
  (`eas build --local`) and submits to TestFlight when one is needed.

## Desktop: Dorks Cloud

The desktop (and the web UI) works in Dorks Cloud **organizations** ([dorks-cloud](../apps/cloud/README.md), teams):
every account has a personal org, made at sign-up, and can create or join others. Every org's workers run on the Worker
([cloud](cloud.md)).

- **Sign-in** happens in the browser, started from Settings › Account or the sidebar switcher's *Sign in to Dorks Cloud*; the app
  has no sign-in form. The companion makes a one-time `state` (in memory, 30 minutes) and the app opens
  `https://dorks.build/login?next=/onboarding&app=1&state=<state>` (`DORKS_SITE_URL`). After sign-in (and onboarding for a new
  account) the site gets a one-time code from `POST /v1/app-handoff {state}` and opens `dorks://auth?code=<code>&state=<state>`; the
  desktop shell opens `#/auth` with both, and the companion checks the state is one it opened (once) and trades the code for a
  Better Auth session token (`POST /v1/app-handoff/redeem {code, state}`, the account from `/api/auth/get-session` unless the answer
  names it). The companion holds the worker, encrypted in settings (`cloud_session_enc`), and never hands it to the UI. Signed in, the companion links the computer to the relay ("Pairing" above).
- **The switcher** (the sidebar's top row) lists orgs: the personal org first (your name), the others with their logo and plan, then
  *Create organization*.
- **Reaching an org**: the UI keeps the owner token of its companion and calls `/api/cloud/orgs/:id/api/*` there; the companion
  forwards it to the Worker's `/v1/orgs/:id/api/*` with the worker, and `realtime/*` to `/v1/realtime/orgs/:id/*` for s2 read tokens
  ([architecture](architecture.md), "Cloud orgs (s2)"). Shared images load from `/cloud/orgs/:id/images/:image`, outside `/api` (the
  image id is the capability).
- **Settings** follow your role in the org ([cloud](cloud.md), "Roles"): an admin or owner edits the org's settings, a member sees them
  read only (`isAdminRole`, `apps/web/src/components/settings/access.tsx`). This computer is the companion's and shows only on the
  Mac app (`apps/web/src/components/settings/pages.tsx`).
- **Teams**: Settings › Organization manages the org you work in now: its members and roles, invitations (admins), name and logo
  (owners), leave, delete (owners, never the personal org). A plan is one price per org; a fair-use cap limits its members
  (`MEMBER_LIMIT_REACHED`). Invitations to you show under *Invitations* in the switcher and in Settings › Account; the email's
  `dorks://invite/<id>` opens `#/invite/<id>` in the installed app ([desktop](desktop.md), "Links"); the code from the email also
  works in Settings › Account.

The companion's routes for all of this (`/api/cloud/*`) are listed in [architecture](architecture.md), "Companion API".

`pnpm dev:mock` has the same routes with a fake account (any email, any six digits; `MOCK_CLOUD=1` starts signed in).

## Not in v1

The right-hand Chat details panel on the phone (artifacts, computer, changes),
end-to-end encryption of relayed traffic, Android.
