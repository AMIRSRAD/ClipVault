export type Frame = {
  flags: number;
  session: number;
  k: number;
  blockLen: number;
  containerLen: number;
  seq: number;
  payload: Uint8Array;
};

export interface FountainEncoder {
  k: number;
  blockLen: number;
  session: number;
  containerLen: number;
  frame(seq: number): Uint8Array;
}

export interface FountainDecoder {
  k: number;
  blockLen: number;
  solvedCount: number;
  framesOk: number;
  done: boolean;
  reset(): void;
  addFrame(frame: Frame | null): "new-session" | "progress" | "duplicate" | "redundant" | "done" | "ignored";
  getContainer(): Uint8Array | null;
  captureRate(): number;
}

declare const QRB: {
  HEADER_LEN: number;
  FLAG_CALIBRATION: number;
  base45Encode(bytes: Uint8Array): string;
  base45Decode(text: string): Uint8Array | null;
  mulberry32(seed: number): () => number;
  mixSeed(session: number, seq: number): number;
  packFrame(frame: { session: number; k: number; containerLen: number; seq: number; flags: number; payload: Uint8Array }): Uint8Array;
  unpackFrame(bytes: Uint8Array): Frame | null;
  packContainer(meta: ContainerMeta, data: Uint8Array): Uint8Array;
  parseContainer(bytes: Uint8Array): { meta: ContainerMeta; data: Uint8Array } | null;
  FountainEncoder: new (container: Uint8Array, blockLen: number, session: number) => FountainEncoder;
  FountainDecoder: new () => FountainDecoder;
};

export type ContainerMeta = { n?: string; t?: string; s?: number; h?: string; z?: number };

export default QRB;
