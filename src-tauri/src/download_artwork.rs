//! A single durable copy of each downloaded cover, shared by albums, playlists
//! and tracks. The image proxy can read it before the UI hydrates its download index.
use crate::downloads::{operation_id, DOWNLOADS_DIR};
use crate::proxy::artwork;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{http::Response, State, Url};

const MAX_COVER_BYTES: usize = 4 * 1024 * 1024;
const ORPHAN_AGE: Duration = Duration::from_secs(24 * 60 * 60);

pub struct ArtworkStore {
	dir: PathBuf,
}

// Match the size rewrites in proxiedImageUrl. Google artwork carries the size
// after '=', while YouTube video frames use different file names for each size.
fn key(url: &Url) -> Option<String> {
	let host = url.host_str()?;
	if url.scheme() != "https"
		|| !artwork::is_artwork_host(host)
		|| !url.username().is_empty()
		|| url.password().is_some()
		|| url.port().is_some()
	{
		return None;
	}
	let mut path = url.path();
	if host.ends_with("ytimg.com") {
		if let Some((parent, file)) = path.rsplit_once('/') {
			let frame = file.split('.').next()?;
			if (parent.starts_with("/vi/") || parent.starts_with("/vi_webp/"))
				&& matches!(
					frame,
					"mqdefault" | "hqdefault" | "sddefault" | "maxresdefault" | "hq720"
				) {
				path = parent;
			}
		}
	} else if let Some((original, _)) = path.split_once('=') {
		path = original;
	}
	if path.len() <= 1 {
		return None;
	}
	Some(format!(
		"{:x}.cover",
		Sha256::digest(format!("{host}{path}"))
	))
}

// Check the raster signature both on write and after restarting.
fn mime(data: &[u8]) -> Option<&'static str> {
	if data.len() > MAX_COVER_BYTES {
		return None;
	}
	match data {
		[0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
		[0x89, b'P', b'N', b'G', 13, 10, 26, 10, ..] => Some("image/png"),
		[b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
		[b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
		_ if data.get(4..12) == Some(b"ftypavif") => Some("image/avif"),
		_ => None,
	}
}

impl ArtworkStore {
	pub fn new(data: PathBuf) -> Self {
		Self {
			dir: data.join(DOWNLOADS_DIR).join("artwork"),
		}
	}

	pub fn load(&self, target: &str) -> Option<Response<bytes::Bytes>> {
		let file = self.dir.join(key(&Url::parse(target).ok()?)?);
		let bytes = fs::read(&file).ok()?;
		let Some(content_type) = mime(&bytes) else {
			// Let the next online repair replace damaged files.
			let _ = fs::remove_file(file);
			return None;
		};
		Response::builder()
			.header("content-type", content_type)
			.body(bytes.into())
			.ok()
	}

	pub(crate) async fn sync(&self, urls: Vec<String>, reconcile: bool) -> Result<(), String> {
		let mut keep = HashSet::new();
		let mut failures = 0;
		for raw in urls {
			let Ok(url) = Url::parse(&raw) else { continue };
			let Some(name) = key(&url) else { continue };
			if !keep.insert(name.clone()) || self.dir.join(&name).is_file() {
				continue;
			}
			match artwork::download(&url).await {
				Ok(data) => {
					failures = 0;
					if let Some(data) = data {
						self.save(&name, &data).map_err(|error| error.to_string())?;
					}
				}
				Err(error) => {
					// Skip a failed image, but don't try thousands of URLs if the
					// network disappears in the middle of a library repair.
					failures += 1;
					if failures >= 3 {
						return Err(error);
					}
				}
			}
		}
		if reconcile {
			self.prune(&keep);
		}
		Ok(())
	}

	fn save(&self, name: &str, data: &[u8]) -> std::io::Result<()> {
		if mime(data).is_none() {
			return Ok(());
		}
		fs::create_dir_all(&self.dir)?;
		let temp = self.dir.join(format!("{}.part", operation_id()));
		let result = fs::write(&temp, data).and_then(|_| fs::rename(&temp, self.dir.join(name)));
		if result.is_err() {
			let _ = fs::remove_file(temp);
		}
		result
	}

	// A second window or an unfinished audio transfer may still be using a new cover.
	fn prune(&self, keep: &HashSet<String>) {
		let Ok(files) = fs::read_dir(&self.dir) else {
			return;
		};
		for file in files.flatten() {
			let name = file.file_name();
			let Some(name) = name.to_str() else { continue };
			if !(name.ends_with(".cover") || name.ends_with(".part")) || keep.contains(name) {
				continue;
			}
			if file
				.metadata()
				.and_then(|m| m.modified())
				.ok()
				.and_then(|m| m.elapsed().ok())
				.is_some_and(|age| age > ORPHAN_AGE)
			{
				let _ = fs::remove_file(file.path());
			}
		}
	}
}

/// Only a full startup snapshot may prune unused covers. Individual downloads
/// and playlist refreshes simply fill in missing files.
#[tauri::command]
pub async fn download_artwork(
	store: State<'_, ArtworkStore>,
	urls: Vec<String>,
	reconcile: bool,
) -> Result<(), String> {
	store.sync(urls, reconcile).await
}

#[cfg(all(test, desktop))]
mod tests {
	use super::*;

	#[test]
	fn keys_share_sizes_but_separate_artists_and_video_frames() {
		let id = |raw| key(&Url::parse(raw).unwrap());
		let album = id("https://lh3.googleusercontent.com/album=s128");
		assert!(album.is_some());
		assert_eq!(
			album,
			id("https://lh3.googleusercontent.com/album=w1024-h1024-l90-rj")
		);
		assert_ne!(album, id("https://lh3.googleusercontent.com/other=s128"));
		assert_ne!(
			id("https://i.ytimg.com/vi/abc/1.jpg"),
			id("https://i.ytimg.com/vi/abc/mqdefault.jpg")
		);
		assert!(id("https://notytimg.com/vi/abc/1.jpg").is_none());
		assert!(id("https://i.ytimg.com@other.example/art").is_none());
		assert!(id("http://i.ytimg.com/art").is_none());
		assert!(id("file:///cover").is_none());
	}

	#[test]
	fn rejects_non_images_and_prunes_only_old_unused_files() {
		let root = tempfile::tempdir().unwrap();
		let covers = ArtworkStore::new(root.path().to_owned());
		let name = |path| {
			key(&Url::parse(&format!("https://lh3.googleusercontent.com/{path}")).unwrap()).unwrap()
		};
		covers
			.save(&name("broken"), b"<html>not an image</html>")
			.unwrap();
		assert!(!covers.dir.join(name("broken")).exists());
		for path in ["shared", "orphan", "pending"] {
			covers
				.save(&name(path), b"\xff\xd8\xfftest\xff\xd9")
				.unwrap();
			if path != "pending" {
				fs::File::options()
					.write(true)
					.open(covers.dir.join(name(path)))
					.unwrap()
					.set_modified(std::time::SystemTime::now() - ORPHAN_AGE * 2)
					.unwrap();
			}
		}
		covers.prune(&HashSet::from([name("shared")]));
		assert!(covers.dir.join(name("shared")).exists());
		assert!(covers.dir.join(name("pending")).exists());
		assert!(!covers.dir.join(name("orphan")).exists());
	}
}
