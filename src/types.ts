export type ClipboardKind = "text" | "image" | "note";

export type ClipboardItem = {
  id: string;
  kind: ClipboardKind;
  text: string | null;
  ocrText: string | null;
  imageUrl: string | null;
  sourceApp: string | null;
  sourceTitle: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  pinned: boolean;
  tags: string[];
  sizeBytes: number;
  expiresAt: string | null;
};

export type ClipboardFilters = {
  kind?: ClipboardKind | "all";
  pinned?: boolean;
  tag?: string | null;
};

/** How share pictures look: a gradient, an app-style icon, or either at random. */
export type ShareLook = "gradient" | "icon" | "any";

export type AppSettings = {
  retentionDays: number;
  maxStorageMb: number;
  hotkey: string;
  captureEnabled: boolean;
  excludedApps: string[];
  excludedTitlePatterns: string[];
  suppressSensitive: boolean;
  ocrMode: "onDemand" | "disabled";
  closeToTray: boolean;
  minimizeToTray: boolean;
  startMinimized: boolean;
  launchOnStartup: boolean;
  autoUpdate: boolean;
  secretFormat: boolean;
  opticEnabled: boolean;
  shareImageLook: ShareLook;
};

export type UpdateInfo = {
  version: string;
  notes: string | null;
};

export type UpdateCheck = ({ status: "ready" } & UpdateInfo) | { status: "upToDate" } | { status: "error"; message: string };

export type SearchResponse = {
  items: ClipboardItem[];
  total: number;
};

export type OcrResponse = {
  status: "ready" | "unavailable" | "not_image" | "failed";
  text: string | null;
  message: string;
};
