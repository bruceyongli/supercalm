# Voice and direct access

Open SuperCalm through its private Tailscale HTTPS URL. Settings → Remote access shows the workspace transport. The URL stays the same after negotiation. The direct status appears only after the controller verifies the selected ICE pair and receives the one-time proof over DTLS. A retry button is available on fallback.

## Connectivity

- The controller verifies a same-origin browser request through the same operator authorization used for device setup. Signaling, the initial page, new tabs, file links, administrative operations and uploads over 16 MiB still use HTTPS.
- A trusted client initiates a reliable, ordered WebRTC data connection to the controller. STUN on derp1.tailscale.com discovers public UDP mappings and sees the public source address. No TURN server is configured. The SDP filter excludes relay, TCP and Tailscale address ranges. The controller also checks the selected UDP pair. A peer-reflexive remote address may be hidden by the browser.
- The controller starts one sandboxed headless Chrome process on demand, using a private temporary profile and pipes. Each client has a separate context. Set AIOS_RTC_CHROME to the installed Chrome binary on other platforms. An absent browser, rejected identity, incompatible NAT or blocked UDP leaves HTTPS available. There is no public signaling listener.
- Up to eight contexts can run for one hour each. Established connections can survive loss of the device’s HTTPS route while the direct network path and page remain alive. A controller restart, tab reload, expired authorization or broken ICE connection requires HTTPS to establish a new link. Revoking network access alone does not terminate an established link immediately.
- The shared allowlist in web/direct-protocol.js covers the workspace feed, Story, terminal, message submission and receipts, and speech requests. The controller accepts no arbitrary fetch destinations, redirects or credentials. HTTP compression is decoded by the controller browser. Loss of an acknowledgement after submission is handled by the application receipt logic. The transport never retries a committed write over HTTPS.
- The browser integration test in test/direct_peer_browser.test.js blocks client HTTP after connection, checks event delivery and binary transfer, drops an acknowledgement and closes the peer to verify recovery.

## Speech

- Omni uses the server-only authenticated loopback proxy. Streaming microphone sessions use omni-voice in recognition-only mode with automatic language detection and 16 kHz mono PCM16. Final text passes through the existing confirmation flow. File transcription keeps the compatibility model alias. Settings → Voice → Test STT tests the selected row directly.
- Interactive replies use voice/turns with bounded context. Completed text uses tts_only and no voice, engine or delivery override. Only the gateway limits of 2000 characters and 6000 UTF-8 bytes require paging. Each request can choose a different voice based on its first phrase.
- Ming sends ordered 44.1 kHz mono PCM16 little-endian frames. Play through Omni’s paired browser SDK at natural speed. Prepared files wrap the same samples in WAV. Keep visible text on interruption or unavailable speech. Do not replay heard audio or guess a new voice.
- Settings keeps independent provider choices. A user-selected external speech provider or transcription fallback may process data outside the controller. Device-to-controller WebRTC does not change the downstream model routing policy.
