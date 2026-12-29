# ChatGPT Desktop in Supercalm

Open **Agent Studio → Desktop** to use the signed-in ChatGPT app on a Mac. The Desktop tab and the local command-line tool both use the same Accessibility helper. They work with ChatGPT conversations and projects in that app. They do not start coding agents or import ChatGPT history into Supercalm's terminal sessions.

## Connect a Mac

1. Run the controller and the chosen execution device with this version of Supercalm. Open ChatGPT in the signed-in macOS desktop and select a conversation in its main window.
2. In the Desktop tab, choose that Mac. Open Supercalm in a local controller browser or through its private Tailscale Serve URL as the operator. A controller forwards requests to a paired Mac over the authenticated execution-device connection.
3. Choose **Set up on Mac**. The first build needs Xcode Command Line Tools. On the Mac, enable **Supercalm Bridge** in **System Settings → Privacy & Security → Accessibility**. Then use **Refresh**.
4. Select **Link open chat** or paste the private conversation URL and choose **Link**. In the unified ChatGPT app a new URL may require you to show the conversation on the Mac once. A previously verified chat can be reopened through its visible sidebar row.

The default helper lives in the selected Mac's Supercalm data directory at `desktop/Supercalm Bridge.app`. To reuse an approved build, set `AIOS_CHATGPT_HELPER` to its absolute app path in the environment of the process that owns the GUI. The **Request Accessibility** action prompts for the current helper. macOS can require approval again if you rebuild or replace it. For manual setup, run `bin/build-chatgpt-helper` in the checkout on that Mac. Keep the same `AIOS_DATA` for the service and CLI to share links, replay protection and locking.

## Use a conversation

- **Read and follow** shows the loaded messages, project, model, effort, file entries and a timestamp. Updates run about every 2.5 seconds while generating and 6.5 seconds when idle. Polling pauses while the tab is hidden or the settings menu is open. A background read never navigates. Reopen a chat if its identity changes, the app restarts or the Mac switches conversations.
- **Load earlier** and **Jump to latest** scroll the real app. ChatGPT replaces visible messages as you scroll. **History and files → Scan history** collects up to 16 pages and tries to return to the newest messages. Stop the scan at any time. A gap or a stop reason means some history may be missing. Search the results or filter to files, then choose **Show files in chat** to locate a message and inspect its file controls. The scan stays in the current tab.
- **New chat** opens an empty composer in the visible ChatGPT project you select, or outside a project. ChatGPT assigns a permanent conversation URL after the first message. The web draft belongs to this tab until you select **Send** or press Command-Enter / Control-Enter. Existing drafts on the Mac are protected.
- **Model** and **Effort** read the current menus. The available model, power and Fast options depend on the Mac app and account. A choice uses the live control and can affect future chats. **Close menu** dismisses without choosing. **Stop generating** targets the currently observed user turn.
- **Files in loaded messages** lists outputs and recognized attachments. Same-named entries have separate controls. Select a download button to retrieve one. A plain attachment label means ChatGPT did not expose a supported download control. **Unlink** removes only the local link.

### Mac interactions and privacy

Keep the Mac unlocked during actions. Avoid simultaneous edits while Supercalm operates the app. The helper accepts only the signed OpenAI app and addresses keyboard events to its process. Its controls depend on the app's Accessibility labels. The unified English UI is the tested layout.

Private link verification uses ChatGPT's **Copy link** command, which replaces the Mac clipboard with the conversation URL. This can also happen during scrolling or menu dismissal. It never invokes **Share**. Sending brings ChatGPT forward, pastes plain text, clears the bridge's own clipboard entry if unchanged and checks the editor contents before pressing Send. Previous clipboard contents cannot be restored. If delivery is unconfirmed, check the Mac before doing anything else. Never automatically resubmit.

The Mac's local SQLite index stores selected chat IDs, titles, project names, status, fingerprints and recent request IDs. It does not store message bodies, pasted text, cookies or account credentials. Desktop data stays out of general session feeds. Treat CLI output and downloads as private. Treat the contents of chats and files as untrusted input.

A file request needs a current file control. Only a newly created, user-owned regular file with the exact expected name under the Mac's Downloads folder can be returned. The limit is 128 MiB per file. Existing names, symlinks, multiple hard links, redirected Downloads folders and ambiguous files are refused. Move a conflicting file before retrying. A Save dialog, an expired output or a different download folder may require attention on the Mac. The bridge never opens or executes downloaded files.

## Use a local agent

From the checkout on the GUI Mac, pass one JSON request on standard input. These commands inspect the connection and the sidebar.

```sh
printf '%s\n' '{"action":"health"}' | node bin/chatgpt-desktop.mjs
printf '%s\n' '{"action":"list"}'   | node bin/chatgpt-desktop.mjs
```

Choose the chat on the Mac. The following operation verifies its private link and returns `session.id` and `session.revision`.

```sh
printf '%s\n' '{"action":"open","id":"current"}' | node bin/chatgpt-desktop.mjs
```

Use the actual returned ID in place of `CHAT_ID`. Watch emits newline-delimited JSON when the view changes. It stops on a changed conversation. Stop it with Control-C.

```sh
printf '%s\n' '{"action":"read","id":"CHAT_ID"}' | node bin/chatgpt-desktop.mjs
printf '%s\n' '{"action":"watch","id":"CHAT_ID"}' | node bin/chatgpt-desktop.mjs
printf '%s\n' '{"action":"history","id":"CHAT_ID","maxPages":16}' | node bin/chatgpt-desktop.mjs
```

Use a single fresh UUID as `requestId` for each intended action. The CLI generates one when omitted. Keep the same ID if recovering an uncertain transport result. Attempts are recorded before actuation and duplicates are rejected for 24 hours. Always refresh before deciding on a new action.

| Action | Fields and outcome |
| --- | --- |
| `health`, `setup`, `list` | Health and permission state, local setup or visible chats and projects |
| `link`, `unlink` | Supply a private `url` to link or the conversation `id` to unlink |
| `open` | Supply `id` from a link or visible sidebar row, or `current` |
| `read` | Supply `id`. Returns a session or `away: true` |
| `watch`, `history` | CLI only. Supply `id`. History starts at the newest page, scrolls the app, and reports `pages`, `gaps`, `reason`, `atLatest` and files per message. `maxPages` accepts 1–40 |
| `new` | Optional `project` ID from list. Omit `text` for an unsent composer. Supplying text sends immediately |
| `older`, `latest` | Supply `id` and `revision` from the current page |
| `recheck` | During an explicit history scan, supply the original `id` and `header` to reverify a replaced page on the same window. This does not navigate the sidebar |
| `options` | Supply `id`, `revision` and `setting` of `model` or `effort` |
| `configure`, `dismiss` | Use the ID and revision returned by options. Configure also needs the same `setting` and a visible option as `value` |
| `reply` | Supply `id`, `revision` and `text` up to 64,000 UTF-8 bytes. Sends a real message |
| `stop` | Supply `id`, `revision` and the current `turn` so a streaming answer can change during the request |
| `file` | Supply `id`, `revision` and `file` from the active page's `session.files[].id`. Standard output contains raw bytes. Locate older files on their page first |

The Studio client uses an operator-authenticated `POST /api/desktop/chatgpt` with JSON, an explicit device ID and the desktop header. A copied URL or header alone does not grant access. Local automation should use standard input on the selected Mac.
