//! Real OS file icons, cached by path and modification time.
//!
//! `file_icon_provider` returns raw RGBA pixels at 32 px. They are encoded as
//! a PNG data URL here (small self-contained encoder, no extra crate) and
//! cached. When the platform provider fails — Linux desktops without an icon
//! theme, a broken path — a bundled SVG is returned instead, so the UI never
//! sees an empty image.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::fs::Metadata;
use std::path::Path;
use std::time::UNIX_EPOCH;

use file_icon_provider::{Icon, Provider};

/// Icons are requested from the OS at 32 px and drawn at 20 px.
pub const ICON_SIZE: u16 = 32;

/// Default in-memory icon cache size.
pub const ICON_CACHE_CAPACITY: usize = 1024;

const FALLBACK_FOLDER_SVG: &str = include_str!("../../assets/folder.svg");
const FALLBACK_FILE_SVG: &str = include_str!("../../assets/file.svg");

/// Cache key: the path, its modification time, and whether it is a folder.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct IconKey {
    pub path: String,
    pub modified_at: i64,
    pub is_dir: bool,
}

impl IconKey {
    /// Build a key from path metadata. Missing timestamps collapse to 0; the
    /// path still distinguishes entries.
    pub fn new(path: &Path, metadata: &Metadata) -> Self {
        Self {
            path: path.to_string_lossy().into_owned(),
            modified_at: metadata
                .modified()
                .ok()
                .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
                .map(|elapsed| elapsed.as_nanos().min(i64::MAX as u128) as i64)
                .unwrap_or(0),
            is_dir: metadata.is_dir(),
        }
    }
}

/// Small LRU cache for data URLs.
pub struct IconCache {
    capacity: usize,
    entries: HashMap<IconKey, String>,
    order: VecDeque<IconKey>,
}

impl IconCache {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            entries: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    /// Look up an icon and mark it as recently used.
    pub fn get(&mut self, key: &IconKey) -> Option<String> {
        let value = self.entries.get(key).cloned()?;
        if let Some(position) = self.order.iter().position(|entry| entry == key) {
            self.order.remove(position);
        }
        self.order.push_back(key.clone());
        Some(value)
    }

    /// Insert an icon, evicting the least recently used entry when full.
    pub fn insert(&mut self, key: IconKey, value: String) {
        if self.entries.insert(key.clone(), value).is_none() {
            self.order.push_back(key);
        }
        while self.entries.len() > self.capacity {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            self.entries.remove(&oldest);
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// Return a data URL for a file or folder icon. Never fails: provider errors
/// fall back to the bundled SVG.
pub fn icon_data_url(path: &Path, is_dir: bool) -> String {
    match provider_icon(path) {
        Some(pixels) => format!("data:image/png;base64,{}", base64_encode(&pixels)),
        None => fallback_data_url(is_dir),
    }
}

/// The bundled folder/file SVG as a data URL.
pub fn fallback_data_url(is_dir: bool) -> String {
    let svg = if is_dir {
        FALLBACK_FOLDER_SVG
    } else {
        FALLBACK_FILE_SVG
    };
    format!(
        "data:image/svg+xml;base64,{}",
        base64_encode(svg.as_bytes())
    )
}

fn provider_icon(path: &Path) -> Option<Vec<u8>> {
    thread_local! {
        // `Provider` holds an AppKit buffer and is not `Sync`; keeping one per
        // worker thread reuses the buffer without serializing icon requests.
        static PROVIDER: RefCell<Option<Provider<Vec<u8>>>> = const { RefCell::new(None) };
    }

    PROVIDER.with(|slot| {
        let mut slot = slot.borrow_mut();
        if slot.is_none() {
            *slot = Provider::new(ICON_SIZE, encode_rgba_png).ok();
        }
        slot.as_ref()?.get_file_icon(path).ok()
    })
}

/// Encode RGBA pixels as a PNG. The pixel buffer is large enough that zlib
/// usually compresses it well; until that matters this writes stored
/// (uncompressed) deflate blocks, which keeps the encoder dependency-free.
fn encode_rgba_png(icon: Icon) -> Vec<u8> {
    let width = icon.width.max(1);
    let height = icon.height.max(1);
    let stride = width as usize * 4;
    let expected = stride * height as usize;

    let mut pixels = icon.pixels;
    pixels.resize(expected, 0);

    let mut raw = Vec::with_capacity(height as usize * (stride + 1));
    for row in 0..height as usize {
        raw.push(0); // filter: none
        let start = row * stride;
        raw.extend_from_slice(&pixels[start..start + stride]);
    }

    let mut png = Vec::new();
    png.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);

    let mut header = Vec::with_capacity(13);
    header.extend_from_slice(&width.to_be_bytes());
    header.extend_from_slice(&height.to_be_bytes());
    header.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA, no interlace
    push_png_chunk(&mut png, b"IHDR", &header);
    push_png_chunk(&mut png, b"IDAT", &zlib_stored(&raw));
    push_png_chunk(&mut png, b"IEND", &[]);
    png
}

fn push_png_chunk(output: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    output.extend_from_slice(&(data.len() as u32).to_be_bytes());
    output.extend_from_slice(kind);
    output.extend_from_slice(data);

    let mut crc_input = Vec::with_capacity(4 + data.len());
    crc_input.extend_from_slice(kind);
    crc_input.extend_from_slice(data);
    output.extend_from_slice(&crc32(&crc_input).to_be_bytes());
}

/// Wrap `data` in a zlib stream using stored (type 0) deflate blocks.
fn zlib_stored(data: &[u8]) -> Vec<u8> {
    let mut output = vec![0x78, 0x01];
    let mut chunks = data.chunks(65_535).peekable();

    if data.is_empty() {
        output.extend_from_slice(&[0x01, 0x00, 0x00, 0xff, 0xff]);
    }

    while let Some(chunk) = chunks.next() {
        let final_block = chunks.peek().is_none();
        output.push(if final_block { 0x01 } else { 0x00 });
        let length = chunk.len() as u16;
        output.extend_from_slice(&length.to_le_bytes());
        output.extend_from_slice(&(!length).to_le_bytes());
        output.extend_from_slice(chunk);
    }

    output.extend_from_slice(&adler32(data).to_be_bytes());
    output
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffff_u32;
    for byte in data {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            let mask = u32::wrapping_sub(0, crc & 1);
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    const MOD_ADLER: u32 = 65_521;
    let mut a = 1_u32;
    let mut b = 0_u32;
    for byte in data {
        a = (a + u32::from(*byte)) % MOD_ADLER;
        b = (b + a) % MOD_ADLER;
    }
    (b << 16) | a
}

fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut output = String::with_capacity(bytes.len().div_ceil(3) * 4);

    for chunk in bytes.chunks(3) {
        let first = chunk[0];
        let second = *chunk.get(1).unwrap_or(&0);
        let third = *chunk.get(2).unwrap_or(&0);

        output.push(ALPHABET[(first >> 2) as usize] as char);
        output.push(ALPHABET[(((first & 0b11) << 4) | (second >> 4)) as usize] as char);

        if chunk.len() > 1 {
            output.push(ALPHABET[(((second & 0b1111) << 2) | (third >> 6)) as usize] as char);
        } else {
            output.push('=');
        }

        if chunk.len() > 2 {
            output.push(ALPHABET[(third & 0b11_1111) as usize] as char);
        } else {
            output.push('=');
        }
    }

    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn metadata_for(path: &Path) -> Metadata {
        std::fs::metadata(path).expect("metadata")
    }

    #[test]
    fn base64_matches_known_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"hello world"), "aGVsbG8gd29ybGQ=");
    }

    #[test]
    fn png_encoder_writes_a_valid_container() {
        let png = encode_rgba_png(Icon {
            width: 2,
            height: 1,
            pixels: vec![255, 0, 0, 255, 0, 255, 0, 255],
        });

        assert_eq!(&png[..8], &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
        assert_eq!(&png[12..16], b"IHDR");
        assert_eq!(&png[16..20], &2_u32.to_be_bytes());
        assert_eq!(&png[20..24], &1_u32.to_be_bytes());
        assert_eq!(&png[24..29], &[8, 6, 0, 0, 0]);

        let iend = b"IEND";
        assert!(png.windows(iend.len()).any(|window| window == iend));
    }

    #[test]
    fn zlib_stream_round_trips_lengths_and_checksums() {
        let data = b"foldgraph";
        let stream = zlib_stored(data);
        assert_eq!(&stream[..2], &[0x78, 0x01]);
        // Final stored block: header, LEN, NLEN, payload, adler32.
        assert_eq!(stream[2], 0x01);
        assert_eq!(
            u16::from_le_bytes([stream[3], stream[4]]) as usize,
            data.len()
        );
        assert_eq!(&stream[5..7], &(!(data.len() as u16)).to_le_bytes());
        assert_eq!(&stream[7..7 + data.len()], data);
        assert_eq!(
            u32::from_be_bytes(stream[stream.len() - 4..].try_into().expect("adler")),
            adler32(data)
        );
    }

    #[test]
    fn cache_evicts_least_recently_used() {
        let mut cache = IconCache::new(2);
        let temp =
            std::env::temp_dir().join(format!("foldgraph-icon-cache-{}", std::process::id()));
        fs::write(&temp, b"cache").expect("write temp file");
        let metadata = metadata_for(&temp);
        let base = IconKey::new(&temp, &metadata);

        let first = IconKey {
            path: "first".into(),
            ..base.clone()
        };
        let second = IconKey {
            path: "second".into(),
            ..base.clone()
        };
        let third = IconKey {
            path: "third".into(),
            ..base
        };

        cache.insert(first.clone(), "one".into());
        cache.insert(second.clone(), "two".into());
        assert_eq!(cache.get(&first), Some("one".into()));
        cache.insert(third.clone(), "three".into());

        assert!(cache.get(&second).is_none());
        assert_eq!(cache.get(&first), Some("one".into()));
        assert_eq!(cache.get(&third), Some("three".into()));
        let _ = fs::remove_file(&temp);
    }

    #[test]
    fn fallbacks_are_svg_data_urls() {
        assert!(fallback_data_url(true).starts_with("data:image/svg+xml;base64,"));
        assert!(fallback_data_url(false).starts_with("data:image/svg+xml;base64,"));
        assert_ne!(fallback_data_url(true), fallback_data_url(false));
    }
}
