# Changelog

## 1.9.0 - 2026-12-20

### Added
- **Encrypt tab** (shown with Share format on). Turn text or any file up to 8 MB into a share picture, and text into a share code too. Save the picture with Save as…, copy it, or press **New look** for a different picture with the same content.
- **Extract opens files.** A picture holding a file shows its name, size, and type, with **Save file as…**.
- **Every share picture looks different.** Each one is generated fresh as a soft gradient (linear, radial, glowing blobs, or waves, in a random harmonious palette) or a square app-style icon (a gradient tile with a white symbol) usable as an app or profile icon. Pick Gradient, Icon, or Mix in Settings → Share format → Picture style; the Encrypt tab has its own picker.

### Compatibility
- Text pictures are hidden exactly as before, so ClipVault 1.5.0 – 1.8.0 still extract text from the new pictures, whatever they look like, and pictures from those versions still open. File pictures use a separate marker that 1.5.0 – 1.8.0 report as holding nothing (rather than showing garbage); opening them needs this version or later.

## 1.8.0 - 2026-12-08

### Added
- **Optic** (off by default; turn it on in Settings → Optic). A new Optic tab sends text or any file to another screen as an animated QR stream, and receives one with this PC's camera. No network, cable, or account is involved: the screen is the wire. A **Send with Optic** button on a clip opens it in Optic ready to send, text as `clip.txt` and images as PNG. Received text can be copied straight into your clipboard, and any received file can be saved with Save as…. Density, speed, tiles, error correction, calibration, and full screen are available on the sender.
- Optic uses the open QRtransfer protocol by odcpw (fountain-coded frames with per-frame CRC32 and an end-to-end SHA-256 check), so it also works with the QRtransfer sender and its phone receiver.

### Changed
- The share format is no longer hidden. One **Share format** toggle in Settings turns on Share code, Share image, Save share image as…, and the Extract tab together. The hidden Advanced section, the separate Image option, and the unlock key sequence are gone.

## 1.7.2 - 2026-12-02

### Fixed
- The Settings page could show up blank when the stored settings couldn't be read. Unreadable or incomplete settings now fall back to defaults, and a failed load is retried and reported instead of leaving an empty page.

## 1.7.1 - 2026-12-02

### Fixed
- Pasting from ClipVault no longer ends a capture pause you set yourself. The short pause around a paste (which stops ClipVault recording its own paste) used to overwrite a manual pause, so capture quietly resumed about two seconds later. It now only ever extends a pause.

## 1.7.0 - 2026-12-02

### Changed
- Extract is now its own sidebar tab, and it is hidden by default. The tab appears only after a secret sequence of keys is typed, and only while the share format is switched on. Typing the sequence again hides it, and it is never remembered between launches. It no longer appears in Settings.

## 1.6.0 - 2026-12-01

### Changed
- The share format now works like the other paste options: **Share code**, **Share image**, and **Save share image as…** live in the **Paste as…** menu. The separate lock button is gone.
- Nothing is revealed automatically any more. A new **Extract** tool in the Advanced settings reads the original text from a pasted code, a pasted image, or an image file, only when you press **Extract**. The result can be copied or saved.
- Images can now be saved with a Save As dialog.
- The Advanced section is hidden by default, uses neutral wording, and the preview pane no longer shows any badge or panel for share clips.

## 1.5.0 - 2026-11-29

### Added
- Secret sharing (Settings -> Advanced -> Secret format, off by default). Turn a clip into a shareable secret that any copy of ClipVault can turn back into the exact original text. The preview pane gains a **Copy as secret** button, and ClipVault automatically reveals a secret clip's original text when you select it.
  - **Hide secrets inside a photo** (follow-up toggle): export the secret as a picture that looks like an ordinary abstract image but holds the text, instead of a text code.
  - This is obfuscation, not security: every copy of ClipVault shares the same built-in key, so anyone with ClipVault — or who inspects it — can decode these clips. The setting makes this plain and it is not meant to protect passwords or sensitive data.

## 1.4.0 - 2026-11-18

### Added
- Appearance setting (Settings -> Appearance): choose System, Light, or Dark. The choice applies to the main window and the quick paste popup and is remembered.

### Changed
- ClipVault is now free to use. The new `LICENSE` lets anyone download, install, and use the app (personally or commercially) and share the unmodified official installer; the source stays published for review and personal builds, and distributing modified versions or reselling needs written permission. The installer's license page, About page, and package metadata were updated to match.
- README: added light-mode and multi-select screenshots, refreshed the Settings screenshot, and updated the license notes.
- Browser demo build: `?theme=` and `?select=` options for documentation screenshots.

## 1.3.0 - 2026-11-18

### Added
- Multi-paste in the quick paste popup. Select several text items and paste them together in the order you picked them. Hover a row to reveal its checkbox, or press `Space`, `Shift`+arrows, or `Ctrl`/`Shift`-click. The footer shows how many are selected, a **Join** menu (new line, blank line, space, comma, nothing; remembered), **Clear**, and **Paste N**. `Enter` pastes the selection, `Ctrl+C` copies it, and `Esc` clears it.
- `?view=` option for the browser demo build, used for documentation screenshots.

### Changed
- The README is reorganised into three parts: a plain-language guide with screenshots for people who just want to use ClipVault, a technical explanation, and getting started / building from source.
- New screenshots (main window, Notes, Settings, and the popup in dark, light, and multi-select) using everyday sample data.
- The popup's footer hints now show `Space Select`.

## 1.2.0 - 2026-11-03

### Added
- Select multiple items: use the checklist button, or Ctrl/Shift-click. Shift-click selects a range and `Ctrl+A` selects everything shown. A bulk panel offers Copy text, Pin/Unpin, and Delete for the whole selection, and deleting several items asks for confirmation.
- Clear history: from the list's **...** menu or **Settings -> Backup & data**, with options to keep pinned clips and notes. Cleared clips are also compacted out of the database file.

### Changed
- Bulk delete, pin, and clear run as single transactions that also clean up tags and the search index.

## 1.1.0 - 2026-11-03

### Added
- Quiet automatic updates. ClipVault checks for a signed release once a day, downloads it in the background, and shows a small dismissible "Update ready" card in the sidebar. Nothing is installed until you click Restart. Settings -> Updates and About have a "Check now" button, and the daily check can be turned off.
- Native rounded corners, border, and shadow for the quick paste window on Windows 11.

### Changed
- Redesigned quick paste popup: search first, light section tabs, a flat list with image thumbnails, pinned items on top, actions on hover, and a single-line footer.
- Cleaner preview pane in the main window: a Paste button with a "Paste as" menu, one muted line of metadata, quiet suggested actions, and inline tags.
- Update signatures are verified with a public key built into the app.

## 1.0.1 — 2026-11-03

Idle performance release.

### Changed
- The clipboard is now watched with the Windows clipboard listener instead of a 650 ms poll, so the app has zero wakeups while idle and captures copies about half a second sooner.
- Hidden windows run WebView2 in its low-memory mode, cutting memory in the tray from about 545 MB to roughly 55-95 MB. The popup still opens in a few milliseconds.

### Fixed
- Anything copied while capture was paused was saved the moment capture resumed. It is now skipped.

## 1.0.0 — 2026-11-03

First stable release.

### Added
- Windows 11 style interface that follows the system light/dark theme, with a redesigned sidebar, day-grouped clip list, preview pane, Settings, and About pages.
- Redesigned quick paste popup with section tabs, image previews, hover actions, and a shortcut footer.
- Main window shortcuts: `Ctrl+F` search, `Ctrl+N` new note, `Enter` paste, `P` pin, `Delete` remove.
- Resume capture from the app (previously only from the tray); the sidebar shows capture status and the real retention setting.
- Branded installer with a license page, desktop shortcut option, optional start-at-sign-in prompt, bundled WebView2 bootstrapper, and full uninstall including app data on request.
- The startup entry launches ClipVault hidden in the tray and stays in sync with Settings.
- Sensitive-value detection for JSON/assignment passwords, prefixed API tokens, JWTs, bearer tokens, and card numbers. Content that password managers mark as excluded from clipboard history is never saved.
- GitHub Actions CI for build, rustfmt, clippy, and tests.

### Changed
- New database keys come from the OS random number generator. Existing keys keep working.
- The quick paste window has its own minimal Tauri capability.
- The frontend is split into components under `src/components/`.
