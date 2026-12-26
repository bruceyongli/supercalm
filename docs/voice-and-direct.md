# Voice and direct access

Open SuperCalm through its private Tailscale HTTPS URL. Settings → Remote access shows the workspace transport. The URL stays the same after negotiation. The direct status appears only after the controller verifies the selected ICE pair and receives the one-time proof over DTLS. A retry button is available on fallback.

## Connectivity

- The controller verifies a same-origin browser request through the same operator authorization used for device setup. Signaling, the initial page, new tabs, file links, administrative operations and uploads over 16 MiB still use HTTPS.
- A trusted client initiates a reliable, ordered WebRTC data connection to the controller. STUN on derp1.tailscale.com discovers public UDP mappings and sees the public source address. No TURN server is configured. The SDP filter excludes relay, TCP and Tailscale address ranges. The controller also checks the selected UDP pair. A peer-reflexive remote address may be hidden by the browser.
- The controller starts one sandboxed headless Chrome process on demand, using a private temporary profile and pipes. Each client has a separate context. Set AIOS_RTC_CHROME to the installed Chrome binary on other platforms. An absent browser, rejected identity, incompatible NAT or blocked UDP leaves HTTPS available. There is no public signaling listener.
- Up to eight contexts can run for one hour each. Established connections can survive loss of the device’s HTTPS route while the direct network path and page remain alive. A controller restart, tab reload, expired authorization or broken ICE connection requires HTTPS to establish a new link. Revoking network access alone does not terminate an established link immediately.
- The shared allowlist in web/direct-protocol.js covers the workspace feed, Story, terminal, message submission and receipts, and speech requests. The controller accepts no arbitrary fetch destinations, redirects or credentials. HTTP compression is decoded by the controller browser. Loss of an acknowledgement after submission is handled by the application receipt logic. The transport never retries a committed write over HTTPS.
- The browser integration test in test/direct_peer_browser.test.js blocks client HTTP after connection, checks event delivery and binary transfer, drops an acknowledgement and closes the peer to verify recovery.

## Voice Assistant

Open Voice Assistant from the dashboard or phone home screen, or choose it from a session’s actions menu. The assistant opens with one brief update and a question. For the recent Needs You queue, it prioritizes reported blockers, decisions, requests for input, then routine reviews. Ties go to the oldest waiting item. Next topic skips without dismissing. Opening a particular session or Story takes precedence. Pick a session in Context to search its project. General excludes project data. Switching context or pressing Clear starts a fresh conversation. Listening to a Story report starts with that update and limits searches to its timestamp.

Type a question or press Speak. After a 1.1 second pause, or when you press Send now, the microphone pauses for the answer. Interrupt & speak starts the next turn. Stop turns off listening and playback. Expand the match count to inspect excerpts and open the original sessions.

The controller searches in a read-only worker while Nano transcribes speech. Drafts trigger local lookup only. The final question determines which results go to Omni through its local-only route. Model output never triggers a system action. Use Draft prompt or ask Omni to turn a decision into instructions. Edit the draft, then press Confirm send or say “confirm send” or “确认发送”. Only the selected waiting agent can receive the prompt. Dismiss has its own confirmation, “confirm dismiss” or “确认忽略”. It removes the current item from Needs You and leaves the agent running. A newer message invalidates the confirmation. Review Needs You still opens the classic review queue.

If the local reasoning model refuses a request before any answer starts, Ming can still read the selected report or a matching excerpt. The assistant labels these replies Source only. Manual draft lets you write or edit the instruction when automatic drafting is unavailable. Neither mode routes project data to a cloud model.

Search uses a 20-second in-memory snapshot of synced messages and published Story reports. It covers the selected session and up to 99 other recent non-dormant sessions in the project, with up to 400 messages and 150 reports per session and about five million characters overall. It returns up to three excerpts. It does not index native tool logs or attachment contents. The selected Story can separately supply approved document context. If the live device is slow, current questions can use synced messages. A historical question requires the selected report.

## Speech

- Omni uses the server-only authenticated loopback proxy. Streaming microphone sessions use omni-voice in recognition-only mode with automatic language detection and 16 kHz mono PCM16. Review feedback passes through the existing confirmation flow. File transcription keeps the compatibility model alias. Settings → Voice → Test STT tests the selected row directly.
- Interactive replies use voice/turns with bounded context. Completed text uses tts_only and no voice, engine or delivery override. Only the gateway limits of 2000 characters and 6000 UTF-8 bytes require paging. Each request can choose a different voice based on its first phrase.
- Ming sends ordered 44.1 kHz mono PCM16 little-endian frames. Play through Omni’s paired browser SDK at natural speed. Prepared files wrap the same samples in WAV. Keep visible text on interruption or unavailable speech. Do not replay heard audio or guess a new voice.
- Settings keeps independent provider choices. A user-selected external speech provider or transcription fallback may process data outside the controller. Device-to-controller WebRTC does not change the downstream model routing policy.
