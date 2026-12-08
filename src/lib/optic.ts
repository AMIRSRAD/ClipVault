import QRB from "../vendor/qrtransfer/codec";
import type { ContainerMeta, FountainEncoder } from "../vendor/qrtransfer/codec";
import qrcode from "../vendor/qrtransfer/qrcode";

/** Something to send: a file, or a clip's text or image turned into one. */
export type OpticPayload = { name: string; type: string; bytes: Uint8Array };

/** A file read back out of a received stream. */
export type OpticReceived = { name: string; type: string; blob: Blob; hashOk: boolean | null };

export const CALIBRATION_LEVELS = [300, 600, 900, 1200, 1500, 1700];
export const CALIBRATION_MS_PER_LEVEL = 2500;

export function humanSize(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

export function textPayload(text: string, name = "clip.txt"): OpticPayload {
  return { name, type: "text/plain;charset=utf-8", bytes: new TextEncoder().encode(text) };
}

/** Decodes a `data:` URL without fetch, which the app's content security policy blocks. */
export function dataUrlPayload(dataUrl: string, name: string): OpticPayload | null {
  const match = /^data:([^;,]+)?((?:;[^;,]+)*?)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  const type = match[1] || "application/octet-stream";
  const body = match[4];
  let bytes: Uint8Array;
  if (match[3]) {
    const binary = atob(body);
    bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(body));
  }
  const extension = type === "image/png" ? ".png" : type === "image/jpeg" ? ".jpg" : type === "image/svg+xml" ? ".svg" : "";
  return { name: `${name}${extension}`, type, bytes };
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/** Packs a payload the same way the QRtransfer sender does: metadata, SHA-256, gzip when it helps. */
export async function packPayload(payload: OpticPayload): Promise<{ container: Uint8Array; gzipped: boolean }> {
  const hash = await sha256Hex(payload.bytes);
  const compressed = await gzip(payload.bytes);
  const gzipped = Boolean(compressed && compressed.length < payload.bytes.length * 0.97);
  const meta: ContainerMeta = { n: payload.name, t: payload.type || "application/octet-stream", s: payload.bytes.length };
  if (hash) meta.h = hash;
  if (gzipped) meta.z = 1;
  return { container: QRB.packContainer(meta, gzipped && compressed ? compressed : payload.bytes), gzipped };
}

export function makeEncoder(container: Uint8Array, blockLen: number): FountainEncoder {
  const session = crypto.getRandomValues(new Uint16Array(1))[0];
  // A short clip fits in one smaller block, which makes a smaller QR code that is easier to scan.
  return new QRB.FountainEncoder(container, Math.max(1, Math.min(blockLen, container.length)), session);
}

/** A labelled test frame at one density, for the receiver's calibration table. */
export function calibrationFrame(session: number, seq: number, blockLen: number): Uint8Array {
  const rng = QRB.mulberry32(QRB.mixSeed(session, seq));
  const payload = new Uint8Array(blockLen);
  for (let index = 0; index < blockLen; index += 1) payload[index] = rng() & 0xff;
  return QRB.packFrame({ session, k: 1, containerLen: 0, seq, flags: QRB.FLAG_CALIBRATION, payload });
}

/** Draws one frame as a QR code that fills `sizeCss` pixels. Returns the QR version used. */
export function drawFrame(canvas: HTMLCanvasElement, frame: Uint8Array, ecc: "L" | "M", sizeCss: number): number {
  const qr = qrcode(0, ecc);
  qr.pinMask = 4; // skip the best-mask search; scanners don't care and it is much faster
  qr.addData(QRB.base45Encode(frame), "Alphanumeric");
  qr.make();
  const modules = qr.getModuleCount();
  const quiet = 4;
  const total = modules + quiet * 2;
  const ratio = window.devicePixelRatio || 1;
  const cell = Math.max(1, Math.floor((sizeCss * ratio) / total));
  const pixels = cell * total;
  if (canvas.width !== pixels) {
    canvas.width = pixels;
    canvas.height = pixels;
  }
  canvas.style.width = `${pixels / ratio}px`;
  canvas.style.height = `${pixels / ratio}px`;
  const context = canvas.getContext("2d");
  if (!context) return 0;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, pixels, pixels);
  context.fillStyle = "#000";
  for (let row = 0; row < modules; row += 1) {
    for (let col = 0; col < modules; col += 1) {
      if (qr.isDark(row, col)) context.fillRect((col + quiet) * cell, (row + quiet) * cell, cell, cell);
    }
  }
  return (modules - 17) / 4;
}

/** Collects frames from scanned QR text until the file is complete. */
export class OpticReceiver {
  readonly decoder = new QRB.FountainDecoder();
  readonly calibration = new Map<number, { count: number; minSeq: number; maxSeq: number; firstT: number; lastT: number }>();
  firstFrameAt = 0;

  /** Feeds one scanned QR string. Returns what happened, or null if it wasn't a frame. */
  push(text: string): "calibration" | "progress" | "done" | "duplicate" | null {
    const bytes = QRB.base45Decode(text);
    if (!bytes) return null;
    const frame = QRB.unpackFrame(bytes);
    if (!frame) return null;

    const now = performance.now();
    if (frame.flags & QRB.FLAG_CALIBRATION) {
      const entry = this.calibration.get(frame.blockLen) ?? { count: 0, minSeq: frame.seq, maxSeq: frame.seq, firstT: now, lastT: now };
      entry.count += 1;
      entry.minSeq = Math.min(entry.minSeq, frame.seq);
      entry.maxSeq = Math.max(entry.maxSeq, frame.seq);
      entry.lastT = now;
      this.calibration.set(frame.blockLen, entry);
      return "calibration";
    }

    const status = this.decoder.addFrame(frame);
    if (status === "ignored") return null;
    if (status === "new-session" || !this.firstFrameAt) this.firstFrameAt = now;
    if (status === "duplicate") return "duplicate";
    return status === "done" ? "done" : "progress";
  }

  /** The best density seen during calibration, by bytes decoded per second. */
  bestDensity(): { blockLen: number; rate: number; caught: number } | null {
    let best: { blockLen: number; rate: number; caught: number } | null = null;
    this.calibration.forEach((entry, blockLen) => {
      const seconds = Math.max(0.2, (entry.lastT - entry.firstT) / 1000);
      const rate = entry.count > 1 ? (entry.count * blockLen) / seconds : 0;
      const caught = entry.count / (entry.maxSeq - entry.minSeq + 1);
      if (!best || rate > best.rate) best = { blockLen, rate, caught };
    });
    return best;
  }

  async finish(): Promise<OpticReceived | null> {
    const container = this.decoder.getContainer();
    const parsed = container && QRB.parseContainer(container);
    if (!parsed) return null;
    const { meta } = parsed;
    const data = meta.z ? await gunzip(parsed.data) : parsed.data;
    const hash = meta.h ? await sha256Hex(data) : null;
    const type = meta.t || "application/octet-stream";
    return {
      name: meta.n || "received.bin",
      type,
      blob: new Blob([data as BlobPart], { type }),
      hashOk: meta.h && hash ? hash === meta.h : null
    };
  }

  reset() {
    this.decoder.reset();
    this.calibration.clear();
    this.firstFrameAt = 0;
  }
}

type Detector = (video: HTMLVideoElement) => Promise<string[]>;

/** Uses the platform barcode detector when there is one, otherwise jsQR (loaded on first use). */
export async function createDetector(): Promise<{ detect: Detector; engine: string }> {
  const Native = (window as unknown as { BarcodeDetector?: { getSupportedFormats(): Promise<string[]>; new (options: { formats: string[] }): { detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>> } } }).BarcodeDetector;
  if (Native) {
    try {
      if ((await Native.getSupportedFormats()).includes("qr_code")) {
        const native = new Native({ formats: ["qr_code"] });
        return { engine: "native detector", detect: async (video) => (await native.detect(video)).map((code) => code.rawValue) };
      }
    } catch {
      // fall back to jsQR
    }
  }
  const { default: jsQR } = await import("../vendor/qrtransfer/jsQR");
  const canvas = document.createElement("canvas");
  return {
    engine: "jsQR",
    detect: async (video) => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!width) return [];
      const scale = Math.min(1, 800 / Math.max(width, height));
      const w = Math.round(width * scale);
      const h = Math.round(height * scale);
      if (canvas.width !== w) {
        canvas.width = w;
        canvas.height = h;
      }
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return [];
      context.drawImage(video, 0, 0, w, h);
      const code = jsQR(context.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "dontInvert" });
      return code?.data ? [code.data] : [];
    }
  };
}
