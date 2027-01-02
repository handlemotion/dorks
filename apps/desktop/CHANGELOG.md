# @dorks/desktop

## 0.66.0

Durable waits, Remote MCP server & File sharing

### New

- **Workers can sleep on durable waits and wake automatically** <!-- headline: Durable waits -->

  Workers can now register durable waits for timers, Run Cloud iOS builds, peer workers, and GitHub Actions runs, then sleep until the wait completes. Sleeping workers show what they are waiting on in the chat status line. ([#1256](https://github.com/handlemotion/dorks/pull/1256))

- **Connect external agents to Dorks workers over MCP** <!-- headline: Remote MCP server -->

  External assistants can connect to https://api.dorks.build/mcp with OAuth 2.1 to start, read, message, stop, and archive Dorks workers directly, list workspace repositories, and check live PR status. ([#1248](https://github.com/handlemotion/dorks/pull/1248))

- **Dorks can send you files to download** <!-- headline: File sharing -->

  Ask for a spreadsheet, a Markdown doc, a PDF or any other file up to 25 MB and it arrives as a card in the chat. Click it to save the file to Downloads on your Mac or in your browser, or tap it on your iPhone to save it to Files or send it to another app. ([#1245](https://github.com/handlemotion/dorks/pull/1245))

- **Usage menu tracks Claude and Antigravity pacing** <!-- headline: Usage menu -->

  Open the usage menu from the sidebar footer or a dork's Details to switch between Claude, Antigravity and Compute limits. Each bar shows remaining quota against elapsed time, reserve or deficit, and whether the window will last until reset, read from the official CLIs without extra API calls. ([#1257](https://github.com/handlemotion/dorks/pull/1257))

### Fixes and polish

- **Skills menu works with Antigravity on the new worker page**

  Typing `/` in the composer with an Antigravity model selected now opens the skills menu on the new worker page and in Antigravity chats. Previously only Claude, Codex and Devin offered skills and commands there. ([#1240](https://github.com/handlemotion/dorks/pull/1240))

- **Desktop app follows macOS theme when set to System**

  When Theme is set to System, the Mac window now switches between light and dark along with macOS. ([#1247](https://github.com/handlemotion/dorks/pull/1247))

- **Fix MCP OAuth consent redirect and layout**

  Clicking Allow on the OAuth consent page could be blocked by the browser's Content Security Policy when redirecting back to an external app like Eevee. The page now allows cross-origin OAuth callback redirects and uses a cleaner, settings-style workspace and scope layout. ([#1251](https://github.com/handlemotion/dorks/pull/1251))

- **Dork chats on iPhone load older messages as you scroll**

  Scrolling up in a dork chat on iPhone now loads earlier messages right away during momentum scrolls instead of stalling at the top or triggering pull to refresh. Chats also fetch a deeper first page and skip hidden tool activity so every scroll step brings visible bubbles into view. ([#1258](https://github.com/handlemotion/dorks/pull/1258))

- **Long chats load older messages without getting stuck**

  Scrolling back through a chat with large tool outputs or diffs no longer hits a server memory limit that returns a 503 error. Failed older message loads now retry with backoff instead of resetting on each live update. ([#1237](https://github.com/handlemotion/dorks/pull/1237))

- **Multi-line chats get short generated titles**

  Starting a worker with a multi-line message used to save the first line as a custom title, which kept Dorks from replacing it with a short generated name. The first line still shows while the worker starts, and the generated name replaces it once the agent is ready. ([#1238](https://github.com/handlemotion/dorks/pull/1238))

- **Move MCP OAuth consent screen onto dorks.build**

  External MCP connections now authorize on dorks.build/oauth/consent using Dorks' own buttons, workspace selector, and icons instead of a raw HTML page served from the API worker. ([#1253](https://github.com/handlemotion/dorks/pull/1253))

- **Shipping cards show right away on sleeping chats**

  Merging a pull request after its worker went to sleep used to hold the shipping card until something woke the worker. Shipping progress and merge cards now appear in the chat right away while the worker stays asleep. ([#1252](https://github.com/handlemotion/dorks/pull/1252))

- **Workers no longer fall asleep in the middle of a task**

  A message to a sleeping worker could start its work while Dorks still counted it as idle, so it went back to sleep about five minutes later with the task unfinished. It now stays awake until its turn ends. ([#1236](https://github.com/handlemotion/dorks/pull/1236))

## 0.65.2

Dictate at any point, and see your words as you speak

### Fixes and polish

- **Dictate at any point, and see your words as you speak**

  The mic now stays beside the send button when the message box already has text or a worker is busy. While you dictate in a chat, your words appear above the waveform, so you can read them before you accept. ([#1228](https://github.com/handlemotion/dorks/pull/1228))

- **Turn off autocorrect in the Mac composer**

  The Mac app and Mac browsers no longer replace words automatically while you type in the composer. Spellcheck underlines stay on, and iPhone keeps autocorrect. ([#1232](https://github.com/handlemotion/dorks/pull/1232))

## 0.65.1

Dictation moves to ElevenLabs

### Fixes and polish

- **Dictation moves to ElevenLabs**

  Dictation on Dorks Teams now uses ElevenLabs' newest live model, Scribe v3 Live. It costs less to run and has nearly the same accuracy in public tests. Older versions of the app keep working as before. ([#1226](https://github.com/handlemotion/dorks/pull/1226))

## 0.65.0

Cloud iPhone builds, attached fix & past fix

### New

- **Linux workers build iPhone apps directly on Run Cloud** <!-- headline: Cloud iPhone builds -->

  Workers on Linux can now compile and rebundle iPhone simulator apps on Run Cloud without a macOS CI workflow or an EAS build profile. JavaScript edits reuse the previous native build so simulator previews start faster, and machine setup agents now prepare mobile apps out of the box. ([#1219](https://github.com/handlemotion/dorks/pull/1219))

### Fixes and polish

- **Attached images stay in your draft after a restart**

  Images you attached to an unsent message used to disappear when the app reloaded. Once uploaded, they now come back with the text. ([#1214](https://github.com/handlemotion/dorks/pull/1214))

- **Past chats load faster on iPhone and never open blank**

  Opening a past or long-running chat on iPhone now shows your prompts and agent messages instead of getting stuck on a lone status line. Switching between chats is faster because the thread skips desktop-only code, keeps recent chats in memory, and stops running unused background panels. ([#1218](https://github.com/handlemotion/dorks/pull/1218))

- **Workers stay quiet on pull request status changes**

  Pull requests turning green, getting a plain approval, closing, or merging no longer wake a worker just to repeat the update in chat. The shipping card attaches straight to the bottom of the worker's reply, and those updates arrive quietly the next time the worker wakes. ([#1217](https://github.com/handlemotion/dorks/pull/1217))

## 0.64.0

Cleaner turn splits, simpler fix & merge fix

### New

- **Automated events split turns and shipping cards stay at the end** <!-- headline: Cleaner turn splits -->

  When a pull request merges, fails checks, or receives comments, the event that woke the agent appears as an outlined trigger bubble so each turn reads separately. Interrupted responses now show their copy and rating toolbar at the bottom, and shipping cards appear strictly after a finished response toolbar. ([#1196](https://github.com/handlemotion/dorks/pull/1196))

### Fixes and polish

- **Simpler settings navigation and wider pages**

  Merged Account and This computer into General, combined Machine into Workers, replaced the two local-access controls with one selector, and widened the settings column from 540px to 640px. ([#1193](https://github.com/handlemotion/dorks/pull/1193))

- **Merge answers show only as event bubbles**

  When you answer a merge or setup request, its card now goes away and the bubble that wakes the worker says what you chose, with the reason if it failed. Bubbles no longer cut into a response that is still running. To merge a pull request after choosing Not now, use its panel. ([#1210](https://github.com/handlemotion/dorks/pull/1210))

- **Messages sent in a row sit together**

  Your messages and the automated events between them now form one tight group in a chat, and events in the middle of a response use the same bubble. Each response has one copy and rating toolbar at its end, and a merged pull request says merged where it used to say closed. ([#1199](https://github.com/handlemotion/dorks/pull/1199))

- **Merge requests no longer show a card in the chat**

  When a pull request is ready, the worker says so and links it, and you merge it from the pull request panel. ([#1211](https://github.com/handlemotion/dorks/pull/1211))

- **Settings pages now use the white island backdrop**

  Settings pages now sit on the same white page surface as chat views in light mode and the same raised dark surface in dark mode, instead of a grey canvas. ([#1191](https://github.com/handlemotion/dorks/pull/1191))

- **Workers sleep while a long build runs**

  A worker that only has a GitHub Actions run left to wait for can now go to sleep, and it wakes up when the run ends. Before, it stayed awake and kept using its machine and your plan until the build was done. ([#1207](https://github.com/handlemotion/dorks/pull/1207))

- **Workers can test iPhone apps on Dorks simulators**

  Linux workers could start a Dorks simulator, but installing an app, taking screenshots and tapping were refused. Those now work. Workers also look for the app your repository's own macOS build makes before they spend one of Expo's limited cloud builds. ([#1202](https://github.com/handlemotion/dorks/pull/1202))

## 0.63.0

New icons, Faster workers & Redesigned settings

### New

- **New icons across Dorks, and tighter spacing in chats** <!-- headline: New icons -->

  Every icon in the app, on the iPhone and on the site now comes from one set, Central Icons, so they share the same line weight and corners. Messages you send in a row sit close together, and so do the two buttons at the top right of a chat when its panel is closed. ([#1101](https://github.com/handlemotion/dorks/pull/1101))

- **Workers spend less time on tests and screenshots** <!-- headline: Faster workers -->

  A worker can now click, type and open menus in a page before it takes a screenshot, and shoot several pages, sizes and themes at once. When Claude, Codex, Antigravity or Devin starts a full test run on a large project, Dorks stops it and gives the worker a shorter one that covers what it changed. ([#1111](https://github.com/handlemotion/dorks/pull/1111))

- **Settings pages now use the SettingsKit island layout** <!-- headline: Redesigned settings -->

  Every settings page now sits in a centered column of rounded cards with clear light and dark contrast, provider icon badges, inline status dots, quiet inline selectors, and large left profile pictures on account and member rows. Editing your account name, organization name, or custom snapshot now opens a focused dialog instead of inline fields. ([#1121](https://github.com/handlemotion/dorks/pull/1121))

### Fixes and polish

- **Wake workers on green PR checks and tighten chat spacing**

  Workers following a pull request now wake when all checks pass and GitHub reports it ready to merge, even on repositories that do not require a review approval. In the chat view, the first message sits closer to the top bar, and response actions sit closer under the reply without clipping. ([#1186](https://github.com/handlemotion/dorks/pull/1186))

- **Phone composer stays single-line and pins buttons to the bottom**

  On narrow screens, the placeholder in an open chat composer truncates to a single line so the field stays compact. As a message grows across multiple lines, the attach and send buttons stay pinned to the bottom and align with the last line of text. ([#1117](https://github.com/handlemotion/dorks/pull/1117))

- **Cloud workers start sooner**

  New cloud workers no longer wait for large tools to download before they connect, and Antigravity loads while your repository is being fetched. Machines rebuilt after this update also leave out about 700 MB of unused files. ([#1112](https://github.com/handlemotion/dorks/pull/1112))

- **More room at the sides of a chat**

  Messages and the composer sit a little further in from the edges of the chat. Running subagents have more space under the status line, and a subagent's chat in the right panel now starts just below the tabs. ([#1116](https://github.com/handlemotion/dorks/pull/1116))

## 0.62.2

Sleeping dorks show their sleeping face

### Fixes and polish

- **Sleeping dorks show their sleeping face**

  A sleeping dork or worker now turns grey and closes its eyes everywhere its face appears, where before it only faded. You can see at a glance who is asleep. ([#1091](https://github.com/handlemotion/dorks/pull/1091))

## 0.62.1

Antigravity now works on local Mac workers

### Fixes and polish

- **Antigravity now works on local Mac workers**

  Starting an Antigravity worker on your Mac now finds an existing `agy` install or downloads the macOS CLI into `~/.local/bin/agy` automatically instead of failing with a sandbox error. ([#1089](https://github.com/handlemotion/dorks/pull/1089))

## 0.62.0

Automatic UI updates & more breathing fix

### New

- **Mac app gets interface updates automatically** <!-- headline: Automatic UI updates -->

  The desktop app now loads and caches the latest interface over a local protocol, so visual changes arrive on launch or reload without waiting for a full app download. If you are offline, it uses the cached copy or the bundled interface. ([#1087](https://github.com/handlemotion/dorks/pull/1087))

### Fixes and polish

- **More breathing room beside the chat message index**

  Worker transcripts and their composer now sit slightly further in on desktop screens so the left message index has clear space beside your messages. ([#1082](https://github.com/handlemotion/dorks/pull/1082))

- **New worker page has suggestions and the composer at the bottom** <!-- headline: Worker suggestions -->

  The composer now sits at the bottom of the page at the same height as in a chat. Three suggestions above it fill in a prompt you can edit before you start. ([#1086](https://github.com/handlemotion/dorks/pull/1086))

- **Older workers run the newest Claude models after they wake**

  A worker made before a model update upgrades its Claude Code the next time it wakes, so it runs the same Opus and Sonnet as a new worker and its composer names that version. ([#1085](https://github.com/handlemotion/dorks/pull/1085))

- **Sleeping dorks and workers fade in the sidebar**

  A dork or worker that is asleep keeps its own face but fades, in the sidebar and on its status line, so you can tell at a glance which ones are resting. ([#1084](https://github.com/handlemotion/dorks/pull/1084))

## 0.61.3

New worker choosers are now inside the message box

### Fixes and polish

- **New worker choosers are now inside the message box**

  Where a worker runs and which project it uses sit next to the attach button. The box is taller on this page, and a single dork face replaces the ring of five. ([#1080](https://github.com/handlemotion/dorks/pull/1080))

- **New Claude versions show in the Mac app without an update**

  The model picker now gets Claude's model names from Dorks Cloud, so the Mac app and the web list the same versions. A running worker shows the version it actually runs. ([#1078](https://github.com/handlemotion/dorks/pull/1078))

- **The web sidebar starts with your organization**

  On the web, the organization switcher is now the sidebar's top row and is only as wide as its name, with the collapse button across from it. The back and forward arrows are gone there because the browser has its own. ([#1079](https://github.com/handlemotion/dorks/pull/1079))

## 0.61.2

PR and web links stay inside agent sentences

### Fixes and polish

- **PR and web links stay inside agent sentences**

  Agents are no longer told to paste shared links on their own line after a message, so links appear inline in the sentence where they belong. ([#1075](https://github.com/handlemotion/dorks/pull/1075))

- **Shared links stay on their own line**

  Shared links in chat no longer run into adjacent text when placed next to a sentence or on a single line break. Links used inside a sentence stay inline. ([#1074](https://github.com/handlemotion/dorks/pull/1074))

## 0.61.1

Mac app connects to your account again on launch

### Fixes and polish

- **Mac app connects to your account again on launch**

  The desktop app loads its bundled interface by default so macOS does not block requests to the local companion server. The web app at dorks.build stays unchanged. ([#1072](https://github.com/handlemotion/dorks/pull/1072))

- **Shared links appear inline with a site icon and text**

  Links shared in chat now render as inline site icons and text, removing the large preview cards. Conversations stay compact and easier to scan. ([#1070](https://github.com/handlemotion/dorks/pull/1070))

- **Center new worker options and align the model icon**

  The new worker page now holds its dorks ring still and centers the location and project pickers under the box. The provider icon in the model chooser lines up with the model name. ([#1068](https://github.com/handlemotion/dorks/pull/1068))

## 0.61.0

Nerd workers panel, signing mac fix & lighter sidebar fix

### New

- **Nerds list their workers in a right panel and hide empty builds** <!-- headline: Nerd workers panel -->

  Orchestrators are now called Nerds, and each nerd lists its workers in a Workers tab beside its chat instead of in the sidebar. The New worker page removes the nerd picker, and the sidebar only shows builds with open workers. ([#1058](https://github.com/handlemotion/dorks/pull/1058))

### Fixes and polish

- **Signing in on the Mac app returns to Dorks after browser auth**

  The Mac app now passes its local companion config to the hosted interface so browser sign-in opens with the desktop callback and returns to the app once you finish. ([#1065](https://github.com/handlemotion/dorks/pull/1065))

- **Lighter sidebar with grey hover and selection in light mode**

  The light mode sidebar now uses a softer grey background. Hovered and selected rows highlight in darker shades of grey on top of it. ([#1059](https://github.com/handlemotion/dorks/pull/1059))

- **New worker opens with a centered composer** <!-- headline: New worker page -->

  The new worker page now shows the dorks spinner and prompt heading above the composer, with the location and repository pickers underneath. The composer moves the borderless model picker to the right beside a round attach button and an icon-only send button that switches to dictate when empty. ([#1061](https://github.com/handlemotion/dorks/pull/1061))

- **Idle workers no longer grow to a larger machine**

  Workers only ask to grow while a turn is running, and the memory watcher keeps host swap in the calculation when user.slice still has headroom so background filesystem hydration on a 4 GB box does not trigger a resize to 8 GB. ([#1064](https://github.com/handlemotion/dorks/pull/1064))

- **One status row while a worker is working**

  While a worker is running tools, the thread shows only the live status line with its current step and timer. Earlier tool runs in the same turn and finished work still appear as before. ([#1062](https://github.com/handlemotion/dorks/pull/1062))

- **Worker replies keep screenshots and link cards at the bottom**

  Screenshots and shared link cards now appear together below a worker's reply instead of breaking up sentences or wrapping text beside an image. Later updates in the same chat skip repeating link cards that were already shown above. ([#1057](https://github.com/handlemotion/dorks/pull/1057))

## 0.60.0

Hosted web app & new multi-dork fix

### New

- **Use Dorks in the browser with instant desktop UI updates** <!-- headline: Hosted web app -->

  Sign in at dorks.build to open your workspaces at dorks.build/<org> with the full desktop interface and remote control over connected Macs. The Mac app now loads the hosted interface so UI updates arrive right away, and falls back to its bundled copy when offline. ([#1055](https://github.com/handlemotion/dorks/pull/1055))

### Fixes and polish

- **New multi-dork app icon, bare favicon and Dorks tab title**

  The desktop and mobile app icons now show the loader ring of dork faces rising from the bottom of the tile. Browser tabs show just the coral dork face as the favicon, and the dorks.build homepage title reads Dorks. ([#1052](https://github.com/handlemotion/dorks/pull/1052))

- **Organization switcher matches other sidebar rows**

  The workspace switcher at the top of the sidebar now uses the same row height and text style as New worker, Builds, and Plugins. Unconfigured builds with no workers no longer show a Set up build link in the worker list. ([#1056](https://github.com/handlemotion/dorks/pull/1056))

## 0.59.0

Simpler sidebar layout, antigravity fix & dorks stay fix

### New

- **Orchestrators move to the sidebar in a full-height layout** <!-- headline: Simpler sidebar layout -->

  Orchestrators are now an optional sidebar section with their child workers nested underneath instead of global profile tabs at the bottom. The workspace switcher moves back to the top above New worker, workers wear the color balls, the Done and Customize sidebar controls are removed, and the window uses flush full-height sections. ([#1051](https://github.com/handlemotion/dorks/pull/1051))

### Fixes and polish

- **Antigravity workers finish steered turns and send a final reply**

  Messaging an Antigravity worker while it is working used to end its turn ten seconds later without an answer. Steered turns now run until they finish, and a turn that stops silently right after a tool call gets one prompt to finish and reply. ([#1049](https://github.com/handlemotion/dorks/pull/1049))

- **Dorks stay out of direct worker chats**

  When you message a worker directly in its own chat, your dork stays quiet even if that turn stops or fails, and no longer steps in to repeat or re-enforce your prompt. ([#1047](https://github.com/handlemotion/dorks/pull/1047))

## 0.58.1

Dorks follow Gemini model guides and pick up edits immediately

### Fixes and polish

- **Dorks follow Gemini model guides and pick up edits immediately**

  Model guides now recognize Helium, Hydrogen 4, and Carbon 4 on Antigravity, keep dorks on the models your guide names while they can run, and reload awake dorks as soon as you save or reset your guide in Settings. ([#1042](https://github.com/handlemotion/dorks/pull/1042))

- **Dorks run on Cloudflare without needing a Boat machine**

  Your coordinator dorks and Antigravity Google sign-in run directly on Cloudflare instead of spinning up a Boat machine, while saving their conversation state between sleep and wake. Code workers keep running on Boat or Mac boxes as before. ([#1046](https://github.com/handlemotion/dorks/pull/1046))

- **Workers you open no longer wake your dork on every message**

  When you open a worker yourself or message a worker directly, your dork stays quiet instead of waking up to relay replies you already saw. Its reports wait until the next time you message the dork or another worker wakes it, so it stays caught up when you ask. ([#1043](https://github.com/handlemotion/dorks/pull/1043))

## 0.58.0

Your words first, Forwarding & PR mentions

### New

- **Workers follow your words over their dork's guesses** <!-- headline: Your words first -->

  Dorks now hand your message and screenshots to a worker as you wrote them, with a short note on the goal, the limits and what done looks like. They no longer add steps or design details you never asked for. If the note and your words disagree, the worker goes with yours. ([#1036](https://github.com/handlemotion/dorks/pull/1036))

- **Dorks pass your message to a worker and react to it** <!-- headline: Forwarding -->

  When a dork hands your message to a worker, the worker gets your own words and images, marked as forwarded, and the dork's chat shows which worker it went to. A dork can also put a small emoji on your bubble when a message needs no reply. ([#1032](https://github.com/handlemotion/dorks/pull/1032))

- **Mention pull requests and repositories with @** <!-- headline: PR mentions -->

  Typing @ now lists your crew's pull requests and your connected repositories below Dorks and Workers, and one query filters them all. You can also paste a PR link or type its number. The agent gets the exact owner/name#1234 and its link. In your sent message, the pull request opens in its side panel tab. ([#1031](https://github.com/handlemotion/dorks/pull/1031))

### Fixes and polish

- **A leftover image no longer towers over the row above it**

  When images sent together wrap and one ends up alone on the last line, it now stays the same height as the line above it. ([#1038](https://github.com/handlemotion/dorks/pull/1038))

- **Boat stays connected** <!-- headline: Steady Boat connection -->

  Dorks no longer loses the team's Boat sign-in when an app closes in the middle of a token renewal or Boat has a brief error. If Boat does end the sign-in, owners and admins get a notification and a note in their dork's chat right away, Settings shows when and why, and workers that could not start are tried again once Boat is reconnected. ([#1041](https://github.com/handlemotion/dorks/pull/1041))

- **Builds rebuild after every lockfile change** <!-- headline: Fresher builds -->

  A build now rebuilds about ten minutes after each merged pull request that changes a lockfile or toolchain file, where before it rebuilt at most once a day. While it waits, its status says Updating soon; Out of date now means the automatic rebuild is off or failed. ([#1027](https://github.com/handlemotion/dorks/pull/1027))

- **Dorks keep it short when they start a worker**

  When a dork starts a worker, its reply is now just the model and effort, like "On it, Opus 5.5 at high." Longer replies get sent back to be cut, and dorks aim for about 20 words a message instead of running up against the 30-word limit. ([#1039](https://github.com/handlemotion/dorks/pull/1039))

- **Dorks react to your message instead of replying "On it"**

  When you hand a dork something for a worker or just say thanks, it puts a reaction on your message and stays quiet. Text replies are kept for answers, results and questions. ([#1035](https://github.com/handlemotion/dorks/pull/1035))

- **Dorks tell you when a worker goes off plan**

  When a worker reports a problem it caused, like deploying to production without a pull request, your dork now tells you once and says what it did about it. Before, it sometimes sent the worker back and said nothing to you. ([#1040](https://github.com/handlemotion/dorks/pull/1040))

- **Images sent together line up at one height** <!-- headline: Image albums -->

  When a message has several images, each one keeps its shape and they all sit at the same height. Nothing gets cropped or runs off the edge, and when there are too many for one line the rest wrap onto the next. Scrolling the chat with a trackpad no longer stops while the pointer is over an image. ([#1037](https://github.com/handlemotion/dorks/pull/1037))

- **Sent messages keep their colour and show checks on hover** <!-- headline: Read checks -->

  A message you send shows in its normal colour right away, never greyed while it goes. Hover it to see its status next to the time: a clock until the server has it, one check once it does, and two checks once the agent has read it. On iPhone the same icon sits next to the time in the long-press menu. A message that fails still shows Not Sent with Retry and Delete. ([#1028](https://github.com/handlemotion/dorks/pull/1028))

## 0.57.1

Removing dorks & Sleeping dorks

### Fixes and polish

- **You can mark done or delete a dork while you have others** <!-- headline: Removing dorks -->

  Mark done and Delete refused any dork with "You need at least one dork", even when you had several. Now only your last dork stays, and when you remove your primary dork, your oldest other dork becomes primary. ([#1025](https://github.com/handlemotion/dorks/pull/1025))

- **Sleeping dorks keep their own colour** <!-- headline: Sleeping dorks -->

  A dork that's asleep now shows its own colour and an open-eyed face in the sidebar, the profile balls, chat avatars and pickers, so you can tell sleeping dorks apart. The grey sleeping face shows only at the top of the dork's Details panel. ([#1024](https://github.com/handlemotion/dorks/pull/1024))

## 0.57.0

Bird dorks, Switch dork models & Fresher faces

### New

- **Every account starts with a dork named after a bird** <!-- headline: Bird dorks -->

  New accounts get a dork right away, named after a bird like Wren or Finch, with its own face. The Personal profile is gone, so your old sessions now sit under your main dork, and your last dork can't be deleted or archived. ([#1018](https://github.com/handlemotion/dorks/pull/1018))

- **Pick any connected model for a dork, from any provider** <!-- headline: Switch dork models -->

  The Model picker in a dork's Details and the model button in its chat now switch to any model you have connected. A model from the same provider takes over on the next turn. One from another provider, like Gemini on a Claude dork, starts there on the next message with a short note of your standing instructions and the recent conversation. Until then a line under the picker says the switch is coming, and a provider you haven't connected shows Connect instead of greyed models. ([#1023](https://github.com/handlemotion/dorks/pull/1023))

### Fixes and polish

- **The dice in New dork roll a different face every time** <!-- headline: Fresher faces -->

  Each roll now picks any colour except the one on show, leaning toward colours your dorks wear least, and changes the glasses, eyes or mood too. Before, it could flip between the same two colours with a face that barely changed. ([#1021](https://github.com/handlemotion/dorks/pull/1021))

- **Enter sends right away again while the agent works** <!-- headline: Enter sends now -->

  While an agent is working, Enter puts your message straight into its running turn, so it reads it right away. ⌥ Enter (Alt Enter) queues the message for after the turn, and so does ⌘ Enter when the message mentions no one. ([#1022](https://github.com/handlemotion/dorks/pull/1022))

- **A new account's first dork shows its colour from the start**

  The dork you get when you sign up now looks awake, in its own colour, instead of a grey sleeping face. Dorks still turn grey when they go to sleep after working. ([#1020](https://github.com/handlemotion/dorks/pull/1020))

- **Dorks reopens on the dork and chat you had open** <!-- headline: Reopen last dork -->

  After a restart or an update, the app opens on the dork you picked in the sidebar and the chat you had open in it, remembered for each account and organization. The iPhone app reopens on your last dork too. If that dork was archived or deleted, you land on the usual start page. ([#1017](https://github.com/handlemotion/dorks/pull/1017))

## 0.56.1

Release titles

### Fixes and polish

- **Release titles name every feature, not just labelled ones** <!-- headline: Release titles -->

  A change with no short label now gets one made from its title, and new features that people use come before fixes and release tooling in the title. ([#1013](https://github.com/handlemotion/dorks/pull/1013))

## 0.56.0

Short release titles

### New

- **Mention a worker or dork with @ to send your message to it**

  Type @ in any chat to pick a worker or dork from a small menu at the cursor. The mention shows as a chip in your text, and while your draft has one, a second button sends the message to that chat (⌘↵). With no mention there is only Send. ([#1012](https://github.com/handlemotion/dorks/pull/1012))

- **Release titles name the highlights** <!-- headline: Short release titles -->

  Each release is now named after its top two or three new features, like "Composer updates, dictation on Teams & dork profiles", instead of one long change title. Fixes only name a release when nothing new shipped. ([#1009](https://github.com/handlemotion/dorks/pull/1009))

### Fixes and polish

- **The help menu opens again instead of crashing the app**

  Clicking ? at the foot of the sidebar showed "Something went wrong!" and took the whole window with it. Now it opens with the running version at the bottom, and a menu, popover or dialog that breaks closes on its own while the rest of the app keeps working. ([#1011](https://github.com/handlemotion/dorks/pull/1011))

- **Subagents stop showing as running after they end**

  A subagent cut off by a Stop or a restart used to stay in the chat as running, with its timer still counting. It now ends with its turn or its agent, so the status line lists only subagents that are really at work. ([#1006](https://github.com/handlemotion/dorks/pull/1006))

## 0.55.0

Composer updates, dictation on Teams & dork profiles

### New

- **Send a message to a worker or a dork from the composer** <!-- headline: Composer updates -->

  The composer now has one row of buttons under the text: attach, the model, the mic, and Send. In a dork's chat, Send to worker (⌘↵) starts a new worker under that dork with your text. In a worker's chat, Send to <dork> passes your text to its dork. While the agent works, Enter queues your message, and ⌥↵ sends it right away. The line under the composer with the machine, model and usage is gone. ([#1004](https://github.com/handlemotion/dorks/pull/1004))

- **Dictation is included with Dorks Teams** <!-- headline: dictation on Teams -->

  On a Teams workspace the mic works without a key. Settings › Connections says what your recordings run on: your plan, your own Google API key, or nothing yet. Your own key still works on any plan and is used first when you have saved one. ([#997](https://github.com/handlemotion/dorks/pull/997))

- **Switch between dorks like browser profiles** <!-- headline: dork profiles -->

  The sidebar's foot now holds your account, a row of small balls for your personal profile and each dork, and a help button. Click one (or press Control and a number on a Mac, Alt elsewhere) to see that dork's workers, and the picked dork's chat sits at the top of the sidebar. ([#1003](https://github.com/handlemotion/dorks/pull/1003))

### Fixes and polish

- **A worker whose turn dies restarts it, or says why it stopped**

  A worker that ran out of memory or lost its agent in the middle of a turn used to show as sleeping, with no message and no report to its coordinator. It now restarts the agent and carries on, up to twice. If that fails, the chat, the sidebar and the coordinator's report give the reason, such as "ran out of memory during a typecheck", and the next message starts it again. ([#1005](https://github.com/handlemotion/dorks/pull/1005))

- **Dictation without a key uses your browser's speech recognition**

  With no Teams plan and no Google API key, the mic now uses the speech recognition built into the browser, with the same live text, Cancel and Accept. Chrome, Edge and Safari have one. Firefox does not, and the Mac app does not use its own yet, so there the mic opens the Connect dialog as before. ([#1000](https://github.com/handlemotion/dorks/pull/1000))

- **Messages reach the server about four times faster**

  A sent message is confirmed in about a quarter of the time it took. Sending to a sleeping worker is just as quick: the message is accepted right away and the worker picks it up once it is awake. ([#996](https://github.com/handlemotion/dorks/pull/996))

- **Worker reports have room around them in a thread**

  The folded line for a worker's report or note now sits as far from the messages around it as two separate turns do, so it no longer crowds the bubble above it or the message box below. ([#1002](https://github.com/handlemotion/dorks/pull/1002))

- **Cloud workers say Ubuntu and show their size in one line**

  The cloud option now reads "Ubuntu" with the orange Ubuntu logo wherever it used to say Linux, since these sandboxes run Ubuntu. A worker's header no longer has a separate Machine line: its size ("Small 4 GB", or "Growing to 8 GB…" during a resize) follows the cost in the stats line, and hovering it shows the time and cost on each size and any resizes. ([#999](https://github.com/handlemotion/dorks/pull/999))

- **Several worker reports in a row are one line**

  When workers report one after another, a dork's thread now shows a single folded line with their faces, such as "5 reports from Fix E2E failure… and Hide Pages module", where each report used to take a row of its own. Open it to read each report by worker. It turns amber and says "1 needs you" while a worker in it waits on you. ([#994](https://github.com/handlemotion/dorks/pull/994))

## 0.54.0

Workers, pull requests and links sit inside the sentence

### New

- **Workers, pull requests and links sit inside the sentence**

  A dork now names a worker in its own words, with the worker's face and title in the line, and a worker's report is one folded line you can open instead of a card. Pull requests show the GitHub mark and their number, other links show the site's icon, and links are no longer blue and underlined. ([#989](https://github.com/handlemotion/dorks/pull/989))

### Fixes and polish

- **A Mac worker that cannot start says why**

  When Namespace turns down a Mac worker, the chat now shows the reason and what to do about it, where it used to stay on Booting macOS. Settings, Connections, Mac Workers shows the command that makes a token with the access a Mac worker needs, and a dork hears about it when a worker it started could not start. ([#990](https://github.com/handlemotion/dorks/pull/990))

- **Merge cards follow the pull request**

  A merge card in the chat now changes when its pull request does: it reads "#42 merged" or "closed" once that happens anywhere, including on GitHub, on another device or by a worker, and Merge is disabled with the reason when the pull request has a conflict, failing checks or new commits. Not now folds the card away and you can reopen it, and an older card for the same pull request stops asking once a newer one appears. ([#991](https://github.com/handlemotion/dorks/pull/991))

## 0.53.0

Dictate a prompt instead of typing it

### New

- **Dictate a prompt instead of typing it**

  Press the mic in a composer, or ⇧⌘D, and your words appear in the field as you speak, with a live waveform under them. The check keeps the text so you can edit it before sending, and the X puts back what was there. It runs on your own Google API key, which you connect once in Settings › Connections under Dictation. ([#983](https://github.com/handlemotion/dorks/pull/983))

- **Dorks send fewer and shorter messages**

  A dork now answers a small instruction with a few words, and tells you about a goal once, when it is done, has failed or needs you. Replies are capped at about 30 words and leave out status you can already see in the app. ([#982](https://github.com/handlemotion/dorks/pull/982))

- **Workers move to a bigger machine when memory runs short**

  A worker on a small build could run out of memory during an install or a test run and lose its turn. Its machine now grows one size when memory runs short, the chat shows "Growing this machine to 8 GB…" while the turn waits and then carries on, and each build has a Grow on Demand switch with a Largest Size under Machine. ([#987](https://github.com/handlemotion/dorks/pull/987))

### Fixes and polish

- **Link cards sit under a dork's message and images scroll sideways**

  A link a dork shares now shows as its own card under the message, where it used to be drawn inside the grey bubble. Several images in a row sit side by side in one row you scroll sideways, so a set of screenshots no longer fills the whole thread. ([#980](https://github.com/handlemotion/dorks/pull/980))

- **A worker's tokens and cost count up while it works**

  The line under a worker's title used to stay at "0 tokens · $0.00" until its first turn ended, which can take twenty minutes. It now updates every few seconds while Claude Code, Codex or Antigravity works, and the cost shown mid-turn for Claude is an estimate at list prices until the turn ends. A long first message used as a title is now cut at a whole word with an ellipsis. ([#978](https://github.com/handlemotion/dorks/pull/978))

- **Merge stack is green only when the whole stack can merge**

  The merge button in a worker's pull request tab reads every pull request in the stack. When one has a conflict or failing checks, the button turns grey, a line under it names that pull request and the reason, and Resolve conflicts or Fix checks asks the worker to fix it. The merge card in chat follows the same rule, and a worker keeps being told about a conflict on its pull request until it has heard it. ([#981](https://github.com/handlemotion/dorks/pull/981))

## 0.52.0

Connect Namespace and Run Cloud from your Mac

### New

- **Connect Namespace and Run Cloud from your Mac**

  Settings › Connections has a Connect from your Mac button, and a dork can start the same flow for you. Your Mac installs the Namespace CLI if needed, you approve the sign-in in the browser, and the token is saved to Settings without passing through the chat. ([#972](https://github.com/handlemotion/dorks/pull/972))

- **Dorks do setup on your Mac for you**

  When your Dorks app is connected, a dork now starts a worker on your own Mac for steps like installing a command-line tool or running a login, instead of handing you commands to paste. You only approve in the browser when a sign-in asks. ([#971](https://github.com/handlemotion/dorks/pull/971))

- **Coordinators can create a new GitHub repository for you**

  When a project has no repository yet, a coordinator asks you once (name, owner and private or public) and then creates it as you and starts a worker in it. Creating repositories needs the Dorks GitHub App's Administration permission, which the owner approves once in GitHub. ([#968](https://github.com/handlemotion/dorks/pull/968))

### Fixes and polish

- **Dorks group small related asks into one worker**

  A dork used to start a worker for every new request, so five small changes to one screen became five workers and five pull requests. It now sends related asks to the worker already on that area, starts a new one for independent or large work, and answers plain questions itself. ([#976](https://github.com/handlemotion/dorks/pull/976))

- **New session keeps its options clear of a long prompt**

  The Dork, build, model and Attach options on the New session page used to move up against the last line once the prompt passed two lines. They now sit the same distance below the text at every length. ([#974](https://github.com/handlemotion/dorks/pull/974))

- **The panel beside a worker chat opens narrower**

  The panel with PRs, Progress, Artifacts, Changes, Files and Computer now opens about 15% narrower, so the chat beside it has more room. A width you set by dragging stays as it is. A running worker's time also keeps counting when you message it mid-turn or when an event woke it. ([#975](https://github.com/handlemotion/dorks/pull/975))

- **A dork tells you when your Mac app is too old to connect**

  Starting a Namespace or Run Cloud connection from a Mac whose Dorks app is older than 0.52.0 used to fail with "Not available from here". The dork and Settings › Connections now say that the app needs an update, or that the version is not out yet. ([#977](https://github.com/handlemotion/dorks/pull/977))

- **Code blocks and cards sit as close as chat bubbles**

  Code blocks, link cards and worker cards in a chat now use the same gap as the bubbles around them. A starting worker also shows its full time, tokens and cost line from the first second, with the time ticking up, and its first message appears right away. ([#970](https://github.com/handlemotion/dorks/pull/970))

## 0.51.1

Coordinators start a new worker for each new task

### Fixes and polish

- **Coordinators start a new worker for each new task**

  A coordinator now gives new work to a fresh worker instead of piling it onto one that has already run long, and keeps follow-ups on the same task with the worker that has them. A fresh worker starts with a small conversation, so each step costs far less of your usage. ([#962](https://github.com/handlemotion/dorks/pull/962))

- **Search helpers run on Haiku, editing helpers on Sonnet**

  When a worker hands a search or read-only job to a helper agent, that helper now runs on Haiku, and planning helpers on Sonnet. Helpers that edit use Sonnet when the worker runs on Opus or Fable. Search work costs about a fifth of what it did on Opus. ([#961](https://github.com/handlemotion/dorks/pull/961))

- **Workers default to medium effort and Sonnet helpers**

  New model guides now give Opus, Sol and Neon medium effort, with high kept for hard or vague tasks, and a worker's picker lists medium first. When a worker runs on Opus or Fable, the helper agents it starts run on Sonnet. Both cut how fast Claude and Antigravity limits run out. ([#958](https://github.com/handlemotion/dorks/pull/958))

- **iOS simulators for Linux workers now run on Run Cloud**

  Linux workers lease their iPhone or iPad simulator from your Run Cloud account instead of Limrun. It costs $0.02 an active minute, with $15 a month free once a card is on file. Paste a Run Cloud API key under Settings, Connections, iOS Simulators. If you saved a Limrun key, connect again. ([#963](https://github.com/handlemotion/dorks/pull/963))

- **Workers record every time a check sends them back**

  Each time the end-of-turn checks send a worker back, the box now writes one line with the check's name. That lets us count which checks cost the most usage and make those cheaper first. ([#959](https://github.com/handlemotion/dorks/pull/959))

## 0.51.0

Linux workers can try your iOS app on a simulator

### New

- **Linux workers can try your iOS app on a simulator**

  Connect a Limrun key in Settings, Connections and a Linux worker can borrow an iPhone simulator to install a build, tap through it and take screenshots. The usage menu shows the minutes your Mac workers and simulators used this month and what they cost. ([#954](https://github.com/handlemotion/dorks/pull/954))

- **Workers can run on a Mac with Xcode**

  New session now offers Linux, Mac and Local. A Mac worker gets a macOS machine with Xcode on your own Namespace account, which you connect in Settings, Connections, and you can watch it on the Computer tab. ([#954](https://github.com/handlemotion/dorks/pull/954))

- **Dorks pick each worker's model from your own model guide**

  Settings › Models shows your subscriptions and one text box where you write which models to use for what, such as "Opus for code, Fable for polish, Astra for review, no max reasoning". Dorks follow it when they start workers, rules like "Claude writes all code" hold even when only Codex is connected, and each worker shows its model by name, like Sol 6.2 · High. ([#937](https://github.com/handlemotion/dorks/pull/937))

- **Worker chats open on their title, with links in the top bar**

  The top bar shows the dork and the worker's title, with its pull request and any Sentry issue as small chips on the right. The chat starts with the title as a heading and a short line of time worked, tokens, cost and plan usage. It leaves out the status, which the worker's face already shows. ([#956](https://github.com/handlemotion/dorks/pull/956))

### Fixes and polish

- **Antigravity dorks spend less of your Gemini and Claude quota**

  Naming a new chat and shortening a long answer now run on the lightest Gemini model at its lowest thinking level. They used to run on the model you picked for the dork. ([#933](https://github.com/handlemotion/dorks/pull/933))

- **Cards in a chat line up with its messages**

  Ship, merge, build, question and verification cards now start at the same left edge as the messages and are never wider than them, so they no longer reach towards the outline on the left.

- **Spelling and autocorrect in every message field**

  The composer, replies, preview comments and feedback now check your spelling, fix typos as you type and capitalise sentences, on the web, in the Mac app (following the Mac's "Correct spelling automatically") and on iPhone. Fields for code, IDs, URLs and keys stay unchecked. ([#924](https://github.com/handlemotion/dorks/pull/924))

- **Usage beside the message box shows a percentage**

  The usage indicator next to the model menu now reads as a plain number, such as 31%, instead of a ring that looked like a loading spinner. Click it for the same usage details as before. ([#942](https://github.com/handlemotion/dorks/pull/942))

- **Long worker chats open with less stutter**

  A chat now draws its newest 30 messages when it opens and the older ones as you scroll up to them, so opening a long chat no longer holds up the window for as long. ([#941](https://github.com/handlemotion/dorks/pull/941))

- **Dorks can start workers on any model you have connected**

  A coordinator can now start a worker on Neon 4, a Codex model or Claude by naming it. If that model's subscription is not connected, the worker is refused with the models you can run, instead of quietly running on another one. ([#955](https://github.com/handlemotion/dorks/pull/955))

- **A dork's Details panel no longer lists pull requests**

  Your workers' pull requests reach you as ready-to-merge cards in the chat, so the list in the right panel is gone. The rest of Details is unchanged. ([#957](https://github.com/handlemotion/dorks/pull/957))

- **New dorks get a short name instead of your first message**

  A dork started without a name, from an automation or the API, is called something like Pip or Juno, never the prompt it was given. Highest Effort in Settings › Models now opens from its value, like the rows around it. ([#943](https://github.com/handlemotion/dorks/pull/943))

- **Empty screens show a grey dork face instead of an illustration**

  The isometric drawings in empty panels and pages are gone. A grey dork sleeps while there is nothing yet, looks sad when something failed, curious when a search finds nothing and calm when it waits on you to sign in or connect. ([#948](https://github.com/handlemotion/dorks/pull/948))

- **One setting for when all your dorks mark workers done**

  Mark done when idle is now in Settings › General and applies to every dork you have, instead of being set again on each one. If you had changed it on your dorks, the value they used most is kept. ([#957](https://github.com/handlemotion/dorks/pull/957))

- **A guide rule no longer stops work when its model isn't connected**

  If your model guide says "Claude writes all code" and only Codex is connected, dorks start the worker on the best model you do have and tell you once that Claude isn't connected. The worker's card shows the same line with a Connect link until you connect it. ([#953](https://github.com/handlemotion/dorks/pull/953))

- **Workers keep long command output out of their context**

  When a command prints more than 12,000 characters, a worker now sees the first 2 KB and reads the rest from a file as needed, so its later calls don't re-read the whole log. A task that reads twenty large files used about 64% less Claude usage in our benchmark. ([#947](https://github.com/handlemotion/dorks/pull/947))

- **New workers start with a shorter prompt**

  Each new worker now sends about 2,600 fewer tokens before it does any work. Dorks states each rule once and shows only the first 250 characters of each skill's description, which leaves more of your Claude usage for the work itself. ([#945](https://github.com/handlemotion/dorks/pull/945))

- **Find and switch models faster in the model picker**

  Search for a model or pick a provider's tab; a provider you haven't connected shows its models greyed out with a Connect button. Effort shows as segments for just the levels the model offers, with fast mode beside it, and a dork's Model setting uses the same picker. ([#923](https://github.com/handlemotion/dorks/pull/923))

- **New session is a page you write like an issue**

  Write the task on a large title line with details below, then set the dork, where it runs, the build, the model and attachments from the pills under it. Start or ⌘ Enter creates the worker, and the page shows one ball, the dork's face or your avatar, in place of the title bar and the ring of dorks. ([#926](https://github.com/handlemotion/dorks/pull/926))

- **A new session is named by its first line**

  A worker started from New session takes the title line as its name, so the details no longer run into it. The page also drops the loading spinner under the pills. ([#939](https://github.com/handlemotion/dorks/pull/939))

- **New session page opens without an error**

  The New session page could show "Something went wrong" while your dorks were still loading. It now opens normally. ([#940](https://github.com/handlemotion/dorks/pull/940))

- **New session is one field under the pills**

  The task is a single large field, with the dork, place, build and model pills above it and a paperclip below for images. Start sits at the top right of the page with its ⌘↵ shortcut, and the row of buttons at the bottom is gone. ([#946](https://github.com/handlemotion/dorks/pull/946))

- **New session puts the property pills under the prompt**

  The dork, where it runs, the repository and the model now sit below the task, with Attach as the last pill. In shortcut hints, ⌘ and ↵ are the same size as each other, a little smaller than the text beside them. ([#951](https://github.com/handlemotion/dorks/pull/951))

- **Older messages load as you scroll up, with the dork's face**

  Scrolling to the top of a chat loads earlier messages by itself, with a small pulsing face in place of the Load older button. What you were reading stays where it was when they arrive. ([#936](https://github.com/handlemotion/dorks/pull/936))

- **No iPhone notification for a dork chat you have open**

  While a dork's chat is open in front on your Mac or in the browser, its replies are not sent to your iPhone as notifications. ([#944](https://github.com/handlemotion/dorks/pull/944))

- **Linux and Mac show their own logos**

  The environment menu, the Machines settings and the usage menu now show Tux for Linux and the Apple logo for Mac. Local keeps the laptop. The environment menu is a plain list of Linux, Mac and Local, with no descriptions and no footer note. ([#957](https://github.com/handlemotion/dorks/pull/957))

- **Your own sessions stay in their build groups**

  The Done group now shows only under a dork, and worker faces in sidebar rows use thin 1px lines. On the desktop a worker chat's header drops its menu: right-click the worker's row for every action, including Copy and Send feedback. ([#927](https://github.com/handlemotion/dorks/pull/927))

- **Coordinators sleep through reports that need nothing from them**

  A worker that only answered PR comments, fixed CI or rebased no longer wakes its coordinator. The coordinator reads those reports the next time something does need it, and reports that arrive while it's busy are read together in one go. Each wake re-reads the coordinator's whole conversation, so this saves Claude usage on every crew. ([#949](https://github.com/handlemotion/dorks/pull/949))

- **A message you're sending shows dimmed until it arrives**

  While it is on its way, its text is grey as well as its bubble. Both take their normal colours once the message goes through. ([#932](https://github.com/handlemotion/dorks/pull/932))

- **The dork you pick stays picked when you open Builds or Plugins**

  Opening Builds, Plugins or New session, or reloading the app, keeps the dork you chose in the ball strip. Count badges are rounded squares with centred numbers, worker faces in the sidebar are sharp and use the row's text colour, loaders sit in the middle of their panel, and Attach on the New session page matches the other pills. ([#957](https://github.com/handlemotion/dorks/pull/957))

- **Working titles in the sidebar shimmer at their own pace**

  Each working chat's title now shimmers on its own beat instead of in step with every other row. The shimmer also takes far less work from the app, and it stops on rows scrolled out of view. ([#941](https://github.com/handlemotion/dorks/pull/941))

- **See how many tokens each turn used**

  A finished turn shows its token count next to "Worked for", and hovering it splits that into new, cached and output tokens with the price at API rates. This works for Claude Code workers and Pi dorks, and a worker's report to its coordinator says what its turn used. ([#935](https://github.com/handlemotion/dorks/pull/935))

- **What's new shows each release's full title**

  Release titles in the app's What's new menu wrap onto a second line instead of being cut off, and Full changelog opens the changelog on dorks.build, with every release's changes and why they matter. ([#928](https://github.com/handlemotion/dorks/pull/928))

- **A working chat left open uses far less of your processor**

  The status line and the faces in the sidebar now move without waking the app many times a second, so an open working chat costs about a tenth of what it did. Reaching the end of a long chat also no longer redraws the whole conversation. ([#952](https://github.com/handlemotion/dorks/pull/952))

## 0.50.0

Dorks are workspaces with their own Details panel

### New

- **Dorks are workspaces with their own Details panel**

  Pick a dork in the sidebar and New session starts workers in it, grouped by build and repository like your own sessions. A dork's chat and its Details now share one card, and finished sessions move to a Done group at the bottom. ([#916](https://github.com/handlemotion/dorks/pull/916))

- **Dorks mark finished workers done**

  A worker is marked done once every pull request it opened has merged or closed, or after a quiet day, so the sidebar lists only work in progress. Change the wait or turn it off under Finished Workers in the dork's Details. ([#921](https://github.com/handlemotion/dorks/pull/921))

- **Dorks choose where each worker runs**

  A dork can start a worker in the build that holds its repository, on your own Mac, or with no project. New session can also start a worker under a dork or with No project. ([#915](https://github.com/handlemotion/dorks/pull/915))

### Fixes and polish

- **A calmer Details panel for each dork**

  The title bar is gone. The dork's face sits in the middle with its name under it, and you click either to change it. Model and Usage are quiet rows: a menu, and a percentage with a thin bar. ([#920](https://github.com/handlemotion/dorks/pull/920))

- **A dork's face shows when it failed or fell asleep**

  The face turns red after a failure and grey while the dork sleeps, in the sidebar, the title, the Details panel and its messages alike. ([#922](https://github.com/handlemotion/dorks/pull/922))

- **Faces stay sharp at small sizes**

  Every line of a dork or worker face has the same weight, so glasses and closed eyes stay visible at 16px. Worker rows and status lines show the worker's face instead of the old stacked mark. ([#908](https://github.com/handlemotion/dorks/pull/908))

- **Loading shows the spinning dorks everywhere**

  Threads, lists, settings and panels show the five spinning dorks while they load instead of "Loading…" text or skeletons. They wait a moment first, so fast loads don't flash, and a thread's composer stays in place. ([#912](https://github.com/handlemotion/dorks/pull/912))

- **Long list items wrap under their text**

  In messages, the second line of a long bullet or numbered item starts under its words, not under the bullet. ([#913](https://github.com/handlemotion/dorks/pull/913))

- **⌘ Enter queues again right after you send**

  While the agent is starting, ⌘ Enter puts your next message in the queue above the composer until the turn ends, instead of steering the turn. Queued messages reach the agent in the order you wrote them. ([#914](https://github.com/handlemotion/dorks/pull/914))

- **Dorks attach workers to messages as cards**

  A dork can attach one of its workers to a message. The card shows the worker's face and live status, its repository, its pull request with CI and its last activity, and opens the worker's chat when you tap it. ([#919](https://github.com/handlemotion/dorks/pull/919))

## 0.49.0

The compact sidebar is back, with your dorks in a strip

### New

- **The compact sidebar is back, with your dorks in a strip**

  The org switcher, New session, Builds and Plugins sit at the top, then a strip of dork faces, then your sessions as compact rows grouped by build. Pick a dork to list its workers. Builds and Plugins open as full pages again. ([#907](https://github.com/handlemotion/dorks/pull/907))

## 0.48.0

Pick a dork in the sidebar to see its workers

### New

- **Pick a dork in the sidebar to see its workers**

  The dork balls are back at the top of the sidebar and work as tabs. No dork lists the sessions you started yourself, and a dork's ball lists its chat and the workers it started. ([#900](https://github.com/handlemotion/dorks/pull/900))

- **Workers are grouped by build and open as full chats**

  Each build and repository gets a group that folds shut, with + to start a worker there, and Customize sidebar picks which ones show. A dork's worker opens as a full chat in the main area instead of a card stacked on the dork. ([#901](https://github.com/handlemotion/dorks/pull/901))

### Fixes and polish

- **New dork explains what a dork does**

  A dork is a bot you message with a large piece of work: it plans it and runs workers to build it. The New dork dialog says so, a dork's ball says how many workers it runs, and an empty dork asks you to message it a goal. ([#902](https://github.com/handlemotion/dorks/pull/902))

- **Coordinators can see and forward their workers' screenshots**

  Screenshots in a worker's report reach its coordinator as images instead of "attached, but it could not be loaded", and the coordinator can pass them on to you. ([#888](https://github.com/handlemotion/dorks/pull/888))

- **Messages show as a bubble while they send**

  A message on its way appears as its own muted bubble with a light sheen and takes its colour once sent, instead of a "Sending…" label. On iPhone, pull down at the top of a chat to refresh it. ([#886](https://github.com/handlemotion/dorks/pull/886))

## 0.47.1

Team coordinators can use GitHub again

### Fixes and polish

- **Team coordinators can use GitHub again**

  A coordinator in a team reads and merges pull requests with the GitHub access of the member it runs for, as that member's workers do, instead of failing with "no GitHub token for gh". ([#877](https://github.com/handlemotion/dorks/pull/877))

- **A saved key works across its whole site**

  A key you let a dork use on dashboard.stripe.com now also works on api.stripe.com. Sites on shared domains such as github.io, vercel.app and workers.dev stay separate. ([#878](https://github.com/handlemotion/dorks/pull/878))

## 0.47.0

### Minor Changes

- [#853](https://github.com/handlemotion/dorks/pull/853) [`6f3d226`](https://github.com/handlemotion/dorks/commit/6f3d226db63f7aad4fa3492102ca53c01cf2722b) Thanks [@handlemotion](https://github.com/handlemotion)! - The Computer tab now shows a cloud worker's screen live. Codex and OpenCode workers can use logins and keys from the vault, and a dork can use vault keys in its own web requests and hand a task that needs a real computer to a worker. Every use still asks you first, and the value never shows in the chat.

- [#844](https://github.com/handlemotion/dorks/pull/844) [`38947c6`](https://github.com/handlemotion/dorks/commit/38947c6bbf83049c27730995d03828a86a62fe23) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks can share links as cards: a PR, a deploy or a doc shows in the chat with its page's title, description, image and domain instead of a bare URL. A page Dorks cannot read (private, or on the dork's own box) still shows as a card with the link's text and domain.

- [#848](https://github.com/handlemotion/dorks/pull/848) [`838729c`](https://github.com/handlemotion/dorks/commit/838729cad9e014a3722770190dd2b33329661f04) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks now know your local time and time zone with every message, so "tonight" or "tomorrow" means yours, and a dork asks where you are when a question needs it.

- [#870](https://github.com/handlemotion/dorks/pull/870) [`91aaaf2`](https://github.com/handlemotion/dorks/commit/91aaaf2515cef74f5b9dfcd20d890caff2015aeb) Thanks [@handlemotion](https://github.com/handlemotion)! - Codex, OpenCode and dork workers can now ask you for a login or key on a form, as Claude Code workers do. A dork sends a key only to the sites named on the card you allowed, and a key never reaches Codex or OpenCode in what their tools print back.

### Patch Changes

- [#850](https://github.com/handlemotion/dorks/pull/850) [`97428cf`](https://github.com/handlemotion/dorks/commit/97428cff18a7f8b83803b478d73f8a4d9888128c) Thanks [@handlemotion](https://github.com/handlemotion)! - Sending a message is instant: it shows in the chat and the box empties the moment you send, attached images show while they upload, and the agent shows as starting at once. A message that could not be sent stays in the chat with Retry and Delete.

- [#852](https://github.com/handlemotion/dorks/pull/852) [`810c608`](https://github.com/handlemotion/dorks/commit/810c608565b8900bab0b8dd989b7010ef9aea50b) Thanks [@handlemotion](https://github.com/handlemotion)! - The ship card shows what shipped: after a merged PR goes live, the agent's screenshot of the live page appears under its verify note, and opens in the image viewer.

- [#856](https://github.com/handlemotion/dorks/pull/856) [`958f0ad`](https://github.com/handlemotion/dorks/commit/958f0ad42858d0f0823f98f4a7e6ca825f83c0e1) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks starts with less code: settings pages load when you open Settings, and the iPhone thread no longer carries the desktop's sidebar, connection screen or image lightbox.

- [#869](https://github.com/handlemotion/dorks/pull/869) [`5a2dce7`](https://github.com/handlemotion/dorks/commit/5a2dce7b6646f98242c2ff6bad7797d25397808f) Thanks [@handlemotion](https://github.com/handlemotion)! - Nothing in a chat is wider than the chat any more. The Merge / Not now card, the computer-access card and the other cards stay inside the thread on iPhone, with long PR titles, repository names, links and words. Code blocks and tables scroll sideways inside their own frame.

## 0.46.0

### Minor Changes

- [#820](https://github.com/handlemotion/dorks/pull/820) [`d975fec`](https://github.com/handlemotion/dorks/commit/d975fec6ec3a812a2459ee06b044ac6e6cc05417) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks now think with your own model. A new dork asks you to connect one in its chat: paste an Anthropic, xAI or Gemini API key, or sign in with OpenRouter. It's billed to your own account, and the dork never sees the key. Anything you sent before connecting is answered once you do.

- [#819](https://github.com/handlemotion/dorks/pull/819) [`1325007`](https://github.com/handlemotion/dorks/commit/1325007184af6f3aef8853997eeda51b82ef837e) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork sets itself up from chat: ask it to change its name, face, colour, model or effort, keep standing instructions, install a skill or connect an MCP server, and it does it. Model changes, skills and MCP servers ask first on a card with Allow once, Always allow and Deny. Every change shows under Setup in the dork's Details.

- [#817](https://github.com/handlemotion/dorks/pull/817) [`4e96c4b`](https://github.com/handlemotion/dorks/commit/4e96c4b727e8a594e692270b1791782f8cd2b0c8) Thanks [@handlemotion](https://github.com/handlemotion)! - Home now opens your primary dork's thread. The first time you open Dorks, it asks you to name your dork and pick its face, and asks only for what that dork needs to start: GitHub waits until a worker needs it. The sidebar lists only your dorks, with your primary first; right-click a dork and choose Make primary to change it. Coding workers are on the new Workers page, which also has New coding worker.

- [#829](https://github.com/handlemotion/dorks/pull/829) [`dfc6186`](https://github.com/handlemotion/dorks/commit/dfc618661e47b4b014e860568a674f8e88b84192) Thanks [@handlemotion](https://github.com/handlemotion)! - Claude Code workers always sign in with their member's own Claude subscription: a team no longer shares one token, and a worker without one asks for it in its chat with a card. Codex in the cloud is off until OpenAI approves Sign in with ChatGPT for hosted apps; Codex still runs as a local worker on your Mac.

- [#816](https://github.com/handlemotion/dorks/pull/816) [`7ee04ad`](https://github.com/handlemotion/dorks/commit/7ee04ad11e21f661bf2d3e42f39d096699be5502) Thanks [@handlemotion](https://github.com/handlemotion)! - Each person now has one primary dork per workspace: your first dork becomes it, and the app opens it first. You can have up to 10 more dorks for separate jobs. The app and docs now say "dork" where they used to say "nerd", and the File menu's New Nerd is now New Dork.

- [#815](https://github.com/handlemotion/dorks/pull/815) [`f7222f8`](https://github.com/handlemotion/dorks/commit/f7222f85dadeea0bd46bd7e77db8a42a218efd13) Thanks [@handlemotion](https://github.com/handlemotion)! - Automations are now routines that belong to a dork. Ask a dork for a reminder or a regular check and it suggests a routine with a card: tap Add to turn it on or Dismiss to drop it. Each dork's Details lists its routines, where you can pause, resume or delete them, and the dork changes them when you ask in chat. The Automations settings page is gone; your existing automations moved to your first dork, unchanged. A dork's routines pause after two weeks without a word from you, and it sends at most a few unprompted messages a day.

- [#827](https://github.com/handlemotion/dorks/pull/827) [`c5f0e60`](https://github.com/handlemotion/dorks/commit/c5f0e60a4cf2c209e3e3ef40453935c75cbdc015) Thanks [@handlemotion](https://github.com/handlemotion)! - When your dork can't start a worker because Boat or GitHub isn't connected, its thread shows a card to connect it right there.

### Patch Changes

- [#826](https://github.com/handlemotion/dorks/pull/826) [`6c4ac27`](https://github.com/handlemotion/dorks/commit/6c4ac274b8d892ec40666e6c2dca4f939ef5ecfc) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork now does lookups, research, questions about a repository's code and write-ups itself, in its thread, instead of starting a worker: it reads the web and a repository, sends invisible research helpers, and shows a document it wrote as a card you can open. Workers are only for changes that end in a pull request.

- [#813](https://github.com/handlemotion/dorks/pull/813) [`02b6a4c`](https://github.com/handlemotion/dorks/commit/02b6a4cada84e825d99cc0a954ddb6a63bb09db1) Thanks [@handlemotion](https://github.com/handlemotion)! - Sign-in shows the dork face from the app icon instead of the old mark, on dorks.build (sign-in, onboarding, header, 404 and favicon) and in the app. Loading screens show five dorks chasing round a circle instead of "Connecting…" or a spinner.

- [#823](https://github.com/handlemotion/dorks/pull/823) [`9daaf6f`](https://github.com/handlemotion/dorks/commit/9daaf6f8ff25b85ff8c89591daadcd3ba9e1c7a9) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork on Claude Code answers as its own name again, not "I'm Claude, actually": the bridge sends its standing guidance as one system prompt addition, because Claude Code keeps only the last one when given several. A connection a dork adds keeps a token in its URL sealed, and its secret references are filled in before they are saved.

- [#804](https://github.com/handlemotion/dorks/pull/804) [`b484186`](https://github.com/handlemotion/dorks/commit/b484186cef748ed06e4c58b472dc744323f1661c) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork now introduces itself by its own name, as a dork you text, instead of as Claude Code or a coding agent.

- [#811](https://github.com/handlemotion/dorks/pull/811) [`8ec387f`](https://github.com/handlemotion/dorks/commit/8ec387f6fcbe3149eebb9dd40469ead8befcaed0) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's thread is shorter. A message the dork had to cut now shows only in its cut form, the dork's notes to itself between steps no longer show as messages, and a dork replies in one short message with the answer first, staying quiet when nothing has changed.

- [#810](https://github.com/handlemotion/dorks/pull/810) [`2eee14e`](https://github.com/handlemotion/dorks/commit/2eee14e58ad250598498dd4ddb4b22c03ad278fb) Thanks [@handlemotion](https://github.com/handlemotion)! - New dorks and workers start on Claude Opus 5.5 when you don't pick a model, and a dork's always-on brain runs on Opus 5.5 instead of Haiku. A model you pick is kept as before.

- [#828](https://github.com/handlemotion/dorks/pull/828) [`f67b739`](https://github.com/handlemotion/dorks/commit/f67b739f65936551a0af90f2f4a613e573ce88f0) Thanks [@handlemotion](https://github.com/handlemotion)! - Lighter type: message headings and bold text use medium weight at modest sizes. A worker's card no longer repeats "Done" in its line, and names have no status label under them unless the worker needs you or failed.

## 0.45.1

### Patch Changes

- [#791](https://github.com/handlemotion/dorks/pull/791) [`1e50372`](https://github.com/handlemotion/dorks/commit/1e5037232c16b7cbd1e6f40c29550426491d3f0d) Thanks [@handlemotion](https://github.com/handlemotion)! - Tables and code blocks in a dork's message show as their own rows under its bubbles, the way images do, instead of inside a bubble.

- [#797](https://github.com/handlemotion/dorks/pull/797) [`a390bae`](https://github.com/handlemotion/dorks/commit/a390bae62ee5d0705f8b87fe00fb7ab943d864c8) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork can offer a next step or a fixed choice as a card in its thread, and tapping a button sends that answer as your message.

- [#796](https://github.com/handlemotion/dorks/pull/796) [`5f9746f`](https://github.com/handlemotion/dorks/commit/5f9746f075caa3300d160095cd1e58e3d20151ef) Thanks [@handlemotion](https://github.com/handlemotion)! - Your messages in a dork's thread take a deep shade of that dork's colour.

- [#795](https://github.com/handlemotion/dorks/pull/795) [`1d2eb79`](https://github.com/handlemotion/dorks/commit/1d2eb79665b4eacae3e40eb868723dd9f82e68e6) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's thread is always a dork's: on the phone too it shows its messages and typing dots, never the coding transcript or "Dork is working", and its composer says "Message <name>" while it works. Coding sessions of their own wear their face without the ball in the sidebar and the Workers list, like a dork's workers.

- [#798](https://github.com/handlemotion/dorks/pull/798) [`cc10f97`](https://github.com/handlemotion/dorks/commit/cc10f97211060fc296598605a2e2e428b718f542) Thanks [@handlemotion](https://github.com/handlemotion)! - Where a team offers Pi, New dork can start a dork whose brain runs on Pi, and Stop now stops a Pi dork's reply.

## 0.45.0

### Minor Changes

- [#780](https://github.com/handlemotion/dorks/pull/780) [`7e1106b`](https://github.com/handlemotion/dorks/commit/7e1106b2958a1dc59f7c5a0b5ea4295a271358fb) Thanks [@handlemotion](https://github.com/handlemotion)! - The app is nested again: the window is the off white in light (the dark base in dark), and a dork's thread and its details are cards on it, solid white in light and a raised dark in dark, with a hairline and a soft shadow. Nothing is white in dark mode any more: your messages in a coding session are now a raised dark chip.

### Patch Changes

- [#790](https://github.com/handlemotion/dorks/pull/790) [`5246112`](https://github.com/handlemotion/dorks/commit/524611250dcea435a5f85647b261188ac3a67a98) Thanks [@handlemotion](https://github.com/handlemotion)! - Dark mode: the raised surface is darker (a small step above the page frame) and your messages are a deeper, less saturated wine. Light mode is unchanged.

- [#784](https://github.com/handlemotion/dorks/pull/784) [`943d619`](https://github.com/handlemotion/dorks/commit/943d6197a007ea20087f23768d58d1b900dd35d0) Thanks [@handlemotion](https://github.com/handlemotion)! - New dorks start in a colour few of your other dorks wear, so the first few orbs no longer land on the same one by chance, and the dice always change the colour.

- [#786](https://github.com/handlemotion/dorks/pull/786) [`379d72f`](https://github.com/handlemotion/dorks/commit/379d72f3540534ccf7ff789f6fe2be1bd67630c3) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's details panel opens wider by default (about 500px instead of 420px), so a worker's chat and a pull request's tabs fit without dragging it. A width you have dragged it to is kept.

- [#789](https://github.com/handlemotion/dorks/pull/789) [`df7da35`](https://github.com/handlemotion/dorks/commit/df7da3563780b03ce30998f7e992163b1bb759b9) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's thread no longer has bands behind its header and composer: the messages scroll under the name pill at the top and the message box at the bottom, which are solid cards of their own, instead of being cut off at a hard edge.

- [#783](https://github.com/handlemotion/dorks/pull/783) [`0e91883`](https://github.com/handlemotion/dorks/commit/0e91883aed975c67a432e163639e632a04528120) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's thread header is now just its face and name in a white pill, without a status line. Another dork's note sits on the left like the other messages, with that dork's face in the rail beside the bubble, and the faces in the rail sit a little higher and further from their bubbles, level with the last line of text.

- [#788](https://github.com/handlemotion/dorks/pull/788) [`e87c431`](https://github.com/handlemotion/dorks/commit/e87c431a60de58ce0a1a05470fd2106d9f73e589) Thanks [@handlemotion](https://github.com/handlemotion)! - Worker faces now fill their box and centre on their row in lists, tabs and bars, with an even 8px gap to the title, and the asleep face is drawn in full. In a worker's own tab the bar's last button goes back to the Workers list instead of closing the tab; only the tab's X closes it.

- [#785](https://github.com/handlemotion/dorks/pull/785) [`7ea8eb9`](https://github.com/handlemotion/dorks/commit/7ea8eb9d3f9161f7afde3ceb3eb06745141e420d) Thanks [@handlemotion](https://github.com/handlemotion)! - A worker opened full width now sits on its dork's card, like stacked drawers: it slides in from the right, a thin strip of the dork's card stays visible on its left, and clicking that strip goes back to the dork.

## 0.44.0

### Minor Changes

- [#775](https://github.com/handlemotion/dorks/pull/775) [`2ac3bf8`](https://github.com/handlemotion/dorks/commit/2ac3bf83cc01d44a576e5a338e0c02d01de83608) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's name, face and status ("6 workers working") now sit centred at the top of its chat, whether its details are open or hidden, instead of at the top of the details panel. The panel's top row is now its tabs, with the hide button at the right end.

- [#762](https://github.com/handlemotion/dorks/pull/762) [`bcc36e8`](https://github.com/handlemotion/dorks/commit/bcc36e8ff9b7494db027a88e93a49e2d0343ec69) Thanks [@handlemotion](https://github.com/handlemotion)! - In a dork's chat your messages are now dark maroon bubbles with light text, and the dork's ball floats at the left beside the last bubble of each run of its messages. A fixed left rail always holds the ball's place, so the bubbles and the message box keep the same left edge whether or not a ball shows. Messages you send one after another sit close together as a run.

- [#770](https://github.com/handlemotion/dorks/pull/770) [`0ca537f`](https://github.com/handlemotion/dorks/commit/0ca537fca3d7a6e9b88c761fa11f9bbd10cc31ed) Thanks [@handlemotion](https://github.com/handlemotion)! - New dork asks only for a name and shows the face it will have, with a dice to roll another; that face is the one it keeps in the sidebar and its details. A dork's model can be chosen when it is created and changed under Runs on in its Details, and an unknown model is refused with the list to choose from.

- [#769](https://github.com/handlemotion/dorks/pull/769) [`e6fc4b9`](https://github.com/handlemotion/dorks/commit/e6fc4b9ae90704e08193b03c2798b35bf5a1f140) Thanks [@handlemotion](https://github.com/handlemotion)! - Sessions are now called workers everywhere you read the word: New worker, the Workers list and settings page, empty states, menus, and the guidance and tool descriptions your agents see.

- [#764](https://github.com/handlemotion/dorks/pull/764) [`5dc0534`](https://github.com/handlemotion/dorks/commit/5dc0534bde72707d7deaf626f8b386184cb125d6) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks is solid now, with no glass. The window, sidebar, page, menus, dialogs and the image viewer are plain solid white in light mode and solid dark in dark mode, with hairline borders and quiet grey highlights. Nothing blurs or shows the desktop behind it any more, and the Mac app no longer uses the translucent sidebar material.

### Patch Changes

- [#778](https://github.com/handlemotion/dorks/pull/778) [`1bd1a99`](https://github.com/handlemotion/dorks/commit/1bd1a9911de723b5a9a5f2949e5fed140e039486) Thanks [@handlemotion](https://github.com/handlemotion)! - The all-sessions page shows each dork on its ball and each worker as its face alone, the same avatars as the sidebar and the dork's details, instead of the grey stacked-bars mark.

- [#777](https://github.com/handlemotion/dorks/pull/777) [`f1cfab6`](https://github.com/handlemotion/dorks/commit/f1cfab64a01e0f8866098824dfa32d05c8322042) Thanks [@handlemotion](https://github.com/handlemotion)! - In a dork's chat, the card for a worker it started shows the worker's face alone, and another dork's note shows that dork's own face, in place of the old stacked-bars mark.

- [#771](https://github.com/handlemotion/dorks/pull/771) [`98505a3`](https://github.com/handlemotion/dorks/commit/98505a3ed619a1189d39afa470e73765bc37449f) Thanks [@handlemotion](https://github.com/handlemotion)! - In a dork's chat the icon beside its messages is now the dork's own face on its ball, the same one the sidebar shows, and a worker's thread shows its face alone. The face also appears beside the typing dots while the dork is working, and then not beside the message above them.

- [#767](https://github.com/handlemotion/dorks/pull/767) [`6369453`](https://github.com/handlemotion/dorks/commit/636945385f8830c007b5c7829b9d431381345b5b) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's workers now show their own face in the Workers lists and tabs, in place of the grey stacked-bars mark: the same face a dork wears, drawn alone in muted grey without the ball.

- [#779](https://github.com/handlemotion/dorks/pull/779) [`b72b6cd`](https://github.com/handlemotion/dorks/commit/b72b6cd5deac4a366f3d0ec42906b2aafa759e73) Thanks [@handlemotion](https://github.com/handlemotion)! - A worker now owns the PRs it opens. CI, reviews, comments, merges and deploys on them wake the worker, not the dork that started it: the dork only watches them and hears the outcome in the worker's report. Dorks no longer relay those events to their workers or post a message for each one.

## 0.43.0

### Minor Changes

- [#755](https://github.com/handlemotion/dorks/pull/755) [`6c11782`](https://github.com/handlemotion/dorks/commit/6c117821da692a5b75251ffbdeb85831528e2204) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's messages no longer flash in and vanish: everything it writes stays in its thread, an ack sent with its first step included, and a "(pass)" it is still typing never shows. A picture it sends is a message of its own. Only dorks that hand work to sessions read as chats; a session doing the work itself shows its full transcript again. The org switcher is as wide as its name, and Settings moved into its menu and the version menu, replacing the gear.

- [#751](https://github.com/handlemotion/dorks/pull/751) [`5367522`](https://github.com/handlemotion/dorks/commit/5367522754cef7d8223aa7a6a521fdced16a4dfd) Thanks [@handlemotion](https://github.com/handlemotion)! - The Mac app frosts the page: the grey under the page card and the dork details is now the same glass as the sidebar, so the card floats over it. The glass goes flat while Dorks is in the background, and reduced transparency keeps the solid grey.

### Patch Changes

- [#752](https://github.com/handlemotion/dorks/pull/752) [`345f3a1`](https://github.com/handlemotion/dorks/commit/345f3a1ecac1255fb4a19a42415e85d3843fafdf) Thanks [@handlemotion](https://github.com/handlemotion)! - Sleeping dorks all share one face, with eyes closed and looking down, on a solid grey ball. Only working dorks move now: the whole face sways and tilts, not just the eyes. Blinks are quicker and rarer. A dork's colours no longer shift when you hover its row.

- [#749](https://github.com/handlemotion/dorks/pull/749) [`012199c`](https://github.com/handlemotion/dorks/commit/012199c3af212b3e0ead5859d8f89e5df0af6c52) Thanks [@handlemotion](https://github.com/handlemotion)! - Progress names a message you sent with only an image "Image" (or "2 images"), so the agent's work after it no longer shows as "Without a message".

- [#753](https://github.com/handlemotion/dorks/pull/753) [`88117d8`](https://github.com/handlemotion/dorks/commit/88117d81044360594e33d2b12db99714f77a6f27) Thanks [@handlemotion](https://github.com/handlemotion)! - Standing jobs have their own limits (20 per dork, 200 per team) and no longer use up the team's 50 automations. Deleting a job no longer resets how often a dork may be woken in a day. A dork can no longer change or delete jobs you set up for it; it asks you instead. A job turn that ends with nothing to report no longer marks the chat unread.

## 0.42.0

### Minor Changes

- [#746](https://github.com/handlemotion/dorks/pull/746) [`343281f`](https://github.com/handlemotion/dorks/commit/343281f6c356a52d9e01f583a2bf406544286881) Thanks [@handlemotion](https://github.com/handlemotion)! - A new app icon and favicon: a lilac dork peeking up from the bottom of a deep indigo tile.

- [#747](https://github.com/handlemotion/dorks/pull/747) [`991ad95`](https://github.com/handlemotion/dorks/commit/991ad95d34575a0e5da309f6616f15082445079f) Thanks [@handlemotion](https://github.com/handlemotion)! - Dork faces wrap round their ball like it is a sphere, and some moods turn the face to look another way: focused looks down to one side, surprised looks up, calm looks off, sad looks down. Bare faces can also come in two new shapes: eyes high and tight over a lower smile, or eyes out on the sides with a small smile between them.

- [#742](https://github.com/handlemotion/dorks/pull/742) [`22b711a`](https://github.com/handlemotion/dorks/commit/22b711a8259953a8affd5f08f1802c984917edf0) Thanks [@handlemotion](https://github.com/handlemotion)! - Every dork now has its own face: a glowing orb in its own grainy gradient colours, with or without glasses, eyes close together or apart, and a resting mood, so you can tell your dorks apart at a glance. The face turns grey while the dork sleeps and red on an error, and its eyes read while it works. A finished turn you have not opened shows with a heavier title, and a dork waiting on you says Needs you. Sidebar rows no longer show pull requests.

- [#744](https://github.com/handlemotion/dorks/pull/744) [`2b8394e`](https://github.com/handlemotion/dorks/commit/2b8394e5c634aeda31c6447661494806e3613b91) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks are chats now. A dork's thread is message bubbles: what it says, short and split into separate messages, the cards that need you, and a card for each coding session it runs; its work stays out of sight. The + asks a name and what the dork is for and starts it at once. The composer is one row (attach, text, send). Beside the thread, a narrower panel opens on the dork's Details (its purpose, sessions, routines, model and usage), and each session opens there as its own tab with its full coding chat.

- [#740](https://github.com/handlemotion/dorks/pull/740) [`10ca73f`](https://github.com/handlemotion/dorks/commit/10ca73f16b2d80717fa3f35060d0f4b42f980f1f) Thanks [@handlemotion](https://github.com/handlemotion)! - The sidebar is now a list of your dorks, like a list of conversations: each row shows the dork's status in its picture, its name, when it last did something and its last words. Pin dorks and sort them into your own sections from a row's right-click menu. New dork is the + in the sidebar's title bar (right-click it for a nerd), the organization switcher sits at the bottom beside Settings, and Plugins, Builds and Automations moved into Settings.

- [#737](https://github.com/handlemotion/dorks/pull/737) [`e24e76d`](https://github.com/handlemotion/dorks/commit/e24e76d084c2bb22af7979cc7fc5ecfab824fec3) Thanks [@handlemotion](https://github.com/handlemotion)! - Add an encrypted vault for logins, secrets, cards and notes, at two levels: the team's and your own. Secure-input forms can save what you type to it. Agents can list it, and can use, save or delete items only after you allow it on a card in the chat, every time. Manage it in Settings › Vault.

- [#748](https://github.com/handlemotion/dorks/pull/748) [`b5b7a13`](https://github.com/handlemotion/dorks/commit/b5b7a1355215676e8e276123a8cd4e418dabb9db) Thanks [@handlemotion](https://github.com/handlemotion)! - Pages are a see-through card on the window's grey, with a dork's details beside its thread on the grey and no divider. Details drops "What it's for" and shows the provider's logo by the model, the model menu shows the provider's logo in colour, sessions opened in a dork's panel sit closer to its edges, and scrollbars are hidden everywhere.

- [#743](https://github.com/handlemotion/dorks/pull/743) [`1172b25`](https://github.com/handlemotion/dorks/commit/1172b25a5743e915ac40d891298294d46807fd0b) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks can keep standing jobs: an automation can wake an existing dork instead of starting a new session, and a dork can set up its own schedules and event watches, which show in its chat. When a job wakes it, the dork tells you only what is worth your attention.

### Patch Changes

- [#745](https://github.com/handlemotion/dorks/pull/745) [`466a6e8`](https://github.com/handlemotion/dorks/commit/466a6e867929ef50442a2296b1f9e0a38e3cd740) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's details panel sits on the sidebar's grey with white cards, opens on a status row with its tabs under it, and its rows share one height. Day and time lines in a thread have more room. A coding session's composer is one row, with where it runs, the model and usage in a bar under it. The sidebar's dork rows are rounder.

- [#746](https://github.com/handlemotion/dorks/pull/746) [`343281f`](https://github.com/handlemotion/dorks/commit/343281f6c356a52d9e01f583a2bf406544286881) Thanks [@handlemotion](https://github.com/handlemotion)! - Each dork face now has a short code (palette, glasses, eye gap, eye size and mood, like `I-022-H`) so faces can be named and sorted.

- [#746](https://github.com/handlemotion/dorks/pull/746) [`343281f`](https://github.com/handlemotion/dorks/commit/343281f6c356a52d9e01f583a2bf406544286881) Thanks [@handlemotion](https://github.com/handlemotion)! - Dork faces sit a little higher on their ball, which reads cleaner.

- [#747](https://github.com/handlemotion/dorks/pull/747) [`991ad95`](https://github.com/handlemotion/dorks/commit/991ad95d34575a0e5da309f6616f15082445079f) Thanks [@handlemotion](https://github.com/handlemotion)! - The app icon's dork is now orange-red, with a white face and its eyes closer together, on a deep plum tile. Its face sits a little under the surface, and the dork sits higher on the tile with its glow kept inside its edge.

- [#741](https://github.com/handlemotion/dorks/pull/741) [`0c8169d`](https://github.com/handlemotion/dorks/commit/0c8169d8e853d2103793af9b8cffb9b75298792b) Thanks [@handlemotion](https://github.com/handlemotion)! - Question cards stay open when you send a chat message instead of answering them, and the agent no longer takes that message as your answer.

- [#739](https://github.com/handlemotion/dorks/pull/739) [`320f3fa`](https://github.com/handlemotion/dorks/commit/320f3fabf2d28c68b1cdaada13645dbc8931f716) Thanks [@handlemotion](https://github.com/handlemotion)! - Vault hardening: values copied out of the vault can't be re-saved (no moving a personal item to the team vault), saves show what they replace and which value fills each field, deleting or changing an item takes it back from every session, members who leave lose their personal items, and secret references are no longer filled into subagent, web or to-do tools.

## 0.41.0

### Minor Changes

- [#733](https://github.com/handlemotion/dorks/pull/733) [`1d23c97`](https://github.com/handlemotion/dorks/commit/1d23c97e3a9a3dec570f20a876574e2e7763b84e) Thanks [@handlemotion](https://github.com/handlemotion)! - Stacks in a chat's pull requests are now GitHub's own stacks (`gh stack`), not guessed from branch names. A PR opened by hand on another PR's branch no longer shows as a stack or offers "Merge stack". Merging a stack marks every PR it merged as merged, and the PRs show as merging while GitHub finishes.

- [#734](https://github.com/handlemotion/dorks/pull/734) [`b370805`](https://github.com/handlemotion/dorks/commit/b370805fa13e8fe1db07b019475bc7480471d254) Thanks [@handlemotion](https://github.com/handlemotion)! - Agents stack dependent or conflicting PRs with `gh stack`: a PR opened on another PR's branch is refused with the stack command to use, a new PR or push that conflicts with another of the agent's open PRs is pointed out once, and the `gh stack` extension installs itself on machines that lack it.

## 0.40.0

### Minor Changes

- [#730](https://github.com/handlemotion/dorks/pull/730) [`2a2cdb9`](https://github.com/handlemotion/dorks/commit/2a2cdb92ed595f9fca43b1a45892510d14c4c6a2) Thanks [@handlemotion](https://github.com/handlemotion)! - Nerds in Dorks Cloud work as coordinators again: they start worker sessions in your repositories, hear back when each worker finishes a turn, and steer, stop and archive them, instead of answering like a plain chat in an empty folder.

### Patch Changes

- [#728](https://github.com/handlemotion/dorks/pull/728) [`45f8cd6`](https://github.com/handlemotion/dorks/commit/45f8cd6955589c20c8e3bd50d50fc486555a98ba) Thanks [@handlemotion](https://github.com/handlemotion)! - Cloud sessions start their agent sooner: a new sandbox gets the team's skills in a few requests instead of one each, while the repository is cloned, and the Worker reads the session's setup in parallel.

- [#729](https://github.com/handlemotion/dorks/pull/729) [`01e3a43`](https://github.com/handlemotion/dorks/commit/01e3a43552a7294a1896ef406577f9b497841259) Thanks [@handlemotion](https://github.com/handlemotion)! - Chats that were running when Dorks updated or restarted no longer stay "working" forever: they go idle once their agent is back, and Stop works on them again.

## 0.39.1

### Patch Changes

- [#726](https://github.com/handlemotion/dorks/pull/726) [`3988d48`](https://github.com/handlemotion/dorks/commit/3988d48ad418193fde5a2e42ca257a28b41d3a02) Thanks [@handlemotion](https://github.com/handlemotion)! - Nerds started in Dorks Cloud show in the Nerds strip again, and the sessions a nerd starts are listed inside it instead of the sidebar.

## 0.39.0

### Minor Changes

- [#718](https://github.com/handlemotion/dorks/pull/718) [`9d01a05`](https://github.com/handlemotion/dorks/commit/9d01a05009836a54e57484edd59b282eb21c5787) Thanks [@handlemotion](https://github.com/handlemotion)! - You can sign in to Dorks with GitHub. Signing in this way also connects your GitHub account, so your team sessions commit and open pull requests as you right away.

### Patch Changes

- [#714](https://github.com/handlemotion/dorks/pull/714) [`212d913`](https://github.com/handlemotion/dorks/commit/212d913b9577b328745242750f86c7cda3149480) Thanks [@handlemotion](https://github.com/handlemotion)! - Connecting GitHub to a team now also authorizes your own GitHub account, so your sessions commit and open pull requests as you without a second step. When a session still needs your account, the error offers Authorize right there.

- [#725](https://github.com/handlemotion/dorks/pull/725) [`fb6e450`](https://github.com/handlemotion/dorks/commit/fb6e45051104cd994a54f1fedcc74c6875a86453) Thanks [@handlemotion](https://github.com/handlemotion)! - Merging from the pull request panel takes one click: the Confirm merge step is gone, and the button spins until GitHub has merged.

- [#723](https://github.com/handlemotion/dorks/pull/723) [`4e02eae`](https://github.com/handlemotion/dorks/commit/4e02eae751c2bb5f8aaf8ad42d0a06c2babd818e) Thanks [@handlemotion](https://github.com/handlemotion)! - Merging from the pull request panel or a Merge card no longer stops on pushes that only brought the base branch in, such as Update branch or the agent merging main. Dorks still refuses commits that change the pull request itself. A branch that falls behind a base requiring up-to-date branches no longer needs Update branch: Merge brings the base in and turns on GitHub's auto-merge, and the panel shows "Merges when checks pass".

- [#721](https://github.com/handlemotion/dorks/pull/721) [`c7d3523`](https://github.com/handlemotion/dorks/commit/c7d3523b06a1cb91dbe92bce9f3554f39f4a4d1c) Thanks [@handlemotion](https://github.com/handlemotion)! - Fix a pull request tab that could stay on the loading screen after its details became unavailable.

- [#722](https://github.com/handlemotion/dorks/pull/722) [`f9ab231`](https://github.com/handlemotion/dorks/commit/f9ab2318b679b6b3f16bb29b5da9614a69f6e257) Thanks [@handlemotion](https://github.com/handlemotion)! - Resolve waiting merge cards when their pull request merges from GitHub or the PR panel.

## 0.38.2

### Patch Changes

- [#708](https://github.com/handlemotion/dorks/pull/708) [`17b62ad`](https://github.com/handlemotion/dorks/commit/17b62ad393cde8f6b3a1b2f1c462445bcf398436) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The phone homepage uses the classic numbered card layout with animated illustrations and copy from the desktop walkthrough. The desktop walkthrough window has a continuous outer border.

- [#709](https://github.com/handlemotion/dorks/pull/709) [`38cf220`](https://github.com/handlemotion/dorks/commit/38cf22025825dcea25c89103669f5f34f689574d) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Working chat titles now shimmer with a higher-contrast band that sweeps across the text more often.

- [#712](https://github.com/handlemotion/dorks/pull/712) [`753ef8e`](https://github.com/handlemotion/dorks/commit/753ef8e9eec594591e7ebf3ec87e8eaac10886fd) Thanks [@handlemotion](https://github.com/handlemotion)! - Authorizing your GitHub account now returns to Dorks and finishes there, so sessions can commit as you without signing in to Dorks in the browser.

- [#711](https://github.com/handlemotion/dorks/pull/711) [`3128b09`](https://github.com/handlemotion/dorks/commit/3128b0958eefee94e7790ef842bbe70879bc03cb) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Team sessions commit and open pull requests only as the member they run for. A member who has not authorized GitHub is asked to before a repository session starts, instead of the agent working as the Dorks GitHub App.

## 0.38.1

### Patch Changes

- [#705](https://github.com/handlemotion/dorks/pull/705) [`b94ab9b`](https://github.com/handlemotion/dorks/commit/b94ab9b39c71cbbbd37770779ebaf5ba3b6703c8) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Make the shimmer on working chat titles easier to see.

- [#707](https://github.com/handlemotion/dorks/pull/707) [`92b1a30`](https://github.com/handlemotion/dorks/commit/92b1a304c58108b47b4be9aab30733c0086cb9e0) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The marketing homepage’s phone cards now show the same product scenes as the desktop walkthrough. The classic landing page has been retired.

- [#704](https://github.com/handlemotion/dorks/pull/704) [`a834e4c`](https://github.com/handlemotion/dorks/commit/a834e4c062f77952d29ad27cd175012cb7313b11) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The Dorks homepage shows a static app preview and scrollable feature cards on phones, with the animated walkthrough on desktop.

- [#703](https://github.com/handlemotion/dorks/pull/703) [`6567bac`](https://github.com/handlemotion/dorks/commit/6567bace7939eabde7ecc9882760db0335d9ae1d) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The marketing walkthrough switches chapters more smoothly and shows a Nerd building, deploying, and verifying a change in production.

## 0.38.0

### Minor Changes

- [#693](https://github.com/handlemotion/dorks/pull/693) [`e02bc1a`](https://github.com/handlemotion/dorks/commit/e02bc1aa08d18a831be6f0e8f09e5cb1f59728ad) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Check for Updates… moves to the Dorks menu, next to About and a new Settings… item. The menu bar now has working File, View, Go and Help menus: New Session (⌘N), New Nerd (⇧⌘N), Toggle Sidebar (⌘B), Back and Forward (⌘[ and ⌘]), Builds, Plugins, the docs, What's New, Report a Problem, and the server's data folder, log and restart.

- [#691](https://github.com/handlemotion/dorks/pull/691) [`abdeae2`](https://github.com/handlemotion/dorks/commit/abdeae2e5e4d36d3b056a73045a3ebd8d78c5de7) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A note another dork sends your chat now shows as a message from it, on the left in an outlined bubble under its name and repository, the way a teammate's or a coordinator's message does. Your own messages stay on the right.

### Patch Changes

- [#701](https://github.com/handlemotion/dorks/pull/701) [`429d5a9`](https://github.com/handlemotion/dorks/commit/429d5a91b8fb69cd336b4e77c6f34d476be5a912) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - When the agent answers with no work before it, the switch between its short and full answer sits in the answer's toolbar next to Copy and the ratings, instead of a "Show full answer" line under it. Answers under a "Worked for" line keep the switch on that line.

- [#694](https://github.com/handlemotion/dorks/pull/694) [`8ea864b`](https://github.com/handlemotion/dorks/commit/8ea864b838590a2210363320518b127285063d67) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Refresh the chat queue when a message has already left it. Show action errors in toasts, including message sending, settings, and build controls.

- [#700](https://github.com/handlemotion/dorks/pull/700) [`8ae8a50`](https://github.com/handlemotion/dorks/commit/8ae8a50852e4b190eb64ed4f1b445788d6bace73) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Screenshots an agent shares one after another now sit side by side in its message and wrap to the next line when they run out of room, instead of stacking one per row.

- [#699](https://github.com/handlemotion/dorks/pull/699) [`8be04ed`](https://github.com/handlemotion/dorks/commit/8be04ed28979c758bc81046ed19034d0a66d7b28) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - When an agent verifies again, its earlier verification cards fold into one line each: the top of the stack, the result and what stopped the run. Click one to open it again.

- [#697](https://github.com/handlemotion/dorks/pull/697) [`ebdf9d8`](https://github.com/handlemotion/dorks/commit/ebdf9d82b966360e823e04273d93355936797b7f) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A cloud chat whose sandbox woke up with its agent still running no longer gets stuck on "waking up" and put back to sleep 10 minutes later in the middle of its work. Messages you send right after a wake now reach it.

- [#690](https://github.com/handlemotion/dorks/pull/690) [`4264909`](https://github.com/handlemotion/dorks/commit/4264909e896b3416dca995ff0e5589b72b2b64c7) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A working session's mark is grey and moving and its title shimmers, an unread session's mark is blue (no more dot), and a session that needs you is yellow, moving while it keeps working. On desktop and iPhone; the title shimmer is desktop only.

- [#695](https://github.com/handlemotion/dorks/pull/695) [`b1da00f`](https://github.com/handlemotion/dorks/commit/b1da00f00516f8c3e0cdb7aa64f59eb59c5459ee) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A message you send while the agent is still thinking no longer marks its turn as failed with "error_during_execution": the agent reads your message and carries on.

- [#698](https://github.com/handlemotion/dorks/pull/698) [`5a561ce`](https://github.com/handlemotion/dorks/commit/5a561ceb42a9179ec4d59de49bbad8dc64932e61) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A verification the agent could not complete now shows as blocked in grey instead of failed in red. The agent no longer stops there: it fixes what blocked the run and verifies again, or says in its answer what it could not check.

## 0.37.0

### Minor Changes

- [#676](https://github.com/handlemotion/dorks/pull/676) [`10e321f`](https://github.com/handlemotion/dorks/commit/10e321f1ac86fcbde2fddb796c529832462318cb) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Builds now notice when a merged pull request changes a lockfile or toolchain file and rebuild their image by themselves (at most once a day), so new sessions and verification start without installing what changed. Turn it off per build with "Rebuild when setup files change".

- [#672](https://github.com/handlemotion/dorks/pull/672) [`013f51e`](https://github.com/handlemotion/dorks/commit/013f51e59e6a4f7af8a3ec08b37a70f85b919f55) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The chat card shows the agent’s live verification checklist, with startup progress below it. Pull requests show the verification for their current commit and flag results from older commits.

### Patch Changes

- [#685](https://github.com/handlemotion/dorks/pull/685) [`6ce3fc3`](https://github.com/handlemotion/dorks/commit/6ce3fc34a1777f672dd5a29097f0539504705abe) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - `/btw` works while the agent is working: the side chat branches from the conversation so far and answers while the main turn keeps running.

- [#687](https://github.com/handlemotion/dorks/pull/687) [`c2e727b`](https://github.com/handlemotion/dorks/commit/c2e727b38733c20d4b9fcf95abb6e978911255a4) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Shorten the built-in verification and production-like data skills and remove guidance for an unavailable traffic replay tool.

- [#679](https://github.com/handlemotion/dorks/pull/679) [`51958a4`](https://github.com/handlemotion/dorks/commit/51958a499fc3d352fa7ca8e3aeee3ce9f37a5b4b) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Image builds check for secrets much faster: the check no longer reads the machine's disk several times over through the sandbox's own mounts.

- [#689](https://github.com/handlemotion/dorks/pull/689) [`558401e`](https://github.com/handlemotion/dorks/commit/558401e96472fdf5b889f523df2104f791d9f733) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - An idle session's mark is grey again, so yellow only marks a session that needs your answer, on desktop and iPhone.

- [#677](https://github.com/handlemotion/dorks/pull/677) [`fe70508`](https://github.com/handlemotion/dorks/commit/fe70508f6acaed5129151452a0b4de2da10b120d) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A machine change in the chat now shows what it does to services, repositories, Verification, variables and size, not only the setup script. Approving one eases the card into its build instead of jumping.

- [#684](https://github.com/handlemotion/dorks/pull/684) [`d32b8c6`](https://github.com/handlemotion/dorks/commit/d32b8c6e2d7084622e74c7bfb9bd8de7719e86ba) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The live-test check before a PR judges only the branch's own changes when it starts from a newer main, not the commits main gained from other merged PRs.

- [#683](https://github.com/handlemotion/dorks/pull/683) [`d425f5c`](https://github.com/handlemotion/dorks/commit/d425f5c25148501dea90bdc2e5fb327332a7be00) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Following a pull request no longer times out when GitHub is slow right after the PR opens, and a refused follow says why.

- [#681](https://github.com/handlemotion/dorks/pull/681) [`c784b5f`](https://github.com/handlemotion/dorks/commit/c784b5f480ab2c5876d7bac94e5cf638b92513ed) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - When you send a message while the agent works, the agent's last message before it stays visible under “Worked for” instead of folding away with the work.

- [#686](https://github.com/handlemotion/dorks/pull/686) [`f8f9475`](https://github.com/handlemotion/dorks/commit/f8f9475f93a85facad7c5a76cb630f781198ecbc) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Stop now also ends commands a Claude session left running in the background, so a finished command no longer starts the agent again after you stopped it.

- [#675](https://github.com/handlemotion/dorks/pull/675) [`3f5150d`](https://github.com/handlemotion/dorks/commit/3f5150d47d07255ad06d92566783d286f34f351d) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Make Chat details wider by default and align the sidebar’s new-session plus with the Mark done check.

## 0.36.0

### Minor Changes

- [#669](https://github.com/handlemotion/dorks/pull/669) [`b9fb420`](https://github.com/handlemotion/dorks/commit/b9fb4208b4118f112a8dfee7d23f0119d1c636da) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Verification now boots one candidate so agents can exercise the change directly, including writes against isolated data. The verification stack shows startup progress and what the agent observed.

### Patch Changes

- [#661](https://github.com/handlemotion/dorks/pull/661) [`d8865a8`](https://github.com/handlemotion/dorks/commit/d8865a88a0937782ee9f85f6ac144b413ae6cc7b) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Long final replies can now be shortened in OpenCode and Antigravity chats, with the full reply still available.

- [#658](https://github.com/handlemotion/dorks/pull/658) [`da9ca73`](https://github.com/handlemotion/dorks/commit/da9ca731de1fca049e97e94387dc86ead195b4bb) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Stopped chats now fold earlier messages and tool activity under “Worked for,” keeping the last assistant message and stop status visible.

- [#664](https://github.com/handlemotion/dorks/pull/664) [`1eecbc6`](https://github.com/handlemotion/dorks/commit/1eecbc65bf8cceca415aae78e395be5ea988084c) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Question cards can accept multiple choices when the agent allows it. Card responses appear as question activity in the transcript and resume the agent through a notification.

- [#662](https://github.com/handlemotion/dorks/pull/662) [`b20f958`](https://github.com/handlemotion/dorks/commit/b20f9581481dd31a2c4a3c32af1cde0ba8e557db) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Chat details opens at 584px when space allows. Drag the divider to adjust it or click it to restore the default.

- [#666](https://github.com/handlemotion/dorks/pull/666) [`04aab6f`](https://github.com/handlemotion/dorks/commit/04aab6f23e0b7951fd0f0da4c0c2f1bdc79eb53a) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The verification gate asks for screenshots when they can demonstrate a presentation change. Agents verify bridge and other runtime behavior by exercising it directly.

## 0.35.3

### Patch Changes

- [#656](https://github.com/handlemotion/dorks/pull/656) [`5ff6e60`](https://github.com/handlemotion/dorks/commit/5ff6e607e2e974716c11de006ef4920237669f3a) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Unread chats in the sidebar now have blue dots.

- [#652](https://github.com/handlemotion/dorks/pull/652) [`1d66e78`](https://github.com/handlemotion/dorks/commit/1d66e784538ab92ceffadfd41cc6805c953df30e) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Shortened replies slide into place with a brief blue pulse. Use the icon at the end of the “Worked for” row to switch between answer lengths with the same animation, and read replies aligned with the composer text.

- [#657](https://github.com/handlemotion/dorks/pull/657) [`6bad1bf`](https://github.com/handlemotion/dorks/commit/6bad1bfcc3b78dae5f7752c60769be1d0a51a0f2) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Chat details starts at 420 px, giving the conversation more room. Verification tells agents how to follow up on incomplete or failed runs, including writes blocked by team policy.

- [#650](https://github.com/handlemotion/dorks/pull/650) [`ab71121`](https://github.com/handlemotion/dorks/commit/ab711214d7409b0f3191eec4bbe1e7bda5baf0d5) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Start new chats from a build group in the repository its latest chat used. The composer shows the selected repository when a build contains several.

- [#649](https://github.com/handlemotion/dorks/pull/649) [`b2b9bf4`](https://github.com/handlemotion/dorks/commit/b2b9bf41d9f343469f273768ede21a00c6fbb3c6) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Keep the iPhone thread in place when older messages load.

- [#655](https://github.com/handlemotion/dorks/pull/655) [`5743328`](https://github.com/handlemotion/dorks/commit/57433285814bd9a03aced5c6643dfa3e602a68e6) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Show shipping progress when a chat follows a pull request shortly after it merges.

## 0.35.2

### Patch Changes

- [#644](https://github.com/handlemotion/dorks/pull/644) [`bde3bbd`](https://github.com/handlemotion/dorks/commit/bde3bbd17ec14e1ae48b7530efa311a87c64b90a) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - On iPhone, the return key adds a new line in the chat composer, and the keyboard no longer shows the arrows-and-check bar.

- [#643](https://github.com/handlemotion/dorks/pull/643) [`4378b17`](https://github.com/handlemotion/dorks/commit/4378b1757b98339314ebf62ee0df9d705149685c) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - On iPhone, new chats start from a composer at the bottom of the chat list instead of a separate New session page.

- [#639](https://github.com/handlemotion/dorks/pull/639) [`11c2932`](https://github.com/handlemotion/dorks/commit/11c29322f7d0acd6f0a47ffe9fed902e3164d67a) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - On iPhone, a chat has one tab row: the chat, Progress, pull requests and the rest sit in the same bar, and the top rail holds only the back button and the chat's title.

- [#640](https://github.com/handlemotion/dorks/pull/640) [`6c2b321`](https://github.com/handlemotion/dorks/commit/6c2b321b4d97c3620020c17fe1a6f5f8416ed2b1) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - On iPhone, swipe a chat left or right in the list to mark it done.

- [#647](https://github.com/handlemotion/dorks/pull/647) [`873ed7f`](https://github.com/handlemotion/dorks/commit/873ed7f9b660cc40d6c6c0299dfcbcf09e6d995c) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A session's mark is blue while it works and yellow while it waits on you, and an unread session shows a dot at the end of its row, on desktop and iPhone.

## 0.35.1

### Patch Changes

- [#638](https://github.com/handlemotion/dorks/pull/638) [`4131be6`](https://github.com/handlemotion/dorks/commit/4131be6fbafbc306568e1aaafba356fabbdb7ce6) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The iPhone chat composer stays above the keyboard instead of hiding behind it.

- [#632](https://github.com/handlemotion/dorks/pull/632) [`93d24f2`](https://github.com/handlemotion/dorks/commit/93d24f24369b1060f71c2a1de8d4b2978999429c) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - On iPhone, the session list draws nearby rows first, and chats fetch recent messages while the conversation opens. Older messages draw in smaller batches as you scroll.

- [#636](https://github.com/handlemotion/dorks/pull/636) [`865e95c`](https://github.com/handlemotion/dorks/commit/865e95c45bcecf376b88ddbd450cbb39a70ab6cc) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - On iPhone, chat and pull request tabs share one width, with pull request tabs showing the number and title, and cards inside a collapsed "Worked for" group are no longer cropped at the sides.

## 0.35.0

### Minor Changes

- [#629](https://github.com/handlemotion/dorks/pull/629) [`c7330e0`](https://github.com/handlemotion/dorks/commit/c7330e09756aaca3175351abbf35e039ffec3309) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Team sessions now commit, push and open pull requests as the GitHub account of the member who started them, instead of the Dorks Agents bot. Authorize your GitHub account in Settings › Organization from any workspace.

### Patch Changes

- [#623](https://github.com/handlemotion/dorks/pull/623) [`1387726`](https://github.com/handlemotion/dorks/commit/1387726183d673fb5e430a67f2d381b5bbe516a7) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Signing in to Antigravity, Codex or Devin from the Mac app now finishes by itself after you approve in the browser, with no address to paste.

- [#624](https://github.com/handlemotion/dorks/pull/624) [`2407a15`](https://github.com/handlemotion/dorks/commit/2407a15cb89d4eab685388211a47dcd2463b50ab) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Screenshots in an agent's shortened final answer now show, instead of reading "image not available".

- [#625](https://github.com/handlemotion/dorks/pull/625) [`4cf5ac4`](https://github.com/handlemotion/dorks/commit/4cf5ac4d520d010ec8458c7705174cdfa95bd7b8) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - On iPhone, the chat composer moves up with the keyboard again instead of staying hidden behind it until you type, and its text is a little smaller.

- [#621](https://github.com/handlemotion/dorks/pull/621) [`19aa7af`](https://github.com/handlemotion/dorks/commit/19aa7af2b44833b3624dcefc6aef07e2cd8f3a35) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - When an agent merges a pull request itself, its Shipping card now shows under the agent's answer instead of being hidden inside "Worked for".

- [#627](https://github.com/handlemotion/dorks/pull/627) [`c403b61`](https://github.com/handlemotion/dorks/commit/c403b612d9c40a115b54d31ea30ffdfdf6153cbc) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The agent's work between two of your messages folds under one "Worked for" line, with its cards (ships, verifications, previews) one at a time under the answer and the short/full answer switch on that line. A message sent while the agent works starts a new group, and the agent answers it before it goes on.

## 0.34.0

### Minor Changes

- [#611](https://github.com/handlemotion/dorks/pull/611) [`4b598ef`](https://github.com/handlemotion/dorks/commit/4b598efbf045227cff5bfe192aec7f0a67c8a9b1) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Teams can use shared and personal subscriptions. Settings › Connections in a team lists the team's Claude Code and Codex, your own Claude Code, Codex, Antigravity and Devin, and which one your sessions use.

### Patch Changes

- [#612](https://github.com/handlemotion/dorks/pull/612) [`3e7d47b`](https://github.com/handlemotion/dorks/commit/3e7d47b7218b6c583e87450577319000dc534508) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agent screenshots of a running page take a few seconds on a Mac instead of about 45, and no longer show a blank band under the page.

- [#610](https://github.com/handlemotion/dorks/pull/610) [`22da5ac`](https://github.com/handlemotion/dorks/commit/22da5acda76ad3b8850a821fa71140d931070702) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Cloud sessions can ask you to merge a ready pull request with a Merge / Not now card, and merge it themselves when you tell them to in the chat.

- [#618](https://github.com/handlemotion/dorks/pull/618) [`cb752bc`](https://github.com/handlemotion/dorks/commit/cb752bc486c29ba8134357b38fe5274d4780b910) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Local sessions on a Mac run CocoaPods and other Ruby tools again: the session gets a UTF-8 locale when Dorks was opened from Finder.

- [#616](https://github.com/handlemotion/dorks/pull/616) [`26d9002`](https://github.com/handlemotion/dorks/commit/26d9002c92a387163bd8ef4b67e3d25ac00143f0) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Sessions answer sooner: a new chat's agent no longer waits 5 seconds before its first reply, every turn ends 5 seconds sooner, and long chats load older messages and stream faster with less memory.

- [#620](https://github.com/handlemotion/dorks/pull/620) [`fd1f677`](https://github.com/handlemotion/dorks/commit/fd1f677c823454b5c915d7f345eb76f54a1186bf) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A session that is still loading shows a skeleton of its conversation instead of "Loading session…".

## 0.33.0

### Minor Changes

- [#608](https://github.com/handlemotion/dorks/pull/608) [`c659a8f`](https://github.com/handlemotion/dorks/commit/c659a8ffc4f2c237d3cdf2d5f4bc34e672115604) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Antigravity sessions now run over agy's Agent Client Protocol server: messages sent mid-turn steer the running turn, Stop cancels cleanly, images reach the model, and agy's slash commands show in the composer. Sign in with Google for Antigravity is now in your personal workspace only; teams use a Gemini API key.

- [#607](https://github.com/handlemotion/dorks/pull/607) [`4aeb8de`](https://github.com/handlemotion/dorks/commit/4aeb8de85d0182204b0701e12d6529338c5a3c80) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A finished turn now folds to its final answer under a "Worked for 1m 37s" line; click the line to see the work again.

### Patch Changes

- [#602](https://github.com/handlemotion/dorks/pull/602) [`0c70db8`](https://github.com/handlemotion/dorks/commit/0c70db81a2aeb6886093e7c4276a29d8488b5d1d) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Dorks uses less CPU while chats work: the shimmering status text redraws a third as often, and looping animations now also pause in the background after you last clicked into a preview or the Computer view.

- [#603](https://github.com/handlemotion/dorks/pull/603) [`7b689f0`](https://github.com/handlemotion/dorks/commit/7b689f0d02cf647babb512bf594e59024e057d5c) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The Mac app's window is opaque again outside the docked sidebar, so macOS no longer blends the whole window with what's behind it while chats work. The sidebar keeps its frosted glass.

- [#606](https://github.com/handlemotion/dorks/pull/606) [`12e10b1`](https://github.com/handlemotion/dorks/commit/12e10b15272c56f9713f9e083ed5e509d1289b1f) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Settings now uses the app's sidebar, with its fill, hover, back and forward buttons and, on the Mac, its glass. Empty groups' New session rows are dimmer.

- [#609](https://github.com/handlemotion/dorks/pull/609) [`e2477f6`](https://github.com/handlemotion/dorks/commit/e2477f65085398eaa1ef8a6d24303ebd5fc8bf55) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Long final answers from Claude and Codex now show a short version first, with the full answer a click away.

## 0.32.3

### Patch Changes

- [#595](https://github.com/handlemotion/dorks/pull/595) [`bd1bfe6`](https://github.com/handlemotion/dorks/commit/bd1bfe6bd72ffc16bd3a184dc3165702394805db) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents link the running preview of a visual change next to its screenshot again: a screenshot of a page opens it in Artifacts, and an answer about a visual change without its preview link is sent back.

- [#591](https://github.com/handlemotion/dorks/pull/591) [`ecd5402`](https://github.com/handlemotion/dorks/commit/ecd5402f701d6a34c9c75faabc0e35c073581783) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents now have to show UI changes: a change that alters what you see is sent back until the agent shares a screenshot of it and puts it in its answer, and a screenshot of a stopped dev server starts it first. Agents leave slow end-to-end suites to CI.

- [#592](https://github.com/handlemotion/dorks/pull/592) [`c9a0252`](https://github.com/handlemotion/dorks/commit/c9a0252a0d7a857423bbf92146616b1a36e3c843) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Cloud sessions use far less of the GitHub App's hourly API limit, and when it runs out the pull request panel keeps showing the last read with a note instead of an error.

- [#597](https://github.com/handlemotion/dorks/pull/597) [`19b5c71`](https://github.com/handlemotion/dorks/commit/19b5c7180f166ea8274d77825532c1394f4afd3f) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Queued messages in cloud sessions can be reordered again by dragging their handle, and Send now stops the running turn so the message goes out right away.

- [#596](https://github.com/handlemotion/dorks/pull/596) [`45383d7`](https://github.com/handlemotion/dorks/commit/45383d7cd191c9f7c80b16214fe72e13bebb4ccf) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents stop running out of GitHub requests: CI on pull request branches no longer makes the cloud re-read every merged PR's ship card.

- [#594](https://github.com/handlemotion/dorks/pull/594) [`0e68993`](https://github.com/handlemotion/dorks/commit/0e689930aafe1402b35eaa0fa7e93d9125b2e9ba) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Collapsing the sidebar in the Mac app no longer flashes the bare window down its column.

- [#598](https://github.com/handlemotion/dorks/pull/598) [`de5dbf0`](https://github.com/handlemotion/dorks/commit/de5dbf05c00fd4a13466655b89b9f6d1f03d1b54) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A message sent while a Claude agent works now reaches it at once, instead of waiting for its commands or its answer to finish, so it changes course on the steer instead of carrying on.

## 0.32.2

### Patch Changes

- [#589](https://github.com/handlemotion/dorks/pull/589) [`f77733c`](https://github.com/handlemotion/dorks/commit/f77733ccdb5eb513d48163f94fc7838262c1d884) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The docked sidebar is frosted again: the sharp desktop no longer shows through it.

## 0.32.1

### Patch Changes

- [#587](https://github.com/handlemotion/dorks/pull/587) [`b766807`](https://github.com/handlemotion/dorks/commit/b76680721946e756464f3e012f73402c82c261e7) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Local Claude sessions work without signing in to Claude Code on your Mac: when `claude` there is signed out, they use your workspace's Claude sign-in.

- [#588](https://github.com/handlemotion/dorks/pull/588) [`fbb78a5`](https://github.com/handlemotion/dorks/commit/fbb78a59b46334786e7a5dcbcd654ddc16665d80) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The docked sidebar's glass now reaches the page, so the dark line down its edge is gone, and it blurs what's behind the window a little less.

- [#585](https://github.com/handlemotion/dorks/pull/585) [`1d2cad7`](https://github.com/handlemotion/dorks/commit/1d2cad7369e5d206caeed079afe466ab6c73b3e6) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents no longer say they will stop hearing about a PR once it merges: they still get its deploy and ship-failure events.

- [#581](https://github.com/handlemotion/dorks/pull/581) [`ebf7dfd`](https://github.com/handlemotion/dorks/commit/ebf7dfd2a8839330c318080075b0f6b809cf5276) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Dorks uses far less CPU while chats work: the working icon animates on the GPU, and every looping animation pauses while the window is in the background.

- [#586](https://github.com/handlemotion/dorks/pull/586) [`98b03f7`](https://github.com/handlemotion/dorks/commit/98b03f77a88d6ec9fc79f5b8fd3da871527334f6) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents no longer hit an invalid GitHub token mid-push: a box checks its token with GitHub before git or gh use it and swaps in a fresh one when GitHub has revoked it.

## 0.32.0

### Minor Changes

- [#566](https://github.com/handlemotion/dorks/pull/566) [`2afa784`](https://github.com/handlemotion/dorks/commit/2afa7843c2b4a8f98e2a907a9b6f2a2bab598350) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Choose Devin for a session in your personal workspace. Local sessions use the Devin CLI login on your Mac, and cloud sessions use the Devin account you connect in Settings.

### Patch Changes

- [#578](https://github.com/handlemotion/dorks/pull/578) [`cfa28e8`](https://github.com/handlemotion/dorks/commit/cfa28e8f36b013613c90d8d0da41b532727182ef) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents give long or hanging commands a timeout or run them in the background, so a stuck command no longer stalls a session for minutes.

- [#568](https://github.com/handlemotion/dorks/pull/568) [`470ac6f`](https://github.com/handlemotion/dorks/commit/470ac6f5795ed0b4a863f2584f2ec5eecdc0c285) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Reveal the macOS glass backdrop behind the docked Sessions sidebar so windows and wallpaper show through its blur.

- [#573](https://github.com/handlemotion/dorks/pull/573) [`3c2c397`](https://github.com/handlemotion/dorks/commit/3c2c397cc5a28e2f4abb6513ff0ce9b1a5d4e0ae) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Connect AI accounts from one list of provider dialogs, including browser sign-in for Devin. Manage Boat from Machine settings.

- [#561](https://github.com/handlemotion/dorks/pull/561) [`41dfe87`](https://github.com/handlemotion/dorks/commit/41dfe87a757216bed7ddb075326a84100c687176) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - An agent's change now counts as tested only when real requests reached the running app with exactly that code, recorded through the services it starts. A small model decides only how much testing a change needs.

- [#562](https://github.com/handlemotion/dorks/pull/562) [`6b9859a`](https://github.com/handlemotion/dorks/commit/6b9859a4fdc781ba3d93d935fcef530a4b076265) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Keep cloud workspaces recoverable when startup fails and wake Boat sandboxes sooner when a message arrives during sleep.

- [#569](https://github.com/handlemotion/dorks/pull/569) [`01105fa`](https://github.com/handlemotion/dorks/commit/01105fa41d798bdc1b788afb4f8da77d7cc50da4) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Keep Boat sandboxes recoverable during startup and resume the same workspace when a message arrives as it goes to sleep.

- [#580](https://github.com/handlemotion/dorks/pull/580) [`b87b14c`](https://github.com/handlemotion/dorks/commit/b87b14c96e7c9a572c50cdeeb9f5a67b0a66e7a8) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Messages sent while the agent works reach it right away again, also while a settings change waits for the turn to end. Stop no longer starts the agent again on a message it had not read yet: that message goes with your next one.

## 0.31.0

### Minor Changes

- [#547](https://github.com/handlemotion/dorks/pull/547) [`189d875`](https://github.com/handlemotion/dorks/commit/189d875cc4c950c80d838a85acc6ebcf8874f40f) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents can use apps on your Mac in the background through Cua Driver, without taking your screen, under the same "Allow for this session" as other access to your computer.

- [#543](https://github.com/handlemotion/dorks/pull/543) [`a3b5d84`](https://github.com/handlemotion/dorks/commit/a3b5d8426a8409072683f23d4073682e64d6e424) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The chat header's branch button is now a Properties menu: who started the chat and who is in it, the pull requests it is subscribed to and how each stands, its branch and folder, and the MCP servers its agent gets.

- [#553](https://github.com/handlemotion/dorks/pull/553) [`4463e32`](https://github.com/handlemotion/dorks/commit/4463e3279b59fe06f4dd8d3f32d07ec7a51f311b) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Chats can start, list and leave notes for other chats on the same build, and typing `@` in the composer mentions another chat so the agent knows which one you mean.

### Patch Changes

- [#550](https://github.com/handlemotion/dorks/pull/550) [`5bb11b5`](https://github.com/handlemotion/dorks/commit/5bb11b5a13b66c1202e1e1ee5d0827ed47cb6b5d) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The `/` menu now offers `/btw`, and when a side chat can't start (the main chat is still working, say), a toast says why and what to do, while your question stays in the composer.

- [#552](https://github.com/handlemotion/dorks/pull/552) [`691649f`](https://github.com/handlemotion/dorks/commit/691649fb5234b4b528d336bc01990cde9669048a) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The Changes tab stays available once a session has pull requests and shows the checkout's live working changes, uncommitted edits included, for cloud sessions too.

- [#556](https://github.com/handlemotion/dorks/pull/556) [`6a933c7`](https://github.com/handlemotion/dorks/commit/6a933c7441b9ea9436981cb5422d12451f694aaa) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The docked Sessions sidebar on macOS softly blurs the windows and desktop behind Dorks, even when Dorks is unfocused. The solid sidebar background is slightly lighter in light mode.

- [#557](https://github.com/handlemotion/dorks/pull/557) [`9ce86a1`](https://github.com/handlemotion/dorks/commit/9ce86a19a7d604b84cc950a99b6df776ff608cfc) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Dorks automatically reconnects to Dorks Cloud when the Mac's connection handshake stalls.

- [#551](https://github.com/handlemotion/dorks/pull/551) [`7751312`](https://github.com/handlemotion/dorks/commit/7751312289c2e9729db6ac853ba9764c2adbb825) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The New tab's index sits centred in the side panel, a little above the middle, and rises toward the top only as it grows longer.

- [#542](https://github.com/handlemotion/dorks/pull/542) [`9815319`](https://github.com/handlemotion/dorks/commit/98153190866e64afb72a9fdee6db1b1aad1f6e43) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The sidebar that slides out when you hover the toggle of a collapsed sidebar is now white instead of the docked sidebar's grey.

- [#555](https://github.com/handlemotion/dorks/pull/555) [`5f41c0c`](https://github.com/handlemotion/dorks/commit/5f41c0c5d8d63b648352591bbcb3bdffe5d69341) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A working agent hears about CI failures, conflicts and reviews on its pull requests right away, at its next step, instead of when its current turn ends.

- [#549](https://github.com/handlemotion/dorks/pull/549) [`0eecdf4`](https://github.com/handlemotion/dorks/commit/0eecdf4d15ef3f1c08156b572701e8febaa74915) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Open pull request tabs no longer use up GitHub's rate limit: unchanged PRs are re-read with conditional requests, and while a limit holds the tab says when to try again instead of GitHub's raw message.

- [#548](https://github.com/handlemotion/dorks/pull/548) [`f34c593`](https://github.com/handlemotion/dorks/commit/f34c593f014b0b2b951b2fd191554890bc42f4ba) Thanks [@handlemotion](https://github.com/handlemotion)! - Removes settings and screens left over from the retired local server.

- [#558](https://github.com/handlemotion/dorks/pull/558) [`ad6cfb3`](https://github.com/handlemotion/dorks/commit/ad6cfb3a376513962adc93a15dd1e5489b2d5f87) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Keep cloud transcript paging consistent when reconnecting mid-event. Normalize the cloud workspace list the same way across Dorks clients.

- [#560](https://github.com/handlemotion/dorks/pull/560) [`e7eacec`](https://github.com/handlemotion/dorks/commit/e7eacecb0066ae5491a545a84a678c2595df93ee) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Keep cloud transcripts streaming under heavy output by making the bridge write queued batches in order. Use the same event decoding for live transcripts and older pages.

- [#559](https://github.com/handlemotion/dorks/pull/559) [`f11bccd`](https://github.com/handlemotion/dorks/commit/f11bccdb6908d3716b74451e780a1b64d68fb928) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Move the chat header controls closer to the details divider and style AI account sign-out buttons in red.

## 0.30.1

### Patch Changes

- [`a211b6a`](https://github.com/handlemotion/dorks/commit/a211b6ac0a399bbe0997bc843f6baf80c72b48b7) Thanks [@dorks-agents[bot]](https://github.com/dorks-agents%5Bbot%5D)! - The Changes tab now shows the agent's work as it happens, before there is a pull request: every file it changed on its branch, including uncommitted edits and new files, with their diffs.

- [`a2bed08`](https://github.com/handlemotion/dorks/commit/a2bed08503e1fed2caaa6df935e223162b6b2a1e) Thanks [@dorks-agents[bot]](https://github.com/dorks-agents%5Bbot%5D)! - The Mac app's docked sidebar uses Liquid Glass, chat headers are solid again with the branch, to-dos and pull requests on the right, every top bar drags the window, and the Cloud or Local menu closes after a pick.

- [`aa0f912`](https://github.com/handlemotion/dorks/commit/aa0f912412ce252f78684f72e38eda17461313b1) Thanks [@dorks-agents[bot]](https://github.com/dorks-agents%5Bbot%5D)! - Rename a chat by clicking its name in the header: hover shows the field, Enter or clicking away saves, Escape cancels.

## 0.30.0

### Minor Changes

- [#528](https://github.com/handlemotion/dorks/pull/528) [`9388854`](https://github.com/handlemotion/dorks/commit/93888543f2e1655c4594cb6288515a050d8f8cf2) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Local sessions run on your Mac again: start one with Local in the new-session menu, and its agent works on this Mac with your own Claude Code, Codex or Antigravity login.

- [#521](https://github.com/handlemotion/dorks/pull/521) [`569995d`](https://github.com/handlemotion/dorks/commit/569995d2ba8a5a1ded8bffa075b7624c5f6e182f) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Start a side chat from the right-hand tab picker in Claude Code, Codex, and OpenCode sessions. Side chats inherit the main chat’s context and keep their replies and follow-ups in their own tabs.

  Send `/btw <question>` from the main composer to start a side chat with that question.

  Conversation headers fade over scrolling messages, and the chat actions menu sits at the start of the header.

### Patch Changes

- [#527](https://github.com/handlemotion/dorks/pull/527) [`711cecf`](https://github.com/handlemotion/dorks/commit/711cecf304e2ac8d415be8437406f8d78dd91c7c) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - On iPhone, the chat title lives in the tab strip. Tabs scroll under the fixed Chats and New tab buttons, and the bar fades into the conversation.

- [#531](https://github.com/handlemotion/dorks/pull/531) [`b8c584d`](https://github.com/handlemotion/dorks/commit/b8c584dfa950d19eb5c46e78e141180358897b92) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - iPhone chat tabs have more even spacing, shorter titles, and circular controls. Pull request headings and rows share a left edge.

- [#535](https://github.com/handlemotion/dorks/pull/535) [`b135250`](https://github.com/handlemotion/dorks/commit/b13525039cc02931da62d6f706381ff3543e2a79) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Sessions keep their GitHub login current: when your GitHub CLI signs in again, running sessions pick up the new login instead of asking you for a token.

- [#532](https://github.com/handlemotion/dorks/pull/532) [`3d8b6b1`](https://github.com/handlemotion/dorks/commit/3d8b6b19eef2ed81b06d3bcd1be5efd38629d337) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Show running subagents under a single chat status row.

- [#534](https://github.com/handlemotion/dorks/pull/534) [`3ca475a`](https://github.com/handlemotion/dorks/commit/3ca475a10abb0a34079c5380bd2862ba6198c4cb) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Progress uses the same to-do list styling as chat. Drag the divider above the list to resize it, and click the divider to reset its height.

- [#522](https://github.com/handlemotion/dorks/pull/522) [`8336e49`](https://github.com/handlemotion/dorks/commit/8336e49e13655831ac819e29cfa32bf73ae83f0c) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Keep to-do cards steady while an agent streams a reply.

  Align Verification steps to the top, stack the graphic on narrow threads, and keep shipping metadata compact.

## 0.29.3

### Patch Changes

- [`db959ff`](https://github.com/handlemotion/dorks/commit/db959ff9be4389bd81a3af5465dbc399467b505a) Thanks [@dorks-agents[bot]](https://github.com/dorks-agents%5Bbot%5D)! - Cloud sessions can run commands and read files on your Mac again: signing in links this computer, and Settings › This computer shows the switches and whether it is connected.

- [`73847e9`](https://github.com/handlemotion/dorks/commit/73847e94e5ac7850f724c878c9d4e1979f95f1d6) Thanks [@dorks-agents[bot]](https://github.com/dorks-agents%5Bbot%5D)! - The macOS sidebar now uses the system’s translucent sidebar material, with a white selection in light mode. Nerds are always available in a horizontal strip of circular status icons.

- [`a1b41a2`](https://github.com/handlemotion/dorks/commit/a1b41a2d1a744a54f797ff62c6b56e367060198b) Thanks [@dorks-agents[bot]](https://github.com/dorks-agents%5Bbot%5D)! - Open Cloud chats with fewer requests and keep messages intact as the transcript switches to live updates. Retry stalled live connections sooner.

- [`5a6f7f1`](https://github.com/handlemotion/dorks/commit/5a6f7f193c0380b94807cab571736fc5666c3ae6) Thanks [@dorks-agents[bot]](https://github.com/dorks-agents%5Bbot%5D)! - Open Cloud chats with more recent messages in the first read, and load linked chats while the workspace connects. Older messages load in smaller batches and keep your reading position as they finish rendering.

## 0.29.2

### Patch Changes

- [#514](https://github.com/handlemotion/dorks/pull/514) [`fbff97b`](https://github.com/handlemotion/dorks/commit/fbff97b5c835c1f7beab0772c732ae095e301a44) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Choose which builds and repositories appear in the sidebar from the Sessions menu. New session links inside sidebar groups are more subdued.

## 0.29.1

### Patch Changes

- [#511](https://github.com/handlemotion/dorks/pull/511) [`53937ad`](https://github.com/handlemotion/dorks/commit/53937ade97386aa3773bb4ece2f8328421745160) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Keep builds visible in the Sessions sidebar when they’re empty. Use the Sessions + to start a chat in the focused session’s environment or on the last-used build.

- [#506](https://github.com/handlemotion/dorks/pull/506) [`4336283`](https://github.com/handlemotion/dorks/commit/43362839c8e4aa31a0809f2c96a14bf48d768a85) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Codex can open running previews in Artifacts without an approval error. Agents share the preview URL once it opens and report a failure if the server is running but the preview could not be opened.

- [#512](https://github.com/handlemotion/dorks/pull/512) [`66cfe11`](https://github.com/handlemotion/dorks/commit/66cfe110fb6b32181e064af91b36a1848bccde81) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Codex retries a failed ChatGPT account check when a session wakes. Startup failures report what went wrong without asking you to sign in again unnecessarily.

- [#508](https://github.com/handlemotion/dorks/pull/508) [`a37ba81`](https://github.com/handlemotion/dorks/commit/a37ba81a6aa625c1e1b6f4324e210a6202f6d7b6) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Plugins highlights MCP servers for coding agents, including Vercel, Railway, Paper, and GitHub. Figma Desktop is available for sessions running on the same computer.

- [#509](https://github.com/handlemotion/dorks/pull/509) [`a232bbd`](https://github.com/handlemotion/dorks/commit/a232bbd560e389a52dadcdbb739a4c85fdcfbc1d) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Plugins adds GitLab.com, Atlassian for Jira and Confluence, and Datadog US1.

- [#510](https://github.com/handlemotion/dorks/pull/510) [`39ebab6`](https://github.com/handlemotion/dorks/commit/39ebab6247a7a9458b6da8d401934a93ab5e012e) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Plugins adds AWS, Grafana Cloud, and a read-only MongoDB connection.

- [#507](https://github.com/handlemotion/dorks/pull/507) [`4b5c4e2`](https://github.com/handlemotion/dorks/commit/4b5c4e2dd33e93be897e14462b06f5ab5a9fc96b) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Plugins connect directly to MCP servers, with browser sign-in for ClickUp and Airtable. Saved Composio connections are removed.

- [#504](https://github.com/handlemotion/dorks/pull/504) [`125bc8f`](https://github.com/handlemotion/dorks/commit/125bc8f85692a80e66150029f18dbba892bc298d) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Copying an image or build log shows a brief checkmark on the button.

## 0.29.0

### Minor Changes

- [#500](https://github.com/handlemotion/dorks/pull/500) [`0bf65d7`](https://github.com/handlemotion/dorks/commit/0bf65d73b214dbd3244915bb94160b806c05f367) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Dorks opens hosted workspaces directly after sign-in. Connect your own Boat account to run sessions, and access the same workspace from Mac or iPhone.

### Patch Changes

- [#499](https://github.com/handlemotion/dorks/pull/499) [`5250ed6`](https://github.com/handlemotion/dorks/commit/5250ed6950258992c43d7f7fd8aef5dde17c9088) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Center empty states in their available space and give each page or panel a distinct illustration, a short message, and an action when one is available. Empty pages and standalone sections center their content inside a tall card.

- [#503](https://github.com/handlemotion/dorks/pull/503) [`7e26a8f`](https://github.com/handlemotion/dorks/commit/7e26a8fa3128ccda4b24a431c3551da3395c3f2b) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Copy images to the clipboard or download the original file from the lightbox toolbar.

- [#501](https://github.com/handlemotion/dorks/pull/501) [`5d165f5`](https://github.com/handlemotion/dorks/commit/5d165f50b2a0c2eb671e68ff20418996a028d195) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Open chat details while messages are loading, and prioritize nearby thumbnails in Artifacts. Load older messages without waiting for live updates and start full pull request reads when opening their tab.

- [#496](https://github.com/handlemotion/dorks/pull/496) [`bd65902`](https://github.com/handlemotion/dorks/commit/bd65902235fb9cdce310a8f63072259e977a2687) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Remove the temporary “Owner” label from chat messages. In team chats, show a name only for messages from identifiable teammates.

- [#497](https://github.com/handlemotion/dorks/pull/497) [`166dbc8`](https://github.com/handlemotion/dorks/commit/166dbc896d152d31274e70f983d49ac5ba20be3b) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents can ask questions in chat with a card that lets you pick an option, skip, or reply directly in chat.

- [#502](https://github.com/handlemotion/dorks/pull/502) [`211714e`](https://github.com/handlemotion/dorks/commit/211714ec02e1587273351d22690786c194372d4c) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Dorks removes the login item added by older releases for local schedules. Hosted automations run while the Mac app is closed.

## 0.28.2

### Patch Changes

- [#495](https://github.com/handlemotion/dorks/pull/495) [`41bd65a`](https://github.com/handlemotion/dorks/commit/41bd65a5c01945b1d055292e41f850b86cae2915) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Use your own Boat account for cloud sessions on Dorks Free. Switch between Dorks Cloud and paired Macs in the same organization. Dorks Teams includes collaboration, hosted automations, and Verification.

- [#491](https://github.com/handlemotion/dorks/pull/491) [`c078fe7`](https://github.com/handlemotion/dorks/commit/c078fe7a6e24ce096b41104a8610194887d9c55c) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Enable Composio plugin connections for cloud organizations and show website icons for custom remote plugins when available.

- [#493](https://github.com/handlemotion/dorks/pull/493) [`31d7cb2`](https://github.com/handlemotion/dorks/commit/31d7cb29b75e64944d4649f26f526e8af0ef61bf) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Verification can return HTTP replay results while Dorks Cloud collects Sentry evidence and finalizes the GitHub check.

- [#490](https://github.com/handlemotion/dorks/pull/490) [`5ca25b0`](https://github.com/handlemotion/dorks/commit/5ca25b0c6f0a6f67dcddaf60e241283e0cc76269) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Find services, PR comparison, and production database status together under Verification on a build. Open each row to manage its settings.

## 0.28.1

### Patch Changes

- [#487](https://github.com/handlemotion/dorks/pull/487) [`86ab40c`](https://github.com/handlemotion/dorks/commit/86ab40cc806eda045eeb786bbe8d1e0c81bb573e) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Chat previews now use the same card style as code blocks and show their port and URL. Click the preview to open it in Dorks, or use the arrow in the header to open it in your browser.

- [#486](https://github.com/handlemotion/dorks/pull/486) [`9024d94`](https://github.com/handlemotion/dorks/commit/9024d94a7a651cd417e918a3ba58918a048d90ae) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Sessions run by your Mac use the connected GitHub profile for commit attribution. In a personal cloud workspace, connect your GitHub account in Organization settings to author commits and pull requests as yourself. Shared cloud workspaces use the Dorks GitHub App.

- [#485](https://github.com/handlemotion/dorks/pull/485) [`687ef2c`](https://github.com/handlemotion/dorks/commit/687ef2c2591698246df1c7570fddb1fd3de71f81) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Keep build progress in chat in sync with the build log, even when the session is asleep.

- [#484](https://github.com/handlemotion/dorks/pull/484) [`06fa33d`](https://github.com/handlemotion/dorks/commit/06fa33d06d290bbbcf2a596b2772732f4e91de14) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Show repository verification plans alongside build defaults and recognize existing `.dorks/prodlike.json` plans.

- [#483](https://github.com/handlemotion/dorks/pull/483) [`4df790c`](https://github.com/handlemotion/dorks/commit/4df790ce3a0c4b7c71258739b5d78944326fcddc) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Empty Nerds and Sessions groups now offer a row to start a new nerd or session. The new-session composer adds 2px between the attachment button and the message text.

## 0.28.0

### Minor Changes

- [#477](https://github.com/handlemotion/dorks/pull/477) [`7435fca`](https://github.com/handlemotion/dorks/commit/7435fcab849e85f2095e68a238689daebf43b9ed) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A nerd's Sessions list now groups its sessions by status (Needs you, In progress, In review, Failed, Done) and says what each one needs from you or is working on. Sessions can mark themselves as needing you.

### Patch Changes

- [#473](https://github.com/handlemotion/dorks/pull/473) [`306d81c`](https://github.com/handlemotion/dorks/commit/306d81c787c27be33195b5abad321c0b12f4aa8e) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Running subagents branch from a shared header in the chat thread. Each uses a colored Dork icon and shows its current step beneath its task.

- [#475](https://github.com/handlemotion/dorks/pull/475) [`564fc38`](https://github.com/handlemotion/dorks/commit/564fc38a077edfc9df5d80d10a8ccf48cfb52a5d) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Shipping cards resume tracking after an interrupted poll, including after an app update. When GitHub reports that every stage already finished and the settle window has passed, the card can show Shipped on the first refresh.

- [#482](https://github.com/handlemotion/dorks/pull/482) [`2358087`](https://github.com/handlemotion/dorks/commit/23580870cd374d01646c9543b8f43c81754abb26) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The sidebar’s Sessions menu opens a full-page list grouped by status, with archived sessions in their own section and a GitHub owner filter in the header.

- [#479](https://github.com/handlemotion/dorks/pull/479) [`1b3d03c`](https://github.com/handlemotion/dorks/commit/1b3d03ceae15af3256df78f214c159f60defa9f2) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Choose the model and effort from separate composer menus. GPT icons are larger, and running chats have more space between the message and the controls.

- [#476](https://github.com/handlemotion/dorks/pull/476) [`78378a7`](https://github.com/handlemotion/dorks/commit/78378a7cd30491ef850c627c86e4549b385a8629) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The sidebar groups code sessions under a foldable Sessions label, apart from the nerds, with each repository's section inside it.

## 0.27.0

### Minor Changes

- [#462](https://github.com/handlemotion/dorks/pull/462) [`ececc75`](https://github.com/handlemotion/dorks/commit/ececc7577a35d6e9bd9fc96cec8dbfd85c6f4a59) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents can now report a problem with Dorks itself (a broken setup, a hook or tool that misbehaves, or something you ask them to pass on) with a new `feedback_send` tool and skill, in every dork and on the Dorks MCP server for your other agents; each report becomes an issue in the Dorks repository.

- [#458](https://github.com/handlemotion/dorks/pull/458) [`0c3b70a`](https://github.com/handlemotion/dorks/commit/0c3b70aa558b9c55eee07bbe043b50acbbb5d8b5) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents now follow the pull requests a chat is about on their own, so they show in the side panel. When several chats follow the same PR, only the one responsible for it is woken by its CI, reviews and comments; the others just watch it.

- [#461](https://github.com/handlemotion/dorks/pull/461) [`a394024`](https://github.com/handlemotion/dorks/commit/a3940241a68656400dfafe3b09646fb73a1b3314) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Clicking a running subagent opens its own chat in a Chat details tab: its prompt, the calls it made and its report. Progress no longer shifts the whole window when it scrolls to a step.

### Patch Changes

- [#470](https://github.com/handlemotion/dorks/pull/470) [`6b92e64`](https://github.com/handlemotion/dorks/commit/6b92e642df137762cc03f001250bf1b69c0d83ae) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - OpenCode and Antigravity chats show commands, file reads and edits the way Claude's do (edits with their diff), and a turn the done gate sent back is no longer sent back again.

- [#456](https://github.com/handlemotion/dorks/pull/456) [`64830e2`](https://github.com/handlemotion/dorks/commit/64830e294cf0e9ba72a60a8ae0622fb8546a255e) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Cloud workspaces open faster: the app connects to the workspace you used last at once instead of loading this Mac's first, and scrolling back through a long cloud chat fetches older messages in fewer, larger pages.

- [#471](https://github.com/handlemotion/dorks/pull/471) [`3654313`](https://github.com/handlemotion/dorks/commit/365431339215370bf1bf240a5c29d39ec6a2f937) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Refresh GitHub credentials automatically in long-running cloud sandboxes so Git and GitHub CLI commands keep working after the initial token expires. Dorks direct users to the GitHub connection settings if authentication still fails.

- [#464](https://github.com/handlemotion/dorks/pull/464) [`dc836da`](https://github.com/handlemotion/dorks/commit/dc836da17e353c19a92f426d21f3261e91880a4b) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Connecting Neon from Settings › Verification now brings you back to that page in the desktop app, and finishing a GitHub App install started from Settings › Organization returns there instead of Connections.

- [#466](https://github.com/handlemotion/dorks/pull/466) [`b4415ee`](https://github.com/handlemotion/dorks/commit/b4415eef7ed64372c1917f7fc43b63c689044338) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Security hardening: teammates can no longer reach a local session through a nerd or control it (interrupt, mode, delete, merge), a sandbox can no longer exhaust the server's memory or force MCP token refreshes in a loop, MCP sign-ins must be for the server you added, and skills from this computer are no longer read through links out of their folder.

- [#472](https://github.com/handlemotion/dorks/pull/472) [`4cc8fcf`](https://github.com/handlemotion/dorks/commit/4cc8fcf5c0be26a5078e0181903f550a7046a401) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - New sessions remember your last model and effort in the same browser. The composer shows the model you selected while the agent confirms the switch.

- [#457](https://github.com/handlemotion/dorks/pull/457) [`c794648`](https://github.com/handlemotion/dorks/commit/c794648fe3c2f7bd8d9753e8530dcba3ad8a9043) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The shipping card names a workflow's job ("Production · Sync Worker secrets") and marks runs started by hand.

## 0.26.0

### Minor Changes

- [#451](https://github.com/handlemotion/dorks/pull/451) [`49b0efa`](https://github.com/handlemotion/dorks/commit/49b0efa258d7967bf0f9007eda17df2ddf3c8287) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents in cloud sessions can now ask to run a command or read a file on your Mac, as local sessions can: you allow it once per session from the chat, and your Mac's "Agents can ask" setting still applies.

- [#448](https://github.com/handlemotion/dorks/pull/448) [`254fb39`](https://github.com/handlemotion/dorks/commit/254fb392a21fdb477cb370064d90ddef661ba288) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Verification's production database now belongs to each build: set its read-only URL, see its masked copy's status and review its masking on the build's page. Settings › Verification keeps only where copies are kept, the nightly refresh, the allowance and deleting every copy.

### Patch Changes

- [#453](https://github.com/handlemotion/dorks/pull/453) [`13d817d`](https://github.com/handlemotion/dorks/commit/13d817dd3186afcf4e356502cc12f56ae28d8088) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Files an agent links in its answer now show with a file icon and open from its sandbox in Chat details, and agents are told to inline short snippets and link longer files instead of naming bare paths.

- [#454](https://github.com/handlemotion/dorks/pull/454) [`c40e5bd`](https://github.com/handlemotion/dorks/commit/c40e5bde5640a310cb287cedad25ed976bacaf26) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A subagent running in the background keeps its line above the status line, with what it is doing, until it finishes, even after the turn that started it ended.

- [#452](https://github.com/handlemotion/dorks/pull/452) [`4c0853e`](https://github.com/handlemotion/dorks/commit/4c0853e1dc554b6b6821495ff06b3fb3427c511f) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - In a running chat, the composer's controls (attach, where it runs, model, usage and send or stop) now sit in a row inside the message box, under the text. Both composers are rounder, with a black send button (white in dark mode) and a round, filled attach button. The model menu shows the agent's logo in grey and the effort as text (`Opus 5.5 Medium`). A new session without a chosen effort starts Opus 5.5 at medium.

- [#450](https://github.com/handlemotion/dorks/pull/450) [`26cd6b3`](https://github.com/handlemotion/dorks/commit/26cd6b3cefb78fb3db89556d676d4873e71b7b7e) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Menu rows now match the sidebar's rows (same text colour, icons and hover), keyboard shortcuts are smaller and show modifier keys as icons, a destructive row keeps the grey hover with a red icon, and toast icons are filled.

- [#447](https://github.com/handlemotion/dorks/pull/447) [`55a163b`](https://github.com/handlemotion/dorks/commit/55a163b0a080080085bc3721c7497b399d06a2d9) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Sentry automations now use the Sentry plugin's connection, so there is no separate Sentry form in Settings, and the project picker lists projects from every Sentry organization your token can see. A token saved in Settings before moves to the Sentry plugin on its own.

- [#445](https://github.com/handlemotion/dorks/pull/445) [`4b182f0`](https://github.com/handlemotion/dorks/commit/4b182f0887907d98d32179b9a0d3c1bc1750bde1) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The card at the top of Settings › Verification is shorter.

## 0.25.2

### Patch Changes

- [#443](https://github.com/handlemotion/dorks/pull/443) [`6c2aa16`](https://github.com/handlemotion/dorks/commit/6c2aa163f2345872418ee87abd45825c54f6fb67) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Copying a debug ID, or anything else copied from a menu, works again in the desktop app instead of showing a permission error.

- [#438](https://github.com/handlemotion/dorks/pull/438) [`e4225e9`](https://github.com/handlemotion/dorks/commit/e4225e9cbe93b634478389c5b7323a71d608162b) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Keyboard shortcuts show as keycaps in menus and tooltips, the composer's tooltips list each action with its keys, and the chat menu drops its session facts.

- [#441](https://github.com/handlemotion/dorks/pull/441) [`dcafb4c`](https://github.com/handlemotion/dorks/commit/dcafb4cbc3afb7e670024f00ae0a9b4fbdcb3958) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Verification cards say what happened in plain words (Verified, no regressions; Found a regression; Could not verify), and a run from a box on an older bridge shows one line instead of an empty card.

- [#444](https://github.com/handlemotion/dorks/pull/444) [`cb93d9a`](https://github.com/handlemotion/dorks/commit/cb93d9af882543e0256465e06fa592480bcdbcaa) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Notifications now match the app's light or dark theme instead of being blue, and always appear at the bottom right.

- [#442](https://github.com/handlemotion/dorks/pull/442) [`86ad4e6`](https://github.com/handlemotion/dorks/commit/86ad4e69373fc47687ee17102c662e2563109883) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Settings › Verification leads with a hosted copy of any Postgres (Neon, Supabase, RDS, PlanetScale Postgres), keeps your own Neon as the alternative, and lists how your data is kept: read-only, masked as it is copied, checked, yours alone and deleted when you stop.

- [#442](https://github.com/handlemotion/dorks/pull/442) [`86ad4e6`](https://github.com/handlemotion/dorks/commit/86ad4e69373fc47687ee17102c662e2563109883) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Settings pages drop the header bar for a large page title, like Builds and Automations. Settings › Verification opens with a card on how your production data is kept, linking to a new docs page with the details.

## 0.25.1

### Patch Changes

- [#436](https://github.com/handlemotion/dorks/pull/436) [`36a2f86`](https://github.com/handlemotion/dorks/commit/36a2f86ae01df5e7a5d7a6df8e12b15983095f35) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Dorks Free workspaces no longer show Builds in the sidebar, since their sessions run on your Mac and builds are cloud machines.

- [#434](https://github.com/handlemotion/dorks/pull/434) [`f526d2b`](https://github.com/handlemotion/dorks/commit/f526d2bdfa9fef737800b2e3fdaee8d6f44243b6) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Chat menus are shorter: one flat list (Rename, Mark done, Stop or Wake up, Copy, Send feedback, Delete) with a one-line summary, and Send feedback opens a dialog. The header's archive button and the sidebar row's ••• are gone; mark a chat done from its row's ✓.

- [#435](https://github.com/handlemotion/dorks/pull/435) [`bb770f8`](https://github.com/handlemotion/dorks/commit/bb770f8bc0f53bde92ded3ac1f06a8d849fbee15) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Profile pictures and organization logos with a plain white or transparent margin are trimmed when uploaded, so they fill their rounded frame instead of sitting inset with square corners.

## 0.25.0

### Minor Changes

- [#425](https://github.com/handlemotion/dorks/pull/425) [`f936b3e`](https://github.com/handlemotion/dorks/commit/f936b3edfb7a5deae4a1b9e1aae017786f970204) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A chat's right-click menu and its ••• menu are wider and show icons, with more actions: Rename, Mark as read, Stop, Open in (the pull request, repository or branch on GitHub), Copy (link, branch name, pull request link, session ID), Archive and Delete. The ••• menu has a search field.

- [#433](https://github.com/handlemotion/dorks/pull/433) [`61c7c24`](https://github.com/handlemotion/dorks/commit/61c7c24a24a3aa50fb8bf6d48600566106585774) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A chat's menus follow one layout: Rename (⌥⌘R), New session in the repo, Mark done (⇧⌘E), Stop session (stops the agent and puts its computer to sleep) or Wake up (starts it without a message), Open in, Copy, More, Give feedback, Report session, and the session's details. Sidebar rows show Mark done and ••• on hover, and can be marked unread.

- [#421](https://github.com/handlemotion/dorks/pull/421) [`5aa95fb`](https://github.com/handlemotion/dorks/commit/5aa95fb88b6ce6b8b937ce476bbbac82568ce0a9) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - In a team, a chat's bar shows the faces of the people in it (dimmed when they are not looking) with a + to add teammates, and a chat's right-click menu in the sidebar has Add people; the Private / Team choice in the composer is gone. On Dorks Free the composer no longer shows the Local / Cloud choice.

- [#429](https://github.com/handlemotion/dorks/pull/429) [`eaf75bb`](https://github.com/handlemotion/dorks/commit/eaf75bb9a7b5ec3f2c827956e3bc3150a680fd75) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents can now debug a chat themselves: they read its sandbox, its connection history and its transcript through Dorks, with no Boat API key to paste. To let one chat debug another, choose Copy, then Debug ID, in that chat's ••• menu (or its right-click menu in the sidebar) and paste the ID in. It gives read-only access for 24 hours.

- [#408](https://github.com/handlemotion/dorks/pull/408) [`f7a457e`](https://github.com/handlemotion/dorks/commit/f7a457eded1753b2b2994c02b8a93b4d70f7b443) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Settings save from one Save in the page header instead of a button above every section, with red buttons only where they matter at the end of a page. A new Billing page shows your plan next to Dorks Teams to upgrade or manage billing, and Claude Code Mode now sticks for organizations Dorks runs in the cloud.

- [#417](https://github.com/handlemotion/dorks/pull/417) [`1a84f4e`](https://github.com/handlemotion/dorks/commit/1a84f4e5a6ea2080e07605dafc7b3b1c2641d0df) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - While a Dork runs subagents, each running one gets a line above its status line saying what it is doing now and how long it has run; click a row to open it in Progress.

- [#432](https://github.com/handlemotion/dorks/pull/432) [`b5a2389`](https://github.com/handlemotion/dorks/commit/b5a2389a91dc0a2f855c5d4203b6294f2d886b17) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Verification gets closer to production: agents turn production traffic (an access log, a HAR or a Sentry export) into a sanitized load with `verification_traffic`, stress a change with concurrency that doubles each round, and follow two new built-in skills on configuring runs and bringing in prod-like data safely.

- [#427](https://github.com/handlemotion/dorks/pull/427) [`5a01959`](https://github.com/handlemotion/dorks/commit/5a019595a24603e170b572bd114de275f263cebc) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A chat's menus can wake a sleeping session without sending a message (Wake up), put an idle one to sleep now (Go to sleep), and stop a working one and archive it in one step (Stop and archive).

### Patch Changes

- [#418](https://github.com/handlemotion/dorks/pull/418) [`3fea9a5`](https://github.com/handlemotion/dorks/commit/3fea9a56ed46340ea7dc767f323cf44e17262243) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Opening a chat in the desktop app lands at its newest message again, instead of sometimes jumping to the top or the middle of the conversation. Scrolling down while a chat is running no longer stops it following new messages.

- [#424](https://github.com/handlemotion/dorks/pull/424) [`2c46f64`](https://github.com/handlemotion/dorks/commit/2c46f64a7f743f6cc3c84ec2a54ebd7a558dfe51) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Profile pictures and organization logos uploaded to Dorks Cloud now show in the desktop app instead of initials.

- [#422](https://github.com/handlemotion/dorks/pull/422) [`ac4416a`](https://github.com/handlemotion/dorks/commit/ac4416a27379e841c944983ca943ad41922ff016) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Every card in the chat (secure inputs, computer access, notices) now sits as far from the text around it as tool lines do. A machine change card is simpler: the agent's note with Review and Approve on the right, and once approved it becomes the build's steps instead of a second card.

- [#423](https://github.com/handlemotion/dorks/pull/423) [`fdb81f5`](https://github.com/handlemotion/dorks/commit/fdb81f5ca1f9c0cfc9c2e9943f88ab37d2279eae) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Menu rows (the organization switcher, a chat's menu and right-click menus) are now 30px, the same height as the sidebar's rows.

- [#415](https://github.com/handlemotion/dorks/pull/415) [`aa0a5f0`](https://github.com/handlemotion/dorks/commit/aa0a5f0098376e917d23a17db554669b5c953ea2) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Menus' shadow now sits only under them, with nothing at the sides.

- [#416](https://github.com/handlemotion/dorks/pull/416) [`4ce57d7`](https://github.com/handlemotion/dorks/commit/4ce57d7d5d3fc7344581d49ce7ceee7cadda629b) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Settings tidy-up: unsaved changes now use the app's usual toast, sign out sits with your profile, leaving or deleting an organization sits with its name, and pages that were a single button are now a simple empty state with that action.

- [#419](https://github.com/handlemotion/dorks/pull/419) [`fa64671`](https://github.com/handlemotion/dorks/commit/fa6467184a4fcabf7d32e2764788cf691f282c23) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Settings has a Machine page for shared variables and the base snapshot, with the snapshot's status and your own snapshot in one group. In the cloud, the GitHub app's installations moved to Organization.

- [#410](https://github.com/handlemotion/dorks/pull/410) [`b8eaef5`](https://github.com/handlemotion/dorks/commit/b8eaef5b15d57709a8600de751a9b3f4760cc981) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Settings are tidier: unsaved changes are saved from a toast in the bottom-right corner, every input and menu is the same width, pictures and logos are set by clicking them, and Billing shows plan cards with a Monthly / Yearly switch. Buttons no longer sit above sections.

- [#412](https://github.com/handlemotion/dorks/pull/412) [`1c4735b`](https://github.com/handlemotion/dorks/commit/1c4735b7370bf4ae04b953642d1492a993ab2a98) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The bottom of the sidebar is now one row: Change server, Settings and the app's version, which opens What's new, Docs and Report a problem.

- [#431](https://github.com/handlemotion/dorks/pull/431) [`33c08f5`](https://github.com/handlemotion/dorks/commit/33c08f5eca058866a9ef96e5d58a2ae441964a3b) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Verification is stricter and easier to set up: a run no longer passes when its requests only got 404s or 401s, a route your change broke with a 4xx fails the check, and pushing new commits to an open PR asks the agent to verify them. Agents can try a Verification plan in seconds with `verification_run` `check: true` before saving it.

- [#413](https://github.com/handlemotion/dorks/pull/413) [`052f628`](https://github.com/handlemotion/dorks/commit/052f6280dec00135f3b64091022b71e15d36888f) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The version menu at the bottom of the sidebar opens from the button's left edge, and the release you are running is marked in blue.

- [#420](https://github.com/handlemotion/dorks/pull/420) [`f46507c`](https://github.com/handlemotion/dorks/commit/f46507caa68ee6eaed0acf3d3ab37574a85be3d2) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - An agent can fix a machine change it already submitted: editing it withdraws the submission (its chat card shows Withdrawn) until it submits again, so you no longer have to reject it first.

## 0.24.0

### Minor Changes

- [#402](https://github.com/handlemotion/dorks/pull/402) [`6f902ec`](https://github.com/handlemotion/dorks/commit/6f902ece71a822cf96c1bd5137c7b58c03c8a182) Thanks [@handlemotion](https://github.com/handlemotion)! - The Twin Engine is now the Preview environment, and an agent's prod-like A/B run shows up in the chat as a card: its steps live, then the verdict and a link to the check.

### Patch Changes

- [#407](https://github.com/handlemotion/dorks/pull/407) [`4bb70d5`](https://github.com/handlemotion/dorks/commit/4bb70d5bd2ae79f6a755faa6ad5e447419291cbe) Thanks [@handlemotion](https://github.com/handlemotion)! - Codex sessions now meet the same check as Claude before opening a pull request: tested on the running software, then verified where Verification is set up.

- [#403](https://github.com/handlemotion/dorks/pull/403) [`9c514f0`](https://github.com/handlemotion/dorks/commit/9c514f0aea8803605901df82f7702ba1c363c4ac) Thanks [@handlemotion](https://github.com/handlemotion)! - A preview run that could not finish shows its error in a red frame around the step that stopped it; a regression shows its count of issues on the Compare row, listed on hover. The Chat details tab is now called Prod check, and cards in the thread keep their left border again.

- [#406](https://github.com/handlemotion/dorks/pull/406) [`a8a4c85`](https://github.com/handlemotion/dorks/commit/a8a4c8559146477f50cff3a1d8ba862a30fdb0ba) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A merged PR's ship card stays where it merged instead of pulling every other recent ship in with it. A new session starts in the build and repository of the last one you sent (a repository group's + uses the build last used with that repository) instead of the first repository.

- [#400](https://github.com/handlemotion/dorks/pull/400) [`db39cd4`](https://github.com/handlemotion/dorks/commit/db39cd4b078508c2129be94ba5df1e06ca5b118a) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A message's time now always shows in its hover toolbar instead of the left margin, and the chat's table of contents sits 2px closer to the edge.

- [#404](https://github.com/handlemotion/dorks/pull/404) [`5183e23`](https://github.com/handlemotion/dorks/commit/5183e23d03912d9b86a4257f49e08e005826ed84) Thanks [@handlemotion](https://github.com/handlemotion)! - The Preview environment is now Verification: the Chat details tab is Verifications, and the agent's tool is `verification_run`. Opening a pull request is now where a change is checked: the agent is asked to test it on the running software first, then, where Verification is set up, to run it. The card has dividers in dark mode.

## 0.23.1

### Patch Changes

- [#394](https://github.com/handlemotion/dorks/pull/394) [`0ec36e9`](https://github.com/handlemotion/dorks/commit/0ec36e960f865cb51f214dc6e44137d5de1674c9) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The Set up Dorks card is one line per step again, with at most one button on the right and no explanations.

- [#398](https://github.com/handlemotion/dorks/pull/398) [`22ad501`](https://github.com/handlemotion/dorks/commit/22ad501c76aff78c8f0e591220058d38345acfce) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - In a cloud workspace, a new chat's first message shows as soon as the session starts, even when the live stream lags; changing the theme no longer reloads every open chat.

- [#399](https://github.com/handlemotion/dorks/pull/399) [`560c180`](https://github.com/handlemotion/dorks/commit/560c180ad34727b088533c8a002cccfd9c847bc5) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The agent's request to merge a pull request is now one row in the chat: the PR, its title, Not now and Merge.

- [#397](https://github.com/handlemotion/dorks/pull/397) [`5f44f0a`](https://github.com/handlemotion/dorks/commit/5f44f0a5c16d2ee7512ab87f52fd5d5630aa54d1) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Pull request tabs load faster and show a skeleton while they load, instead of "No changes yet" and a grey icon that looked like a draft.

- [#391](https://github.com/handlemotion/dorks/pull/391) [`b7880da`](https://github.com/handlemotion/dorks/commit/b7880da342be7304f66f75c3667ce89715a04e35) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Removing a queued message now puts it back in the composer (its text, images and reply) instead of discarding it. Queued messages can be reordered by dragging their handle, or with Space and the arrow keys.

- [#396](https://github.com/handlemotion/dorks/pull/396) [`09eff8e`](https://github.com/handlemotion/dorks/commit/09eff8ef530836fb04fe8693943cc9ccaacff249) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Each merged pull request now has its own shipping card that stays where the PR merged in the chat; merges that ship at the same time stack their cards together instead of sharing one. Skipped checks show as skipped in a pull request's Checks.

## 0.23.0

### Minor Changes

- [#387](https://github.com/handlemotion/dorks/pull/387) [`d1d524b`](https://github.com/handlemotion/dorks/commit/d1d524befd217a67e52f7146c347d00e253f44b6) Thanks [@handlemotion](https://github.com/handlemotion)! - The Twin Engine is now the Preview environment, and an agent's prod-like A/B run shows up in the chat as a card: its steps live, then the verdict and a link to the check.

- [#381](https://github.com/handlemotion/dorks/pull/381) [`0125983`](https://github.com/handlemotion/dorks/commit/01259836da8fbccf54b58937751e58f68ffdf8ed) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Settings is now seven pages instead of fourteen, each with an On this page list. A cloud workspace and a local one each show only the settings they use, and pages show placeholders while they load instead of "Loading…".

- [#385](https://github.com/handlemotion/dorks/pull/385) [`f3dfe69`](https://github.com/handlemotion/dorks/commit/f3dfe6976f700a0a2beb734929d3897ddcb5554c) Thanks [@handlemotion](https://github.com/handlemotion)! - Preview environment (formerly Twin Engine): set it up on a build's page (the service to start, the requests to replay, migrations), and agents' prod-like A/B runs now give each half a fresh copy of scrubbed production, test uncommitted changes, and finish faster.

### Patch Changes

- [#380](https://github.com/handlemotion/dorks/pull/380) [`caba204`](https://github.com/handlemotion/dorks/commit/caba2043f76d5f002c373d4b9bd30e8305247d14) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Updates download in the background as soon as they are published, so the sidebar shows "Update ready" and Restart installs them in a second or two. Updates also check that the version they were signed for is the one offered.

- [#390](https://github.com/handlemotion/dorks/pull/390) [`635778d`](https://github.com/handlemotion/dorks/commit/635778dbb88d1015dd87148d78037a9d31db23f1) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents show screenshots taken after their last change: an older screenshot is refused, and an answer that shows one is sent back for new ones.

- [#389](https://github.com/handlemotion/dorks/pull/389) [`c0d992f`](https://github.com/handlemotion/dorks/commit/c0d992fe9a6c6243873ccb534d35377e7269cd9a) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Agents open pull requests ready for review, never as drafts, unless you allow drafts with the `DORKS_DRAFT_PRS=1` shared variable. When you ask, they mark a draft ready.

- [#383](https://github.com/handlemotion/dorks/pull/383) [`9b5d4b1`](https://github.com/handlemotion/dorks/commit/9b5d4b1d2a76015c860e9f80adc474ff13f7ab39) Thanks [@handlemotion](https://github.com/handlemotion)! - Security hardening: the app hands its server token only to its own page, previews can no longer replace the app window, the local server refuses requests addressed to any other host name, and sandboxes are held to limits on concurrent requests and image sizes.

- [#378](https://github.com/handlemotion/dorks/pull/378) [`f910773`](https://github.com/handlemotion/dorks/commit/f910773335353dada2155987643110311ee25eac) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A pull request's Stack list now shows the top of the stack first, and stacked PRs in the New tab hang from their parent on tree lines.

## 0.22.0

### Minor Changes

- [#373](https://github.com/handlemotion/dorks/pull/373) [`5366b71`](https://github.com/handlemotion/dorks/commit/5366b7120ef9791b929d6a7fefb6f240101194e5) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Connect Claude with one button: Sign in with Claude runs Claude Code's sign-in for you and saves its token, so there is no terminal step. Pasting a token still works.

- [#374](https://github.com/handlemotion/dorks/pull/374) [`fe65cd8`](https://github.com/handlemotion/dorks/commit/fe65cd8797d2a7ed33649d6a70acfd46654a3074) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Codex now signs in only with Sign in with ChatGPT in Dorks. The Boat environment option is gone; if you used it, sign in with ChatGPT once in Settings.

- [#370](https://github.com/handlemotion/dorks/pull/370) [`2d77d3b`](https://github.com/handlemotion/dorks/commit/2d77d3bc489c3d5f34c74a2e43e025dd0221ec09) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Sessions on this computer now use your own Claude Code, Codex and Antigravity logins, so they no longer need a token saved in Dorks, and Dorks no longer overwrites your Antigravity sign-in.

- [#371](https://github.com/handlemotion/dorks/pull/371) [`1645041`](https://github.com/handlemotion/dorks/commit/16450418eb1fd69a6803a0196eaccbe85d9e220d) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - In a team on Dorks Cloud, a new chat is private to you until you share it: pick Private or Team under the message box, or use Share with team (and Make private) in the chat's ••• menu or its right-click menu in the sidebar.

### Patch Changes

- [#376](https://github.com/handlemotion/dorks/pull/376) [`67757c0`](https://github.com/handlemotion/dorks/commit/67757c0c2f76ca889c407b4144b5dbd93fbe9eee) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Sign in with ChatGPT works from any browser: away from the computer running Dorks, or after Other computer, it shows a code to enter on OpenAI's page instead of ending on a localhost page that will not load.

## 0.21.1

### Patch Changes

- [#368](https://github.com/handlemotion/dorks/pull/368) [`c77f5c6`](https://github.com/handlemotion/dorks/commit/c77f5c63820143b45f84efbf71cdfeb76276ee2e) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - A Dorks Teams workspace opens faster: the app reconnects to the organization you used last without waiting on Dorks Cloud first. A request the connection never answers no longer leaves a list or chat stuck loading; it is retried after 30 seconds.

- [#367](https://github.com/handlemotion/dorks/pull/367) [`cbef827`](https://github.com/handlemotion/dorks/commit/cbef8278cf165ae1fd11b875dbfcd487981862fd) Thanks [@handlemotion](https://github.com/handlemotion)! - When you tell an agent in the chat to merge a pull request, it merges it instead of sending you a Merge / Not now card first.

- [#366](https://github.com/handlemotion/dorks/pull/366) [`6853497`](https://github.com/handlemotion/dorks/commit/68534974732bd3a02591aff94f4ae82e4d877604) Thanks [@handlemotion](https://github.com/handlemotion)! - The merged-PR push guard no longer blocks the fix it asks for (switching to a new branch and pushing it in one command), and the late-push notice only fires for commits added on top of the merged work that are in no PR.

## 0.21.0

### Minor Changes

- [#362](https://github.com/handlemotion/dorks/pull/362) [`426f7af`](https://github.com/handlemotion/dorks/commit/426f7af48190d74f7554b06edefd801cbb141242) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks has one paid plan: Dorks Teams at $10 a month or $96 a year per organization, with production-like checks on every PR included. The Dorks Cloud plan is retired.

### Patch Changes

- [#364](https://github.com/handlemotion/dorks/pull/364) [`f6325a0`](https://github.com/handlemotion/dorks/commit/f6325a07bf34134d2a9e44243fc16ca483247b0c) Thanks [@handlemotion](https://github.com/handlemotion)! - Settings › Organization has a Manage billing button for the owner of a paid organization: change the payment method, see invoices, switch between monthly and yearly, or cancel.

- [#365](https://github.com/handlemotion/dorks/pull/365) [`ed673f1`](https://github.com/handlemotion/dorks/commit/ed673f1f3782973573e21bd9f67f98cd88db1add) Thanks [@handlemotion](https://github.com/handlemotion)! - Agents are stopped before they push to the branch of a PR that already merged (or closed), and told to open a new PR from main instead; a push that still lands there is reported to the agent once.

## 0.20.1

### Patch Changes

- [#359](https://github.com/handlemotion/dorks/pull/359) [`e7e8e34`](https://github.com/handlemotion/dorks/commit/e7e8e340c8e768685402189bdd64cf458ad9b3df) Thanks [@handlemotion](https://github.com/handlemotion)! - Settings › Boat on a Dorks Teams workspace has Sign in with Boat: connect or disconnect your Boat account there, with the API key as a fallback.

- [#361](https://github.com/handlemotion/dorks/pull/361) [`0d0bc36`](https://github.com/handlemotion/dorks/commit/0d0bc360dfb55b11a5009331c377b507a74677e2) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The model menu always names a real model (Claude Opus 5.5, or the GPT model when only ChatGPT is connected) with its effort picker, in a cloud organization too; no more "Default model". The organization switcher shows your own picture for your personal workspace while an organization is open, and the organization's GitHub avatar when it has no logo.

## 0.20.0

### Minor Changes

- [#352](https://github.com/handlemotion/dorks/pull/352) [`b174ba5`](https://github.com/handlemotion/dorks/commit/b174ba5f5f4f17d4f0d9d910e66f58f3f15ae865) Thanks [@handlemotion](https://github.com/handlemotion)! - When a pull request is ready, the agent now asks you to merge it with a Merge / Not now card in the chat, then carries on with your answer instead of stopping at a standby note.

### Patch Changes

- [#356](https://github.com/handlemotion/dorks/pull/356) [`c286e32`](https://github.com/handlemotion/dorks/commit/c286e32ea78957f2df5cabea0209f61df75fc7f3) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks Teams connects your Boat account with Sign in with Boat instead of a pasted API key; a key still works as a fallback.

- [#354](https://github.com/handlemotion/dorks/pull/354) [`f12ed7a`](https://github.com/handlemotion/dorks/commit/f12ed7a3070c219abb4a1d9220fa0a95212976d0) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks Cloud chats stay live: a read that goes quiet reconnects within seconds (also after sleep or a network change), your first message shows while the dork starts, the sidebar follows each session's state, and answers stream without waiting on the server between chunks.

- [#351](https://github.com/handlemotion/dorks/pull/351) [`9655213`](https://github.com/handlemotion/dorks/commit/96552133e911d6cd9c8d16142518991c8db531a3) Thanks [@handlemotion](https://github.com/handlemotion)! - The model picker no longer shows "Claude Code" as if it were a model; an unresolved default now reads "Default model".

- [#355](https://github.com/handlemotion/dorks/pull/355) [`9020c64`](https://github.com/handlemotion/dorks/commit/9020c64735a28d39d936c9ad3dabf9c8eaabd24e) Thanks [@handlemotion](https://github.com/handlemotion)! - An open chat follows the agent live from its first second: it no longer sat on "starting up" and then showed half a minute of work at once, and a running turn streams into the chat without the app reading the transcript again for every word.

- [#353](https://github.com/handlemotion/dorks/pull/353) [`2132749`](https://github.com/handlemotion/dorks/commit/21327493e492793731062cdc0ded4ca1a00c9704) Thanks [@handlemotion](https://github.com/handlemotion)! - Your Merge / Not now answer now reaches the agent at the end of its current turn instead of being folded into it, and a merge interrupted by a restart can be answered again.

- [#347](https://github.com/handlemotion/dorks/pull/347) [`cb38c0f`](https://github.com/handlemotion/dorks/commit/cb38c0fae56fd1417473dc9cf6ee609e27df3771) Thanks [@handlemotion](https://github.com/handlemotion)! - Merging a pull request now shows a spinner on Confirm merge until GitHub has merged it, instead of flipping to Merged the moment you click.

## 0.19.1

### Patch Changes

- [#345](https://github.com/handlemotion/dorks/pull/345) [`2b03695`](https://github.com/handlemotion/dorks/commit/2b036958ce13ed72899cdbf82f79303888e09e16) Thanks [@handlemotion](https://github.com/handlemotion)! - An open chat follows the agent live again in the desktop app: it no longer froze on "waiting for your next message" and then showed the whole answer at once when the window was wrongly reported as hidden.

- [#344](https://github.com/handlemotion/dorks/pull/344) [`4b8637e`](https://github.com/handlemotion/dorks/commit/4b8637eda9b8e6897da91bafce7603714f91707a) Thanks [@handlemotion](https://github.com/handlemotion)! - Every Dorks install on a Boat account now shares one base snapshot per installer version instead of saving its own, so extra installs and dev servers no longer fill the account with billed saved snapshots. An install on its old per-install snapshot switches on its next start and deletes the old one.

## 0.19.0

### Minor Changes

- [#338](https://github.com/handlemotion/dorks/pull/338) [`a3b28df`](https://github.com/handlemotion/dorks/commit/a3b28dfd05d66d0868355d141bf068fad88ab8f7) Thanks [@handlemotion](https://github.com/handlemotion)! - When an agent shows a running preview, the chat now shows the page itself under "Opened a preview", with an Open button in the contrast of the page.

### Patch Changes

- [#340](https://github.com/handlemotion/dorks/pull/340) [`9fffca0`](https://github.com/handlemotion/dorks/commit/9fffca0a2ac66f9d88943fe41ff84ad0d7f838d9) Thanks [@handlemotion](https://github.com/handlemotion)! - Local sessions no longer go to sleep when idle, so a message reaches the agent at once instead of waiting for it to start again.

## 0.18.1

### Patch Changes

- [#337](https://github.com/handlemotion/dorks/pull/337) [`a578fdc`](https://github.com/handlemotion/dorks/commit/a578fdc083a1281dc72d8722a905094369b1a012) Thanks [@handlemotion](https://github.com/handlemotion)! - Archiving, restoring, renaming and merging now show at once instead of waiting for the server, and the app, chats and cloud transcripts open faster.

- [#335](https://github.com/handlemotion/dorks/pull/335) [`5985a8b`](https://github.com/handlemotion/dorks/commit/5985a8bd948ddf9ebb6ff4c611d0de46d4a1c874) Thanks [@handlemotion](https://github.com/handlemotion)! - Claude sessions start answering in a few seconds instead of about half a minute when you have MCP servers connected, and a pull request shows as merged as soon as you merge it instead of keeping its green merge button for several seconds.

## 0.18.0

### Minor Changes

- [#332](https://github.com/handlemotion/dorks/pull/332) [`b17bd6b`](https://github.com/handlemotion/dorks/commit/b17bd6bf9a6750a4831c341c924616c01cc80b22) Thanks [@handlemotion](https://github.com/handlemotion)! - Settings › Twin Engine, for teams on Dorks Teams or Dorks Cloud: sessions test against a scrubbed copy of production, each on a database branch of its own. Connect Neon and click your production project, or let Dorks host it in the region you pick; masking, the first copy and a nightly refresh are set up for you. Setup agents now propose the app's database in the machine draft.

### Patch Changes

- [#333](https://github.com/handlemotion/dorks/pull/333) [`33751d6`](https://github.com/handlemotion/dorks/commit/33751d60a4b18233234732ad099661d06275b61e) Thanks [@handlemotion](https://github.com/handlemotion)! - Teams and Cloud workspaces connect again in the desktop app instead of sitting on "Reconnecting to the server…".

## 0.17.0

### Minor Changes

- [#330](https://github.com/handlemotion/dorks/pull/330) [`8914739`](https://github.com/handlemotion/dorks/commit/891473995ae804608eed5dfbfa2cbcd1187ad829) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks Free runs chats on your Mac only, and you can keep driving them from your phone while the Mac is on. Sandboxes come with Dorks Teams or Dorks Cloud, so free setup no longer asks for Boat. Every workspace is now labelled by its plan: Free, Teams or Cloud.

### Patch Changes

- [#328](https://github.com/handlemotion/dorks/pull/328) [`352590b`](https://github.com/handlemotion/dorks/commit/352590becf1900097ea4592a540d19606f68f484) Thanks [@handlemotion](https://github.com/handlemotion)! - Local sessions start on macOS again: they no longer hang on "starting up". A local session that keeps stopping right after it starts now says so in the chat.

## 0.16.0

### Minor Changes

- [#325](https://github.com/handlemotion/dorks/pull/325) [`82f3e02`](https://github.com/handlemotion/dorks/commit/82f3e029b996c1a831ca7f0f12b79f63f7deb290) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks Cloud orgs show their sandbox hours in the sidebar: hours used or trial hours left, a warning from 80%, and Subscribe or Manage plan in the browser when they run out.

- [`0f8ee83`](https://github.com/handlemotion/dorks/commit/0f8ee83fc305f2016892b5cd5844832ad4ae25a1) Thanks [@handlemotion](https://github.com/handlemotion)! - Paid workspaces now always run in Dorks Cloud: a workspace this Mac still runs moves there on its own, with its chats, builds, automations and the rest. The free personal workspace can also be moved into a team, and a failing sandbox no longer repeats the same error line.

- [#316](https://github.com/handlemotion/dorks/pull/316) [`f86b657`](https://github.com/handlemotion/dorks/commit/f86b6575b9196e8bda8ad4bf06b4b19383576758) Thanks [@handlemotion](https://github.com/handlemotion)! - Edit your Dorks Cloud profile in the app: Settings › Account sets your name and picture and lists where you are signed in, with Sign out for each; Settings › Organization uploads the team's logo. Pictures show in the org switcher, the account menu, on teammates' messages and in the member list.

- [#324](https://github.com/handlemotion/dorks/pull/324) [`045dfff`](https://github.com/handlemotion/dorks/commit/045dffff5e0ed1e1751881ce02e0430bfc2316ef) Thanks [@handlemotion](https://github.com/handlemotion)! - Chat mode is gone: sessions are code or nerd, and the sidebar lists them without a workspace switcher. Existing chats stay as code sessions under Other, and chat automations are paused until their triggers name a repository.

### Patch Changes

- [#322](https://github.com/handlemotion/dorks/pull/322) [`57fe8db`](https://github.com/handlemotion/dorks/commit/57fe8db99b8b4d5a4ca8d97711d0e4dad0b94da1) Thanks [@handlemotion](https://github.com/handlemotion)! - The first message of a new session can mention the repository's files with `@` and name skills with `/` anywhere in the text, local sessions included.

- [#320](https://github.com/handlemotion/dorks/pull/320) [`1ac381d`](https://github.com/handlemotion/dorks/commit/1ac381d675ac3135a4989e7fc745dbf408b834ce) Thanks [@handlemotion](https://github.com/handlemotion)! - The website's feature cards read more clearly, and the first card now covers cloud machines for agents together with team workspaces.

- [#318](https://github.com/handlemotion/dorks/pull/318) [`af0aba1`](https://github.com/handlemotion/dorks/commit/af0aba10c4424e2e3b0ac7afc2ceef6827b01e35) Thanks [@handlemotion](https://github.com/handlemotion)! - A nerd's details now list every pull request its sessions opened, not only each worker's latest. The new session composer shows where it runs before the repository.

- [#321](https://github.com/handlemotion/dorks/pull/321) [`54d7c4f`](https://github.com/handlemotion/dorks/commit/54d7c4fadc2491e173ede2be27e230786abef1e6) Thanks [@handlemotion](https://github.com/handlemotion)! - The sidebar lists a repository's local sessions in a section of their own, apart from its cloud ones, each marked with a Cloud or Laptop icon. A section's + starts the new session in the same place.

- [#323](https://github.com/handlemotion/dorks/pull/323) [`681a130`](https://github.com/handlemotion/dorks/commit/681a130963ce5ad56d8b4b89280c459d41a9fed8) Thanks [@handlemotion](https://github.com/handlemotion)! - The sidebar marks a session's open pull request with a red conflict icon when it has merge conflicts, so a PR that can't merge no longer looks green.

## 0.15.0

### Minor Changes

- [#312](https://github.com/handlemotion/dorks/pull/312) [`e5382f8`](https://github.com/handlemotion/dorks/commit/e5382f8cfc200e30008d418ccad5a6b5810e8613) Thanks [@handlemotion](https://github.com/handlemotion)! - Connect Codex with Sign in with ChatGPT: Dorks keeps the sign-in on your computer and gives each Codex sandbox a short-lived access token, so no Boat environment is needed.

- [#308](https://github.com/handlemotion/dorks/pull/308) [`a47c74a`](https://github.com/handlemotion/dorks/commit/a47c74abba13d8dedf4312df19c21ae44a7a92d6) Thanks [@handlemotion](https://github.com/handlemotion)! - Codex sessions (GPT models) now work like Claude's: a message sent mid-turn steers the running turn, the done gates send untested or unshipped work back, PR events wake the agent, and the owner's MCP servers, skills, images and crew roles reach Codex. You can switch a running Codex session's model and effort from the model menu.

- [#314](https://github.com/handlemotion/dorks/pull/314) [`1467015`](https://github.com/handlemotion/dorks/commit/146701546149eb33da4c546f1c7dd2bb07409a57) Thanks [@handlemotion](https://github.com/handlemotion)! - Cloud organizations connect GitHub through the Dorks Agents app: onboarding has a Connect GitHub step, the new-session picker lists the app's repositories (with Add repositories on GitHub), and Settings › Organization shows the linked account. GitHub's round trip brings you back to where you started.

- [#304](https://github.com/handlemotion/dorks/pull/304) [`42170c9`](https://github.com/handlemotion/dorks/commit/42170c933655effda29f1c1737befb9281e16223) Thanks [@handlemotion](https://github.com/handlemotion)! - New sessions can run Local, on your Mac with the Claude Code (or other agent) CLI you already have, in their own git worktree of the repository, instead of in a cloud sandbox: pick Cloud or Local next to the repository in the message box. Cloud stays the default; archiving a local session removes its worktree, and its next message brings it back.

### Patch Changes

- [#311](https://github.com/handlemotion/dorks/pull/311) [`b499907`](https://github.com/handlemotion/dorks/commit/b499907cafeabe28078ea3a5d414e535be8987e5) Thanks [@handlemotion](https://github.com/handlemotion)! - Antigravity's Google sign-in works for a Dorks Cloud or Teams org: the sign-in runs in a cloud sandbox, so after approving, paste the address your browser ends on (the field is open right away).

- [#310](https://github.com/handlemotion/dorks/pull/310) [`82fa10d`](https://github.com/handlemotion/dorks/commit/82fa10db8a009fb226b5ffe9097ca98e8813a2e1) Thanks [@handlemotion](https://github.com/handlemotion)! - Codex sessions list their skills in the `/` menu, and changing the effort while on Codex's default model now takes effect.

- [#309](https://github.com/handlemotion/dorks/pull/309) [`fa10397`](https://github.com/handlemotion/dorks/commit/fa10397702e600a617d467c69e8d34c05d3392d2) Thanks [@handlemotion](https://github.com/handlemotion)! - In a running session the model menu lists every model its agent can switch to, each with the effort it starts at, instead of showing other agents' models greyed out.

- [#307](https://github.com/handlemotion/dorks/pull/307) [`6803372`](https://github.com/handlemotion/dorks/commit/680337229f6c93ab06c2ade6a09a3ac8b0030474) Thanks [@handlemotion](https://github.com/handlemotion)! - Your personal organization is now called "<First name>’s Workspace" (from your name, or your email when you have none) instead of showing your email.

## 0.14.0

### Minor Changes

- [#298](https://github.com/handlemotion/dorks/pull/298) [`5d9c6ec`](https://github.com/handlemotion/dorks/commit/5d9c6eccbf0cbc8c8ce2c81493f77bfbdb21890b) Thanks [@handlemotion](https://github.com/handlemotion)! - Sign in to Dorks Cloud in your browser: Sign in opens dorks.build, and the app signs in by itself when you come back. The email-code form in Settings is gone.

### Patch Changes

- [#302](https://github.com/handlemotion/dorks/pull/302) [`74c07fe`](https://github.com/handlemotion/dorks/commit/74c07feeef7afb8379c715db3469eef046526bcf) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks Cloud teams: a session's messages show in the app again, with who wrote them, and so do the cards for secure inputs and machine changes (the agent's draft, your decision, its build).

## 0.13.1

### Patch Changes

- [#292](https://github.com/handlemotion/dorks/pull/292) [`b097eb3`](https://github.com/handlemotion/dorks/commit/b097eb35431847a2c7b871f80eb74a57d5f4a895) Thanks [@handlemotion](https://github.com/handlemotion)! - Scrolling up a long chat keeps your place: reaching the top while older messages load no longer throws you to the start of the chat.

- [#296](https://github.com/handlemotion/dorks/pull/296) [`4f8524f`](https://github.com/handlemotion/dorks/commit/4f8524f711a95033dde84d3021659966e97a686f) Thanks [@handlemotion](https://github.com/handlemotion)! - A new preview comment is just its input box, without a card around it.

- [#286](https://github.com/handlemotion/dorks/pull/286) [`9fc629c`](https://github.com/handlemotion/dorks/commit/9fc629cb9129b6e5522b13b3d2173af8634116a2) Thanks [@handlemotion](https://github.com/handlemotion)! - The Mac download is now named `dorks-v<version>.dmg`, and https://dorks.build/download always gets the latest one.

- [#287](https://github.com/handlemotion/dorks/pull/287) [`6004ca2`](https://github.com/handlemotion/dorks/commit/6004ca2e58060d4b1e8c61f16240ff458989dee5) Thanks [@handlemotion](https://github.com/handlemotion)! - A nerd's details have the same tabs as a chat's: every tab closes, and the + New tab lists the crew's pull requests, Sessions and Artifacts, so a closed PR tab can be opened again.

- [#291](https://github.com/handlemotion/dorks/pull/291) [`5cbe5ce`](https://github.com/handlemotion/dorks/commit/5cbe5ce6c53c750b40f19bd3d38f58f5605d6ff6) Thanks [@handlemotion](https://github.com/handlemotion)! - A personal organization that already has automations keeps its Automations page, so it can still pause or delete them; it cannot create new ones.

- [#290](https://github.com/handlemotion/dorks/pull/290) [`cd4fd4c`](https://github.com/handlemotion/dorks/commit/cd4fd4c08d4e4807f79fca9be89396f3b0237427) Thanks [@handlemotion](https://github.com/handlemotion)! - Automations are now only in team organizations: a personal organization runs on your Mac, which can be asleep or offline when an automation is due, so its Automations page is hidden.

- [#285](https://github.com/handlemotion/dorks/pull/285) [`8f446ca`](https://github.com/handlemotion/dorks/commit/8f446ca4fb6a7b17dfda0f1df48f2332c87ef052) Thanks [@handlemotion](https://github.com/handlemotion)! - Danger buttons are now solid red with white text everywhere, and menu items stay on one line.

## 0.13.0

### Minor Changes

- [#273](https://github.com/handlemotion/dorks/pull/273) [`6374bd2`](https://github.com/handlemotion/dorks/commit/6374bd2101f37d27aee37ff4be0637b5fede0aa7) Thanks [@handlemotion](https://github.com/handlemotion)! - Teams and Cloud organizations that run in Dorks Cloud now stream their chats live from the cloud, resuming without gaps after a dropped connection.

- [#282](https://github.com/handlemotion/dorks/pull/282) [`c758922`](https://github.com/handlemotion/dorks/commit/c7589229b3a99e5b127c2a1e8f635db226516620) Thanks [@handlemotion](https://github.com/handlemotion)! - Skills: the skills already on your Mac (~/.agents/skills and ~/.claude/skills) now reach every session automatically and follow edits to their folder. Remove one from Dorks only, or from your Mac for every agent.

- [#278](https://github.com/handlemotion/dorks/pull/278) [`1cd82bc`](https://github.com/handlemotion/dorks/commit/1cd82bc3b53105abc205ab0e346c3aeaadfae011) Thanks [@handlemotion](https://github.com/handlemotion)! - Move to cloud: in Settings › Organization, owners and admins of a Teams or Cloud organization that runs on their Mac can move it to Dorks Cloud with its sessions, chats, automations, MCP servers, skills and shared variables.

### Patch Changes

- [#277](https://github.com/handlemotion/dorks/pull/277) [`1e4d712`](https://github.com/handlemotion/dorks/commit/1e4d71208b444e15b805e162414b63df7c1911af) Thanks [@handlemotion](https://github.com/handlemotion)! - Cloud sessions: secure input requests and answers appear in the session's transcript.

- [#275](https://github.com/handlemotion/dorks/pull/275) [`203d4e2`](https://github.com/handlemotion/dorks/commit/203d4e21e69c6e739594180307f5a337f34a026b) Thanks [@handlemotion](https://github.com/handlemotion)! - Cloud sessions: the sandbox's bridge can now talk to s2 and the cloud Worker directly instead of waiting for a server to dial it.

- [#281](https://github.com/handlemotion/dorks/pull/281) [`ca6196e`](https://github.com/handlemotion/dorks/commit/ca6196e2d650f4fb0b70277a0280e1fd0825aac4) Thanks [@handlemotion](https://github.com/handlemotion)! - The chat's message index sits 4px closer to the edge, and a message's hover time no longer lands on it: when the two would overlap, the time shows in the message's toolbar instead.

- [#276](https://github.com/handlemotion/dorks/pull/276) [`49f8d75`](https://github.com/handlemotion/dorks/commit/49f8d75a40ea99bd55c8c122090ab77d4f816b77) Thanks [@handlemotion](https://github.com/handlemotion)! - In Teams and Cloud organizations, a chat's header shows which teammates are looking at it.

- [#266](https://github.com/handlemotion/dorks/pull/266) [`50aee38`](https://github.com/handlemotion/dorks/commit/50aee385742cd364db9361bec03f0f9b8f3b0fe6) Thanks [@handlemotion](https://github.com/handlemotion)! - The composer now sends the effort it shows, and every model starts at the effort its maker recommends (Opus 5.5 at medium). An effort you pick for a model is remembered for your next sessions.

- [#272](https://github.com/handlemotion/dorks/pull/272) [`c723f30`](https://github.com/handlemotion/dorks/commit/c723f309adeeada144b1d66126b78a52a8412d97) Thanks [@handlemotion](https://github.com/handlemotion)! - When an agent is waiting on you (a permission, a question, a secure input) and that request is scrolled out of view, a small Needs action pill floats above the composer; click it to jump to the request. A failed ship no longer marks the session as needing you: the agent is already told to fix it.

- [#271](https://github.com/handlemotion/dorks/pull/271) [`39299bf`](https://github.com/handlemotion/dorks/commit/39299bf086d2a049f2c29e103f066fc135624c28) Thanks [@handlemotion](https://github.com/handlemotion)! - Nerds now hear what happens to their workers' pull requests: a merge or close (including your own), a conflict, or CI stalled for a human arrives as a report, so a nerd no longer waits on a PR that landed long ago.

- [#268](https://github.com/handlemotion/dorks/pull/268) [`4f25316`](https://github.com/handlemotion/dorks/commit/4f25316a0701820349c99c2fac35d1d241d590f1) Thanks [@handlemotion](https://github.com/handlemotion)! - Relayed requests from the phone and teammates can no longer reach local access, secure inputs or the box's desktop by percent-escaping the path.

- [#269](https://github.com/handlemotion/dorks/pull/269) [`e65af1a`](https://github.com/handlemotion/dorks/commit/e65af1a3cc16be2f2360504a3b00d9a9394be880) Thanks [@handlemotion](https://github.com/handlemotion)! - Team admins can no longer turn on "Always allow" for this computer through Settings: local access stays with the computer's owner.

## 0.12.1

### Patch Changes

- [#262](https://github.com/handlemotion/dorks/pull/262) [`0f94090`](https://github.com/handlemotion/dorks/commit/0f9409069420408e6b7e9d7f224fe25109bd4db7) Thanks [@handlemotion](https://github.com/handlemotion)! - The GitHub owner filter moved from beside the organization switcher into the archived sessions list, where it narrows archived sessions to one owner.

- [#254](https://github.com/handlemotion/dorks/pull/254) [`df0f4e9`](https://github.com/handlemotion/dorks/commit/df0f4e9db1768d3d1e4640afe90d6f0c2307d76c) Thanks [@handlemotion](https://github.com/handlemotion)! - The desktop app opens dorks:// links: an organization invitation email opens the invitation in Dorks, and a phone pairing link opens Settings › Phone.

- [#260](https://github.com/handlemotion/dorks/pull/260) [`79fd5df`](https://github.com/handlemotion/dorks/commit/79fd5df573504bc4abd6a8fb0c2e28af6b17595d) Thanks [@handlemotion](https://github.com/handlemotion)! - Nerds no longer wear a green mark in the sidebar: their own Nerds group sets them apart, so their mark shows their state like any session.

- [#263](https://github.com/handlemotion/dorks/pull/263) [`f3a6179`](https://github.com/handlemotion/dorks/commit/f3a6179044ea95d309768a3206ab6b620889ae2d) Thanks [@handlemotion](https://github.com/handlemotion)! - A personal organization no longer shows any team UI: no sender names over your messages, no initials on chats, no presence avatars and no members list.

- [#264](https://github.com/handlemotion/dorks/pull/264) [`faf7c0a`](https://github.com/handlemotion/dorks/commit/faf7c0a5cae9503f94ae69300aa8d92055818d87) Thanks [@handlemotion](https://github.com/handlemotion)! - An organization with nothing to run it yet now suggests moving it to Dorks Teams, in the plan names Dorks Cloud uses.

- [#265](https://github.com/handlemotion/dorks/pull/265) [`58abe67`](https://github.com/handlemotion/dorks/commit/58abe673a5f8dd6596968081e60fd068a06d7bd4) Thanks [@handlemotion](https://github.com/handlemotion)! - Secure input forms are simpler: a form asking for one value no longer repeats its title and description on the field, and the agent can link each field to the page where you get it (like Cloudflare's API tokens page).

## 0.12.0

### Minor Changes

- [#246](https://github.com/handlemotion/dorks/pull/246) [`5df5d71`](https://github.com/handlemotion/dorks/commit/5df5d71b525a0987b8516b6abbc1f8eb46638041) Thanks [@handlemotion](https://github.com/handlemotion)! - The sidebar's top switcher now lists your Dorks Cloud organizations: sign in from Settings with an emailed code, create an organization, and switch the whole app to its server (your other Macs or an organization's hosted server). The GitHub owner filter moved to a button beside it.

- [#245](https://github.com/handlemotion/dorks/pull/245) [`25a36e6`](https://github.com/handlemotion/dorks/commit/25a36e6ce7d5e3917fee6d291e7188f0a0c6248a) Thanks [@handlemotion](https://github.com/handlemotion)! - Shared chats for teams: a teammate's messages show who sent them and the agent is told who wrote each one, chats show who started them, and the chat header shows who else is looking. Teammates reaching your server through the Dorks cloud are checked against their team role.

### Patch Changes

- [#247](https://github.com/handlemotion/dorks/pull/247) [`ceebc17`](https://github.com/handlemotion/dorks/commit/ceebc17b5daebe133f8b25b5f1443f17cbd4909d) Thanks [@handlemotion](https://github.com/handlemotion)! - Chat has its own automations: on a schedule, a GitHub event or a Sentry issue, they start a chat instead of a code session, and a schedule needs no repository.

- [#255](https://github.com/handlemotion/dorks/pull/255) [`8133d4f`](https://github.com/handlemotion/dorks/commit/8133d4f3b6fb403c9854c8247da9b5409731605b) Thanks [@handlemotion](https://github.com/handlemotion)! - Signed in to Dorks Cloud with no organization picked, the app now works in your personal organization (so its other Macs can be connected to), and an ended Dorks Cloud session is noticed while another server is shown.

- [#252](https://github.com/handlemotion/dorks/pull/252) [`92988d3`](https://github.com/handlemotion/dorks/commit/92988d3764d595c1e4f346c8ea37736f3f504199) Thanks [@handlemotion](https://github.com/handlemotion)! - A nerd's pull request tabs now show their next step, like "Resolve conflicts" on a conflicting PR, which asks the worker that opened it. PR tabs in a nerd's details can be closed.

- [#259](https://github.com/handlemotion/dorks/pull/259) [`f6d657c`](https://github.com/handlemotion/dorks/commit/f6d657caf2907223af0d244f01d33052cab14acf) Thanks [@handlemotion](https://github.com/handlemotion)! - Nerds keep their messages short: at most four lines and one small list, and a longer one is sent back to be cut before you see it.

- [#258](https://github.com/handlemotion/dorks/pull/258) [`035b131`](https://github.com/handlemotion/dorks/commit/035b13166aa60a8de3448afe07c9f655e90333f4) Thanks [@handlemotion](https://github.com/handlemotion)! - Plans now carry their names in the app: Dorks Local, Dorks Teams and Dorks Cloud, in the organization switcher and Settings › Organization.

- [#257](https://github.com/handlemotion/dorks/pull/257) [`6e16b96`](https://github.com/handlemotion/dorks/commit/6e16b96b7ae4e1915054e055eebe66ad8f7564a1) Thanks [@handlemotion](https://github.com/handlemotion)! - A pull request tab no longer shows the session's previous pull request after it opens a new one.

- [#240](https://github.com/handlemotion/dorks/pull/240) [`b6ebdfc`](https://github.com/handlemotion/dorks/commit/b6ebdfc465f643af2b0de785a6910109ea108229) Thanks [@handlemotion](https://github.com/handlemotion)! - Pairing a phone now goes through api.dorks.build, Dorks Cloud's own address.

- [#250](https://github.com/handlemotion/dorks/pull/250) [`fc263ba`](https://github.com/handlemotion/dorks/commit/fc263ba6e46529ccad616b284cd12f63c4197fbe) Thanks [@handlemotion](https://github.com/handlemotion)! - What you type when replying to a passage now rides with the reply instead of filling the composer, and a reply with a note sends on its own. The model menu is a short list across Claude, GPT and Gemini with search over every model, effort and fast mode on top. Toasts are tidier.

- [#248](https://github.com/handlemotion/dorks/pull/248) [`7567ea9`](https://github.com/handlemotion/dorks/commit/7567ea9446204f53905a65f15cbda410d00ad608) Thanks [@handlemotion](https://github.com/handlemotion)! - On a team server, only the person who wrote a preview comment can edit it; they, the team's admins and the owner can delete it.

- [#243](https://github.com/handlemotion/dorks/pull/243) [`68dc5cd`](https://github.com/handlemotion/dorks/commit/68dc5cd45595287c1df1cb2ce12465ec369b7ec7) Thanks [@handlemotion](https://github.com/handlemotion)! - Ship, build and todo cards in the chat reach a little past the text column, so what's inside them lines up with the thread. The avatar in the account menu is a little smaller.

- [#244](https://github.com/handlemotion/dorks/pull/244) [`48178da`](https://github.com/handlemotion/dorks/commit/48178da8061094749c3522c785e878adb1d266ff) Thanks [@handlemotion](https://github.com/handlemotion)! - The title bar switches between two workspaces, Agents (code sessions and nerds) and Chat, instead of listing chats and code together. Nerds have their own group in the sidebar and are always green; the composer drops its mode menu and names the session's build.

## 0.11.0

### Minor Changes

- [#239](https://github.com/handlemotion/dorks/pull/239) [`c31371b`](https://github.com/handlemotion/dorks/commit/c31371bf2338d2a95d6f007b7d6a7e5382ee8ec8) Thanks [@handlemotion](https://github.com/handlemotion)! - Builds show in the chat as cards: a machine change the agent proposes comes with a short scrollable diff and turns into the build's live steps once you approve it, and every trial run the agent starts shows its steps too.

- [#236](https://github.com/handlemotion/dorks/pull/236) [`b25f690`](https://github.com/handlemotion/dorks/commit/b25f690409a157732ff55c4ac6ace3eb11cc5e95) Thanks [@handlemotion](https://github.com/handlemotion)! - Right-clicking a chat in the sidebar, a step in Progress or a file in Files now opens a native menu with actions for it (open, copy the link, path, command or output, archive), and the app no longer shows the webview's Reload menu. Dragging across the app no longer paints its rows and labels blue: only messages, code and fields select, like a native app.

### Patch Changes

- [#237](https://github.com/handlemotion/dorks/pull/237) [`3b799fe`](https://github.com/handlemotion/dorks/commit/3b799fe5b3ca726d91c6e7540de79498b1556c73) Thanks [@handlemotion](https://github.com/handlemotion)! - Long chats open, switch and scroll faster: only the newest messages are drawn at first and older ones come in as you scroll up, already loaded. Progress, the image viewer and typing in the composer stay quick in long sessions too.

## 0.10.0

### Minor Changes

- [#228](https://github.com/handlemotion/dorks/pull/228) [`9061dfc`](https://github.com/handlemotion/dorks/commit/9061dfcf92b8036ca74558c64793835806ab5374) Thanks [@handlemotion](https://github.com/handlemotion)! - Your GitHub avatar now sits at the bottom of the sidebar and opens one menu with Settings (⌘,), usage, what's new in the latest releases with a link to the full changelog, the docs, a way to report a problem, and Change server.

- [#234](https://github.com/handlemotion/dorks/pull/234) [`28ece60`](https://github.com/handlemotion/dorks/commit/28ece60d27f6743adeb9a67283b8e0f8bd110190) Thanks [@handlemotion](https://github.com/handlemotion)! - A chat with several pull requests shows their count and icon in the sidebar, with a spinner while a merge ships; hovering lists the PRs and the checks still running. A PR closed or merged after the agent stopped watching it now turns red or violet.

### Patch Changes

- [#232](https://github.com/handlemotion/dorks/pull/232) [`1445522`](https://github.com/handlemotion/dorks/commit/1445522509030ad0796fd05206d3d051040e0bef) Thanks [@handlemotion](https://github.com/handlemotion)! - The show/hide comments button in the image viewer and preview toolbars is now an eye that crosses out when comments are hidden, instead of a speech-bubble icon with a count.

- [#235](https://github.com/handlemotion/dorks/pull/235) [`b32e64b`](https://github.com/handlemotion/dorks/commit/b32e64bbc91da0099edfb1e0fe286aba236b8a1a) Thanks [@handlemotion](https://github.com/handlemotion)! - Session status icons are now flat colours: no more gradients on the working, unread, attention or nerd marks.

- [#227](https://github.com/handlemotion/dorks/pull/227) [`85149a2`](https://github.com/handlemotion/dorks/commit/85149a220336e6e9652a1123cd30c9d7621785cd) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's icon is now a flat, lighter grey while it works or waits (no gradient), and a sleeping dork's outline is thinner. Message times show only in the left gutter on hover, so a final answer no longer leaves a gap under it, and a message's copy and reply buttons stay up while you move the pointer to them.

- [#229](https://github.com/handlemotion/dorks/pull/229) [`44e1453`](https://github.com/handlemotion/dorks/commit/44e1453a9aef685d6512800aa8a29368bba44f36) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks uses less memory and CPU when left open for days: chats you have left are released from memory, a hidden window stops following the agent's output until you open it again, and the server log no longer grows without limit.

- [#233](https://github.com/handlemotion/dorks/pull/233) [`c31e034`](https://github.com/handlemotion/dorks/commit/c31e034fb441b45d5570a8359d32751eea0c9910) Thanks [@handlemotion](https://github.com/handlemotion)! - Chats in the sidebar stay in the order they were created (newest first) instead of jumping to the top on activity; drag them to reorder.

## 0.9.0

### Minor Changes

- [#224](https://github.com/handlemotion/dorks/pull/224) [`47c9460`](https://github.com/handlemotion/dorks/commit/47c94601178cb8d1f8f22d76e24f77f5c16f29aa) Thanks [@handlemotion](https://github.com/handlemotion)! - Comment on images: in the image viewer, click or drag on a screenshot to leave a comment for the agent, like on a running preview. The viewer is cleaner too: thumbnails down the side, one toolbar under the image with the count and caption, and a soft blurred backdrop.

- [#223](https://github.com/handlemotion/dorks/pull/223) [`7f178df`](https://github.com/handlemotion/dorks/commit/7f178df6b30a7a4664c849542f336c973d311312) Thanks [@handlemotion](https://github.com/handlemotion)! - Claude agents now keep a to-do list, and each time they create or update it a to-do card shows the whole list right there in the chat.

- [#218](https://github.com/handlemotion/dorks/pull/218) [`c13ed04`](https://github.com/handlemotion/dorks/commit/c13ed04d9e3c48038f453030faf46e24cbb51694) Thanks [@handlemotion](https://github.com/handlemotion)! - Chats now show when they're unread: a session's icon turns blue when the agent finishes a turn you haven't opened yet, on every device. Yellow now only means the agent needs your permission or an answer; a working chat is grey, and a sleeping one is an outline.

### Patch Changes

- [#226](https://github.com/handlemotion/dorks/pull/226) [`7920bd6`](https://github.com/handlemotion/dorks/commit/7920bd62c631fe751d36b559200b69bc4fdaf2ea) Thanks [@handlemotion](https://github.com/handlemotion)! - The message box keeps the cursor while a message sends, and typing anywhere in a chat with nothing else focused goes straight into it.

- [#220](https://github.com/handlemotion/dorks/pull/220) [`731352a`](https://github.com/handlemotion/dorks/commit/731352a6295c86bd4eafdaecdfcee6a19ff6e6f6) Thanks [@handlemotion](https://github.com/handlemotion)! - PRs that merge while an earlier one is still shipping share one ship card ("Shipping [#7](https://github.com/handlemotion/dorks/issues/7) and [#8](https://github.com/handlemotion/dorks/issues/8)"). The ship card's running stages use a single-arc spinner, and its icons line up with their text. The card, the "PR merged" style notices and the answer above them are spaced evenly, and a screenshot in a message has the same space below it as above. A command or read on your computer, or a secure input request, no longer also shows a "Used local run" line in the thread.

## 0.8.0

### Minor Changes

- [#214](https://github.com/handlemotion/dorks/pull/214) [`462fd15`](https://github.com/handlemotion/dorks/commit/462fd155be956c728419b386a23d63e9dc5c775b) Thanks [@handlemotion](https://github.com/handlemotion)! - A Files tab in Chat details: browse the repositories checked out in a session's sandbox and edit their files in place, with a chooser when the sandbox holds more than one.

- [#199](https://github.com/handlemotion/dorks/pull/199) [`217849e`](https://github.com/handlemotion/dorks/commit/217849e30e69040824791ce9eba8945f19d757b4) Thanks [@handlemotion](https://github.com/handlemotion)! - A stack of pull requests now opens as one tab, with the stack drawn as connected dots under the PR's title. Merging from the top of a stack merges the whole stack in one go, through GitHub's asynchronous merge.

- [#212](https://github.com/handlemotion/dorks/pull/212) [`7865ac6`](https://github.com/handlemotion/dorks/commit/7865ac631f2d9da2cecbdb11e46112dc0c5cd95f) Thanks [@handlemotion](https://github.com/handlemotion)! - Pair the Dorks iPhone app with this Mac from Settings, Phone: scan the code with your phone and it reaches your sessions through the Dorks cloud relay.

- [#209](https://github.com/handlemotion/dorks/pull/209) [`3d4bf0c`](https://github.com/handlemotion/dorks/commit/3d4bf0c53306a3b6a1d3bae8ba3ff552848c6409) Thanks [@handlemotion](https://github.com/handlemotion)! - Automations can now start on Sentry: a new issue, an error spike past a number of events an hour, or a failing uptime or cron monitor. Connect Sentry in Settings, then add a Sentry trigger or start from the "Respond to downtime" template.

- [#205](https://github.com/handlemotion/dorks/pull/205) [`6497d8d`](https://github.com/handlemotion/dorks/commit/6497d8dd4b385b8db50628eb6a4a8fe8372bbc2b) Thanks [@handlemotion](https://github.com/handlemotion)! - When a merged pull request goes live, the agent checks its change on the live site and reports on the Ship card; when a ship fails, the agent opens a fix-forward or revert pull request.

- [#200](https://github.com/handlemotion/dorks/pull/200) [`626dd62`](https://github.com/handlemotion/dorks/commit/626dd6226ea1d84e89180660d9413d028979a8bc) Thanks [@handlemotion](https://github.com/handlemotion)! - After a session's pull request merges, a Ship card follows what the merge set off: the workflows on the base branch, migration steps, other apps' checks such as Cloudflare Pages, and deployments. A failed ship marks the session as needing you.

### Patch Changes

- [#210](https://github.com/handlemotion/dorks/pull/210) [`dc870a9`](https://github.com/handlemotion/dorks/commit/dc870a96ef9babc7ea0c6d7fc38e4ddceaebc2a4) Thanks [@handlemotion](https://github.com/handlemotion)! - Build pages: an agent's proposed change now sits at the top of the build with a Review button and a count beside Builds in the sidebar. Rejecting asks for a reason in a dialog, inputs match the button height, and there is less explanatory text.

- [#211](https://github.com/handlemotion/dorks/pull/211) [`1944509`](https://github.com/handlemotion/dorks/commit/194450965959584b1fd735ce051f3bd016269a2a) Thanks [@handlemotion](https://github.com/handlemotion)! - Repository pickers (new session, a build's Add repository, automations) have a refresh button that reads GitHub again, so a repository you just created shows up. Every session's agent, not only setup sessions, now proposes a fix to its machine's build when it hits a setup problem, guided by a machine-setup skill its tools server ships over MCP 2026-07-28.

- [#206](https://github.com/handlemotion/dorks/pull/206) [`eabd1c9`](https://github.com/handlemotion/dorks/commit/eabd1c95b94cd3722b7ba78035a26f4ce8d5df0a) Thanks [@handlemotion](https://github.com/handlemotion)! - Plugins, Automations and Builds share one layout: search and buttons at the top of a wider column instead of a header bar, and the Plugins sidebar now matches the main sidebar's width. The All / Installed filter and the plugin count are gone. The composer's corners are a little squarer, and its send arrow is longer and centered.

- [#208](https://github.com/handlemotion/dorks/pull/208) [`36ae60b`](https://github.com/handlemotion/dorks/commit/36ae60ba63f311d8b789f5318c6fe0f8d41c89b2) Thanks [@handlemotion](https://github.com/handlemotion)! - Mark a draft pull request ready for review from its tab in Chat details.

- [#202](https://github.com/handlemotion/dorks/pull/202) [`3061a70`](https://github.com/handlemotion/dorks/commit/3061a70202a35fc06feb09423ccda91e26083664) Thanks [@handlemotion](https://github.com/handlemotion)! - The merge button of a branching stack counts only the PRs that merge with the shown one, and a stacked PR already in a merge queue is reported as queued, not merged.

## 0.7.0

### Minor Changes

- [#193](https://github.com/handlemotion/dorks/pull/193) [`f37ec10`](https://github.com/handlemotion/dorks/commit/f37ec103f79c1dbede6fa6218aaea19660d6f78d) Thanks [@handlemotion](https://github.com/handlemotion)! - Builds can list their dev servers and services: the build checks and warms each one, and agents start them on demand to test changes against the running app. Agents are now sent back once when they finish a code change without testing it against running software.

- [#195](https://github.com/handlemotion/dorks/pull/195) [`9ed9c85`](https://github.com/handlemotion/dorks/commit/9ed9c85490a78444650fb0d520f4736fa9cfb9cc) Thanks [@handlemotion](https://github.com/handlemotion)! - Sessions now have a mode: Chat for everyday conversation, writing and help with your computer (no repository needed), Code for repository work as before, and Nerd for running other sessions toward a goal. Pick it from the composer, and switch it any time.

- [#191](https://github.com/handlemotion/dorks/pull/191) [`cee8046`](https://github.com/handlemotion/dorks/commit/cee804655ee8399ffbd6e9ed9acaf88a5b05ddeb) Thanks [@handlemotion](https://github.com/handlemotion)! - Type `/` in the message box to pick one of the agent's skills or commands, or `@` to mention a file from the repository.

- [#187](https://github.com/handlemotion/dorks/pull/187) [`90b5868`](https://github.com/handlemotion/dorks/commit/90b5868aa55fdc0e111491fc880243d034b2e4e7) Thanks [@handlemotion](https://github.com/handlemotion)! - New sessions have one chooser for where they run: pick a build (shown with its repositories' owners) or a repository on the base machine, and a repository in a build always starts on that build. Builds add repositories from the same searchable list instead of a typed name.

- [#189](https://github.com/handlemotion/dorks/pull/189) [`c0c3e98`](https://github.com/handlemotion/dorks/commit/c0c3e981ed993052d0e44abb921137ff1cd55dce) Thanks [@handlemotion](https://github.com/handlemotion)! - Redesign Customize into Plugins with a secondary navigation column for Plugins, Skills, and installed items, plus a searchable grouped table view.

- [#194](https://github.com/handlemotion/dorks/pull/194) [`2a7a4ac`](https://github.com/handlemotion/dorks/commit/2a7a4ac8098faa54196c5178b697ed6dc99ccfd3) Thanks [@handlemotion](https://github.com/handlemotion)! - Agents can ask you for a login, a one-time code or another secret in a form in the chat; Claude uses what you type without ever seeing it.

- [#190](https://github.com/handlemotion/dorks/pull/190) [`7a52921`](https://github.com/handlemotion/dorks/commit/7a5292174e58454b4e3deb4dcfae5fffd3615861) Thanks [@handlemotion](https://github.com/handlemotion)! - With the sidebar collapsed, hovering its toggle slides the sidebar in above the page so you can jump to another page without opening it.

### Patch Changes

- [#198](https://github.com/handlemotion/dorks/pull/198) [`0950982`](https://github.com/handlemotion/dorks/commit/09509823a1286f8d353eca7630a9d34bc00e461b) Thanks [@handlemotion](https://github.com/handlemotion)! - With Antigravity (and other agents that cannot take a message mid-turn), messages you send while the agent works now reach it together in its next turn, instead of one turn each that answered them late and had to be stopped one by one.

- [#188](https://github.com/handlemotion/dorks/pull/188) [`035236d`](https://github.com/handlemotion/dorks/commit/035236d1559c8ddec297df9c3043d14a6a5763c9) Thanks [@handlemotion](https://github.com/handlemotion)! - The dork icon is blue only while the agent is working; an awake dork waiting for your next message is now yellow, like one asking for permission.

- [#196](https://github.com/handlemotion/dorks/pull/196) [`d170608`](https://github.com/handlemotion/dorks/commit/d17060831cf3181e5ac94fca008b7427604efd94) Thanks [@handlemotion](https://github.com/handlemotion)! - Preview comments and PR notifications no longer land in the middle of a turn the agent started on its own (after a background task finished), where it could overlook them; they now arrive as their own turn once it ends. The session also shows as working during those turns instead of idle.

- [#185](https://github.com/handlemotion/dorks/pull/185) [`8a1499c`](https://github.com/handlemotion/dorks/commit/8a1499c413243a2c2a1cb7a67d51b68a2da024e3) Thanks [@handlemotion](https://github.com/handlemotion)! - Large images in the chat and in attachments now open fitted to the image viewer instead of at their full pixel size.

- [#197](https://github.com/handlemotion/dorks/pull/197) [`66587d0`](https://github.com/handlemotion/dorks/commit/66587d0edfc8ce68f4f89c9cac100dc96566c821) Thanks [@handlemotion](https://github.com/handlemotion)! - Updating Dorks no longer leaves a second Dorks icon in the Dock: the new version opens once the old one has quit.

- [#192](https://github.com/handlemotion/dorks/pull/192) [`61e354d`](https://github.com/handlemotion/dorks/commit/61e354dadd8c968f7409a3ef964f4c0177257217) Thanks [@handlemotion](https://github.com/handlemotion)! - Your messages keep their line breaks (Shift Enter) in the chat instead of running together into one paragraph.

- [#194](https://github.com/handlemotion/dorks/pull/194) [`2a7a4ac`](https://github.com/handlemotion/dorks/commit/2a7a4ac8098faa54196c5178b697ed6dc99ccfd3) Thanks [@handlemotion](https://github.com/handlemotion)! - Chat details start wider and the chat narrower (600px), so pull requests and previews get more room.

## 0.6.0

### Minor Changes

- [#175](https://github.com/handlemotion/dorks/pull/175) [`1c075f2`](https://github.com/handlemotion/dorks/commit/1c075f24ba7c09e3a9305090f7a0d8da0b110e67) Thanks [@handlemotion](https://github.com/handlemotion)! - Added a compact left-edge table of contents in chat threads for user messages. Hovering a row previews the message, and clicking a row jumps straight to it.

- [#184](https://github.com/handlemotion/dorks/pull/184) [`ad174b7`](https://github.com/handlemotion/dorks/commit/ad174b783ea04dac9b9feb642739cbde2d38f952) Thanks [@handlemotion](https://github.com/handlemotion)! - Mermaid code blocks in messages now render as diagrams, in the same rounded island as code blocks. A diagram that fails to parse still shows as code.

- [#180](https://github.com/handlemotion/dorks/pull/180) [`93f8971`](https://github.com/handlemotion/dorks/commit/93f89712b85304a135692a382d6ccf3e83d6ab56) Thanks [@handlemotion](https://github.com/handlemotion)! - Comment on a running preview: pick an element or select text, and the agent hears about it, answers in the thread and resolves it, with bubbles and highlights right on the page. The preview shows at desktop, tablet or phone size, with rulers, and can capture an area into your message.

- [#174](https://github.com/handlemotion/dorks/pull/174) [`c8b215f`](https://github.com/handlemotion/dorks/commit/c8b215f36ba2651b045e4dd0f4e04dfa066ba77f) Thanks [@handlemotion](https://github.com/handlemotion)! - Pick an element in any running preview, not only local ones: hover and click in the preview to send the agent the element, its component and its source file. Previews also load without dev server host settings such as Vite's allowedHosts.

### Patch Changes

- [#179](https://github.com/handlemotion/dorks/pull/179) [`3d8df9a`](https://github.com/handlemotion/dorks/commit/3d8df9a0ad0a11d72014960e9bb0da9becbfef43) Thanks [@handlemotion](https://github.com/handlemotion)! - External links in the macOS desktop app now open in your default browser on a single click instead of requiring Cmd+click or middle-click.

- [#168](https://github.com/handlemotion/dorks/pull/168) [`88b5582`](https://github.com/handlemotion/dorks/commit/88b5582532a94468cdb34b40a68cdab9e84fa253) Thanks [@handlemotion](https://github.com/handlemotion)! - With a crew worker open beside the chat, an image dropped into the window now attaches only to the composer you dropped it on, not to both.

- [#173](https://github.com/handlemotion/dorks/pull/173) [`0f1c3b0`](https://github.com/handlemotion/dorks/commit/0f1c3b0b79278b54b4029d684a794769c9eadce1) Thanks [@handlemotion](https://github.com/handlemotion)! - The sidebar no longer shows the coordinator group (now called Nerds) while the feature is unfinished.

- [#178](https://github.com/handlemotion/dorks/pull/178) [`e08e23d`](https://github.com/handlemotion/dorks/commit/e08e23d7e245c31593bd346a61cc56767588ec52) Thanks [@handlemotion](https://github.com/handlemotion)! - Improved screenshot quality across the agent harness: `screenshot_share` now requires `url` or `path` (no silent 1x desktop fallback), flags JPEG or low-resolution captures, reminds agents to use `deviceScaleFactor: 2` PNGs, and inline chat screenshots serve higher-resolution (`1920px`, quality 92) WebP copies.

- [#182](https://github.com/handlemotion/dorks/pull/182) [`7c80952`](https://github.com/handlemotion/dorks/commit/7c809528f417041ff55bb29fa4c5b55cc61df24a) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork that switched to another branch stays on it when its model, secrets or MCP servers change or its sandbox restarts, instead of being put back on its starting branch.

- [#172](https://github.com/handlemotion/dorks/pull/172) [`b7c81fc`](https://github.com/handlemotion/dorks/commit/b7c81fce487da5fc2dd05359e0a57575e5efe8e7) Thanks [@handlemotion](https://github.com/handlemotion)! - A scheduled automation run that starts late now names the day it was due when that was not today, so a run missed yesterday no longer reads as due later than it started.

- [#171](https://github.com/handlemotion/dorks/pull/171) [`e0936d4`](https://github.com/handlemotion/dorks/commit/e0936d444f4282d9e42f7e6b0b7aa3349b1fa913) Thanks [@handlemotion](https://github.com/handlemotion)! - While an automation has a schedule, Dorks opens at login so scheduled runs fire on time after a restart, and macOS no longer naps the app while it keeps the Mac awake.

- [#181](https://github.com/handlemotion/dorks/pull/181) [`3f091d7`](https://github.com/handlemotion/dorks/commit/3f091d73f254a1c155c1d824b22fb37c36066cb4) Thanks [@handlemotion](https://github.com/handlemotion)! - Every pull request the agent opens or subscribes to now gets its own tab in Chat details, including ones added while the panel was closed or another chat was open.

- [#169](https://github.com/handlemotion/dorks/pull/169) [`45f098b`](https://github.com/handlemotion/dorks/commit/45f098b799946826c29d2284fc13d1e02d163151) Thanks [@handlemotion](https://github.com/handlemotion)! - A scheduled automation run that starts late because Dorks was closed or asleep now says when it was due, and a scheduled run that could not start shows in the history as failed instead of disappearing.

- [#177](https://github.com/handlemotion/dorks/pull/177) [`ce26b5c`](https://github.com/handlemotion/dorks/commit/ce26b5cae8fc90d6bb598c73726fb5df2c116566) Thanks [@handlemotion](https://github.com/handlemotion)! - Stop gate now detects commits pushed to a branch whose pull request was already merged or closed, notifying the agent so it opens a new pull request instead of silently dropping the change.

- [#183](https://github.com/handlemotion/dorks/pull/183) [`5cca79e`](https://github.com/handlemotion/dorks/commit/5cca79e25c03c0267962925889c3a593964c2bf9) Thanks [@handlemotion](https://github.com/handlemotion)! - Reduce layout work in the chat transcript when the message composer changes height.

## 0.5.2

### Patch Changes

- [#166](https://github.com/handlemotion/dorks/pull/166) [`406d0e5`](https://github.com/handlemotion/dorks/commit/406d0e585d07f7796916fb465d7f730d3168a37d) Thanks [@handlemotion](https://github.com/handlemotion)! - Fix the desktop app failing to open with "Something went wrong" after the last update.

## 0.5.1

### Patch Changes

- [#163](https://github.com/handlemotion/dorks/pull/163) [`c95f3bd`](https://github.com/handlemotion/dorks/commit/c95f3bdd462f1eced6aff71a7408d2445b009e43) Thanks [@handlemotion](https://github.com/handlemotion)! - With an image attached, the composer's text stays level with the attach button. Queued messages now sit as rows in a frame joined to the top of the composer, like a code block, instead of reply-style cards. Tool summary lines and the agent status line can no longer be selected, so copying from a chat picks up only the messages. The usage menu has a single hairline border, and its links open Claude's and Boat's usage pages on the web. The sidebar's first row sits a little lower, at the same height in the app and in Settings.

- [#165](https://github.com/handlemotion/dorks/pull/165) [`22d22bd`](https://github.com/handlemotion/dorks/commit/22d22bdb9067650bad8f59359bf5c70e1159f6c9) Thanks [@handlemotion](https://github.com/handlemotion)! - Diffs in the agent's messages (`diff` code blocks) are drawn like the diffs in a pull request, with added and removed lines filled in instead of coloured text. In Progress, click a message to fold away the steps under it.

- [#161](https://github.com/handlemotion/dorks/pull/161) [`3249ec1`](https://github.com/handlemotion/dorks/commit/3249ec12f343a45bdd406a2d8d95666c3f9aa48a) Thanks [@handlemotion](https://github.com/handlemotion)! - Long chats stay smooth while the agent streams, and scrolling up loads older messages on its own, in bigger pages. Screenshots in Artifacts, the image viewer and the chat load as small thumbnails, so the grid scrolls and the viewer opens and swipes without stutter.

- [#165](https://github.com/handlemotion/dorks/pull/165) [`22d22bd`](https://github.com/handlemotion/dorks/commit/22d22bdb9067650bad8f59359bf5c70e1159f6c9) Thanks [@handlemotion](https://github.com/handlemotion)! - Agent messages now stream through Words, Pierre's faster markdown renderer. They look the same as before, and code blocks keep their state while a message streams in.

## 0.5.0

### Minor Changes

- [#157](https://github.com/handlemotion/dorks/pull/157) [`07214ca`](https://github.com/handlemotion/dorks/commit/07214ca71e591aa01268574bf1875ca0e8fa33ee) Thanks [@handlemotion](https://github.com/handlemotion)! - While the agent works, Enter steers its current turn and ⌘ Enter (Ctrl Enter) queues the message for when the turn ends. Queued messages show above the message box, where you can send one now or remove it.

- [#160](https://github.com/handlemotion/dorks/pull/160) [`ce80564`](https://github.com/handlemotion/dorks/commit/ce80564a39b1a4e8223835850ac8c732f9452343) Thanks [@handlemotion](https://github.com/handlemotion)! - Usage moves from the sidebar to a ring beside the model picker: click it for the chat's own model limits and your Boat plan's machine time, starts, running sandboxes and wallet. A running chat's repository shows its owner's avatar.

### Patch Changes

- [#158](https://github.com/handlemotion/dorks/pull/158) [`33e3087`](https://github.com/handlemotion/dorks/commit/33e3087cb3fcf4dd423b62550c10a3c8392b1eea) Thanks [@handlemotion](https://github.com/handlemotion)! - Add a bottom divider to the page header and align the Chat details and Dork details tab bars to the same 48px height so both top dividers meet seamlessly.

- [#152](https://github.com/handlemotion/dorks/pull/152) [`cee4fb2`](https://github.com/handlemotion/dorks/commit/cee4fb24ee98bcb14f7b9a2ca07c2c7389aafc7b) Thanks [@handlemotion](https://github.com/handlemotion)! - Starting a sandbox now rides out a short network drop instead of failing, and when it does fail the session says why in one red line (for example, that Boat couldn't be reached) instead of "create_box failed".

- [#154](https://github.com/handlemotion/dorks/pull/154) [`fa811ea`](https://github.com/handlemotion/dorks/commit/fa811ea0be78b5294c7f5ccd44a9331b52abc5b5) Thanks [@handlemotion](https://github.com/handlemotion)! - Drag images from Finder anywhere into a chat to attach them, click an attached image to open it full size, and attached images now stay in a chat's draft when you switch to another chat and back.

- [#156](https://github.com/handlemotion/dorks/pull/156) [`f399b37`](https://github.com/handlemotion/dorks/commit/f399b371721a2fe70f973b1c0f59d4614b5579aa) Thanks [@handlemotion](https://github.com/handlemotion)! - An image in a chat that cannot be shown (an unknown or deleted screenshot, a local file path) now shows its caption as "image not available" instead of the raw "[Image blocked: …]" text.

- [#153](https://github.com/handlemotion/dorks/pull/153) [`8a3079c`](https://github.com/handlemotion/dorks/commit/8a3079c4e91b53b81120dcf044444542ecb12e7b) Thanks [@handlemotion](https://github.com/handlemotion)! - Use a white background for the main app frame in light mode, tighten the gap between the top window controls and the organization switcher in the sidebar, redesign markdown code blocks with a card-on-card Pierre layout, add a subtle border around images in the lightbox viewer, hide scrollbars across all tabs in the right details sidebar, and darken the cancel button fill beside Confirm merge.

- [#159](https://github.com/handlemotion/dorks/pull/159) [`9cd8b31`](https://github.com/handlemotion/dorks/commit/9cd8b319049d7a7cda8479535d7c8b0397454dc0) Thanks [@handlemotion](https://github.com/handlemotion)! - The sidebar opens wider by default, and Chat details beside a chat starts narrower.

## 0.4.3

### Patch Changes

- [#151](https://github.com/handlemotion/dorks/pull/151) [`ce4b87f`](https://github.com/handlemotion/dorks/commit/ce4b87f09bacfd272cac03cb8c84474f3831d281) Thanks [@handlemotion](https://github.com/handlemotion)! - Update the app icon, menu-bar tray icon, and web favicon to the new Dork mark (white on solid electric blue for the app icon and favicon, monochrome template mark for the menu bar).

- [#149](https://github.com/handlemotion/dorks/pull/149) [`913a200`](https://github.com/handlemotion/dorks/commit/913a200447439eb7bba2d391356842045a6d0cab) Thanks [@handlemotion](https://github.com/handlemotion)! - The sidebar's usage meters now stay current: they refresh every 30 seconds while the app is open and whenever you switch back to it, instead of only on a full reload.

## 0.4.2

### Patch Changes

- [#146](https://github.com/handlemotion/dorks/pull/146) [`37e9ae1`](https://github.com/handlemotion/dorks/commit/37e9ae14d86775e96d45b6aeab9efff9b825359f) Thanks [@handlemotion](https://github.com/handlemotion)! - Antigravity sessions keep taking messages after you stop a turn that takes a few seconds to wind down.

- [#144](https://github.com/handlemotion/dorks/pull/144) [`aa21b28`](https://github.com/handlemotion/dorks/commit/aa21b284897dd23af66fddea71cde13a08d07376) Thanks [@handlemotion](https://github.com/handlemotion)! - Scheduled automations now start on time: the app keeps your Mac from idle-sleeping while an automation has a schedule. A new session's sandbox also gets up to 10 minutes to start instead of failing at 3.

- [#147](https://github.com/handlemotion/dorks/pull/147) [`ad6fdb0`](https://github.com/handlemotion/dorks/commit/ad6fdb0259e554b0f350c8af82b6a36373992e78) Thanks [@handlemotion](https://github.com/handlemotion)! - Long messages in the composer now wrap beside the + and send buttons instead of jumping above them.

- [#142](https://github.com/handlemotion/dorks/pull/142) [`4b336b5`](https://github.com/handlemotion/dorks/commit/4b336b546f5c0e380fe61b170e10e7d491b142e5) Thanks [@handlemotion](https://github.com/handlemotion)! - The Computer tab and running previews now load inside the desktop app instead of opening in your external browser.

- [#148](https://github.com/handlemotion/dorks/pull/148) [`b78680b`](https://github.com/handlemotion/dorks/commit/b78680b358f68625c849931bd59d359af7396721) Thanks [@handlemotion](https://github.com/handlemotion)! - Replace the status dot and sidebar orb with the new dork icon: animated cyan-to-violet while working, animated yellow-to-amber when waiting on you (such as computer-access prompts or build approvals), still and coloured when awake, and muted grey when asleep.

- [#140](https://github.com/handlemotion/dorks/pull/140) [`f221e61`](https://github.com/handlemotion/dorks/commit/f221e6184befe042e1709a003afb6424bbd8001c) Thanks [@handlemotion](https://github.com/handlemotion)! - The app checks for updates every 15 minutes instead of every 4 hours, so a new release shows up in the sidebar soon after it is published.

- [#143](https://github.com/handlemotion/dorks/pull/143) [`a70a44d`](https://github.com/handlemotion/dorks/commit/a70a44d2b99764c3f2089f9f97f7e4db1416bb96) Thanks [@handlemotion](https://github.com/handlemotion)! - Gemini (Antigravity) tool calls no longer show up as blank "Used" rows: each step now shows the command, file or search it ran.

- [#145](https://github.com/handlemotion/dorks/pull/145) [`5c47dc6`](https://github.com/handlemotion/dorks/commit/5c47dc65454a77274471a4cf258742ed3290e1b2) Thanks [@handlemotion](https://github.com/handlemotion)! - PR events in a chat now read as short lines with their own icons ("Got a comment from octocat on [#12](https://github.com/handlemotion/dorks/issues/12)", "Opened PR [#12](https://github.com/handlemotion/dorks/issues/12)"), and Progress groups the agent's work under the PR event it answered instead of under your last message.

## 0.4.1

### Patch Changes

- [#138](https://github.com/handlemotion/dorks/pull/138) [`01bf9c5`](https://github.com/handlemotion/dorks/commit/01bf9c5f15ab014387610a3f620cdf1848a20d2e) Thanks [@handlemotion](https://github.com/handlemotion)! - New Antigravity sessions can pick their model (Gemini 4 Neon, Argon, Hydrogen, Gemini 3.8 Flash and the rest your Google AI plan offers) before they start.
  Antigravity sessions on a build made before Antigravity existed now install the Antigravity CLI in their sandbox instead of failing with "agent exited", and an agent that exits says why in the thread.

- [#136](https://github.com/handlemotion/dorks/pull/136) [`7cc1933`](https://github.com/handlemotion/dorks/commit/7cc19335690990e5907bdcbe85be4f4eabfc3cbd) Thanks [@handlemotion](https://github.com/handlemotion)! - The usage panel shows your Google AI plan's Gemini session and weekly limits when Antigravity is signed in, and the window's traffic lights line up with the sidebar's header icons.

- [#139](https://github.com/handlemotion/dorks/pull/139) [`d775214`](https://github.com/handlemotion/dorks/commit/d77521476de7434e36d97a1a385b19ca706c2cd4) Thanks [@handlemotion](https://github.com/handlemotion)! - Updating the app no longer rebuilds your Boat base snapshot unless the tools it installs changed; sandboxes pick up the new bridge when they start.

## 0.4.0

### Minor Changes

- [#134](https://github.com/handlemotion/dorks/pull/134) [`3ca7f8f`](https://github.com/handlemotion/dorks/commit/3ca7f8f767e40164f8060339bb48a72c8f18e36e) Thanks [@handlemotion](https://github.com/handlemotion)! - Antigravity (Google's `agy` CLI, with the Gemini models your Google AI plan includes) is now an agent next to Claude Code, Codex and OpenCode, with the same PR hooks, done gate, autonomy, MCP tools, skills and model choice. Connect it with one "Sign in with Google" button in setup, onboarding or Settings; a Gemini API key (`GEMINI_API_KEY` shared secret) also works.

- [#132](https://github.com/handlemotion/dorks/pull/132) [`441a919`](https://github.com/handlemotion/dorks/commit/441a919a5fd2f1e2330650b45e2b61997fdd31f8) Thanks [@handlemotion](https://github.com/handlemotion)! - OpenCode is now a third agent next to Claude Code and Codex: pick any of its providers' models (OpenCode Zen, DeepSeek and the rest) and it gets the same PR hooks, done gate and autonomy. Save the provider's key (such as `OPENCODE_API_KEY` or `DEEPSEEK_API_KEY`) as a shared secret.

## 0.3.1

### Patch Changes

- [#130](https://github.com/handlemotion/dorks/pull/130) [`90f63bf`](https://github.com/handlemotion/dorks/commit/90f63bf7d1a0a97b3e5afc8279791838f33e94d4) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks made before updating to 0.3.0 wake again instead of timing out waiting for the sandbox: the app now updates a sandbox's bridge to its own version before starting it.

## 0.3.0

### Minor Changes

- [#126](https://github.com/handlemotion/dorks/pull/126) [`5d77a6f`](https://github.com/handlemotion/dorks/commit/5d77a6f2766246113059188fa073a59aa097aa8f) Thanks [@handlemotion](https://github.com/handlemotion)! - Setup happens in the checklist under the message box: Boat connects by itself with your Boat login (one browser sign-in if you are signed out, no API key to paste), and GitHub connects by itself with the GitHub CLI's login.
  Links in messages are blue and open in your default browser with one click, with no confirmation dialog.

- [#128](https://github.com/handlemotion/dorks/pull/128) [`1a0e0cc`](https://github.com/handlemotion/dorks/commit/1a0e0cce0715f2e4008800d9b32e02a2f3425dda) Thanks [@handlemotion](https://github.com/handlemotion)! - Sandboxes no longer need a tunnel or public URL to reach your Mac: the app now connects out to each sandbox through Boat's own URL for it, so the "Let sandboxes reach this Mac" setup step is gone.

- [#127](https://github.com/handlemotion/dorks/pull/127) [`46aa841`](https://github.com/handlemotion/dorks/commit/46aa8413a2e1a299952a21912cf37f4bcc652f70) Thanks [@handlemotion](https://github.com/handlemotion)! - Agents ask once per session to access your computer (Allow for this session, Always allow or Deny) instead of for every command, and each command shows as one line with its output. Turn Always allow off again in Settings › Your computer.

- [#121](https://github.com/handlemotion/dorks/pull/121) [`09bb26a`](https://github.com/handlemotion/dorks/commit/09bb26a2fb2ff54ab3598852d9b8d303451e0151) Thanks [@handlemotion](https://github.com/handlemotion)! - Tool calls in a chat are one plain line, "Ran 2 commands ›", that opens Progress with those steps selected, and the status line under the chat names the step the agent is on and opens it in Progress. Chat details now open on a New tab instead of Progress.

### Patch Changes

- [#129](https://github.com/handlemotion/dorks/pull/129) [`dc68c36`](https://github.com/handlemotion/dorks/commit/dc68c36d266047b76bd1260ca5c7845f9a375700) Thanks [@handlemotion](https://github.com/handlemotion)! - A malformed or oversized message on a sandbox connection now closes only that connection instead of stopping the agent.

- [#122](https://github.com/handlemotion/dorks/pull/122) [`26239d7`](https://github.com/handlemotion/dorks/commit/26239d76eb996b79c0cdf656186fff365f14d355) Thanks [@handlemotion](https://github.com/handlemotion)! - New Claude sessions run in Claude Code's Code Mode, which batches several tool calls into one step; turn it off for new sessions in Settings › Sessions.

- [#125](https://github.com/handlemotion/dorks/pull/125) [`52deac5`](https://github.com/handlemotion/dorks/commit/52deac513c237fd70a19580b6af8e211245a492a) Thanks [@handlemotion](https://github.com/handlemotion)! - The thread no longer fades out above the composer, stays at the latest message when you send one, a multi-line message sits closer to the composer's buttons, and every pull request a dork opens or subscribes to opens in its own tab in Chat details. Dorks hear about CI failures, reviews and conflicts within about 15 seconds instead of over a minute, and finish their changes as pull requests instead of stopping with uncommitted work.

- [#123](https://github.com/handlemotion/dorks/pull/123) [`75ccb33`](https://github.com/handlemotion/dorks/commit/75ccb33316d39d365a7323cd4f37bb7bdb004396) Thanks [@handlemotion](https://github.com/handlemotion)! - The Computer tab and running previews show again in the desktop app: they were stuck on Connecting because the app blocked their frames.

## 0.2.0

### Minor Changes

- [#116](https://github.com/handlemotion/dorks/pull/116) [`b1822d1`](https://github.com/handlemotion/dorks/commit/b1822d1637c4c0a93ceec67abbdbf1552ad92ea9) Thanks [@handlemotion](https://github.com/handlemotion)! - Automations: agents that run on a schedule, or when a pull request is opened, pushed or merged, an issue is opened or someone comments in a repository. Start from a template, try one with Run now, and see every run and the session it started in its history.

- [#119](https://github.com/handlemotion/dorks/pull/119) [`b6a2be3`](https://github.com/handlemotion/dorks/commit/b6a2be383a09e51c4ed470937647bb74c8c39c34) Thanks [@handlemotion](https://github.com/handlemotion)! - The chat thread now shows every message the agent writes, with its tool calls in between, instead of only its first and last message. The agent's thinking stays hidden.

### Patch Changes

- [#115](https://github.com/handlemotion/dorks/pull/115) [`0d26bf6`](https://github.com/handlemotion/dorks/commit/0d26bf678473d7192dde4b8db894e0089fac3424) Thanks [@handlemotion](https://github.com/handlemotion)! - Tables in chat messages show as a plain table instead of a table inside a card.

- [#120](https://github.com/handlemotion/dorks/pull/120) [`8524faa`](https://github.com/handlemotion/dorks/commit/8524faaa2102aee4801b74d1506acd2eb76ffdad) Thanks [@handlemotion](https://github.com/handlemotion)! - New session puts the cursor in the message box. The Artifacts panel scrolls when it has more than fits, and its grid sits evenly under the tabs.

- [#118](https://github.com/handlemotion/dorks/pull/118) [`832c58a`](https://github.com/handlemotion/dorks/commit/832c58af390fb5fec4ca6895be4e0c3232741796) Thanks [@handlemotion](https://github.com/handlemotion)! - The pull request panel shows its repository above the title and who, which branches and how big on one line under it, instead of a block of properties.

- [#117](https://github.com/handlemotion/dorks/pull/117) [`78f68b1`](https://github.com/handlemotion/dorks/commit/78f68b1e71ae1bd94835d2c09a45ba46a33ae47e) Thanks [@handlemotion](https://github.com/handlemotion)! - New sessions show a "Set up Dorks" checklist under the message box instead of a large progress bar. Updating Boat after an app update shows in its row, and sessions keep starting meanwhile.

## 0.1.0

### Minor Changes

- [#105](https://github.com/handlemotion/dorks/pull/105) [`2334ff5`](https://github.com/handlemotion/dorks/commit/2334ff5d9ed447033e64d61d59f3767343b477d4) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks 0.1.0, the first release for Macs with Apple silicon (M1 and later). Dorks now updates itself: when a new version is out, a blue bar in the sidebar offers it, and Update installs it and restarts the app. Since 0.0.1: crews of dorks that a coordinator runs, many pull requests per chat with stacked PRs and a merge button, named builds for each repository, skills and MCP connectors in Customize, agents that can ask to use your computer, screenshots and images in the chat, and a reworked sidebar, chat details and settings.
