# Dictation

A member can say a prompt instead of typing it. The mic in a composer turns the field into a recording: the words appear as they are
spoken, a waveform of the microphone runs under them, the X on the left cancels and the check on the right accepts. Accepting leaves
the transcript in the field as ordinary text and does not send it. Cancelling puts back what was there.

It is in the worker and dork chat composer and the New session prompt, on the web and in the Mac app. The iPhone app has
its own ([iPhone](#iphone)).

## Who pays for it

| What a recording runs on | When | Who pays |
|---|---|---|
| Dorks' ElevenLabs API key (Google's for an older app) | The workspace is on Dorks Teams. | Dorks. Not metered ([Included with Dorks Teams](#included-with-dorks-teams)). |
| The browser's own speech recognition | Any other plan, in a browser that has one ([Without the plan](#without-the-plan)). | Nobody: it is the browser's. |

Members cannot save a key of their own. They could until December 2026, and a saved key won over Dorks', so a forgotten one kept
failing whatever was done to Dorks' key. The Worker no longer reads `user_dictation_credentials` (migration 0075), where those are.

## Provider and model

| Provider | When, on Teams | Model |
|---|---|---|
| ElevenLabs | The server has its key and the app can stream to it | `scribe_v3_live` (Scribe v3 Live) |
| Google | Otherwise | `gemini-transcribe-live-1` (Gemini Transcribe Live 1) |

An app names the providers it can stream to when it asks for a recording (`providers`), and the Worker takes the first of
`DICTATION_PROVIDERS` it has a key for. An app from before ElevenLabs names none and gets Google. Without Google's key it is told
to update.

Scribe v3 Live is ElevenLabs' streaming model, released on 10 November 2026. It takes 16 kHz mono PCM and answers with partial
transcripts that it replaces and committed ones that stay. It commits at a pause (`commit_strategy=vad`), and Accept commits what is
left. No language is sent: the model detects it and follows a speaker who switches. The Worker writes the stream's whole address,
settings included, into the grant (`url`), so a setting changes without an app release.

ElevenLabs keeps request logs by default. Turning that off (`enable_logging=false`) is for its enterprise customers.

Gemini Transcribe Live 1 is Google's streaming transcription model on the Gemini Live API, released on 10 December 2026. It takes
16 kHz mono PCM, answers with interim guesses that it replaces and final segments that it appends, punctuates by itself, and a
session lasts ten minutes at most. Language hints are optional: with none it detects the language, and it follows a speaker who
switches between languages.

The provider list is `DICTATION_PROVIDERS` in [`packages/shared/src/dictation.ts`](../packages/shared/src/dictation.ts). Adding one
means an entry there, its id in the app's transports, a `DictationProvider` in the Worker ([`dictation.ts`](../apps/cloud/src/runtime/dictation.ts): issue
a grant) and a `DictationTransport` in the web app ([`lib/dictation`](../apps/web/src/lib/dictation): open a stream with a
grant).

## Included with Dorks Teams

A member of a workspace on Dorks Teams dictates with nothing to set up: the Worker makes each recording's token on Dorks' own API
key. Dorks pays for that as a courtesy of the plan. It is not metered: there is no allowance, nothing is counted or stored, and it
shows nowhere in usage or on the Plan page. Three guards keep the key from being abused (`PLAN_CONFIG.teams.dictation` in
[`entitlements.ts`](../apps/cloud/src/entitlements.ts), and the routes in
[`dictation-api.ts`](../apps/cloud/src/runtime/dictation-api.ts)):

| Guard | Value | What it does |
|---|---|---|
| The length of one recording | 5 minutes | The recording is accepted by itself a few seconds before, with a line saying so. |
| Starting recordings | 20 a minute and 200 a day, per member | Each start makes a token. Past either the composer says so in a line, and no token is made. |
| A log line for each recording | `dictation: recording org=<id> member=<id> seconds=<n>` | When a recording ends the browser reports how long it listened (`POST /api/dictation/session/end`) and the Worker writes this line, with the seconds held to five minutes. If the provider's bill jumps, the Worker's logs say whose recordings it was. |

No audio passes through the Worker, so the seconds in the line are the browser's word, and a recording whose tab closes before it
ends writes no line. What bounds a member either way is the limit on starts: 200 recordings of 5 minutes a day is about $3.70 at
ElevenLabs' list price ($0.22 an hour), and about $6.40 at Google's (about $0.0064 a minute).

## The key never reaches the browser

```
 browser ──POST /api/dictation/session──► Worker ──a single-use token (Dorks' key)──► ElevenLabs or Google
         ◄── grant: a token for one session ──
 browser ══ microphone audio, WebSocket ════════════════════════════════════════════════════► the same
         ◄═ interim and final transcript ═
 browser ──POST /api/dictation/session/end {seconds}──► Worker   a recording on Dorks' key only: one log line
```

- **Dorks' key** is the Worker secret `DICTATION_ELEVENLABS_API_KEY` or `DICTATION_GOOGLE_API_KEY` ([Deploying](#deploying)). The Worker reads it only to make a
  token. No route returns it, it is in no settings or grant, it is never given to a model or a box, and log lines carry only
  the provider's status code. When the provider refuses it or it is over its rate limit, the member sees "Dictation is not available right
  now", never a line about a key.
- **A grant from ElevenLabs** is a single-use token (`realtime_scribe`), issued for each recording. ElevenLabs ends its session after
  six minutes. An unused token lasts fifteen minutes, and it does not lock the model or the settings, only that it is for realtime
  transcription.
- **A grant from Google** is a Gemini API ephemeral token, issued for each recording: one use, sixty seconds to start a session, six minutes
  to live, and locked to the model, text output and the transcription settings, so it cannot be used for
  anything else. A member can ask for twenty a minute.
- **The audio** goes from the browser straight to the provider on that token. No audio and no transcript passes through the Worker, and
  Dorks stores neither. When the recording ends the microphone is released and the buffers are dropped.

The plan's dictation comes with the workspace: the same member has it in a Teams workspace and not in a Free one. In the Mac app
these requests go through the companion like every other workspace request.

## Deploying

Dictation on Teams turns on when the Worker has one of these secrets, and is off without either:

| Secret | Where | What |
|---|---|---|
| `DICTATION_ELEVENLABS_API_KEY` | The same place as Google's | An ElevenLabs API key from a workspace Dorks owns, restricted to Speech to Text. |
| `DICTATION_GOOGLE_API_KEY` | Doppler, the config the **Cloud: sync secrets** workflow reads (`DOPPLER_TOKEN_WORKER`), then run that workflow | A Gemini API key from a Google Cloud project Dorks owns, with billing on and the Generative Language API enabled. Restrict the key to that API. |

Nothing else changes: no deploy, no flag. The next `GET settings` says `via: "plan"` for Teams members. Removing both turns
it off again. Keep Google's until the apps from before ElevenLabs are gone. Set a budget alert with each provider: dictation is not metered, so the alert is how a jump in the bill is seen,
and the Worker's `dictation: recording` lines are how it is traced to a member.

Locally, `node apps/cloud/scripts/fake-elevenlabs-dictation.mjs` stands in for ElevenLabs, the stream included: it answers audio with a
scripted sentence. Set `DEV=1`, `DEV_PLAN=teams`, any `DICTATION_ELEVENLABS_API_KEY` and
`DICTATION_ELEVENLABS_URL=http://127.0.0.1:8794` in `.dev.vars`.

`node apps/cloud/scripts/fake-google-dictation.mjs` stands in for Google's call. With `DEV=1`, `DEV_PLAN=teams`, any
`DICTATION_GOOGLE_API_KEY` and `DICTATION_GOOGLE_URL=http://127.0.0.1:8793` in `.dev.vars`, a local Worker runs the plan end to
end without a real key (it makes tokens; it transcribes nothing).

## In the composer

- **The mic** is the main button while the box is empty. With text in it, or while the agent works, it sits beside Send or Stop.
- **The transcript** shows in the field as it is spoken, with the waveform under it, and a long one scrolls to the newest words.
- **Start and stop:** the mic, or `⇧⌘D` (`Ctrl Shift D` elsewhere), which starts in the focused composer, or the page's main one, and
  accepts when one is recording. `Enter` accepts and `Escape` cancels. One composer records at a time.
- **What it runs on** is in the mic's tooltip, under the shortcut: "Included with your plan" or "This browser's speech recognition".
  With neither the mic says what it needs.
- **The microphone** is asked for on the first recording, by the browser or macOS. When it is refused the composer says so in a
  line and tells the member where to allow it.
- **Language:** the first three languages of the browser (`navigator.languages`) go to Google as hints; ElevenLabs gets none. A locale the model does not
  list sends none, and the model detects the language.
- **Limits:** a recording is accepted by itself a few seconds before its time is up (five minutes on
  the plan), with a line saying so. A lost connection keeps the words heard so far.
- **Reduced motion** replaces the moving waveform with a level meter that steps a few times a second.

The recording's state machine ([`session.ts`](../apps/web/src/lib/dictation/session.ts)) has no browser code in it: the microphone,
the grant and the transport are handed in, and its tests drive it with fakes. The browser's microphone is
[`@speechmatics/browser-audio-input`](https://www.npmjs.com/package/@speechmatics/browser-audio-input) (capture on an AudioWorklet,
resampled to 16 kHz by the audio context), and the stream is a plain WebSocket to ElevenLabs
([`elevenlabs.ts`](../apps/web/src/lib/dictation/elevenlabs.ts)) or Google's [`@google/genai`](https://www.npmjs.com/package/@google/genai)
(`ai.live.connect`), loaded on the first recording.

## Without the plan

A member without a Teams workspace still gets a mic that works where the browser can listen by itself: the Web Speech
API (`SpeechRecognition`), behind the same `DictationTransport` as the plan's stream
([`browser.ts`](../apps/web/src/lib/dictation/browser.ts)). The recording looks the same: live text, the waveform, Cancel and Accept.

| Where | What happens |
|---|---|
| Chrome, Edge | The browser's recognizer. It sends the audio to the browser maker's speech service, as any page using the Web Speech API does. |
| Safari | The same API, on Apple's speech recognition. Written to the API and not yet tried in Safari itself. |
| Firefox | No `SpeechRecognition`, so the mic says what it needs. |
| The Mac app | The same line ([Mac app](#mac-app)). |

What differs from a recording on the plan:

- The browser opens the microphone itself, and the app makes the recording's grant locally, so nothing is asked of the Worker and
  nothing is logged.
- No audio passes through the app, so the waveform shows a voice while the recognizer reports speech or a result. It is not the
  microphone's real level.
- The recognizer takes one language, the browser's first. It stops by itself after a pause in speech, and the app starts it again
  until Accept or Cancel.
- A recognizer says it started before it knows whether it can listen, so a start counts after 0.6 seconds without an error. A missing
  microphone or a blocked one gets its line. A service that cannot be reached gets one too. A browser
  that has the API with nothing behind it (it answers `service-not-allowed`, or never starts within 8 seconds) gets a line
  and is remembered: `localStorage["dorks.dictation.browser"] = "off"`, after which the mic says so at once.
  Removing that entry tries it again.

## Mac app

The Mac app does not fall back to the webview's speech recognition. WKWebView has `webkitSpeechRecognition`, which is Apple's
Speech framework underneath, but it has not been seen to hear anything in the Tauri webview (this was built on Linux), and a
recognizer that silently never starts would leave the mic waiting. So without the plan the mic only says what it needs there. To try it on a Mac, set `localStorage["dorks.dictation.browser"] = "on"` in the app's web inspector: `Info.plist` already
carries `NSSpeechRecognitionUsageDescription`, which macOS requires before it lets an app use speech recognition. If the webview's
recognizer does not work, the next step is a small native plugin on `SFSpeechRecognizer` (for instance the `objc2-speech` crate)
that sends results to the same transport.

For the plan's stream the webview needs three things, all in `apps/desktop/src-tauri`: `NSMicrophoneUsageDescription` (`Info.plist`, which the bundler
merges), the hardened runtime's `com.apple.security.device.audio-input` (`Entitlements.plist`), and
`wss://api.elevenlabs.io` and `wss://generativelanguage.googleapis.com` in the page's `connect-src` (`tauri.conf.json`).

## Mock app

`pnpm --filter @dorks/web dev:mock` offers dictation on a scripted provider: no key, no microphone and no network, a few lines
spoken word by word with pauses. `MOCK_DICTATION=plan` is included with the plan
(five-minute recordings, and the mock server prints the Worker's log line when one ends) and `MOCK_DICTATION=browser` is without
it, so the mic uses the browser's own speech recognition; otherwise there is nothing to run on.
`/dev/chat?dictate=1` opens the chat demo already recording, and `dictate=off` shows it with nothing to run on.

## iPhone

The iPhone composer is native (`@expo/ui` SwiftUI), so it shares the grant routes and none of the browser code
([`lib/dictation.ts`](../apps/mobile/src/lib/dictation.ts)). The `DorksAudioCapture` module reads the microphone as 16 kHz PCM, and a
WebSocket takes it to the grant's provider ([`dictationWire.ts`](../apps/mobile/src/lib/dictationWire.ts)). There is no fallback without the plan.

- **The composer** opens as it does for a draft. The words appear in the field, and the row under it shows the waveform in the model
  picker's place, sliding right to left ([`DictationWaveform.tsx`](../apps/mobile/src/components/DictationWaveform.tsx)). With Reduce
  Motion it is a level meter.
- **The draft** is only added to ([`dictationDraft.ts`](../packages/shared/src/dictationDraft.ts)): speech goes after the text that is
  there, and what is typed while recording stays.
- **Stop** turns the microphone off and waits up to two seconds for the last words. **Send** sends what is in the field and ends the
  recording.
