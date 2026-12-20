import { invoke } from "@tauri-apps/api/core";
import type { AppSettings, ClipboardFilters, ClipboardItem, OcrResponse, SearchResponse, ShareLook, UpdateCheck, UpdateInfo } from "./types";
import { demoItems, demoSettings, mockOcr, mockSearch } from "./mockData";

const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function updateDemoItem(id: string, patch: Partial<ClipboardItem>): ClipboardItem | null {
  const index = demoItems.findIndex((item) => item.id === id);
  if (index < 0) return null;
  demoItems[index] = { ...demoItems[index], ...patch };
  return demoItems[index];
}

type SearchPayload = {
  query: string;
  filters: ClipboardFilters;
  limit: number;
  offset: number;
};

export async function searchItems(payload: SearchPayload): Promise<SearchResponse> {
  if (!isTauri()) return mockSearch(payload.query, payload.filters, payload.limit, payload.offset);
  return invoke<SearchResponse>("search_items", payload);
}

export async function getItem(id: string): Promise<ClipboardItem | null> {
  if (!isTauri()) return demoItems.find((item) => item.id === id) ?? null;
  return invoke<ClipboardItem | null>("get_item", { id });
}

export async function pasteItem(id: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("paste_item", { id });
}

export async function pasteText(text: string): Promise<void> {
  if (!isTauri()) {
    await navigator.clipboard?.writeText(text);
    return;
  }
  await invoke("paste_text", { text });
}

export async function deleteItem(id: string): Promise<void> {
  if (!isTauri()) {
    const index = demoItems.findIndex((item) => item.id === id);
    if (index >= 0) demoItems.splice(index, 1);
    return;
  }
  await invoke("delete_item", { id });
}

export async function pinItem(id: string, pinned: boolean): Promise<void> {
  if (!isTauri()) {
    updateDemoItem(id, { pinned });
    return;
  }
  await invoke("pin_item", { id, pinned });
}

export async function setTags(id: string, tags: string[]): Promise<void> {
  if (!isTauri()) {
    updateDemoItem(id, { tags });
    return;
  }
  await invoke("set_tags", { id, tags });
}

export async function createNote(text: string, tags: string[]): Promise<ClipboardItem> {
  if (!isTauri()) {
    const note: ClipboardItem = {
      id: `demo-note-${Date.now()}`,
      kind: "note",
      text,
      ocrText: null,
      imageUrl: null,
      sourceApp: "ClipVault",
      sourceTitle: "Note",
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      pinned: false,
      tags,
      sizeBytes: text.length,
      expiresAt: null
    };
    demoItems.unshift(note);
    return note;
  }
  return invoke<ClipboardItem>("create_note", { text, tags });
}

export async function updateNote(id: string, text: string): Promise<ClipboardItem> {
  if (!isTauri()) return updateDemoItem(id, { text, sizeBytes: text.length }) ?? demoItems[0];
  return invoke<ClipboardItem>("update_note", { id, text });
}

export async function runOcr(id: string): Promise<OcrResponse> {
  if (!isTauri()) return mockOcr(id);
  return invoke<OcrResponse>("run_ocr", { id });
}

export async function getSettings(): Promise<AppSettings> {
  if (!isTauri()) return demoSettings;
  return invoke<AppSettings>("get_settings");
}

export async function updateSettings(settings: AppSettings): Promise<AppSettings> {
  if (!isTauri()) return settings;
  return invoke<AppSettings>("update_settings", { settings });
}

let demoPaused = false;

export async function pauseCapture(durationSeconds: number | null): Promise<void> {
  if (!isTauri()) {
    demoPaused = true;
    return;
  }
  await invoke("pause_capture", { durationSeconds });
}

export async function resumeCapture(): Promise<void> {
  if (!isTauri()) {
    demoPaused = false;
    return;
  }
  await invoke("resume_capture");
}

export async function capturePaused(): Promise<boolean> {
  if (!isTauri()) return demoPaused;
  return invoke<boolean>("capture_paused");
}

export type ShareOutput = { text: string | null; pngBase64: string | null };

/** What Extract found in a code or picture: text, or a file to save. */
export type ShareExtracted = { kind: "text"; text: string } | { kind: "file"; name: string; mime: string; dataBase64: string };

// A 1x1 PNG so the browser preview has something to show.
const DEMO_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** Encodes text in the share format as a text code or an image, without touching the clipboard. */
export async function shareMake(text: string, photo: boolean, look?: ShareLook): Promise<ShareOutput> {
  if (!isTauri()) return photo ? { text: null, pngBase64: DEMO_PNG } : { text: "CVLT1.demo", pngBase64: null };
  return invoke<ShareOutput>("secret_make", { text, photo, look: look ?? null });
}

/** Hides a file in a share picture (files up to 8 MB). */
export async function shareMakeFile(name: string, mime: string, dataBase64: string, look?: ShareLook): Promise<ShareOutput> {
  if (!isTauri()) return { text: null, pngBase64: DEMO_PNG };
  return invoke<ShareOutput>("secret_make_file", { name, mime, dataBase64, look: look ?? null });
}

export async function sharePastePhoto(text: string, look?: ShareLook): Promise<void> {
  if (!isTauri()) return;
  await invoke("secret_paste_photo", { text, look: look ?? null });
}

/** Reads the original text or file out of a share code or image. Returns null when nothing is found. */
export async function shareExtract(input: { text?: string; imageBase64?: string }): Promise<ShareExtracted | null> {
  if (!isTauri()) return null;
  return invoke<ShareExtracted | null>("secret_extract", { text: input.text ?? null, imageBase64: input.imageBase64 ?? null });
}

export async function exportBackup(): Promise<string> {
  if (!isTauri()) return `clipvault-dpapi-v1:demo-${Date.now()}`;
  return invoke<string>("export_backup");
}

export async function importBackup(backup: string): Promise<number> {
  if (!isTauri()) return backup.trim() ? 0 : 0;
  return invoke<number>("import_backup", { backup });
}

export async function openExternal(target: string): Promise<void> {
  if (!isTauri()) {
    window.open(target, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("open_external", { target });
}

export async function closePalette(): Promise<void> {
  if (!isTauri()) return;
  await invoke("close_palette");
}

export async function openMainWindow(): Promise<void> {
  if (!isTauri()) return;
  await invoke("open_main_window");
}

export async function startPaletteDrag(): Promise<void> {
  if (!isTauri()) return;
  await invoke("start_palette_drag");
}

// Browser preview: add ?update to the URL to see the "update ready" state.
const demoUpdate: UpdateInfo | null =
  typeof window !== "undefined" && new URLSearchParams(window.location.search).has("update")
    ? { version: "1.2.0", notes: "Faster search and a few small fixes." }
    : null;

export async function pendingUpdate(): Promise<UpdateInfo | null> {
  if (!isTauri()) return demoUpdate;
  return invoke<UpdateInfo | null>("pending_update");
}

export async function checkForUpdate(): Promise<UpdateCheck> {
  if (!isTauri()) return demoUpdate ? { status: "ready", ...demoUpdate } : { status: "upToDate" };
  return invoke<UpdateCheck>("check_for_update");
}

export async function installUpdate(): Promise<void> {
  if (!isTauri()) return;
  await invoke("install_update");
}

export async function deleteItems(ids: string[]): Promise<number> {
  if (!isTauri()) {
    let removed = 0;
    for (const id of ids) {
      const index = demoItems.findIndex((item) => item.id === id);
      if (index >= 0) {
        demoItems.splice(index, 1);
        removed += 1;
      }
    }
    return removed;
  }
  return invoke<number>("delete_items", { ids });
}

export async function pinItems(ids: string[], pinned: boolean): Promise<void> {
  if (!isTauri()) {
    ids.forEach((id) => updateDemoItem(id, { pinned }));
    return;
  }
  await invoke("pin_items", { ids, pinned });
}

export async function clearHistory(keepPinned: boolean, keepNotes: boolean): Promise<number> {
  if (!isTauri()) {
    const doomed = demoItems.filter((item) => !(keepPinned && item.pinned) && !(keepNotes && item.kind === "note")).map((item) => item.id);
    return deleteItems(doomed);
  }
  return invoke<number>("clear_history", { keepPinned, keepNotes });
}
