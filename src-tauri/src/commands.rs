use chrono::{Duration, Utc};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::ReleaseCapture;
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{SendMessageW, HTCAPTION, WM_NCLBUTTONDOWN};
use winreg::{enums::*, RegKey};

use crate::{
    clipboard, hotkey,
    models::{
        AppSettings, ClipboardFilters, ClipboardItem, ClipboardKind, OcrResponse, SearchResponse,
    },
    ocr, secret, AppState,
};

#[tauri::command]
pub fn search_items(
    state: State<'_, AppState>,
    query: String,
    filters: ClipboardFilters,
    limit: i64,
    offset: i64,
) -> Result<SearchResponse, String> {
    state
        .storage
        .search(query, filters, limit.clamp(1, 200), offset.max(0))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_item(state: State<'_, AppState>, id: String) -> Result<Option<ClipboardItem>, String> {
    state.storage.get(&id).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn paste_item(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let item = state
        .storage
        .get(&id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "clipboard item not found".to_string())?;

    let paste_target = state
        .paste_target
        .lock()
        .map_err(|_| "paste target lock poisoned".to_string())?
        .to_owned();

    pause_briefly(&state)?;
    clipboard::paste_item(&item, paste_target).map_err(|error| error.to_string())?;
    state
        .storage
        .mark_used(&id)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn paste_text(state: State<'_, AppState>, text: String) -> Result<(), String> {
    let paste_target = state
        .paste_target
        .lock()
        .map_err(|_| "paste target lock poisoned".to_string())?
        .to_owned();

    pause_briefly(&state)?;
    clipboard::paste_text(&text, paste_target).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn delete_item(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.storage.delete(&id).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn delete_items(state: State<'_, AppState>, ids: Vec<String>) -> Result<usize, String> {
    state
        .storage
        .delete_many(&ids)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn pin_items(state: State<'_, AppState>, ids: Vec<String>, pinned: bool) -> Result<(), String> {
    state
        .storage
        .pin_many(&ids, pinned)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn clear_history(
    state: State<'_, AppState>,
    keep_pinned: bool,
    keep_notes: bool,
) -> Result<usize, String> {
    state
        .storage
        .clear_history(keep_pinned, keep_notes)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn pin_item(state: State<'_, AppState>, id: String, pinned: bool) -> Result<(), String> {
    state
        .storage
        .pin(&id, pinned)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_tags(state: State<'_, AppState>, id: String, tags: Vec<String>) -> Result<(), String> {
    state
        .storage
        .set_tags(&id, tags)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn create_note(
    state: State<'_, AppState>,
    text: String,
    tags: Vec<String>,
) -> Result<ClipboardItem, String> {
    state
        .storage
        .create_note(text, tags)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn update_note(
    state: State<'_, AppState>,
    id: String,
    text: String,
) -> Result<ClipboardItem, String> {
    state
        .storage
        .update_note(&id, text)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn run_ocr(state: State<'_, AppState>, id: String) -> Result<OcrResponse, String> {
    let item = state
        .storage
        .get(&id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "clipboard item not found".to_string())?;
    let image_png = if item.kind == crate::models::ClipboardKind::Image {
        state
            .storage
            .image_blob(&id)
            .map_err(|error| error.to_string())?
    } else {
        None
    };
    let response = ocr::run_ocr(&item, image_png.as_deref());
    if response.status == "ready" {
        if let Some(text) = &response.text {
            state
                .storage
                .set_ocr_text(&id, text)
                .map_err(|error| error.to_string())?;
        }
    }
    Ok(response)
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let mut settings = state
        .storage
        .settings()
        .map_err(|error| error.to_string())?;
    // The installer can enable startup too, so the Run key is the source of truth.
    settings.launch_on_startup = launch_on_startup_enabled();
    Ok(settings)
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    set_launch_on_startup(settings.launch_on_startup).map_err(|error| error.to_string())?;
    let previous_settings = state
        .storage
        .settings()
        .map_err(|error| error.to_string())?;
    let previous_shortcut = hotkey::parse_hotkey(&previous_settings.hotkey)
        .or_else(|_| hotkey::parse_hotkey("Ctrl+Shift+V"))?;
    let shortcut = hotkey::parse_hotkey(&settings.hotkey)?;
    app.global_shortcut()
        .unregister_all()
        .map_err(|error| error.to_string())?;
    if let Err(error) = app.global_shortcut().register(shortcut) {
        let _ = app.global_shortcut().register(previous_shortcut);
        return Err(error.to_string());
    }
    state
        .storage
        .update_settings(&settings)
        .map_err(|error| error.to_string())?;
    Ok(settings)
}

#[tauri::command]
pub fn pause_capture(
    state: State<'_, AppState>,
    duration_seconds: Option<i64>,
) -> Result<(), String> {
    let mut pause_until = state
        .pause_until
        .lock()
        .map_err(|_| "pause lock poisoned".to_string())?;
    *pause_until = duration_seconds
        .map(|seconds| Utc::now() + Duration::seconds(seconds.max(1)))
        .or(Some(Utc::now() + Duration::days(3650)));
    Ok(())
}

#[tauri::command]
pub fn resume_capture(state: State<'_, AppState>) -> Result<(), String> {
    let mut pause_until = state
        .pause_until
        .lock()
        .map_err(|_| "pause lock poisoned".to_string())?;
    *pause_until = None;
    Ok(())
}

#[tauri::command]
pub fn capture_paused(state: State<'_, AppState>) -> Result<bool, String> {
    let pause_until = state
        .pause_until
        .lock()
        .map_err(|_| "pause lock poisoned".to_string())?;
    Ok(pause_until.is_some_and(|until| until > Utc::now()))
}

/// Places a secret form of an item's text on the clipboard: a shareable code, or a
/// photo that hides the text, depending on the `secret_as_photo` setting. Returns
/// "code" or "photo" so the UI can tell the user what landed on the clipboard.
#[tauri::command]
pub fn secret_copy(state: State<'_, AppState>, id: String) -> Result<String, String> {
    let item = state
        .storage
        .get(&id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "clipboard item not found".to_string())?;
    let text = item
        .text
        .or(item.ocr_text)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "this item has no text to turn into a secret".to_string())?;

    let as_photo = state
        .storage
        .settings()
        .map_err(|error| error.to_string())?
        .secret_as_photo;

    if as_photo {
        let png = secret::encode_photo(&text).map_err(|error| error.to_string())?;
        clipboard::set_clipboard_image_png(&png).map_err(|error| error.to_string())?;
        Ok("photo".to_string())
    } else {
        let code = secret::encode_text(&text).map_err(|error| error.to_string())?;
        clipboard::set_clipboard_text(&code).map_err(|error| error.to_string())?;
        Ok("code".to_string())
    }
}

/// Turns a secret clip back into its original text. Works on a `CVLT1.…` text code
/// or on a photo that hides text. Returns `None` if the item isn't a ClipVault secret.
#[tauri::command]
pub fn secret_reveal(state: State<'_, AppState>, id: String) -> Result<Option<String>, String> {
    let item = state
        .storage
        .get(&id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "clipboard item not found".to_string())?;

    if let Some(text) = &item.text {
        if secret::is_secret_text(text) {
            return Ok(secret::decode_text(text).ok());
        }
    }

    if item.kind == ClipboardKind::Image {
        if let Some(png) = state
            .storage
            .image_blob(&id)
            .map_err(|error| error.to_string())?
        {
            if let Ok(text) = secret::decode_photo(&png) {
                return Ok(Some(text));
            }
        }
    }

    Ok(None)
}

#[tauri::command]
pub fn export_backup(state: State<'_, AppState>) -> Result<String, String> {
    state
        .storage
        .export_backup()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn import_backup(state: State<'_, AppState>, backup: String) -> Result<usize, String> {
    state
        .storage
        .import_backup(&backup)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn open_external(target: String) -> Result<(), String> {
    let operation = wide_null("open");
    let target = wide_null(&target);
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(operation.as_ptr()),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err("Windows could not open this target.".to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn close_palette(app: AppHandle) -> Result<(), String> {
    crate::hide_palette_window(&app, 90);
    Ok(())
}

#[tauri::command]
pub fn open_main_window(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    crate::show_main_window_handle(&app, &window);

    if app.get_webview_window("palette").is_some() {
        crate::hide_palette_window(&app, 90);
    }

    Ok(())
}

#[tauri::command]
pub fn start_palette_drag(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let window = app
        .get_webview_window("palette")
        .ok_or_else(|| "palette window not found".to_string())?;
    let tauri_hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let hwnd = HWND(tauri_hwnd.0 as _);

    mark_palette_dragging(&state)?;
    unsafe {
        ReleaseCapture().map_err(|error| error.to_string())?;
        let _ = SendMessageW(
            hwnd,
            WM_NCLBUTTONDOWN,
            WPARAM(HTCAPTION as usize),
            LPARAM(0),
        );
    }
    mark_palette_dragging(&state)?;
    let _ = window.set_focus();

    Ok(())
}

fn wide_null(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn pause_briefly(state: &State<'_, AppState>) -> Result<(), String> {
    let mut pause_until = state
        .pause_until
        .lock()
        .map_err(|_| "pause lock poisoned".to_string())?;
    *pause_until = Some(Utc::now() + Duration::seconds(2));
    Ok(())
}

fn mark_palette_dragging(state: &State<'_, AppState>) -> Result<(), String> {
    let mut drag_until = state
        .palette_drag_until
        .lock()
        .map_err(|_| "palette drag lock poisoned".to_string())?;
    *drag_until = Some(Utc::now() + Duration::milliseconds(1200));
    Ok(())
}

const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_VALUE: &str = "ClipVault";

/// Command-line flag used by the startup entry so ClipVault starts quietly in the tray.
pub const MINIMIZED_FLAG: &str = "--minimized";

fn set_launch_on_startup(enabled: bool) -> anyhow::Result<()> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (run_key, _) = hkcu.create_subkey(RUN_KEY)?;

    if enabled {
        let exe = std::env::current_exe()?;
        run_key.set_value(
            RUN_VALUE,
            &format!("\"{}\" {MINIMIZED_FLAG}", exe.display()),
        )?;
    } else {
        let _ = run_key.delete_value(RUN_VALUE);
    }

    Ok(())
}

fn launch_on_startup_enabled() -> bool {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(RUN_KEY)
        .and_then(|key| key.get_value::<String, _>(RUN_VALUE))
        .is_ok()
}

/// Re-points an existing startup entry at this executable, e.g. after an upgrade or move.
pub fn refresh_startup_entry() {
    if cfg!(debug_assertions) || !launch_on_startup_enabled() {
        return;
    }
    let _ = set_launch_on_startup(true);
}
