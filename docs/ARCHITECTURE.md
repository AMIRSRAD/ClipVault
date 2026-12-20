# ClipVault Architecture

## Overview

ClipVault is a Windows-first Tauri desktop app. Rust owns OS integration and persistence. React owns the main window and quick paste popup UI.

## Frontend

- `src/App.tsx` picks the window mode (main or quick paste) and owns the main shell state: current view, search, selection, capture pause, and toasts.
- `src/components/Sidebar.tsx` is the navigation pane with the quick paste shortcut and capture status/pause toggle.
- `src/components/ClipList.tsx` is the searchable, day-grouped list pane with keyboard navigation, filter chips, the new-note split button, multi-select (checkboxes, Shift ranges, `Ctrl+A`), and the More menu with Clear history. Selection state lives in `App.tsx` and is pruned to the items currently shown, so nothing hidden can be deleted by accident.
- `src/components/BulkPanel.tsx` replaces the preview pane while several items are selected and offers copy, pin/unpin, and delete for the whole selection.
- `src/components/ConfirmDialog.tsx` is the modal used before destructive actions (deleting several items, clearing history). Its Cancel button is focused first and Esc cancels.
- `src/components/DetailPanel.tsx` is the preview pane: command bar, preview/note editor, OCR, suggested actions, paste-as transforms, and tag editor.
- `src/components/SettingsPanel.tsx` contains the Settings and About pages.
- `src/components/QuickPaste.tsx` is the quick paste popup, used both as its own window and as an overlay in the main window. Design rules: search is the only boxed element, the list is flat (no card borders), metadata is one muted line, actions appear on hover, and the footer is a single line of hints. The window itself is undecorated with `shadow: true`, which gives it native Windows 11 rounded corners, border, and shadow.
- `src/lib/theme.ts` stores the System/Light/Dark choice in `localStorage`, sets `data-theme` on `<html>`, and keeps the main window and popup in sync through the `storage` event. `styles.css` applies the light tokens either through `prefers-color-scheme` (unless `data-theme="dark"`) or `data-theme="light"`.
- `src/lib/clip.ts` holds pure helpers: formatting, content detection, paste transforms, fuzzy ranking, and day grouping.
- `src/api.ts` wraps Tauri commands and browser-demo fallbacks.
- `src/types.ts` defines shared frontend models.
- `src/styles.css` contains the Fluent-inspired design tokens (light and dark, following the system theme) and styles for the main app and popup.
- `src/mockData.ts` supports opening the React frontend without Tauri.

Main views:

- History: All clips, Pinned, Text, Images.
- Library: Notes, Tags.
- Footer: Settings, About.

The About view shows the version, update status, and creator, website, and license details. Opening the browser demo with `?view=notes`, `?view=settings`, etc. jumps straight to a page (used for documentation screenshots):

- Creator: Amirsalar Saberi rad.
- Website: `https://amirsrad.ir`.
- License: free to use; source published for review (see `LICENSE`).

The quick paste popup shows pinned items first, then recent ones, and uses local fuzzy reranking over a recent item pool for typo-tolerant search.

### Multi-paste in the popup

Text clips and notes can be selected in the popup (hover checkbox, click or `Space`, `Ctrl`/`Shift`-click, or `Shift`+arrows). Selection is an ordered list that survives tab switches and searches and is reset each time the popup opens; images are not selectable because they can't be joined. `Enter` (or the **Paste N** button) joins the selected clips' text in pick order with the chosen separator (new line, blank line, space, comma, or nothing; remembered in `localStorage`) and sends one `paste_text` call, so no backend change is needed. `Ctrl+C` copies the joined text, and `Esc` clears the selection before it clears the search or closes the popup.

## Native Backend

- `src-tauri/src/main.rs` configures Tauri, global shortcut handling, app state, and the clipboard watcher thread.
- `src-tauri/src/commands.rs` exposes native commands to the frontend.
- `src-tauri/src/clipboard.rs` handles Windows clipboard capture and paste simulation. Capture runs on one thread that owns a message-only window registered with `AddClipboardFormatListener`; it blocks in `GetMessageW` until `WM_CLIPBOARDUPDATE`, waits 120 ms for the source app to finish writing, then captures. If the listener can't be registered it falls back to a 650 ms sequence-number poll. Changes made while capture is paused are recorded and skipped, so they are not captured on resume.
- `src-tauri/src/updater.rs` is the quiet auto-updater built on `tauri-plugin-updater`. A background task sleeps 60 s after launch, then checks once every 24 h (if `autoUpdate` is on). It downloads a newer signed release into memory and emits `update-ready`; `install_update` runs the installer (NSIS passive mode, which relaunches the app) only when the user asks. The commands `check_for_update`, `pending_update`, and `install_update` back the sidebar card and the Settings/About buttons.
- `src-tauri/src/webview_memory.rs` switches a window's WebView2 to its low memory target (`ICoreWebView2_19::SetMemoryUsageTargetLevel`) whenever the window is hidden and back to normal right before it is shown. Every show/hide path in `main.rs` and `window_anim.rs` calls it.
- `src-tauri/src/storage.rs` owns SQLite schema, migrations, encrypted storage, search, tags, notes, import/export, and retention pruning.
- `src-tauri/src/privacy.rs` normalizes content, hashes entries, and suppresses likely sensitive values.
- `src-tauri/src/ocr.rs` provides on-demand Windows OCR.
- `src-tauri/src/crypto.rs` manages SQLCipher key material and DPAPI protection.
- `src-tauri/src/secret.rs` powers the optional share format: ChaCha20-Poly1305 with a build-wide hard-coded key turns a clip into a `CVLT1.…` text code or hides it in the low bits of a generated PNG (LSB steganography). The key ships in the binary, so this is shareable obfuscation, not confidentiality, and it is kept entirely separate from the at-rest database/backup encryption. It is exposed through three commands: `secret_make` (encode to a code or PNG without touching the clipboard), `secret_paste_photo` (encode and paste an image), and `secret_extract` (decode a code or image on demand, never automatically). Every picture keeps one layout that all versions read: `magic || u32 length || nonce+ciphertext`, written into the RGB low bits row by row from the top-left. Text uses the original `CVLTp1` marker, so 1.5.0+ decode new text pictures regardless of the carrier; files (`secret_make_file`) use `CVLTf1` with a `u16 name, u16 mime, bytes` plaintext, which older versions reject as not holding a secret. Carriers are generated per picture from a SplitMix64 seed: soft gradients (linear, radial, blob mesh, waves) or opaque square icons (gradient tile plus an anti-aliased SDF symbol), sized up as needed for the payload. `secret.rs` tests include a verbatim copy of the 1.8.0 decoder and a 1.8.0-made fixture (`src-tauri/tests/fixtures`) to keep both directions working. The frontend adds Share code, Share image, and Save share image as… to the Paste as… menu, and an Extract page (`ExtractPanel.tsx`) whose sidebar tab is shown only while the share format is on. One Share format toggle in Settings controls Share code, Share image and the Extract tab. `src/lib/saveFile.ts` provides Save As through the webview's file picker, falling back to a normal download.
- Optic (`src/components/OpticPanel.tsx`, `src/lib/optic.ts`) is frontend-only and never touches the network. It vendors QRtransfer's codec, qrcode-generator, and jsQR in `src/vendor/qrtransfer` (each with one added `export default` line), so its streams interoperate with QRtransfer. Send packs a payload (metadata, SHA-256, gzip when it helps), fountain-encodes it, and draws QR frames on a white stage at the chosen speed; short payloads use one smaller block. Receive uses `getUserMedia` and the platform `BarcodeDetector` when present, otherwise jsQR, which is loaded as a separate chunk only when receiving. The send interval and the camera both stop when the window is hidden or the page is left. The tab and the clip's Send with Optic button exist only while `optic_enabled` is on.
- `src-tauri/src/main.rs` also owns tray menu setup, single-instance relaunch behavior, and close/minimize-to-tray window handling.

## Storage

Clipboard captures and notes share the `clipboard_items` table.

Item kinds:

- `text`
- `image`
- `note`

Bulk operations (`delete_items`, `pin_items`, `clear_history`) run in one transaction and clean up tags and the search index. `clear_history` can keep pinned clips and notes, drops unused tags, and then checkpoints the WAL and runs `VACUUM` so removed clips don't linger in the file.

Notes are manual saved snippets. They do not expire during normal retention pruning. Clipboard captures expire according to retention settings unless pinned.

Saved snippet collections are represented as ordinary tags. The frontend treats `work`, `code`, `emails`, `prompts`, and `personal` as first-class collection filters without adding a separate table.

Search indexing uses SQLite FTS over text, OCR text, tags, source app, and source title.

## Encryption

The local SQLite database is protected with SQLCipher. The database key is generated locally and protected with Windows DPAPI for the current user.

Backup export/import uses a `clipvault-dpapi-v1:` text payload. It includes settings, notes, and pinned clips, then protects the serialized payload with DPAPI. These backups are intended for the same Windows user profile unless the format is later extended.

## Ownership And Licensing

ClipVault is owned by Amirsalar Saberi rad and is free to use. The root `LICENSE` file is the source of truth: anyone may download, install, and use the app (personally or commercially) and share the unmodified official installer; the source is published for review and personal builds, and distributing modified versions or reselling needs written permission. The same text is shown on the installer's license page.

## OS Integration

Current Windows integration includes:

- Clipboard sequence watching.
- Text/image capture.
- Global shortcut: `Ctrl+Shift+V`.
- Popup window display and native dragging.
- Paste simulation through temporary clipboard replacement and `Ctrl+V`, followed by best-effort restoration of the previous text or image clipboard content.
- Windows OCR for copied images/screenshots.
- Opening URLs and file paths through ShellExecute.
- System tray menu for Open, Quick Paste, Settings, Pause capture, Resume capture, and Quit.
- Windows startup registration through the current user's Run registry key.

## Push Notes

Build artifacts, dependency folders, logs, and local app data are intentionally ignored. Commit source, config, docs, lockfiles, icons, and capability files.

## Idle Performance

Measured on Windows 11 with the app hidden in the tray (history of a few hundred items):

| | 1.0.0 | 1.0.1 |
| --- | --- | --- |
| Wakeups per second (all processes) | ~2 | 0 |
| CPU | ~0% | ~0.05% |
| Total working set (ClipVault + WebView2) | ~545 MB | ~55-95 MB |
| Quick paste popup appears | instant | 3-14 ms |

Rules to keep it that way: no timers or polling in the React app or Rust backend, no animations running while hidden, and any new show/hide path must go through the helpers that call `webview_memory::set_background`.

## Updates

- The app checks `https://github.com/AMIRSRAD/ClipVault/releases/latest/download/latest.json` (configured under `plugins.updater` in `tauri.conf.json`, together with the public signing key).
- Every release publishes `latest.json` (generated by `scripts/make-update-manifest.mjs`) plus the signed NSIS installer. The updater verifies the installer's minisign signature before running it.
- The private signing key never lives in the repository. Keep it and its password backed up: without them, installed copies can no longer be updated.
