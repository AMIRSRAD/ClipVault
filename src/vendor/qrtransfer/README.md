# Vendored: QRtransfer

Source: https://github.com/odcpw/QRtransfer (commit 06f919eb5b16c81fc764c58f7d79373ffa11ffc4), used by the Optic tab.

- `codec.js`: `lib/codec.js` (MIT, see `LICENSE-QRtransfer`), the fountain-coded QR frame protocol.
- `qrcode.js`: `vendor/qrcode.js`, qrcode-generator by Kazuhiko Arase (MIT, header in the file), with QRtransfer's `pinMask` patch.
- `jsQR.js`: `vendor/jsQR.js`, jsQR by Cosmo Wolfe (Apache-2.0, see `LICENSE-jsQR`), the QR decoder for the camera receiver. Loaded only when receiving.

The only change to each file is a final `export default` line so Vite can import it as an ES module. The protocol is unchanged, so ClipVault's Optic stream can be received by the QRtransfer receiver and ClipVault can receive from the QRtransfer sender.
