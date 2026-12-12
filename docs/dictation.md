# Dictation

A member can say a prompt instead of typing it. The mic in a composer turns the field into a recording: the words appear as they are
spoken, a waveform of the microphone runs under them, the X on the left cancels and the check on the right accepts. Accepting leaves
the transcript in the field as ordinary text and does not send it. Cancelling puts back what was there.

It is in the worker and dork chat composer and the New session prompt, on the web and in the Mac app. The iPhone app does not have
it yet ([what it would take](#iphone)).

## Who pays for it

| What a recording runs on | When | Who pays |
|---|---|---|
| The member's own Google API key | They saved one in Settings › Connections › Dictation. It wins on any plan. | The member, on their Google account. Not counted by Dorks. |
| Dorks' Google API key | The workspace is on Dorks Teams and the member has no key of their own. | Dorks. Not metered ([Included with Dorks Teams](#included-with-dorks-teams)). |
| The browser's own speech recognition | Neither of the above, in a browser that has one ([Without a plan or a key](#without-a-plan-or-a-key)). | Nobody: it is the browser's. |

## Provider and model

There is one provider today:

| Provider | Connected with | Model |
|---|---|---|
| Google | Dorks' key on Teams, or a member's own Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) | `gemini-transcribe-live-1` (Gemini Transcribe Live 1) |

Gemini Transcribe Live 1 is Google's streaming transcription model on the Gemini Live API, released on 10 December 2026. It takes
16 kHz mono PCM, answers with interim guesses that it replaces and final segments that it appends, punctuates by itself, and a
session lasts ten minutes at most. Language hints are optional: with none it detects the language, and it follows a speaker who
switches between languages.

The provider list is `DICTATION_PROVIDERS` in [`packages/shared/src/dictation.ts`](../packages/shared/src/dictation.ts). Adding one
means an entry there, a `DictationProvider` in the Worker ([`dictation.ts`](../apps/cloud/src/runtime/dictation.ts): check a key,
issue a grant) and a `DictationTransport` in the web app ([`lib/dictation`](../apps/web/src/lib/dictation): open a stream with a
grant).

## Included with Dorks Teams

A member of a workspace on Dorks Teams dictates without a key: the Worker makes each recording's token on Dorks' own Google API
key. Dorks pays for that as a courtesy of the plan. It is not metered: there is no allowance, nothing is counted or stored, and it
shows nowhere in usage or on the Plan page. Three guards keep the key from being abused (`PLAN_CONFIG.teams.dictation` in
[`entitlements.ts`](../apps/cloud/src/entitlements.ts), and the routes in
[`dictation-api.ts`](../apps/cloud/src/runtime/dictation-api.ts)):

| Guard | Value | What it does |
|---|---|---|
| The length of one recording | 5 minutes | The recording is accepted by itself a few seconds before, with a line saying so. A member's own key keeps the model's 10 minutes. |
| Starting recordings | 20 a minute and 200 a day, per member | Each start makes a token. Past either the composer says so in a line, and no token is made. |
| A log line for each recording | `dictation: recording org=<id> member=<id> seconds=<n>` | When a recording ends the browser reports how long it listened (`POST /api/dictation/session/end`) and the Worker writes this line, with the seconds held to five minutes. If Google's bill jumps, the Worker's logs say whose recordings it was. |

No audio passes through the Worker, so the seconds in the line are the browser's word, and a recording whose tab closes before it
ends writes no line. What bounds a member either way is the limit on starts: 200 recordings of 5 minutes a day is about $6.40 at
Google's list price (about $0.0064 a minute).

## The key never reaches the browser

```
 browser ──PUT  /api/dictation/key──────► Worker   checks the key with Google, seals it (user_dictation_credentials)
 browser ──POST /api/dictation/session──► Worker ──POST /v1beta/auth_tokens (the member's key, else Dorks')──► Google
         ◄── grant: a token for one session ──
 browser ══ microphone audio, WebSocket ════════════════════════════════════════════════════► Google
         ◄═ interim and final transcript ═
 browser ──POST /api/dictation/session/end {seconds}──► Worker   a recording on Dorks' key only: one log line
```

- **The key** is saved in Settings › Connections › Dictation. The Worker asks Google whether it works, then seals it with the same
  envelope as the other member secrets (`sealOrg`, scope `user:<id>`), in `user_dictation_credentials` (migration 0075). It is
  write-only: no route returns it, it is never given to a model, and log lines carry only Google's status code.
- **Dorks' key** is the Worker secret `DICTATION_GOOGLE_API_KEY` ([Deploying](#deploying)). The Worker reads it only to make a
  token. No route returns it, it is in no settings or grant, it is never given to a model or a box, and log lines carry only
  Google's status code. When Google refuses it or it is over its rate limit, the member sees "Dictation is not available right
  now", never a line about a key.
- **A grant** is a Gemini API ephemeral token, issued for each recording: one use, sixty seconds to start a session, eleven minutes
  to live (six on Dorks' key), and locked to the model, text output and the transcription settings, so it cannot be used for
  anything else. A member can ask for twenty a minute.
- **The audio** goes from the browser straight to Google on that token. No audio and no transcript passes through the Worker, and
  Dorks stores neither. When the recording ends the microphone is released and the buffers are dropped.

A member's own key is theirs in every workspace they are in. The plan's dictation comes with the workspace: the same member has it
in a Teams workspace and not in a Free one. In the Mac app these requests go through the companion like every other workspace
request.

## Deploying

Dictation on Teams turns on when the Worker has one secret, and is off (a member's own key only, as before) without it:

| Secret | Where | What |
|---|---|---|
| `DICTATION_GOOGLE_API_KEY` | Doppler, the config the **Cloud: sync secrets** workflow reads (`DOPPLER_TOKEN_WORKER`), then run that workflow | A Gemini API key from a Google Cloud project Dorks owns, with billing on and the Generative Language API enabled. Restrict the key to that API. |

Nothing else changes: no deploy, no flag. The next `GET settings` says `via: "plan"` for Teams members. Removing the secret turns
it off again. Set a budget alert on the Google project: dictation is not metered, so the alert is how a jump in the bill is seen,
and the Worker's `dictation: recording` lines are how it is traced to a member.

Locally, `node apps/cloud/scripts/fake-google-dictation.mjs` stands in for Google's two calls. With `DEV=1`, `DEV_PLAN=teams`, any
`DICTATION_GOOGLE_API_KEY` and `DICTATION_GOOGLE_URL=http://127.0.0.1:8793` in `.dev.vars`, a local Worker runs the plan end to
end without a real key (it makes tokens; it transcribes nothing).

## In the composer

- **Start and stop:** the mic, or `⇧⌘D` (`Ctrl Shift D` elsewhere), which starts in the focused composer, or the page's main one, and
  accepts when one is recording. `Enter` accepts and `Escape` cancels. One composer records at a time.
- **What it runs on** is in the mic's tooltip, under the shortcut: "Included with your plan", "Your Google API key" or "This browser's
  speech recognition". With none of them the mic opens the Connect dialog.
- **The microphone** is asked for on the first recording, by the browser or macOS. When it is refused the composer says so in a
  line and tells the member where to allow it.
- **Language:** the first three languages of the browser (`navigator.languages`) go to Google as hints. A locale the model does not
  list sends none, and the model detects the language.
- **Limits:** a recording is accepted by itself a few seconds before its time is up (ten minutes on the member's own key, five on
  the plan), with a line saying so. A lost connection keeps the words heard so far.
- **Reduced motion** replaces the moving waveform with a level meter that steps a few times a second.

The recording's state machine ([`session.ts`](../apps/web/src/lib/dictation/session.ts)) has no browser code in it: the microphone,
the grant and the transport are handed in, and its tests drive it with fakes. The browser's microphone is
[`@speechmatics/browser-audio-input`](https://www.npmjs.com/package/@speechmatics/browser-audio-input) (capture on an AudioWorklet,
resampled to 16 kHz by the audio context), and the stream is Google's [`@google/genai`](https://www.npmjs.com/package/@google/genai)
(`ai.live.connect`), loaded on the first recording.

## In Settings

Settings › Connections › Dictation says which of three it is: "Included with your plan", "Your Google API key" or "Not set up". On a
plan that includes dictation the row's button is Use Your Key, since nothing has to be connected. With a key saved it is Manage,
and otherwise Connect. Where the browser's own speech recognition stands in, "Not set up" is followed by "Uses this browser's speech
recognition". Dictation is not metered, so it is in neither the usage menu nor Settings › Billing.

## Without a plan or a key

A member with neither a Teams workspace nor a key still gets a mic that works where the browser can listen by itself: the Web Speech
API (`SpeechRecognition`), behind the same `DictationTransport` as Google's stream
([`browser.ts`](../apps/web/src/lib/dictation/browser.ts)). The recording looks the same: live text, the waveform, Cancel and Accept.

| Where | What happens |
|---|---|
| Chrome, Edge | The browser's recognizer. It sends the audio to the browser maker's speech service, as any page using the Web Speech API does. |
| Safari | The same API, on Apple's speech recognition. Written to the API and not yet tried in Safari itself. |
| Firefox | No `SpeechRecognition`, so the mic opens the Connect dialog. |
| The Mac app | The Connect dialog ([Mac app](#mac-app)). |

What differs from a recording on Google's model:

- The browser opens the microphone itself, and the app makes the recording's grant locally, so nothing is asked of the Worker and
  nothing is logged.
- No audio passes through the app, so the waveform shows a voice while the recognizer reports speech or a result. It is not the
  microphone's real level.
- The recognizer takes one language, the browser's first. It stops by itself after a pause in speech, and the app starts it again
  until Accept or Cancel.
- A recognizer says it started before it knows whether it can listen, so a start counts after 0.6 seconds without an error. A missing
  microphone or a blocked one gets its line. A service that cannot be reached opens the Connect dialog with a line saying so. A browser
  that has the API with nothing behind it (it answers `service-not-allowed`, or never starts within 8 seconds) opens the Connect
  dialog and is remembered: `localStorage["dorks.dictation.browser"] = "off"`, after which the mic opens the dialog at once.
  Removing that entry tries it again.

## Mac app

The Mac app does not fall back to the webview's speech recognition. WKWebView has `webkitSpeechRecognition`, which is Apple's
Speech framework underneath, but it has not been seen to hear anything in the Tauri webview (this was built on Linux), and a
recognizer that silently never starts would leave the mic waiting. So without a plan or a key the mic opens the Connect dialog there,
as before. To try it on a Mac, set `localStorage["dorks.dictation.browser"] = "on"` in the app's web inspector: `Info.plist` already
carries `NSSpeechRecognitionUsageDescription`, which macOS requires before it lets an app use speech recognition. If the webview's
recognizer does not work, the next step is a small native plugin on `SFSpeechRecognizer` (for instance the `objc2-speech` crate)
that sends results to the same transport.

For Google's stream the webview needs three things, all in `apps/desktop/src-tauri`: `NSMicrophoneUsageDescription` (`Info.plist`, which the bundler
merges), the hardened runtime's `com.apple.security.device.audio-input` (`Entitlements.plist`), and
`wss://generativelanguage.googleapis.com` in the page's `connect-src` (`tauri.conf.json`).

## Mock app

`pnpm --filter @dorks/web dev:mock` offers dictation on a scripted provider: no key, no microphone and no network, a few lines
spoken word by word with pauses. `MOCK_DICTATION=1` starts on the member's own key, `MOCK_DICTATION=plan` included with the plan
(five-minute recordings, and the mock server prints the Worker's log line when one ends) and `MOCK_DICTATION=browser` with nothing
set up on the real provider, so the mic uses the browser's own speech recognition; otherwise Settings › Connections connects it with
any text.
`/dev/chat?dictate=1` opens the chat demo already recording, and `dictate=off` shows it without a key.

## iPhone

The iPhone composer is native (`@expo/ui` SwiftUI), so it shares the service but none of the browser code. The grant route works
for it as it is. It would need a native module that reads the microphone as 16 kHz PCM (an `AVAudioEngine` tap), the microphone
usage string in `app.config.ts` (a new native build), a socket to Google from React Native, a waveform bar in the composer and the
Dictation row in its settings. `session.ts` could move to a shared package and drive it unchanged.
