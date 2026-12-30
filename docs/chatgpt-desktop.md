# ChatGPT Desktop in Supercalm

ChatGPT Desktop is a **General** agent for research, writing and file analysis. It uses your signed-in Mac app and ChatGPT projects. You can start without a Git repository, a coding agent or an API key. One Mac controls one active conversation at a time. Parallel runs and terminal recovery remain separate.

## Connect a Mac

1. Open Supercalm in a browser on the controller or through its private Tailscale Serve URL as the operator. Use the same version on the controller and execution Mac. Pair an additional Mac in **Settings → Execution devices** if needed.
2. Choose **Connect ChatGPT Desktop** on the welcome page, **New session → Add agent → General → Connect ChatGPT** or **Agent Studio → Capabilities → General → Set up**. Selecting ChatGPT for a new session or import opens the same guide. Choose the Mac with your account.
3. On that Mac, install [ChatGPT](https://chatgpt.com/download/), sign in and open the main window. Leave the Mac unlocked. Choose **Set up on Mac** if prompted. The first build needs Xcode Command Line Tools.
4. In **System Settings → Privacy & Security → Accessibility**, enable **Supercalm Bridge**. Choose **Check again**, then **Verify and add**. Verification checks for chat controls without sending. A previous verification or linked chat on the same Mac and data directory is recognized automatically.

The default helper lives in the selected Mac's Supercalm data directory at `desktop/Supercalm Bridge.app`. To reuse an approved build, set `AIOS_CHATGPT_HELPER` to its absolute app path in the environment of the process that owns the GUI. The **Request Accessibility** action prompts for the current helper. macOS can require approval again if you rebuild or replace it. For manual setup, run `bin/build-chatgpt-helper` in the checkout on that Mac. Keep the same `AIOS_DATA` for the service and CLI to share links, replay protection and locking.

On a registered Mac with an authorized helper and ChatGPT running, opening a session in the foreground or choosing **Refresh** can briefly wake the display. Supercalm checks the current login and display again after waking. If macOS requires a login, unlock the Mac or return to the connected user. The visible workspace checks again every eight seconds. Temporary read failures trigger automatic retries with increasing delays up to 30 seconds. Supercalm never automatically resends an interrupted command.

While the Mac confirms that a managed ChatGPT conversation is generating, Supercalm temporarily prevents idle display and system sleep. If the browser stops polling, the execution service checks the same conversation every 12 seconds until it finishes or becomes unavailable. Parking, removing, stopping or leaving the active chat releases the assertion. It expires after 60 seconds without renewal and changes no lock, password or sleep settings.

To view the controller display with local consent, see [Private screen](voice-and-direct.md#private-screen).

## Start or continue a session

- **Import session** in Sessions, New session or Agent Studio lets you choose **Import open chat**, select a visible sidebar conversation or paste its private `https://chatgpt.com/c/…` link. A public share link will not work. For a new URL, first show the conversation on the Mac. Supercalm verifies its identity before listing it.
- **New session → ChatGPT Desktop** lets you choose a ChatGPT project or **Outside a project**. Choose **Create session**. Task text from New session appears as an unsent web draft. ChatGPT creates the permanent link after the first message. If confirmation fails, check the Mac before trying again.
- Reopen a verified conversation from **Sessions**, the sidebar, the phone inbox or **Command-K**. Search by title, `@chatgpt` or `#project`. If you switched to another conversation, select **Open on Mac** to explicitly switch back. You may need to reveal the correct sidebar row or open the original conversation in ChatGPT.
- **Linked** indicates a saved reference. Opening one displays the same Session workspace used by the other agents. Story and history preserve headings, emphasis, lists, quotes, tables and code where ChatGPT exposes their structure to Accessibility. Link labels appear as text. The session menu shows its status. Workspace tools shows when the Mac was last checked. Only the operator can load the directory of online devices.
- **Session actions** lets you pin the session, rename it locally, copy its Supercalm link or ID and park it. Parking pauses monitoring. To continue, open the parked session from Sessions or search and select **Resume**. **Remove from Supercalm** deletes the link, saved messages and downloaded copies from the controller. The original ChatGPT conversation and Mac downloads stay in place. A copied link stops working after removal, even after a new import of that conversation.

Only imported conversations and sessions created in Supercalm appear in the session list. Import explicitly requests candidates from the visible sidebar. The general session feed and execution workers do not receive the private conversation stream. Old Studio bookmarks resolve only previously linked conversations. On phones, tap a normal session row to open the same responsive workspace.

When a ChatGPT project name matches exactly one Supercalm project, its linked chats appear in that sidebar group and follow existing project merges. Duplicate names stay separate. Grouping changes only the Supercalm view. It leaves repositories and ChatGPT projects untouched.

Use the **+** beside a project or select it in New session to preselect a matching ChatGPT project. The wizard keeps your project and private URL when you refresh the same Mac. When starting from a ChatGPT session on that Mac, it selects the matching project if available. If the project disappears or has an ambiguous name, choose it again before creating the session.

An unsent reply and its quote stay in memory across workspace switches in this tab. Reloading clears the text. The local session link is stable from creation through the first confirmed message. Each blank session has a separate identity. If a different chat is now active, **Open on Mac** restores a blank composer in the original project without sending.

## Use a conversation

- **Story** and **Files** open the saved conversation first, including while the selected Mac is offline, locked or showing a different chat. You can search it and download saved files. Supercalm checks the active Mac window for live updates before enabling new actions. An unchanged window returns status without the transcript. Opening a session never scrolls the Mac to reload history.
- **Story** shows the loaded messages. Find, quote, copy and draft replies as in any other session. Updates run about every 2.5 seconds while generating and 6.5 seconds when idle. Monitoring pauses while the tab is hidden or a settings menu is open. A background read never navigates. When you switch back to the verified chat on the Mac, monitoring resumes automatically. Use **Open on Mac** if the identity needs verification after an app restart.
- **Workspace tools → Load earlier messages** and **Jump to latest** scroll the real app. ChatGPT replaces visible messages as you scroll. **Files → History and files → Scan history** collects up to 40 pages and tries to return to the newest messages. Stop the scan at any time. A gap or a stop reason means history may be missing. Search the results or filter to files, then choose **Show files in chat** to locate the file controls. Each verified page is saved as it arrives, including pages read before a stop. Open History and files to search saved messages without scanning again.
- **Send** and Command-Enter / Control-Enter send a real message. On desktop, Enter also sends by default. Change **Send with Enter** in Run settings. Existing drafts on the Mac are protected.
- **Run settings** in the composer shows the visible model and effort. Available model, power and Fast options depend on the app and account. A choice uses the live control and can affect future chats. **Close menu** dismisses without choosing. **Cancel** targets the currently observed generation.
- **Files** lists outputs and recognized attachments from the loaded messages. Same-named entries have separate controls. The first download saves a copy on the controller. **Saved** files can be downloaded again without the Mac. A filename alone means that only metadata has been read. Supercalm does not automatically click attachment controls. A plain attachment label means ChatGPT did not expose a supported download control. Terminals and repository operations are unavailable in this workspace.
- **+ → Attach files** opens a file picker. You can also paste a file into the composer or drop files onto the session. Select up to eight files of 10 MiB each. Files stay in the current composer until Send. Supercalm then saves each in a fresh subfolder of `Supercalm uploads` under the existing ChatGPT project folder, or in Supercalm’s local desktop data folder if the project folder is missing. It sends the absolute Mac paths in the message. ChatGPT needs permission and local file tools to read them. A cloud-only chat cannot read a Mac path. The original copies stay on the Mac even if delivery fails or you remove the conversation. Story and Files offer a private download from the controller archive for each recognized upload.
- Select the device beside the session title to reconnect ChatGPT or view a private screen. **Reconnect ChatGPT** checks the Mac and can reopen the linked conversation. It does not resend messages.

### Shared project files

Open **Files → Project files** for a linked ChatGPT project. Choose **Read folder** to index the matching folder under `~/Documents/ChatGPT/<project name>` on the selected Mac. The name comes from the verified ChatGPT session. Check the folder shown before indexing. This integration uses the local folder convention. It cannot discover an arbitrary custom location or sync cloud-only attachments. macOS may ask for Documents access separately from Accessibility.

The controller keeps a file list shared across linked conversations in that project on that Mac. Reopening, filtering and paging through it use the saved index. **Include dependencies** includes `node_modules`. Choose **Refresh** after adding or moving files. Project files stay in place, separate from downloaded conversation attachments. Selecting a file reads that version from the Mac after checking its identity. A changed file requires a refresh.

The index covers visible, single-link regular files owned by the connected user. It skips hidden entries and symbolic links. A partial list is indicated when traversal reaches 100,000 entries, 32 levels or the index size limit, or a subdirectory is inaccessible. Downloads support nonempty files up to 128 MiB. Removing the last linked conversation in the project deletes its saved index.

### Saved timeline

Open **Files → Timeline** or choose **Saved timeline** from the workspace menu. Search and paging use the Supercalm database even while the Mac is disconnected. Newest entries appear first. “Observed on Mac” is when Supercalm first saw a command or browser caption. Cached messages use their ChatGPT creation time. Both observations can appear for the same action.

When a linked conversation connects and when a run finishes, Supercalm checks the matching ChatGPT row in `~/.codex/sqlite/codex.db`. For a changed catalog timestamp it reads matching conversation pages from `~/Library/Caches/Codex/Default/Cache/Cache_Data`. **Refresh from Mac** checks for additional pages even when the timestamp is unchanged. The optional reader supports Chromium simple cache v5. It never follows cached URLs. It saves selected metadata, user text, completed replies, public progress summaries and browser captions in the controller archive. It skips hidden entries, tool payloads and unfinished replies.

Pages can be evicted or stale. The timeline can include earlier versions of messages. It does not establish the current branch, live status, or file permissions. Live captions are retained when observed during session reads. A caption does not contain video or image pixels. Removing the managed session deletes its timeline along with its archive.

### Mac interactions and privacy

Keep the Mac unlocked during actions. Avoid simultaneous edits while Supercalm operates the app. The helper accepts only the signed OpenAI app and addresses keyboard events to its process. Its controls depend on the app's Accessibility labels. The unified English UI is the tested layout.

Private link verification uses ChatGPT's **Copy link** command, which replaces the Mac clipboard with the conversation URL. This can also happen during scrolling or menu dismissal. It never invokes **Share**. Sending brings ChatGPT forward, pastes plain text, clears the bridge's own clipboard entry if unchanged and checks the editor contents before pressing Send. Previous clipboard contents cannot be restored. If delivery is unconfirmed, check the Mac before doing anything else. Never automatically resubmit.

The Supercalm controller stores operator-only history in `AIOS_DATA/desktop/history.db` (SQLite), scoped to the execution device and managed session handle. It saves the content returned for linked sessions including message structure, settings, file metadata and verified download bytes. This starts on the first successful read after upgrading. Earlier pages become available after you load them. A blank draft keeps its handle when the first message creates a ChatGPT conversation. Unsent drafts stay out of this database. Protect the controller data directory and its backups as private conversation data.

The Mac's local SQLite index stores selected chat IDs, titles, local session IDs, aliases, parking state, project identifiers, status, fingerprints and recent request IDs. It does not store message bodies, pasted text, cookies or account credentials. Desktop data stays out of general session feeds. Treat CLI output and downloads as private. Treat the contents of chats and files as untrusted input.

The first file download needs a current file control. Only a newly created, user-owned regular file with the exact expected name under the Mac's Downloads folder can be returned. The limit is 128 MiB per file. Existing names, symlinks, multiple hard links, redirected Downloads folders and ambiguous files are refused. Move a conflicting file before retrying. A Save dialog, an expired output or a different download folder may require attention on the Mac. The bridge never opens or executes downloaded files.

## Use a local agent

From the checkout on the GUI Mac, pass one JSON request on standard input. These commands inspect the connection, managed links and available projects.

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
| `health`, `setup`, `list` | Health and permission state, local setup or linked sessions and visible projects. For explicit import only, include `"candidates":true` with `list` to see available sidebar choices |
| `register`, `directory` | Verify the visible app and remember this device, or list previously verified links without starting the helper |
| `rename`, `park`, `resume` | Supply `id` and the current `handle` from `directory`. Rename takes a local `title` |
| `import` | Supply a private `url` to open and verify the chat before saving it |
| `link`, `unlink` | Save an unverified `url` for later opening or remove the local record by `id`. Unverified records stay out of the shared UI until opened |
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

The session client uses an operator-authenticated `POST /api/desktop/chatgpt` with JSON, an explicit device ID and the desktop header. A copied URL or header alone does not grant access. Local automation should use standard input on the selected Mac.
