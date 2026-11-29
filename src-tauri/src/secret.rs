//! Secret format: turn a clip into a shareable code or a photo that any copy of
//! ClipVault can turn back into the exact original text.
//!
//! IMPORTANT, and stated plainly in the UI too: the key below is baked into every
//! build of ClipVault. It is therefore **not a secret**. Anyone who has ClipVault,
//! or who inspects the binary, can decode these clips. This feature hides text from
//! casual view and lets two ClipVault users share a snippet as a code or an innocent
//! looking picture. It is obfuscation, not security, and must not be relied on to
//! protect sensitive data.

use std::io::Cursor;

use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Key, Nonce,
};
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};

/// Shared obfuscation key, identical in every ClipVault build. Not secret by design.
const SHARED_KEY: [u8; 32] = [
    0x43, 0x6c, 0x69, 0x70, 0x56, 0x61, 0x75, 0x6c, 0x74, 0x1f, 0xa7, 0x5e, 0xd3, 0x90, 0x2c, 0x61,
    0x8b, 0x14, 0xf2, 0x4d, 0x77, 0xba, 0x05, 0xe9, 0x3c, 0x68, 0xd1, 0x29, 0x5a, 0xbf, 0x04, 0x97,
];

/// Marks a secret text code. Chosen so normal clipboard text almost never collides.
const TEXT_PREFIX: &str = "CVLT1.";

/// Magic bytes that start the hidden payload tucked inside a photo.
const PHOTO_MAGIC: &[u8; 6] = b"CVLTp1";

/// 12-byte nonce + 16-byte Poly1305 tag is the smallest a sealed blob can be.
const MIN_BLOB_LEN: usize = 12 + 16;

fn cipher() -> ChaCha20Poly1305 {
    ChaCha20Poly1305::new(Key::from_slice(&SHARED_KEY))
}

/// Encrypts text into `nonce || ciphertext+tag`.
fn seal(plain: &str) -> Result<Vec<u8>> {
    let mut nonce = [0u8; 12];
    getrandom::getrandom(&mut nonce).map_err(|_| anyhow!("failed to gather randomness"))?;
    let ciphertext = cipher()
        .encrypt(Nonce::from_slice(&nonce), plain.as_bytes())
        .map_err(|_| anyhow!("could not encrypt the text"))?;
    let mut blob = Vec::with_capacity(nonce.len() + ciphertext.len());
    blob.extend_from_slice(&nonce);
    blob.extend_from_slice(&ciphertext);
    Ok(blob)
}

/// Decrypts a `nonce || ciphertext+tag` blob back into the exact original text.
fn open(blob: &[u8]) -> Result<String> {
    if blob.len() < MIN_BLOB_LEN {
        bail!("secret payload is too short to be valid");
    }
    let (nonce, ciphertext) = blob.split_at(12);
    let plain = cipher()
        .decrypt(Nonce::from_slice(nonce), ciphertext)
        .map_err(|_| anyhow!("this isn't a ClipVault secret, or it's damaged"))?;
    String::from_utf8(plain).context("decoded secret was not valid text")
}

/// Turns text into a shareable `CVLT1.…` code.
pub fn encode_text(plain: &str) -> Result<String> {
    Ok(format!("{TEXT_PREFIX}{}", STANDARD.encode(seal(plain)?)))
}

/// Cheap check used by the UI to show a "secret" badge without decoding.
pub fn is_secret_text(text: &str) -> bool {
    text.trim_start().starts_with(TEXT_PREFIX)
}

/// Turns a `CVLT1.…` code back into the original text.
pub fn decode_text(text: &str) -> Result<String> {
    let body = text
        .trim()
        .strip_prefix(TEXT_PREFIX)
        .context("not a ClipVault secret code")?;
    let blob = STANDARD
        .decode(body.trim())
        .context("secret code is not valid base64")?;
    open(&blob)
}

/// Hides text inside a PNG that looks like an ordinary abstract picture. The bytes
/// are stored in the low bit of the red, green, and blue channels (lossless PNG
/// only — re-saving as JPEG would destroy them).
pub fn encode_photo(plain: &str) -> Result<Vec<u8>> {
    let blob = seal(plain)?;
    let mut payload = Vec::with_capacity(PHOTO_MAGIC.len() + 4 + blob.len());
    payload.extend_from_slice(PHOTO_MAGIC);
    payload.extend_from_slice(&(blob.len() as u32).to_be_bytes());
    payload.extend_from_slice(&blob);

    let needed_bits = payload.len() * 8;
    let width: u32 = 512;
    // 3 usable bits per pixel (R, G, B). Leave a few spare rows so the picture reads
    // as a normal image rather than ending exactly on the payload.
    let min_pixels = needed_bits.div_ceil(3) as u32;
    let height = (min_pixels.div_ceil(width)).max(288) + 6;

    let mut image = RgbaImage::new(width, height);
    for (x, y, pixel) in image.enumerate_pixels_mut() {
        *pixel = carrier_pixel(x, y, width, height);
    }

    let mut bit_index = 0usize;
    'fill: for y in 0..height {
        for x in 0..width {
            let pixel = image.get_pixel_mut(x, y);
            for channel in pixel.0.iter_mut().take(3) {
                if bit_index >= needed_bits {
                    break 'fill;
                }
                let bit = (payload[bit_index / 8] >> (7 - (bit_index % 8))) & 1;
                *channel = (*channel & 0xFE) | bit;
                bit_index += 1;
            }
        }
    }

    let mut out = Vec::new();
    DynamicImage::ImageRgba8(image)
        .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .context("failed to encode secret photo")?;
    Ok(out)
}

/// Reads text back out of a photo made by [`encode_photo`].
pub fn decode_photo(png: &[u8]) -> Result<String> {
    let image = image::load_from_memory(png)
        .context("not an image ClipVault can read")?
        .to_rgba8();
    let (width, height) = image.dimensions();

    let header = extract_bytes(&image, width, height, PHOTO_MAGIC.len() + 4)?;
    if &header[..PHOTO_MAGIC.len()] != PHOTO_MAGIC {
        bail!("this picture doesn't hold a ClipVault secret");
    }
    let len = u32::from_be_bytes([header[6], header[7], header[8], header[9]]) as usize;

    let capacity_bytes = (width as usize * height as usize * 3) / 8;
    if len < MIN_BLOB_LEN || PHOTO_MAGIC.len() + 4 + len > capacity_bytes {
        bail!("secret photo header is out of range");
    }

    let all = extract_bytes(&image, width, height, PHOTO_MAGIC.len() + 4 + len)?;
    open(&all[PHOTO_MAGIC.len() + 4..])
}

/// Pulls the first `count` bytes out of the RGB low bits, MSB first.
fn extract_bytes(image: &RgbaImage, width: u32, height: u32, count: usize) -> Result<Vec<u8>> {
    let needed_bits = count * 8;
    if needed_bits > width as usize * height as usize * 3 {
        bail!("secret payload is larger than the image can hold");
    }
    let mut out = vec![0u8; count];
    let mut bit_index = 0usize;
    'read: for y in 0..height {
        for x in 0..width {
            let pixel = image.get_pixel(x, y);
            for channel in pixel.0.iter().take(3) {
                if bit_index >= needed_bits {
                    break 'read;
                }
                out[bit_index / 8] |= (channel & 1) << (7 - (bit_index % 8));
                bit_index += 1;
            }
        }
    }
    Ok(out)
}

/// A smooth, calm gradient so the carrier looks like an abstract wallpaper.
fn carrier_pixel(x: u32, y: u32, width: u32, height: u32) -> Rgba<u8> {
    let fx = x as f32 / width.max(1) as f32;
    let fy = y as f32 / height.max(1) as f32;
    let wave = ((fx * std::f32::consts::TAU).sin() * 0.5 + 0.5) * 0.35
        + ((fy * 3.0).cos() * 0.5 + 0.5) * 0.2;
    let r = clamp8(58.0 + 150.0 * fx + 36.0 * wave);
    let g = clamp8(92.0 + 96.0 * fy + 52.0 * wave);
    let b = clamp8(150.0 + 78.0 * (1.0 - fx) + 28.0 * wave);
    Rgba([r, g, b, 255])
}

fn clamp8(value: f32) -> u8 {
    value.clamp(0.0, 255.0) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_code_round_trips_exactly() {
        let samples = [
            "hello world",
            "",
            "multi\nline\ttext with émojis 🚀 and \"quotes\"",
            "CVLT1.not-really-a-code",
        ];
        for sample in samples {
            let code = encode_text(sample).expect("encode");
            assert!(is_secret_text(&code));
            assert_eq!(decode_text(&code).expect("decode"), sample);
        }
    }

    #[test]
    fn different_codes_each_time_but_both_decode() {
        let one = encode_text("same text").unwrap();
        let two = encode_text("same text").unwrap();
        assert_ne!(one, two, "random nonce should vary the output");
        assert_eq!(decode_text(&one).unwrap(), "same text");
        assert_eq!(decode_text(&two).unwrap(), "same text");
    }

    #[test]
    fn plain_text_is_not_mistaken_for_a_secret() {
        assert!(!is_secret_text("just some copied text"));
        assert!(decode_text("just some copied text").is_err());
    }

    #[test]
    fn photo_round_trips_exactly() {
        let long = "The quick brown fox. ".repeat(200);
        for sample in ["x", "a short note", long.as_str()] {
            let png = encode_photo(sample).expect("encode photo");
            // Output is a valid PNG and reads as an image.
            assert_eq!(&png[1..4], b"PNG");
            assert!(image::load_from_memory(&png).is_ok());
            assert_eq!(decode_photo(&png).expect("decode photo"), sample);
        }
    }

    #[test]
    fn an_ordinary_picture_holds_no_secret() {
        let plain = carrier_only_png(64, 64);
        assert!(decode_photo(&plain).is_err());
    }

    fn carrier_only_png(width: u32, height: u32) -> Vec<u8> {
        let mut image = RgbaImage::new(width, height);
        for (x, y, pixel) in image.enumerate_pixels_mut() {
            *pixel = carrier_pixel(x, y, width, height);
        }
        let mut out = Vec::new();
        DynamicImage::ImageRgba8(image)
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .unwrap();
        out
    }
}
