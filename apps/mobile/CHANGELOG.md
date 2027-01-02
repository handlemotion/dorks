# @dorks/mobile

## 0.11.0

### Minor Changes

- **Home Screen widget and Live Activities on iPhone** <!-- headline: iPhone widgets -->

  Add the Sessions widget to your Home Screen to check recent sessions, running status, and pull requests at a glance. Active sessions also show on your Lock Screen and Dynamic Island with a live timer and a toggle in Notifications settings. ([#1250](https://github.com/handlemotion/dorks/pull/1250))

- **Builds, Plugins, and Automations live in the main panel** <!-- headline: Mobile main pages -->

  Open Builds, Plugins, or Automations from the sidebar and swipe right to return to navigation, matching how chats work on iPhone. Tap any build, plugin, skill, or automation to inspect details, view build logs, install skills, or create and edit items in native sheets. ([#1246](https://github.com/handlemotion/dorks/pull/1246))

- **Usage screen and Home Screen widget on iPhone** <!-- headline: iPhone usage widget -->

  See remaining Claude, Antigravity, and compute limits from the sidebar dock or Account menu, with circular gauges and depletion pacing. Add the Dorks Usage widget to your Home Screen or Lock Screen to watch your subscriptions at a glance. ([#1259](https://github.com/handlemotion/dorks/pull/1259))

- **Dorks can send you files to download** <!-- headline: File sharing -->

  Ask for a spreadsheet, a Markdown doc, a PDF or any other file up to 25 MB and it arrives as a card in the chat. Click it to save the file to Downloads on your Mac or in your browser, or tap it on your iPhone to save it to Files or send it to another app. ([#1245](https://github.com/handlemotion/dorks/pull/1245))

### Patch Changes

- **No faint corner peeks behind the expanded message box**

  The top fade inside the iPhone message box now clips to the card's full 24pt corner radius, so it no longer shows behind the top corners when the box is open. ([#1235](https://github.com/handlemotion/dorks/pull/1235))

- **Dork chats on iPhone load older messages as you scroll**

  Scrolling up in a dork chat on iPhone now loads earlier messages right away during momentum scrolls instead of stalling at the top or triggering pull to refresh. Chats also fetch a deeper first page and skip hidden tool activity so every scroll step brings visible bubbles into view. ([#1258](https://github.com/handlemotion/dorks/pull/1258))

- **Polish the iPhone Sessions widget and Live Activity cards**

  Replace the static spinner with an active status beacon, add vertical padding, and bring the subtle mint-and-sky chat gradient into the card backdrop. ([#1255](https://github.com/handlemotion/dorks/pull/1255))

- **Usage as a main navigation page on iPhone**

  Move Usage into the main sidebar list alongside Builds, Plugins, and Automations with full-page swipe navigation, keeping the circular gauges strictly for the iOS Home Screen widget. ([#1260](https://github.com/handlemotion/dorks/pull/1260))

- **Multi-line chats get short generated titles**

  Starting a worker with a multi-line message used to save the first line as a custom title, which kept Dorks from replacing it with a short generated name. The first line still shows while the worker starts, and the generated name replaces it once the agent is ready. ([#1238](https://github.com/handlemotion/dorks/pull/1238))

- **iPhone notifications now cover all worker chats**

  Workers started without a repository, opened directly under a coordinator, or left under an archived coordinator now send iPhone notifications when a turn finishes. The cloud service also checks Expo push receipts every minute so delivery errors are logged and stale device tokens are removed. ([#1249](https://github.com/handlemotion/dorks/pull/1249))

- Updated dependencies [[`6790666`](https://github.com/handlemotion/dorks/commit/67906669186bd70d93efeb85aa2659fa8af64ac3), [`744f7d9`](https://github.com/handlemotion/dorks/commit/744f7d99b8e244f00ee9792da4b56f90f0776c39), [`6d928dc`](https://github.com/handlemotion/dorks/commit/6d928dc06a1ba0575924676b66139dd68fdb3d4f), [`44536c0`](https://github.com/handlemotion/dorks/commit/44536c00b162cb83c5b0bb42a76ba7b5313ab1ec)]:
  - @dorks/shared@0.14.0

## 0.10.3

### Patch Changes

- **The one-line message box centers its text and buttons**

  When the box is closed to a single row, the text and the + and mic buttons now line up with the middle of the box instead of sitting a few points off. ([#1231](https://github.com/handlemotion/dorks/pull/1231))

## 0.10.2

### Patch Changes

- **Dictation moves to ElevenLabs**

  Dictation on Dorks Teams now uses ElevenLabs' newest live model, Scribe v3 Live. It costs less to run and has nearly the same accuracy in public tests. Older versions of the app keep working as before. ([#1226](https://github.com/handlemotion/dorks/pull/1226))

- **Images in the iPhone viewer stay clear of top and bottom bars**

  Opening a full-screen phone screenshot in the iPhone app now frames it with margins below the close and share buttons and above the caption. Screenshots stay clear of the viewer's controls, and you can still pinch or double-tap to zoom in. ([#1224](https://github.com/handlemotion/dorks/pull/1224))

- **Messages slide in and the keyboard docks cleanly on iPhone**

  Sending a message on iPhone now slides the bubble into the chat while the keyboard and message box dock back above the bottom tabs without jumping. Typing and dismissing the keyboard keep the message box and transcript steady. ([#1223](https://github.com/handlemotion/dorks/pull/1223))

## 0.10.1

### Patch Changes

- **Unsent messages and photos stay where you left them**

  What you write on the New worker page or in any chat is now saved on your iPhone as you type, with its photos. Open another chat or close the app and your draft is there when you come back. ([#1214](https://github.com/handlemotion/dorks/pull/1214))

- **First message no longer sticks to the bottom of iPhone chats**

  Returning to an active chat on iPhone could pin your opening prompt below newer messages so you could not clear or dismiss it. The opening placeholder now clears as soon as the chat has real replies. ([#1220](https://github.com/handlemotion/dorks/pull/1220))

- **Past chats load faster on iPhone and never open blank**

  Opening a past or long-running chat on iPhone now shows your prompts and agent messages instead of getting stuck on a lone status line. Switching between chats is faster because the thread skips desktop-only code, keeps recent chats in memory, and stops running unused background panels. ([#1218](https://github.com/handlemotion/dorks/pull/1218))

- **Working shimmer in iPhone sidebar and cleaner thread layout**

  Working chats in the iPhone sidebar now shimmer as they do on desktop, and the top header blur and fade sit slightly lower. The bottom status line only appears while a worker is actively running a command, and user message bubbles get 2px more vertical padding. ([#1216](https://github.com/handlemotion/dorks/pull/1216))

- **Holding a chat in the iOS sidebar lifts cleanly**

  Holding a chat row now lifts it cleanly above the dimmed background with a normal shadow and no longer opens the chat underneath. Selected chat titles stay regular weight, while inactive rows use a slightly softer text color. ([#1215](https://github.com/handlemotion/dorks/pull/1215))

- **Live waveform while dictating on iPhone** <!-- headline: iPhone dictation -->

  The message box now shows a moving waveform while you dictate, in the space the model picker normally takes. Your words appear in the box as you speak, after anything you had already written. ([#1221](https://github.com/handlemotion/dorks/pull/1221))

- Updated dependencies [[`e046e44`](https://github.com/handlemotion/dorks/commit/e046e4476d5f603c04a161ddd7fc1d541681e87d)]:
  - @dorks/shared@0.13.1

## 0.10.0

### Minor Changes

- **Green splash, login face arch, and iPhone sidebar actions** <!-- headline: iPhone sidebar actions -->

  The iPhone app now launches with a full green splash screen and the Dorks face, displays an arching group of Dork faces over the chat gradient with matching sign-in pills on login, and adds a press-and-hold menu in the navigation sidebar to mark chats done, rename, stop workers, open pull requests, or delete. ([#1209](https://github.com/handlemotion/dorks/pull/1209))

### Patch Changes

- **Smooth bottom fade above the single-line iPhone composer**

  Messages scrolling behind the iPhone composer now soften evenly in both the single-line and expanded composer states instead of cutting off along a hard blur line above the input. ([#1204](https://github.com/handlemotion/dorks/pull/1204))

- **iPhone composer stays locked to the keyboard and photo picker**

  Opening or closing the photo picker on iPhone no longer leaves the composer floating or flashes the bottom tabs underneath it. Switching between the keyboard and photos, dragging to dismiss, and attaching images now resize and move together at the same speed. ([#1198](https://github.com/handlemotion/dorks/pull/1198))

- **iPhone remembers your model and shows new chat messages**

  New worker on iPhone keeps the provider, model, and effort you picked last across visits and relaunches. Newly started chats also show your first message at the top while the agent boots. ([#1195](https://github.com/handlemotion/dorks/pull/1195))

- **Clean opaque backdrop behind iPhone bottom tabs**

  The fade and blur below the composer now reach full opacity right behind the lower edge of the composer so blurred messages and cards do not show behind the bottom tab icons. ([#1201](https://github.com/handlemotion/dorks/pull/1201))

- **Top chat gradient with softer motion on iPhone**

  The iPhone chat gradient now sits behind the top header and gently shifts between mint and sky tones in light and dark mode. Swiping between chat and workspace tabs keeps the gradient continuous without a vertical seam. ([#1200](https://github.com/handlemotion/dorks/pull/1200))

- **Native iPhone drawers for PRs, models, workspaces, and checks**

  Fixed blank PR drawers and overlapping headers in the model and workspace sheets, restored full repository lists, and moved shipping checks and PR details onto native iOS sheets above the composer. ([#1197](https://github.com/handlemotion/dorks/pull/1197))

- Updated dependencies [[`0be6ac4`](https://github.com/handlemotion/dorks/commit/0be6ac4b0d7bc3e533112267cde75f1479a622a2)]:
  - @dorks/shared@0.13.0

## 0.9.0

### Minor Changes

- **Desktop-style sidebar, White Island and right panel on iPhone** <!-- headline: iPhone layout -->

  The iPhone app now shows every dork and worker in the same White Island card on the app shell. Swipe right for the desktop sidebar with workspaces, dorks and repo-grouped workers, and swipe left on a chat for a button-menu right panel instead of horizontal tabs. ([#1118](https://github.com/handlemotion/dorks/pull/1118))

## 0.8.9

### Patch Changes

- Updated dependencies [[`a1ccd16`](https://github.com/handlemotion/dorks/commit/a1ccd16bdc465c754279b42dc14d563e21f0eab4)]:
  - @dorks/shared@0.12.4

## 0.8.8

### Patch Changes

- Updated dependencies [[`a9da4c0`](https://github.com/handlemotion/dorks/commit/a9da4c0ef3b36de93e97861ec162ccaceea5b2c8)]:
  - @dorks/shared@0.12.3

## 0.8.7

### Patch Changes

- Updated dependencies [[`8336a0a`](https://github.com/handlemotion/dorks/commit/8336a0a00812938a6541c85ff3ebfdd176fec027), [`19bbc30`](https://github.com/handlemotion/dorks/commit/19bbc30e69aa02d00e6ae70bc783909ca64a8752)]:
  - @dorks/shared@0.12.2

## 0.8.6

### Patch Changes

- **Dorks reopens on the dork and chat you had open** <!-- headline: Reopen last dork -->

  After a restart or an update, the app opens on the dork you picked in the sidebar and the chat you had open in it, remembered for each account and organization. The iPhone app reopens on your last dork too. If that dork was archived or deleted, you land on the usual start page. ([#1017](https://github.com/handlemotion/dorks/pull/1017))

## 0.8.5

### Patch Changes

- **Chats on iPhone show their messages again**

  Since the update that added dictation, every chat on iPhone opened on an error with no messages. Chats load as before, and the mic on the web and in the Mac app still works. ([#1015](https://github.com/handlemotion/dorks/pull/1015))

## 0.8.4

### Patch Changes

- Updated dependencies [[`36b391e`](https://github.com/handlemotion/dorks/commit/36b391e31f2c11e218594aa5a806946f8bf2d3c3)]:
  - @dorks/shared@0.12.1

## 0.8.3

### Patch Changes

- Updated dependencies [[`c1729b0`](https://github.com/handlemotion/dorks/commit/c1729b062e75e58995d658b0023b1daf805fefb8), [`373cca2`](https://github.com/handlemotion/dorks/commit/373cca2d8a60948a6ec2a50fa8ff042112453b98), [`106835b`](https://github.com/handlemotion/dorks/commit/106835b87e95817ad47796187cc15700c93046ee)]:
  - @dorks/shared@0.12.0

## 0.8.2

### Patch Changes

- Updated dependencies [[`3606e4a`](https://github.com/handlemotion/dorks/commit/3606e4a53ca2482f353289d41fac024f19368f24), [`314abcf`](https://github.com/handlemotion/dorks/commit/314abcf798fe7bf722e7fb4baa7e99286c46150a), [`862c331`](https://github.com/handlemotion/dorks/commit/862c331f7a518236207cccb9e131a2fb1b00c855)]:
  - @dorks/shared@0.11.0

## 0.8.1

### Patch Changes

- Updated dependencies [[`4654b50`](https://github.com/handlemotion/dorks/commit/4654b50ca3ac1ad5c499087c1d4b3ce3f5ad2ba9), [`41509f2`](https://github.com/handlemotion/dorks/commit/41509f2f911a6519518831dc30f78f4494919564), [`534c56d`](https://github.com/handlemotion/dorks/commit/534c56d48d592ca2bdaef320b1099e1128c0babb)]:
  - @dorks/shared@0.10.1

## 0.8.0

### Minor Changes

- **Your dorks can notify your iPhone**

  When a dork replies, asks you something or has a pull request ready to merge, your iPhone shows a notification that opens its chat. Workers never notify you, nothing arrives while you have that dork open, and Account › Notifications turns them off or mutes a single dork. ([#944](https://github.com/handlemotion/dorks/pull/944))

### Patch Changes

- **Cards in a chat line up with its messages**

  Ship, merge, build, question and verification cards now start at the same left edge as the messages and are never wider than them, so they no longer reach towards the outline on the left.

- **Spelling and autocorrect in every message field**

  The composer, replies, preview comments and feedback now check your spelling, fix typos as you type and capitalise sentences, on the web, in the Mac app (following the Mac's "Correct spelling automatically") and on iPhone. Fields for code, IDs, URLs and keys stay unchecked. ([#924](https://github.com/handlemotion/dorks/pull/924))

- **Empty screens show a grey dork face instead of an illustration**

  The isometric drawings in empty panels and pages are gone. A grey dork sleeps while there is nothing yet, looks sad when something failed, curious when a search finds nothing and calm when it waits on you to sign in or connect. ([#948](https://github.com/handlemotion/dorks/pull/948))

- **Older messages load as you scroll up, with the dork's face**

  Scrolling to the top of a chat loads earlier messages by itself, with a small pulsing face in place of the Load older button. What you were reading stays where it was when they arrive. ([#936](https://github.com/handlemotion/dorks/pull/936))

- **A message you're sending shows dimmed until it arrives**

  While it is on its way, its text is grey as well as its bubble. Both take their normal colours once the message goes through. ([#932](https://github.com/handlemotion/dorks/pull/932))

- Updated dependencies [[`477a2c7`](https://github.com/handlemotion/dorks/commit/477a2c7ffddfbf12216da01a39a698505b6cad54), [`16d81b7`](https://github.com/handlemotion/dorks/commit/16d81b7dede9164044f23ea0f46a650597bedf1d), [`797e2c0`](https://github.com/handlemotion/dorks/commit/797e2c0d357ca8157c14865b107ec488c87a0885), [`45fd40d`](https://github.com/handlemotion/dorks/commit/45fd40d99f54c2a19c79b2e70b4819add55a78f1), [`914ade0`](https://github.com/handlemotion/dorks/commit/914ade0b60da43ba922fd8334c2213b81efdb9ca)]:
  - @dorks/shared@0.10.0

## 0.7.0

### Minor Changes

- [#913](https://github.com/handlemotion/dorks/pull/913) [`bb9530f`](https://github.com/handlemotion/dorks/commit/bb9530f980cd88f31fe52ad92575e4113d759c04) Thanks [@handlemotion](https://github.com/handlemotion)! - iPhone: a worker's chat opens on a thread that is already loaded, so it appears in about a quarter of a second instead of loading the whole chat view first. Bullet lists in messages wrap with their text, not under the bullet.

### Patch Changes

- [#917](https://github.com/handlemotion/dorks/pull/917) [`fd353c9`](https://github.com/handlemotion/dorks/commit/fd353c97387c7dea60be5fa0adaed8e300974c9d) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's message in a worker's thread, or in another dork's thread, now reads as it does in that dork's own chat: its grey bubble with its face beside it. A worker's note to its dork folds into one "Note from …" line with the worker's face.

- [#908](https://github.com/handlemotion/dorks/pull/908) [`79c61cb`](https://github.com/handlemotion/dorks/commit/79c61cbe4b6ac1d9fb7a63e0f41e35d6eb4f5191) Thanks [@handlemotion](https://github.com/handlemotion)! - Dork and worker faces draw every line (mouth, glasses, closed eyes) at one width with round caps, and faces on the ball keep a visible line at 16px. A worker's status line, its subagents, and its rows and title on the iPhone show the worker's face instead of the old stacked mark.

- [#914](https://github.com/handlemotion/dorks/pull/914) [`7d33b14`](https://github.com/handlemotion/dorks/commit/7d33b1482d886b10013fb534c7dd903600147462) Thanks [@handlemotion](https://github.com/handlemotion)! - ⌘ Enter queues again right after you send a message, while the agent is starting: the message waits above the composer and goes when the turn ends, instead of steering the turn. A queued message never reaches the agent ahead of the one you sent before it.

- [#911](https://github.com/handlemotion/dorks/pull/911) [`ea28e08`](https://github.com/handlemotion/dorks/commit/ea28e084425c28ceaa7f1a8c4069ffad3c2a8e6f) Thanks [@handlemotion](https://github.com/handlemotion)! - A message on its way shows as a plain grey bubble, with no shimmer and no fading, then takes its colour once it is sent.

- [#919](https://github.com/handlemotion/dorks/pull/919) [`c19168c`](https://github.com/handlemotion/dorks/commit/c19168cfb63d361a38b99d2889caf32acad2eb83) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks attach a worker to a message as a card (`worker_share`), and the worker card in a thread is redesigned: the worker's face and live status, its repo, its PR with CI, and its last activity. Tap it to open the worker's chat.
- Updated dependencies [[`79c61cb`](https://github.com/handlemotion/dorks/commit/79c61cbe4b6ac1d9fb7a63e0f41e35d6eb4f5191), [`c19168c`](https://github.com/handlemotion/dorks/commit/c19168cfb63d361a38b99d2889caf32acad2eb83)]:
  - @dorks/shared@0.9.2

## 0.6.1

### Patch Changes

- [#896](https://github.com/handlemotion/dorks/pull/896) [`7741212`](https://github.com/handlemotion/dorks/commit/774121271669bd00ce57a34344048ac4e0642175) Thanks [@handlemotion](https://github.com/handlemotion)! - iPhone: long chats scroll and stream smoothly again. Drawing older messages or a streamed word no longer restyles the whole chat, the app sends the chat its updates once per frame, and the app opens without waiting on the keychain for the last workspace.

- [#905](https://github.com/handlemotion/dorks/pull/905) [`02ddc59`](https://github.com/handlemotion/dorks/commit/02ddc593a578c56c2bdfcaff7a74b95047c06fb2) Thanks [@handlemotion](https://github.com/handlemotion)! - On iPhone, the long-press menu on a message shows each action's icon before its label, as iOS 26 menus do.

## 0.6.0

### Minor Changes

- [#894](https://github.com/handlemotion/dorks/pull/894) [`dd5a855`](https://github.com/handlemotion/dorks/commit/dd5a855a563e9e65818682c8723205b113b26062) Thanks [@handlemotion](https://github.com/handlemotion)! - Your account is now a page after your last dork on iPhone, in place of the drawer: swipe past your last dork, or tap your avatar to go straight there. Search also finds the app's own pages (Account, Plugins, Automations, Invitations, Settings), by what you call them too: "skills" finds Plugins.

- [#899](https://github.com/handlemotion/dorks/pull/899) [`d07dd2b`](https://github.com/handlemotion/dorks/commit/d07dd2bebd81443ca742b230e8d0790923999259) Thanks [@handlemotion](https://github.com/handlemotion)! - GitHub, Vault and Plan on iPhone, from your account page and from search. GitHub shows where the Dorks Agents app is installed and your own GitHub account, with Manage, Connect and Authorize. Vault lists your items and the team's and lets you add, edit and delete them; values are typed masked and never shown again. Plan shows your workspace's plan, what it includes, and a Teams workspace's trial, renewal and members.

- [#884](https://github.com/handlemotion/dorks/pull/884) [`b9bc5af`](https://github.com/handlemotion/dorks/commit/b9bc5aff3bafa754db71eb56bb897ac6a5dbf298) Thanks [@handlemotion](https://github.com/handlemotion)! - iPhone: Photos opens the system photo picker in a half sheet, as in Messages, with no photo-library permission. Each photo you tick appears above the message field at once and starts uploading; untick it to take it off. HEIC and Live Photos are sent as JPEG without their location. The + menu also has Camera, to take a photo and attach it.

### Patch Changes

- [#897](https://github.com/handlemotion/dorks/pull/897) [`72c4d4a`](https://github.com/handlemotion/dorks/commit/72c4d4a4db2eedbf7873e57be7b2d26b6827cda0) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone message box is one pill, as in Messages: + sits inside it at the left and Send inside it at the right, both centred on the line, the same distance from the edges, and they stay on the last line as a long message grows.

- [#904](https://github.com/handlemotion/dorks/pull/904) [`06b8f2f`](https://github.com/handlemotion/dorks/commit/06b8f2f7a548cb0f1b555c04471c061a5ba072a6) Thanks [@handlemotion](https://github.com/handlemotion)! - iPhone: a page opened from a link (GitHub, Vault, Plan, Settings and the rest) has a back button to the dorks, like one opened from the account page.

- [#898](https://github.com/handlemotion/dorks/pull/898) [`4705b94`](https://github.com/handlemotion/dorks/commit/4705b947c4e2f0b9a6541bcee7434d06cf6f694e) Thanks [@handlemotion](https://github.com/handlemotion)! - On iPhone, the long-press menu on a message now matches iOS more closely: a long message shrinks to fit instead of being cut off (and scrolls if it's very long), the menu is sized like the system's and opens above the message near the bottom of the screen, and Good / Bad response sit in a small reaction capsule over the message, as in Messages.

- [#886](https://github.com/handlemotion/dorks/pull/886) [`0800701`](https://github.com/handlemotion/dorks/commit/08007016825ca7f1a3ee7df25066ff93e59b2962) Thanks [@handlemotion](https://github.com/handlemotion)! - Thread: a message on its way shows as its own bubble, muted with a light sheen, and settles to its colour once sent, instead of a "Sending…" label. iPhone: pull down at the top of a chat to refresh it; the dork's face fills with its colours as you pull, taps once when letting go will refresh, and bounces while the chat reloads.

## 0.5.0

### Minor Changes

- [#887](https://github.com/handlemotion/dorks/pull/887) [`115543d`](https://github.com/handlemotion/dorks/commit/115543d245e12a61e53c5ffa97e58304cff2d6b7) Thanks [@handlemotion](https://github.com/handlemotion)! - Search on iPhone: pull past your first dork (or tap More, Search) for a full-screen search that finds dorks, workers, pull requests and messages as you type, with your recent searches. Your avatar now opens an account drawer from the right with your workspaces, Automations, Plugins, Invitations, Settings and Sign out.

- [#885](https://github.com/handlemotion/dorks/pull/885) [`becd1fa`](https://github.com/handlemotion/dorks/commit/becd1facd7dde07f74d2e19af293d4049c215f46) Thanks [@handlemotion](https://github.com/handlemotion)! - On iPhone, long-press a message to act on it, as in Messages: the chat blurs and dims, the message lifts, and a menu under it offers Good / Bad response, Copy, Select Text and Reply, with the message's time at the bottom. It replaces the small hover buttons, which were hard to tap.

### Patch Changes

- [#883](https://github.com/handlemotion/dorks/pull/883) [`1595428`](https://github.com/handlemotion/dorks/commit/15954283e216ae4ddcc7ad0fdab8bc90000bab8e) Thanks [@handlemotion](https://github.com/handlemotion)! - In the iPhone chat, messages stay sharp until they pass under the top bar or the composer, and only then soften into the blur. The Needs action pill now shows above the composer instead of hiding behind it. Tapping a control in the thread no longer flashes grey, taps register at once, and holding a button no longer pops up a copy menu.
- Updated dependencies [[`df68a56`](https://github.com/handlemotion/dorks/commit/df68a563bc32593311ee453dd571cff15397a386), [`81a4010`](https://github.com/handlemotion/dorks/commit/81a4010f20a7ca63532a40d26eb2b05debbd2dd6)]:
  - @dorks/shared@0.9.1

## 0.4.0

### Minor Changes

- [#839](https://github.com/handlemotion/dorks/pull/839) [`a541c1f`](https://github.com/handlemotion/dorks/commit/a541c1f9c49ffb21ca66a0bceb458250d3f458a0) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone app is now your dorks' chats, with no inbox. Swipe left or right to move between dorks; each keeps its place and its draft. The title shows every dork as a face, with a dot on any that has something unread: tap a face to go there, or tap the current one for a menu of all dorks and New dork. Your avatar at the top left opens workspaces, Settings and Sign out. Workers open from their cards and a dork's Details.

### Patch Changes

- [#850](https://github.com/handlemotion/dorks/pull/850) [`97428cf`](https://github.com/handlemotion/dorks/commit/97428cff18a7f8b83803b478d73f8a4d9888128c) Thanks [@handlemotion](https://github.com/handlemotion)! - Sending a message is instant: it shows in the chat and the box empties the moment you send, attached images show while they upload, and the agent shows as starting at once. A message that could not be sent stays in the chat with Retry and Delete.

- [#862](https://github.com/handlemotion/dorks/pull/862) [`f9d97c2`](https://github.com/handlemotion/dorks/commit/f9d97c25d6a8e683e01bd56bd520f09dcc6fc006) Thanks [@handlemotion](https://github.com/handlemotion)! - iPhone: a chat opens on the messages it showed last time, at once, and swaps in the newest ones when they arrive (each account keeps its last 30 chats; signing out clears them).

- [#840](https://github.com/handlemotion/dorks/pull/840) [`bde3d0d`](https://github.com/handlemotion/dorks/commit/bde3d0da98da68c72e1687db04b9c07ca526c351) Thanks [@handlemotion](https://github.com/handlemotion)! - Each dork's page now fits the screen exactly, with the composer at the bottom, and messages that scroll under the top bar no longer show through the dork faces.

- [#860](https://github.com/handlemotion/dorks/pull/860) [`906d675`](https://github.com/handlemotion/dorks/commit/906d67559148e8e076e56283d5f8cedea2e4602b) Thanks [@handlemotion](https://github.com/handlemotion)! - iPhone: a message with photos sends the moment you tap Send. The photos show in its bubble while they upload, and the message posts once they are up; when an upload fails, it shows Not Sent with Retry.

- [#843](https://github.com/handlemotion/dorks/pull/843) [`136f5f4`](https://github.com/handlemotion/dorks/commit/136f5f4d822e9f8e5ada34a990e735416afb1f60) Thanks [@handlemotion](https://github.com/handlemotion)! - Messages that scroll under the top bar and the composer now soften into a blur that keeps their colours, as iOS does, instead of a washed-out band. Attached photos wait in a tidy row above the message field, each with a remove button.

- [#855](https://github.com/handlemotion/dorks/pull/855) [`4b3a1b0`](https://github.com/handlemotion/dorks/commit/4b3a1b0caf55d481248d83863ddd25f737d6ec85) Thanks [@handlemotion](https://github.com/handlemotion)! - Chats open faster: the conversation's first paint no longer waits on code it only needs later, and its header shows at once from the chat list.

- [#869](https://github.com/handlemotion/dorks/pull/869) [`5a2dce7`](https://github.com/handlemotion/dorks/commit/5a2dce7b6646f98242c2ff6bad7797d25397808f) Thanks [@handlemotion](https://github.com/handlemotion)! - Nothing in a chat is wider than the chat any more. The Merge / Not now card, the computer-access card and the other cards stay inside the thread on iPhone, with long PR titles, repository names, links and words. Code blocks and tables scroll sideways inside their own frame.
- Updated dependencies [[`6f3d226`](https://github.com/handlemotion/dorks/commit/6f3d226db63f7aad4fa3492102ca53c01cf2722b), [`fba80c1`](https://github.com/handlemotion/dorks/commit/fba80c1c22cd58b1743db75565033c5661e107ee), [`a8c847d`](https://github.com/handlemotion/dorks/commit/a8c847d8345597fdea120ec083f00888d190adb7), [`52bf1cc`](https://github.com/handlemotion/dorks/commit/52bf1ccc9a49ccbada0e9603b5ce293611eb5de3), [`9c64127`](https://github.com/handlemotion/dorks/commit/9c641278490cd7f85d2c56b807e5adbe2b5c1aa3), [`38947c6`](https://github.com/handlemotion/dorks/commit/38947c6bbf83049c27730995d03828a86a62fe23), [`838729c`](https://github.com/handlemotion/dorks/commit/838729cad9e014a3722770190dd2b33329661f04), [`a4cb157`](https://github.com/handlemotion/dorks/commit/a4cb157624013ba31c5613f43831d22aa45a708b), [`ac2bd15`](https://github.com/handlemotion/dorks/commit/ac2bd15c3d849d8ce2efe0ccd0a0a160545f8d98), [`91aaaf2`](https://github.com/handlemotion/dorks/commit/91aaaf2515cef74f5b9dfcd20d890caff2015aeb), [`8857b45`](https://github.com/handlemotion/dorks/commit/8857b45f4a5841b100ae8442419c2625cc4a611f), [`810c608`](https://github.com/handlemotion/dorks/commit/810c608565b8900bab0b8dd989b7010ef9aea50b)]:
  - @dorks/shared@0.9.0

## 0.3.1

### Patch Changes

- [#836](https://github.com/handlemotion/dorks/pull/836) [`af3fd45`](https://github.com/handlemotion/dorks/commit/af3fd45c0da081b795ba254a2c695699ea98ad0c) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone composer now rides the keyboard smoothly and stays visible, the thread no longer jumps or lags as the keyboard moves, and a native glass button appears to jump back to the latest message once you scroll more than a screen up. Buttons, the settings screen and Sign in with Apple use Apple's native controls.
- Updated dependencies [[`225e56b`](https://github.com/handlemotion/dorks/commit/225e56b66507ab10a300c4489c9038da3f25af2e)]:
  - @dorks/shared@0.8.0

## 0.3.0

### Minor Changes

- [#822](https://github.com/handlemotion/dorks/pull/822) [`bd54450`](https://github.com/handlemotion/dorks/commit/bd544507d0eefadb5808782e492a141cc88cdea5) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone app opens straight into your primary dork, and the inbox lists dorks only. Bars are gone: Back, More and the dork's name float as glass buttons over the conversation, which scrolls under them, and the composer floats at the bottom. Tap the dork's name for its Details sheet, with the workers it started.

- [#830](https://github.com/handlemotion/dorks/pull/830) [`dc509f5`](https://github.com/handlemotion/dorks/commit/dc509f550b19e0c2cdc49e144448b0efc78b966e) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone composer is the system's own text field in a glass pill: one line that grows as you type, with no model picker (the dork picks its model). The round buttons and menus are SwiftUI's, with Liquid Glass on iOS 26 and the bordered style before it. The title pill shows only the dork's face and name, Details drops the status line, and no text is heavier than medium.

### Patch Changes

- [#824](https://github.com/handlemotion/dorks/pull/824) [`f39f6bd`](https://github.com/handlemotion/dorks/commit/f39f6bd02a527a8fc51956e2c27660e13b35a5d9) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone app opens straight into your primary dork's thread, with no slide over the inbox. The inbox has no title or workspace line: your avatar at the top left switches workspace. Details, Settings, the welcome screen and email sign-in lose their headings and explainer lines, and empty states are one short line.
- Updated dependencies [[`6c4ac27`](https://github.com/handlemotion/dorks/commit/6c4ac274b8d892ec40666e6c2dca4f939ef5ecfc), [`7865a2d`](https://github.com/handlemotion/dorks/commit/7865a2d1d27fc715241dac250b78b847e06ea0a1), [`d975fec`](https://github.com/handlemotion/dorks/commit/d975fec6ec3a812a2459ee06b044ac6e6cc05417), [`b484186`](https://github.com/handlemotion/dorks/commit/b484186cef748ed06e4c58b472dc744323f1661c), [`1325007`](https://github.com/handlemotion/dorks/commit/1325007184af6f3aef8853997eeda51b82ef837e), [`8ec387f`](https://github.com/handlemotion/dorks/commit/8ec387f6fcbe3149eebb9dd40469ead8befcaed0), [`2eee14e`](https://github.com/handlemotion/dorks/commit/2eee14e58ad250598498dd4ddb4b22c03ad278fb), [`8e5ab32`](https://github.com/handlemotion/dorks/commit/8e5ab3265f1ebaa2d9b1ed196dfc057f0b54b48f), [`7ee04ad`](https://github.com/handlemotion/dorks/commit/7ee04ad11e21f661bf2d3e42f39d096699be5502), [`f7222f8`](https://github.com/handlemotion/dorks/commit/f7222f85dadeea0bd46bd7e77db8a42a218efd13), [`c5f0e60`](https://github.com/handlemotion/dorks/commit/c5f0e60a4cf2c209e3e3ef40453935c75cbdc015)]:
  - @dorks/shared@0.7.0

## 0.2.0

### Minor Changes

- [#802](https://github.com/handlemotion/dorks/pull/802) [`8214c6d`](https://github.com/handlemotion/dorks/commit/8214c6d38d558296b29395dd267a14b40531c20b) Thanks [@handlemotion](https://github.com/handlemotion)! - On iPhone, your dorks are a messaging inbox: each with its face, its name, the last thing it said (or what it's doing) and when, a blue dot when unread and Needs you when it waits on you. A dork's thread shows its face beside its name, and Send wears its colour.

### Patch Changes

- [#800](https://github.com/handlemotion/dorks/pull/800) [`9871fcf`](https://github.com/handlemotion/dorks/commit/9871fcf67f61b6b70b3433285bff0ec204032f3d) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone app's icon and splash are the dork face, as on desktop.

- [#801](https://github.com/handlemotion/dorks/pull/801) [`0332a4a`](https://github.com/handlemotion/dorks/commit/0332a4a72b07b34f6027ff4ef7b0d762bc3bdabc) Thanks [@handlemotion](https://github.com/handlemotion)! - The dork face's drawing (colours, traits, codes and `faceDrawing`) is in @dorks/shared, so the iPhone app draws the same face as the desktop.
- Updated dependencies [[`0332a4a`](https://github.com/handlemotion/dorks/commit/0332a4a72b07b34f6027ff4ef7b0d762bc3bdabc)]:
  - @dorks/shared@0.6.0

## 0.1.10

### Patch Changes

- Updated dependencies [[`0ca537f`](https://github.com/handlemotion/dorks/commit/0ca537fca3d7a6e9b88c761fa11f9bbd10cc31ed)]:
  - @dorks/shared@0.5.1

## 0.1.9

### Patch Changes

- Updated dependencies [[`88117d8`](https://github.com/handlemotion/dorks/commit/88117d81044360594e33d2b12db99714f77a6f27)]:
  - @dorks/shared@0.5.0

## 0.1.8

### Patch Changes

- Updated dependencies [[`0c8169d`](https://github.com/handlemotion/dorks/commit/0c8169d8e853d2103793af9b8cffb9b75298792b)]:
  - @dorks/shared@0.4.1

## 0.1.7

### Patch Changes

- Updated dependencies [[`1d23c97`](https://github.com/handlemotion/dorks/commit/1d23c97e3a9a3dec570f20a876574e2e7763b84e)]:
  - @dorks/shared@0.4.0

## 0.1.6

### Patch Changes

- Updated dependencies [[`2a2cdb9`](https://github.com/handlemotion/dorks/commit/2a2cdb92ed595f9fca43b1a45892510d14c4c6a2), [`45f8cd6`](https://github.com/handlemotion/dorks/commit/45f8cd6955589c20c8e3bd50d50fc486555a98ba)]:
  - @dorks/shared@0.3.2

## 0.1.5

### Patch Changes

- Updated dependencies [[`4e02eae`](https://github.com/handlemotion/dorks/commit/4e02eae751c2bb5f8aaf8ad42d0a06c2babd818e)]:
  - @dorks/shared@0.3.1

## 0.1.4

### Patch Changes

- [#678](https://github.com/handlemotion/dorks/pull/678) [`68e34a6`](https://github.com/handlemotion/dorks/commit/68e34a6701710f61b0ca801e4fb5dac47da2511a) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Chats on iPhone use the home page's composer and the system back button, with New tab beside the title. Threads fill the screen with phone-sized margins, the build picker matches the model picker, and dictation moves to the keyboard's own.

- [#682](https://github.com/handlemotion/dorks/pull/682) [`ebfe9d7`](https://github.com/handlemotion/dorks/commit/ebfe9d72dfa6e016ebd476c14f216d722e929f08) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The iPhone home page opens again when a chat has no repository, instead of failing to render.

## 0.1.3

### Patch Changes

- [#628](https://github.com/handlemotion/dorks/pull/628) [`a6c8548`](https://github.com/handlemotion/dorks/commit/a6c854830c42dbaadb6f2212a1663d5c64a60c5e) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Images in iPhone chats open full screen: they grow out of the tapped thumbnail, swipe between images, pinch or double-tap to zoom, pull down to close, and share from the viewer.

## 0.1.2

### Patch Changes

- Updated dependencies [[`397688f`](https://github.com/handlemotion/dorks/commit/397688f18facd3e0e42849b97110b9129317ec02)]:
  - @dorks/shared@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`c758922`](https://github.com/handlemotion/dorks/commit/c7589229b3a99e5b127c2a1e8f635db226516620), [`1cd82bc`](https://github.com/handlemotion/dorks/commit/1cd82bc3b53105abc205ab0e346c3aeaadfae011), [`467b690`](https://github.com/handlemotion/dorks/commit/467b6908f69de241fce6a724657ebe717489faad)]:
  - @dorks/shared@0.2.0
