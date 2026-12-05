//! Recipe photos: plain files in one directory. The database only keeps their names, which are
//! random and never reused, so a photo can be served without a session and cached forever.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use sqlx::PgPool;
use tokio::fs;
use uuid::Uuid;

/// Stays under the request body limit of the API and of the nginx in front of it.
pub const MAX_BYTES: usize = 1_000_000;
/// The app uploads at most about 1280 px; this only stops absurd images.
const MAX_SIDE: u16 = 4096;
/// A file this young may belong to an upload whose database write has not finished.
const SWEEP_MIN_AGE: Duration = Duration::from_secs(3600);
const SWEEP_EVERY: Duration = Duration::from_secs(24 * 3600);

#[derive(Debug, PartialEq)]
pub struct NotAPhoto;

/// Checks that `data` is a JPEG and returns it without its metadata (EXIF with the location, XMP,
/// comments). The app already re-encodes photos upright, so nothing needed to draw them is lost.
pub fn clean_jpeg(data: &[u8]) -> Result<Vec<u8>, NotAPhoto> {
    let mut rest = data.strip_prefix(&[0xFF, 0xD8]).ok_or(NotAPhoto)?;
    let mut out = vec![0xFF, 0xD8];
    let mut sized = false;
    loop {
        let [0xFF, marker, high, low, ..] = *rest else { return Err(NotAPhoto) };
        let length = usize::from(u16::from_be_bytes([high, low]));
        if length < 2 || rest.len() < length + 2 {
            return Err(NotAPhoto);
        }
        let (segment, after) = rest.split_at(length + 2);
        match marker {
            // Start of scan: the compressed image and its end marker follow.
            0xDA => {
                if !sized || !after.windows(2).any(|w| w == [0xFF, 0xD9]) {
                    return Err(NotAPhoto);
                }
                out.extend_from_slice(rest);
                return Ok(out);
            }
            // Start of frame (every kind but the table markers sharing the range): the dimensions.
            0xC0..=0xCF if !matches!(marker, 0xC4 | 0xC8 | 0xCC) => {
                let [_, _, _, _, _, h1, h2, w1, w2, ..] = *segment else { return Err(NotAPhoto) };
                let sides = [u16::from_be_bytes([h1, h2]), u16::from_be_bytes([w1, w2])];
                if sides.iter().any(|s| *s == 0 || *s > MAX_SIDE) {
                    return Err(NotAPhoto);
                }
                sized = true;
                out.extend_from_slice(segment);
            }
            // APP1 to APP15 and comments carry metadata. APP2 is kept: it holds the colour profile.
            0xE1 | 0xE3..=0xEF | 0xFE => {}
            _ => out.extend_from_slice(segment),
        }
        rest = after;
    }
}

/// True for a name this module generates: nothing else is ever looked up on disk.
fn is_name(name: &str) -> bool {
    name.strip_suffix(".jpg").is_some_and(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()))
}

#[derive(Clone, Debug)]
pub struct Photos {
    dir: PathBuf,
}

impl Photos {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Photos { dir: dir.into() }
    }

    /// Writes a new file and returns its name. It appears under that name only once complete.
    pub async fn save(&self, data: &[u8]) -> std::io::Result<String> {
        fs::create_dir_all(&self.dir).await?;
        let name = format!("{}.jpg", Uuid::new_v4().simple());
        let partial = self.dir.join(format!("{name}.partial"));
        let written = async {
            fs::write(&partial, data).await?;
            fs::rename(&partial, self.dir.join(&name)).await
        }
        .await;
        if let Err(e) = written {
            let _ = fs::remove_file(&partial).await;
            return Err(e);
        }
        Ok(name)
    }

    pub async fn open(&self, name: &str) -> std::io::Result<Option<Vec<u8>>> {
        if !is_name(name) {
            return Ok(None);
        }
        match fs::read(self.dir.join(name)).await {
            Ok(data) => Ok(Some(data)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Removes a photo no longer referenced. A failure is only logged: the next sweep retries.
    pub async fn delete(&self, name: &str) {
        if is_name(name) {
            remove(&self.dir.join(name)).await;
        }
    }

    /// Removes the files no recipe refers to: failed deletes, interrupted uploads and the photos
    /// of recipes removed along with their household. Returns how many.
    pub async fn sweep(&self, referenced: &HashSet<String>) -> std::io::Result<usize> {
        let mut entries = match fs::read_dir(&self.dir).await {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
            Err(e) => return Err(e),
        };
        let mut removed = 0;
        while let Some(entry) = entries.next_entry().await? {
            let name = entry.file_name().to_string_lossy().into_owned();
            let ours = is_name(name.strip_suffix(".partial").unwrap_or(&name));
            if !ours || referenced.contains(&name) {
                continue;
            }
            let modified = entry.metadata().await?.modified()?;
            if SystemTime::now().duration_since(modified).is_ok_and(|age| age >= SWEEP_MIN_AGE)
                && remove(&entry.path()).await
            {
                removed += 1;
            }
        }
        Ok(removed)
    }
}

/// Sweeps orphaned files at startup and then daily.
pub async fn keep_clean(photos: Photos, db: PgPool) {
    loop {
        match sqlx::query_scalar::<_, String>("select photo from recipes where photo is not null").fetch_all(&db).await {
            Ok(names) => match photos.sweep(&names.into_iter().collect()).await {
                Ok(0) => {}
                Ok(removed) => tracing::info!(removed, "orphaned photos removed"),
                Err(err) => tracing::error!(err = %err, "photo sweep failed"),
            },
            Err(err) => tracing::error!(err = %err, "photo sweep failed"),
        }
        tokio::time::sleep(SWEEP_EVERY).await;
    }
}

async fn remove(path: &Path) -> bool {
    match fs::remove_file(path).await {
        Ok(()) => true,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => {
            tracing::warn!(err = %e, "photo file not deleted");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segment(marker: u8, body: &[u8]) -> Vec<u8> {
        let mut s = vec![0xFF, marker];
        s.extend_from_slice(&(body.len() as u16 + 2).to_be_bytes());
        s.extend_from_slice(body);
        s
    }

    fn jpeg(segments: &[Vec<u8>]) -> Vec<u8> {
        let mut out = vec![0xFF, 0xD8];
        segments.iter().for_each(|s| out.extend_from_slice(s));
        out.extend(segment(0xDA, &[0; 6]));
        out.extend_from_slice(&[1, 2, 3, 0xFF, 0xD9]);
        out
    }

    fn frame(height: u16, width: u16) -> Vec<u8> {
        let mut body = vec![8];
        body.extend_from_slice(&height.to_be_bytes());
        body.extend_from_slice(&width.to_be_bytes());
        body.push(0);
        segment(0xC0, &body)
    }

    #[test]
    fn drops_metadata_and_keeps_the_image() {
        let jfif = segment(0xE0, b"JFIF");
        let profile = segment(0xE2, b"ICC_PROFILE");
        let dirty = jpeg(&[jfif.clone(), segment(0xE1, b"Exif GPS"), profile.clone(), segment(0xFE, b"hi"), frame(10, 20)]);
        assert_eq!(clean_jpeg(&dirty), Ok(jpeg(&[jfif, profile, frame(10, 20)])));
    }

    #[test]
    fn rejects_what_is_not_a_usable_jpeg() {
        let whole = jpeg(&[frame(10, 20)]);
        for bad in [
            b"<svg/>".to_vec(),
            b"\x89PNG\r\n\x1a\n".to_vec(),
            vec![0xFF, 0xD8],
            whole[..whole.len() - 2].to_vec(),
            whole[..8].to_vec(),
            jpeg(&[]),
            jpeg(&[frame(10, 9000)]),
            jpeg(&[frame(0, 20)]),
        ] {
            assert_eq!(clean_jpeg(&bad), Err(NotAPhoto), "{bad:?}");
        }
    }

    #[test]
    fn only_its_own_names() {
        assert!(is_name("0123456789abcdef0123456789abcdef.jpg"));
        for bad in ["../secret", "..%2f.jpg", "0123456789abcdef0123456789abcdef.png", "a.jpg"] {
            assert!(!is_name(bad), "{bad}");
        }
    }
}
