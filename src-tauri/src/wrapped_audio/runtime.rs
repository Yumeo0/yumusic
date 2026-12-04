use std::{
	io,
	path::{Path, PathBuf},
};

use charon_audio::CancelToken;

use super::{message, model_file, Model};

// CPU libraries from Microsoft's published wheels. Only the standalone C
// library is extracted. The wheel needs neither an interpreter nor an installer.
fn distribution() -> Option<(Model, &'static str)> {
	let (url, bytes, sha256, library) = match (std::env::consts::OS, std::env::consts::ARCH) {
		("windows", "x86_64") => (
			"https://files.pythonhosted.org/packages/9f/10/3d946d5d5f2cdcc3c8da36cae63190c516d16349edaffd944bda60ca4c3e/onnxruntime-1.28.0-cp311-cp311-win_amd64.whl",
			13_752_539, "0d650aeee29368414367b65529e90afe4bf1bab76254789063b8b2f7ea3013c8", "onnxruntime.dll",
		),
		("windows", "aarch64") => (
			"https://files.pythonhosted.org/packages/8f/74/1c440be7af1e026280b139caa1be5d11bd4dc368011ddbe8f5362b58e12f/onnxruntime-1.28.0-cp311-cp311-win_arm64.whl",
			13_449_940, "0faf85fb447a663c9cdadc39bd6b19bdf7bedded6699e45731b9b36c46fd993d", "onnxruntime.dll",
		),
		("linux", "x86_64") => (
			"https://files.pythonhosted.org/packages/f3/17/4e5ecd8764f87573c495d834ce79e61ecca47f7a01d1e444a606e570edcb/onnxruntime-1.28.0-cp311-cp311-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl",
			19_193_162, "a166b78ee04f3a37fa1ef82034b6a3ce96d9684e582d4d30b296de83e9998bb5", "libonnxruntime.so.1.28.0",
		),
		("linux", "aarch64") => (
			"https://files.pythonhosted.org/packages/ea/97/b7ce1bc8bb6048b5fe9129f55d6506dc19499068ef2e0a0af1ae3c8aa4e7/onnxruntime-1.28.0-cp311-cp311-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
			17_039_880, "8d66f9ceb29909c70839e4e4fb3435c7b490050d8f162bd5f3aba4ca01ee517f", "libonnxruntime.so.1.28.0",
		),
		("macos", "aarch64") => (
			"https://files.pythonhosted.org/packages/17/4d/5014667e2a3a77d6e1b74cc3d88948d06163b8e0a33a84c85073322b5dec/onnxruntime-1.28.0-cp311-cp311-macosx_14_0_arm64.whl",
			19_130_506, "f5c5daabd28aad610f83fdcf32acec8fb57e6adc6c6a39fe2a3c755db957b410", "libonnxruntime.1.28.0.dylib",
		),
		_ => return None,
	};
	Some((
		Model {
			file: "onnxruntime-1.28.whl",
			url,
			bytes,
			sha256,
		},
		library,
	))
}

pub(super) fn supported() -> bool {
	distribution().is_some()
}

pub(super) async fn library(root: &Path, cancel: &CancelToken) -> Result<PathBuf, String> {
	let (archive, name) =
		distribution().ok_or("Wrapped analysis is unavailable on this platform")?;
	let path = model_file(root, &archive, cancel).await?;
	let archive = std::fs::File::open(path).map_err(message)?;
	let mut wheel = zip::ZipArchive::new(archive).map_err(message)?;
	let mut entry = wheel
		.by_name(&format!("onnxruntime/capi/{name}"))
		.map_err(message)?;
	let mut library = tempfile::NamedTempFile::new_in(root).map_err(message)?;
	io::copy(&mut entry, &mut library).map_err(message)?;
	let path = root.join(name);
	library.persist(&path).map_err(message)?;
	Ok(path)
}
