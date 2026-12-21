use crate::{Engine, JPEG_QUALITY, MAX_DECODE, THUMB};
use axum::{
    http::header,
    response::{IntoResponse, Response},
};
use std::{
    io::BufReader,
    path::{Path, PathBuf},
    sync::Arc,
};

const MAX_EDGE: usize = 8192;
pub const MAX_PREVIEW_BYTES: usize = 256 * 1024;
const CACHE_CONTROL: &str = "private, max-age=300";

fn encode(pixels: &[u8], width: u16, height: u16) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    jpeg_encoder::Encoder::new(&mut bytes, JPEG_QUALITY)
        .encode(pixels, width, height, jpeg_encoder::ColorType::Rgb)
        .ok()?;
    Some(bytes)
}

fn png_preview(file: BufReader<std::fs::File>) -> Option<Vec<u8>> {
    let mut decoder = png::Decoder::new(file);
    decoder.set_limits(png::Limits { bytes: MAX_DECODE });
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    let (w, h) = (info.width as usize, info.height as usize);
    if info.interlaced || w.max(h) > MAX_EDGE || w.min(h) == 0 {
        return None;
    }
    let channels = reader.output_color_type().0.samples();
    let edge = w.max(h).max(usize::from(THUMB));
    let width = (w * usize::from(THUMB) / edge).max(1);
    let height = (h * usize::from(THUMB) / edge).max(1);
    let mut pixels = Vec::with_capacity(width * height * 3);
    let mut row = 0;
    for y in 0..h {
        let line = reader.next_row().ok()??;
        if y != row * h / height {
            continue;
        }
        for x in 0..width {
            let start = (x * w / width) * channels;
            let pixel = line.data().get(start..start + channels)?;
            if channels < 3 {
                pixels.extend([pixel[0]; 3]);
            } else {
                pixels.extend_from_slice(&pixel[..3]);
            }
        }
        row += 1;
    }
    reader.finish().ok()?;
    encode(&pixels, width as u16, height as u16)
}

fn thumbnail(path: &Path) -> Option<Vec<u8>> {
    use std::io::BufRead;
    let mut input = BufReader::new(std::fs::File::open(path).ok()?);
    if input.fill_buf().ok()?.starts_with(b"\x89PNG") {
        return png_preview(input);
    }
    let mut decoder = jpeg_decoder::Decoder::new(input);
    decoder.set_max_decoding_buffer_size(MAX_DECODE);
    decoder.scale(THUMB, THUMB).ok()?;
    let pixels = decoder.decode().ok()?;
    let info = decoder.info()?;
    if info.pixel_format != jpeg_decoder::PixelFormat::RGB24 {
        return None;
    }
    encode(&pixels, info.width, info.height)
}

async fn cache_path(engine: &Engine, path: &Path) -> Option<PathBuf> {
    let relative = match engine.roots.as_slice() {
        _ if engine.shared => path,
        [root] => path.strip_prefix(root).ok()?,
        _ => path,
    };
    let metadata = tokio::fs::metadata(path).await.ok()?;
    let modified = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs();
    let key = md5::compute(relative.as_os_str().as_encoded_bytes());
    Some(
        engine
            .database
            .parent()?
            .join("thumbnails")
            .join(format!("{key:x}-{}-{modified}.jpg", metadata.len())),
    )
}

async fn cached(file: &Path) -> Option<Response> {
    let metadata = tokio::fs::symlink_metadata(file).await.ok()?;
    if !metadata.is_file() || metadata.len() > MAX_PREVIEW_BYTES as u64 {
        return None;
    }
    let bytes = tokio::fs::read(file).await.ok()?;
    Some(response(bytes))
}

fn response(bytes: Vec<u8>) -> Response {
    (
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, CACHE_CONTROL),
        ],
        bytes,
    )
        .into_response()
}

// Foreground and warm-up requests share one decoder. Cache hits bypass the lock.
pub async fn preview(engine: &Engine, path: &Path) -> Option<Response> {
    let target = cache_path(engine, path).await?;
    if let Some(hit) = cached(&target).await {
        return Some(hit);
    }
    let _guard = engine.artwork.acquire().await.ok()?;
    if let Some(hit) = cached(&target).await {
        return Some(hit);
    }
    if tokio::fs::canonicalize(path).await.ok()? != path {
        return None;
    }
    let file = path.to_owned();
    let bytes = tokio::task::spawn_blocking(move || thumbnail(&file))
        .await
        .ok()??;
    if bytes.len() > MAX_PREVIEW_BYTES || cache_path(engine, path).await? != target {
        return None;
    }
    let temp = target.with_extension(format!("{}.tmp", std::process::id()));
    if tokio::fs::create_dir_all(target.parent()?).await.is_ok()
        && tokio::fs::write(&temp, &bytes).await.is_ok()
    {
        let _ = tokio::fs::rename(temp, target).await;
    }
    Some(response(bytes))
}

pub fn warm(engine: &Arc<Engine>) {
    let mut changes = engine.library.subscribe();
    let engine = Arc::downgrade(engine);
    tokio::spawn(async move {
        while changes.changed().await.is_ok() {
            let catalog = changes.borrow_and_update().clone();
            for path in catalog.covers.values() {
                if changes.has_changed().unwrap_or(true) {
                    break;
                }
                let Some(engine) = engine.upgrade() else {
                    return;
                };
                if let Some(target) = cache_path(&engine, path).await
                    && !tokio::fs::try_exists(target).await.unwrap_or(false)
                {
                    let _ = preview(&engine, path).await;
                }
            }
        }
    });
}
