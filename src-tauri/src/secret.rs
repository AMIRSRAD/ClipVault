//! Secret format: turn a clip into a shareable code, or text or a file into a picture,
//! that any copy of ClipVault can turn back into the exact original.
//!
//! Compatibility: a picture's hidden data is always written the same way, into the low
//! bit of the red, green and blue channels, row by row from the top-left pixel, starting
//! with a 6-byte marker and a 4-byte length. Text pictures keep the original `CVLTp1`
//! marker and payload, so ClipVault 1.5.0 and later can read text pictures made by any
//! version, whatever the picture looks like. File pictures use their own `CVLTf1` marker,
//! which older versions report as holding nothing instead of misreading.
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

/// Magic bytes that start a hidden text payload. Unchanged since 1.5.0.
const PHOTO_MAGIC: &[u8; 6] = b"CVLTp1";

/// Magic bytes that start a hidden file payload (1.9.0 and later).
const FILE_MAGIC: &[u8; 6] = b"CVLTf1";

/// Largest file that can be hidden in a picture. Bigger pictures get unwieldy.
pub const MAX_FILE_BYTES: usize = 8 * 1024 * 1024;

/// 12-byte nonce + 16-byte Poly1305 tag is the smallest a sealed blob can be.
const MIN_BLOB_LEN: usize = 12 + 16;

fn cipher() -> ChaCha20Poly1305 {
    ChaCha20Poly1305::new(Key::from_slice(&SHARED_KEY))
}

/// Encrypts text into `nonce || ciphertext+tag`.
fn seal(plain: &str) -> Result<Vec<u8>> {
    seal_bytes(plain.as_bytes())
}

fn seal_bytes(plain: &[u8]) -> Result<Vec<u8>> {
    let mut nonce = [0u8; 12];
    getrandom::getrandom(&mut nonce).map_err(|_| anyhow!("failed to gather randomness"))?;
    let ciphertext = cipher()
        .encrypt(Nonce::from_slice(&nonce), plain)
        .map_err(|_| anyhow!("could not encrypt the data"))?;
    let mut blob = Vec::with_capacity(nonce.len() + ciphertext.len());
    blob.extend_from_slice(&nonce);
    blob.extend_from_slice(&ciphertext);
    Ok(blob)
}

/// Decrypts a `nonce || ciphertext+tag` blob back into the exact original text.
fn open(blob: &[u8]) -> Result<String> {
    String::from_utf8(open_bytes(blob)?).context("decoded secret was not valid text")
}

fn open_bytes(blob: &[u8]) -> Result<Vec<u8>> {
    if blob.len() < MIN_BLOB_LEN {
        bail!("secret payload is too short to be valid");
    }
    let (nonce, ciphertext) = blob.split_at(12);
    cipher()
        .decrypt(Nonce::from_slice(nonce), ciphertext)
        .map_err(|_| anyhow!("this isn't a ClipVault secret, or it's damaged"))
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

/// What a share picture looks like. Every picture is freshly generated, so no two match.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Look {
    /// A soft abstract gradient, like a wallpaper.
    Gradient,
    /// A square app-style icon: a gradient tile with a simple white symbol.
    Icon,
    /// Either of the above, picked at random.
    Any,
}

impl Look {
    pub fn parse(value: Option<&str>) -> Look {
        match value.unwrap_or("any").to_ascii_lowercase().as_str() {
            "gradient" => Look::Gradient,
            "icon" => Look::Icon,
            _ => Look::Any,
        }
    }
}

/// Something read back out of a share picture.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Revealed {
    Text(String),
    File {
        name: String,
        mime: String,
        bytes: Vec<u8>,
    },
}

/// Hides text inside a PNG that looks like an ordinary picture (lossless PNG only:
/// re-saving as JPEG or taking a screenshot destroys the data). Readable by 1.5.0+.
pub fn encode_photo(plain: &str, look: Look) -> Result<Vec<u8>> {
    let blob = seal(plain)?;
    render(&frame_payload(PHOTO_MAGIC, &blob), look)
}

/// Hides a file inside a PNG. Readable by 1.9.0 and later.
pub fn encode_file_photo(name: &str, mime: &str, bytes: &[u8], look: Look) -> Result<Vec<u8>> {
    if bytes.len() > MAX_FILE_BYTES {
        bail!("files up to 8 MB can be turned into a picture");
    }
    let name = truncate_utf8(if name.trim().is_empty() { "file" } else { name }, 255);
    let mime = truncate_utf8(
        if mime.trim().is_empty() {
            "application/octet-stream"
        } else {
            mime
        },
        255,
    );
    let mut plain = Vec::with_capacity(4 + name.len() + mime.len() + bytes.len());
    plain.extend_from_slice(&(name.len() as u16).to_be_bytes());
    plain.extend_from_slice(name.as_bytes());
    plain.extend_from_slice(&(mime.len() as u16).to_be_bytes());
    plain.extend_from_slice(mime.as_bytes());
    plain.extend_from_slice(bytes);
    let blob = seal_bytes(&plain)?;
    render(&frame_payload(FILE_MAGIC, &blob), look)
}

/// Reads text back out of a picture holding text. Kept for callers that only want text.
#[cfg(test)]
pub fn decode_photo(png: &[u8]) -> Result<String> {
    match decode_any(png)? {
        Revealed::Text(text) => Ok(text),
        Revealed::File { .. } => bail!("this picture holds a file, not text"),
    }
}

/// Reads text or a file back out of any ClipVault share picture, old or new.
pub fn decode_any(png: &[u8]) -> Result<Revealed> {
    let image = image::load_from_memory(png)
        .context("not an image ClipVault can read")?
        .to_rgba8();
    let (width, height) = image.dimensions();

    let header = extract_bytes(&image, width, height, PHOTO_MAGIC.len() + 4)?;
    let magic = &header[..PHOTO_MAGIC.len()];
    if magic != PHOTO_MAGIC && magic != FILE_MAGIC {
        bail!("this picture doesn't hold a ClipVault secret");
    }
    let len = u32::from_be_bytes([header[6], header[7], header[8], header[9]]) as usize;

    let capacity_bytes = (width as usize * height as usize * 3) / 8;
    if len < MIN_BLOB_LEN || PHOTO_MAGIC.len() + 4 + len > capacity_bytes {
        bail!("secret photo header is out of range");
    }

    let all = extract_bytes(&image, width, height, PHOTO_MAGIC.len() + 4 + len)?;
    let blob = &all[PHOTO_MAGIC.len() + 4..];
    if magic == PHOTO_MAGIC {
        return Ok(Revealed::Text(open(blob)?));
    }

    let plain = open_bytes(blob)?;
    let mut rest = plain.as_slice();
    let name = take_field(&mut rest)?;
    let mime = take_field(&mut rest)?;
    Ok(Revealed::File {
        name,
        mime,
        bytes: rest.to_vec(),
    })
}

fn take_field(rest: &mut &[u8]) -> Result<String> {
    if rest.len() < 2 {
        bail!("hidden file is damaged");
    }
    let len = u16::from_be_bytes([rest[0], rest[1]]) as usize;
    if rest.len() < 2 + len {
        bail!("hidden file is damaged");
    }
    let value = String::from_utf8(rest[2..2 + len].to_vec()).context("hidden file is damaged")?;
    *rest = &rest[2 + len..];
    Ok(value)
}

fn truncate_utf8(value: &str, max: usize) -> &str {
    let mut end = value.len().min(max);
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}

/// `magic || u32 length || blob`, the layout every version reads.
fn frame_payload(magic: &[u8; 6], blob: &[u8]) -> Vec<u8> {
    let mut payload = Vec::with_capacity(magic.len() + 4 + blob.len());
    payload.extend_from_slice(magic);
    payload.extend_from_slice(&(blob.len() as u32).to_be_bytes());
    payload.extend_from_slice(blob);
    payload
}

/// Paints a fresh carrier big enough for the payload, then writes the payload into the
/// low bits of R, G, B, row-major from the top-left (the layout every version reads).
fn render(payload: &[u8], look: Look) -> Result<Vec<u8>> {
    let mut rng = Rng::new()?;
    let look = match look {
        Look::Any => {
            if rng.next() & 1 == 0 {
                Look::Gradient
            } else {
                Look::Icon
            }
        }
        other => other,
    };

    let needed_bits = payload.len() * 8;
    let min_pixels = needed_bits.div_ceil(3) as u64;
    let (width, height) = match look {
        Look::Icon => {
            let mut side = 512u32;
            while (side as u64 * side as u64) < min_pixels {
                side *= 2;
            }
            (side, side)
        }
        _ => {
            const SHAPES: [(u32, u32); 5] =
                [(640, 400), (720, 450), (600, 600), (540, 720), (800, 450)];
            let (w, h) = SHAPES[rng.below(SHAPES.len() as u32) as usize];
            let area = w as u64 * h as u64;
            if area >= min_pixels {
                (w, h)
            } else {
                let scale = (min_pixels as f64 / area as f64).sqrt() * 1.02;
                (
                    (w as f64 * scale).ceil() as u32,
                    (h as f64 * scale).ceil() as u32 + 1,
                )
            }
        }
    };

    let mut image = match look {
        Look::Icon => paint_icon(width, &mut rng),
        _ => paint_gradient(width, height, &mut rng),
    };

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
        .context("failed to encode the picture")?;
    Ok(out)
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

// ------------------------------------------------------------------------- carriers

/// Small seeded generator (SplitMix64) so each picture gets its own look.
struct Rng(u64);

impl Rng {
    fn new() -> Result<Self> {
        let mut seed = [0u8; 8];
        getrandom::getrandom(&mut seed).map_err(|_| anyhow!("failed to gather randomness"))?;
        Ok(Rng(u64::from_le_bytes(seed)))
    }

    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn unit(&mut self) -> f32 {
        (self.next() >> 40) as f32 / (1u64 << 24) as f32
    }

    fn range(&mut self, low: f32, high: f32) -> f32 {
        low + (high - low) * self.unit()
    }

    fn below(&mut self, n: u32) -> u32 {
        (self.next() % n as u64) as u32
    }
}

type Rgb = [f32; 3];

fn hsl(h: f32, s: f32, l: f32) -> Rgb {
    let h = h.rem_euclid(360.0) / 60.0;
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - (h % 2.0 - 1.0).abs());
    let (r, g, b) = match h as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = l - c / 2.0;
    [(r + m) * 255.0, (g + m) * 255.0, (b + m) * 255.0]
}

/// A small harmonious palette: analogous, complementary, or triadic around a random hue.
fn palette(rng: &mut Rng, count: usize) -> Vec<Rgb> {
    let base = rng.range(0.0, 360.0);
    let spread = match rng.below(3) {
        0 => rng.range(20.0, 45.0),
        1 => rng.range(150.0, 200.0) / (count.max(2) - 1) as f32,
        _ => 120.0,
    };
    (0..count)
        .map(|index| {
            hsl(
                base + spread * index as f32,
                rng.range(0.45, 0.85),
                rng.range(0.38, 0.68),
            )
        })
        .collect()
}

fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    let t = t.clamp(0.0, 1.0);
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

fn smooth(t: f32) -> f32 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn pixel(color: Rgb) -> Rgba<u8> {
    Rgba([clamp8(color[0]), clamp8(color[1]), clamp8(color[2]), 255])
}

/// Blends along a list of colors, `t` in 0..1.
fn ramp(colors: &[Rgb], t: f32) -> Rgb {
    let t = t.clamp(0.0, 1.0) * (colors.len() - 1) as f32;
    let index = (t as usize).min(colors.len() - 2);
    mix(colors[index], colors[index + 1], smooth(t - index as f32))
}

/// One of several soft abstract styles: linear, radial, mesh of glows, or waves.
fn paint_gradient(width: u32, height: u32, rng: &mut Rng) -> RgbaImage {
    let style = rng.below(4);
    let count = 2 + rng.below(3) as usize;
    let colors = palette(rng, count);
    let angle = rng.range(0.0, std::f32::consts::TAU);
    let (dx, dy) = (angle.cos(), angle.sin());
    let center = (rng.range(0.15, 0.85), rng.range(0.15, 0.85));
    let blobs: Vec<(f32, f32, f32, Rgb)> = colors
        .iter()
        .map(|color| {
            (
                rng.range(0.0, 1.0),
                rng.range(0.0, 1.0),
                rng.range(0.25, 0.7),
                *color,
            )
        })
        .collect();
    let frequency = rng.range(1.5, 4.5);
    let phase = rng.range(0.0, std::f32::consts::TAU);
    let aspect = width as f32 / height.max(1) as f32;

    let mut image = RgbaImage::new(width, height);
    for (x, y, out) in image.enumerate_pixels_mut() {
        let u = x as f32 / width.max(1) as f32;
        let v = y as f32 / height.max(1) as f32;
        let color = match style {
            0 => ramp(
                &colors,
                ((u - 0.5) * dx * aspect.sqrt() + (v - 0.5) * dy / aspect.sqrt()) + 0.5,
            ),
            1 => {
                let distance = (((u - center.0) * aspect).powi(2) + (v - center.1).powi(2)).sqrt();
                ramp(&colors, distance * 1.1)
            }
            2 => {
                let mut sum = [0.0f32; 3];
                let mut weight_total = 0.0;
                for (bx, by, radius, color) in &blobs {
                    let d2 = ((u - bx) * aspect).powi(2) + (v - by).powi(2);
                    let weight = (-d2 / (radius * radius)).exp() + 1e-4;
                    for channel in 0..3 {
                        sum[channel] += color[channel] * weight;
                    }
                    weight_total += weight;
                }
                [
                    sum[0] / weight_total,
                    sum[1] / weight_total,
                    sum[2] / weight_total,
                ]
            }
            _ => {
                let along = (u - 0.5) * dx + (v - 0.5) * dy;
                let across = (u - 0.5) * -dy + (v - 0.5) * dx;
                let wave = (along * frequency * std::f32::consts::TAU
                    + (across * 5.0 + phase).sin() * 0.8)
                    .sin();
                ramp(&colors, 0.5 + 0.5 * wave * 0.85 + along * 0.3)
            }
        };
        *out = pixel(color);
    }
    image
}

/// A square app-style icon: a diagonal gradient tile with one centred white symbol.
fn paint_icon(side: u32, rng: &mut Rng) -> RgbaImage {
    let colors = palette(rng, 2);
    let (top, bottom) = (colors[0], mix(colors[1], [0.0, 0.0, 0.0], 0.18));
    let symbol = rng.below(10);
    let rotation = if rng.below(2) == 0 {
        0.0
    } else {
        rng.range(-0.4, 0.4)
    };
    let ink: Rgb = if rng.below(5) == 0 {
        [24.0, 24.0, 30.0]
    } else {
        [255.0, 255.0, 255.0]
    };
    let scale = side as f32 / 2.0;
    let aa = 1.4 / scale;
    let (sin, cos) = rotation.sin_cos();

    let mut image = RgbaImage::new(side, side);
    for (x, y, out) in image.enumerate_pixels_mut() {
        let px = (x as f32 + 0.5) / scale - 1.0;
        let py = (y as f32 + 0.5) / scale - 1.0;
        let background = mix(top, bottom, smooth((px + py) * 0.5 * 0.5 + 0.5));
        // soft highlight in the upper-left
        let glow = (1.0 - ((px + 0.5).powi(2) + (py + 0.6).powi(2)).sqrt()).max(0.0) * 0.18;
        let background = mix(background, [255.0, 255.0, 255.0], glow);

        let (qx, qy) = (px * cos - py * sin, px * sin + py * cos);
        let distance = symbol_distance(symbol, qx, qy);
        let coverage = (0.5 - distance / aa).clamp(0.0, 1.0);
        // faint shadow under the symbol
        let shadow =
            (0.5 - symbol_distance(symbol, qx, qy - 0.035) / (aa * 8.0)).clamp(0.0, 1.0) * 0.18;
        let shaded = mix(background, [0.0, 0.0, 0.0], shadow * (1.0 - coverage));
        *out = pixel(mix(shaded, ink, coverage * 0.95));
    }
    image
}

/// Signed distance (negative inside) to a symbol centred on the origin, radius ~0.5.
fn symbol_distance(symbol: u32, x: f32, y: f32) -> f32 {
    let length = (x * x + y * y).sqrt();
    let polygon = |sides: f32, radius: f32, x: f32, y: f32| {
        let sector = std::f32::consts::TAU / sides;
        let angle = y.atan2(x) + std::f32::consts::FRAC_PI_2;
        let local = (angle.rem_euclid(sector)) - sector / 2.0;
        (x * x + y * y).sqrt() * local.cos() - radius * (sector / 2.0).cos()
    };
    let rounded_box = |x: f32, y: f32, half_w: f32, half_h: f32, r: f32| {
        let qx = x.abs() - half_w + r;
        let qy = y.abs() - half_h + r;
        (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt() + qx.max(qy).min(0.0) - r
    };
    match symbol {
        0 => length - 0.42,                  // circle
        1 => (length - 0.38).abs() - 0.09,   // ring
        2 => polygon(3.0, 0.5, x, y + 0.06), // triangle
        3 => polygon(4.0, 0.5, x, y),        // diamond
        4 => polygon(6.0, 0.46, x, y),       // hexagon
        5 => {
            // five-point star
            let angle = y.atan2(x) + std::f32::consts::FRAC_PI_2;
            let sector = std::f32::consts::TAU / 5.0;
            let t = ((angle.rem_euclid(sector)) / sector - 0.5).abs() * 2.0;
            length - (0.22 + 0.3 * t)
        }
        6 => rounded_box(x, y, 0.13, 0.46, 0.06).min(rounded_box(x, y, 0.46, 0.13, 0.06)), // plus
        7 => rounded_box(x, y, 0.38, 0.38, 0.12), // rounded square
        8 => {
            // two concentric rings
            ((length - 0.43).abs() - 0.06).min(length - 0.16)
        }
        _ => {
            // chevron pointing up, mirrored so both arms match
            let (px, py) = (x.abs(), y);
            let (ax, ay, bx, by) = (0.0f32, -0.2f32, 0.36f32, 0.16f32);
            let t = (((px - ax) * (bx - ax) + (py - ay) * (by - ay))
                / ((bx - ax).powi(2) + (by - ay).powi(2)))
            .clamp(0.0, 1.0);
            ((px - ax - t * (bx - ax)).powi(2) + (py - ay - t * (by - ay)).powi(2)).sqrt() - 0.1
        }
    }
}

/// The 1.5.0 – 1.8.0 carrier, kept for the "ordinary picture" test.
#[cfg(test)]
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
            let png = encode_photo(sample, Look::Any).expect("encode photo");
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

    /// Verbatim copy of `decode_photo` as shipped in 1.5.0 – 1.8.0 (with its helper
    /// `open`), so tests prove older versions still read new text pictures.
    fn legacy_decode_photo(png: &[u8]) -> Result<String> {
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

    #[test]
    fn older_versions_read_new_text_pictures_of_every_look() {
        let long = "Lorem ipsum dolor sit amet. ".repeat(4000);
        for look in [Look::Gradient, Look::Icon, Look::Any] {
            for sample in ["hi", "multi\nline ✓ 🚀", long.as_str()] {
                let png = encode_photo(sample, look).unwrap();
                assert_eq!(legacy_decode_photo(&png).unwrap(), sample);
                assert_eq!(
                    decode_any(&png).unwrap(),
                    Revealed::Text(sample.to_string())
                );
            }
        }
    }

    #[test]
    fn pictures_made_by_1_8_0_still_open() {
        let png = include_bytes!("../tests/fixtures/share-image-1.8.0.png");
        assert_eq!(
            decode_any(png).unwrap(),
            Revealed::Text("Made by ClipVault 1.8.0 ✓\nsecond line".to_string())
        );
    }

    #[test]
    fn file_pictures_round_trip_and_older_versions_ignore_them() {
        let mut bytes = vec![0u8; 300_000];
        getrandom::getrandom(&mut bytes).unwrap();
        for look in [Look::Gradient, Look::Icon] {
            let png = encode_file_photo("report é.pdf", "application/pdf", &bytes, look).unwrap();
            assert_eq!(
                decode_any(&png).unwrap(),
                Revealed::File {
                    name: "report é.pdf".into(),
                    mime: "application/pdf".into(),
                    bytes: bytes.clone()
                }
            );
            assert!(
                legacy_decode_photo(&png).is_err(),
                "old versions must not misread files"
            );
        }
        let empty = encode_file_photo("", "", &[], Look::Icon).unwrap();
        assert_eq!(
            decode_any(&empty).unwrap(),
            Revealed::File {
                name: "file".into(),
                mime: "application/octet-stream".into(),
                bytes: vec![]
            }
        );
        assert!(encode_file_photo("big", "", &vec![0u8; MAX_FILE_BYTES + 1], Look::Icon).is_err());
    }

    #[test]
    fn every_picture_looks_different_and_icons_are_square() {
        let one = encode_photo("same", Look::Icon).unwrap();
        let two = encode_photo("same", Look::Icon).unwrap();
        assert_ne!(one, two);
        let icon = image::load_from_memory(&one).unwrap();
        assert_eq!(icon.width(), icon.height());
        assert!(
            icon.to_rgba8().pixels().all(|pixel| pixel.0[3] == 255),
            "carriers stay opaque"
        );
        let looks: std::collections::HashSet<Vec<u8>> = (0..6)
            .map(|_| {
                image::load_from_memory(&encode_photo("same", Look::Gradient).unwrap())
                    .unwrap()
                    .to_rgba8()
                    .get_pixel(300, 300)
                    .0
                    .to_vec()
            })
            .collect();
        assert!(looks.len() > 1, "gradients vary between pictures");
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
