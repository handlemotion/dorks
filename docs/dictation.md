# Dictation

A member can say a prompt instead of typing it. The mic in a composer turns the field into a recording: the words appear as they are
spoken, a waveform of the microphone runs under them, the X on the left cancels and the check on the right accepts. Accepting leaves
the transcript in the field as ordinary text and does not send it. Cancelling puts back what was there.

It is in the worker and dork chat composer and the New session prompt, on the web and in the Mac app. The iPhone app does not have
it yet ([what it would take](#iphone)).

## Provider and model

Speech-to-text runs on the member's own account with a provider, so the usage is on their bill. Today there is one provider:

| Provider | Connected with | Model |
|---|---|---|
| Google | Gemini API key, from [Google AI Studio](https://aistudio.google.com/apikey) | `gemini-transcribe-live-1` (Gemini Transcribe Live 1) |

Gemini Transcribe Live 1 is Google's streaming transcription model on the Gemini Live API, released on 10 December 2026. It takes
16 kHz mono PCM, answers with interim guesses that it replaces and final segments that it appends, punctuates by itself, and a
session lasts ten minutes at most. Language hints are optional: with none it detects the language, and it follows a speaker who
switches between languages.

The provider list is `DICTATION_PROVIDERS` in [`packages/shared/src/dictation.ts`](../packages/shared/src/dictation.ts). Adding one
means an entry there, a `DictationProvider` in the Worker ([`dictation.ts`](../apps/cloud/src/runtime/dictation.ts): check a key,
issue a grant) and a `DictationTransport` in the web app ([`lib/dictation`](../apps/web/src/lib/dictation): open a stream with a
grant).

## The key never reaches the browser

```
 browser ──PUT  /api/dictation/key──────► Worker   checks the key with Google, seals it (user_dictation_credentials)
 browser ──POST /api/dictation/session──► Worker ──POST /v1beta/auth_tokens (the member's key)──► Google
         ◄── grant: a token for one session ──
 browser ══ microphone audio, WebSocket ════════════════════════════════════════════════════► Google
         ◄═ interim and final transcript ═
```

- **The key** is saved in Settings › Connections › Dictation. The Worker asks Google whether it works, then seals it with the same
  envelope as the other member secrets (`sealOrg`, scope `user:<id>`), in `user_dictation_credentials` (migration 0075). It is
  write-only: no route returns it, it is never given to a model, and log lines carry only Google's status code.
- **A grant** is a Gemini API ephemeral token, issued for each recording: one use, sixty seconds to start a session, eleven minutes
  to live, and locked to the model, text output and the transcription settings, so it cannot be used for anything else. A member
  can ask for twenty a minute.
- **The audio** goes from the browser straight to Google on that token. No audio and no transcript passes through the Worker, and
  Dorks stores neither. When the recording ends the microphone is released and the buffers are dropped.

A team's settings do not include dictation: the key is the member's, in every workspace they are in. In the Mac app these requests
go through the companion like every other workspace request.

## In the composer

- **Start and stop:** the mic, or `⇧⌘D` (`Ctrl Shift D` elsewhere), which starts in the focused composer, or the page's main one, and
  accepts when one is recording. `Enter` accepts and `Escape` cancels. One composer records at a time.
- **Without a key** the mic opens the Connect dialog.
- **The microphone** is asked for on the first recording, by the browser or macOS. When it is refused the composer says so in a
  line and tells the member where to allow it.
- **Language:** the first three languages of the browser (`navigator.languages`) go to Google as hints. A locale the model does not
  list sends none, and the model detects the language.
- **Limits:** a recording is accepted by itself a few seconds before its ten minutes are up, with a line saying so. A lost
  connection keeps the words heard so far.
- **Reduced motion** replaces the moving waveform with a level meter that steps a few times a second.

The recording's state machine ([`session.ts`](../apps/web/src/lib/dictation/session.ts)) has no browser code in it: the microphone,
the grant and the transport are handed in, and its tests drive it with fakes. The browser's microphone is
[`@speechmatics/browser-audio-input`](https://www.npmjs.com/package/@speechmatics/browser-audio-input) (capture on an AudioWorklet,
resampled to 16 kHz by the audio context), and the stream is Google's [`@google/genai`](https://www.npmjs.com/package/@google/genai)
(`ai.live.connect`), loaded on the first recording.

## Mac app

The webview needs three things, all in `apps/desktop/src-tauri`: `NSMicrophoneUsageDescription` (`Info.plist`, which the bundler
merges), the hardened runtime's `com.apple.security.device.audio-input` (`Entitlements.plist`), and
`wss://generativelanguage.googleapis.com` in the page's `connect-src` (`tauri.conf.json`).

## Mock app

`pnpm --filter @dorks/web dev:mock` offers dictation on a scripted provider: no key, no microphone and no network, a few lines
spoken word by word with pauses. `MOCK_DICTATION=1` starts connected; otherwise Settings › Connections connects it with any text.
`/dev/chat?dictate=1` opens the chat demo already recording, and `dictate=off` shows it without a key.

## iPhone

The iPhone composer is native (`@expo/ui` SwiftUI), so it shares the service but none of the browser code. The grant route works
for it as it is. It would need a native module that reads the microphone as 16 kHz PCM (an `AVAudioEngine` tap), the microphone
usage string in `app.config.ts` (a new native build), a socket to Google from React Native, a waveform bar in the composer and the
Dictation row in its settings. `session.ts` could move to a shared package and drive it unchanged.
