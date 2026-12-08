export interface QrCode {
  pinMask?: number;
  addData(data: string, mode?: "Byte" | "Alphanumeric" | "Numeric" | "Kanji"): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, col: number): boolean;
}

declare function qrcode(typeNumber: number, errorCorrectionLevel: "L" | "M" | "Q" | "H"): QrCode;
export default qrcode;
