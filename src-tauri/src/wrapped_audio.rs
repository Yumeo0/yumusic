use std::{
	collections::HashMap,
	io::{Read, Write},
	path::{Path, PathBuf},
	sync::{Mutex, OnceLock},
	time::Duration,
};

use charon_audio::{AudioBuffer, CancelToken, Control, Separator, SeparatorConfig};
use ort::{session::Session, value::Tensor};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{
	ipc::{InvokeBody, Request},
	AppHandle, Manager,
};

mod runtime;
mod structure;

const SAMPLE_RATE: usize = 44_100;
const MAX_SAMPLES: usize = SAMPLE_RATE * 60 * 8;
const STEMS: [&str; 4] = ["bass", "drums", "other", "vocals"];
const MAX_THREADS: usize = 6;

struct Model {
	file: &'static str,
	url: &'static str,
	bytes: usize,
	sha256: &'static str,
}

const DEMUCS: Model = Model {
	file: "htdemucs.onnx",
	url: "https://huggingface.co/StemSplitio/htdemucs-onnx/resolve/d54ed9eb60e258ea82131c6ee14578628816456a/htdemucs.onnx",
	bytes: 316_446_953,
	sha256: "68d0bf16428ef66e692cdff8a9ccf28f1ef3f69440d57e58605a4cc55fcc5e74",
};
const HARMONIX: Model = Model {
	file: "harmonix-fold0.onnx",
	url: "https://huggingface.co/zukky/allinone-DLL-ONNX/resolve/1299c10d828ff1a53c137ed7cb588c0e3852a340/harmonix-fold0.onnx",
	bytes: 3_469_940,
	sha256: "e6cc7c465f38b60070e0532446c6dd74d6b57ee85f31f421ab8a3d8359706d00",
};

static ANALYZER: Mutex<Option<Analyzer>> = Mutex::new(None);
static RUNTIME_READY: OnceLock<()> = OnceLock::new();
static ANALYSIS_QUEUE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static JOBS: OnceLock<Mutex<HashMap<String, CancelToken>>> = OnceLock::new();

fn jobs() -> &'static Mutex<HashMap<String, CancelToken>> {
	JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[tauri::command]
pub fn wrapped_audio_supported() -> bool {
	runtime::supported()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Highlight {
	start_ms: usize,
	end_ms: usize,
	duration_ms: usize,
	label: &'static str,
}

#[tauri::command]
pub async fn analyze_wrapped_audio(
	app: AppHandle,
	request: Request<'_>,
) -> Result<Option<Highlight>, String> {
	let InvokeBody::Raw(audio) = request.body() else {
		return Err("Expected binary stereo PCM".into());
	};
	if audio.len() < SAMPLE_RATE * 4 || audio.len() > MAX_SAMPLES * 4 || audio.len() % 4 != 0 {
		return Err("Unsupported Wrapped audio length".into());
	}
	let job = request
		.headers()
		.get("x-wrapped-analysis-id")
		.and_then(|id| id.to_str().ok())
		.filter(|id| id.len() == 36)
		.ok_or("Missing Wrapped analysis ID")?
		.to_owned();
	let audio = audio.clone();
	let cancel = CancelToken::new();
	jobs()
		.lock()
		.map_err(message)?
		.insert(job.clone(), cancel.clone());
	let result = analyze(&app, audio, &cancel).await;
	jobs().lock().map_err(message)?.remove(&job);
	result
}

#[tauri::command]
pub fn cancel_wrapped_audio(job: String) {
	if let Ok(jobs) = jobs().lock() {
		if let Some(cancel) = jobs.get(&job) {
			cancel.cancel();
		}
	}
}

async fn analyze(
	app: &AppHandle,
	bytes: Vec<u8>,
	cancel: &CancelToken,
) -> Result<Option<Highlight>, String> {
	let queue = ANALYSIS_QUEUE.lock().await;
	check_cancel(cancel)?;
	let loaded = ANALYZER.lock().map_err(message)?.is_some();
	let models = if loaded {
		None
	} else {
		let root = app
			.path()
			.app_cache_dir()
			.map_err(message)?
			.join("wrapped-models");
		std::fs::create_dir_all(&root).map_err(message)?;
		let runtime = if RUNTIME_READY.get().is_none() {
			Some(runtime::library(&root, cancel).await?)
		} else {
			None
		};
		Some((
			runtime,
			model_file(&root, &DEMUCS, cancel).await?,
			model_file(&root, &HARMONIX, cancel).await?,
		))
	};
	let cancel = cancel.clone();
	let result = tauri::async_runtime::spawn_blocking(move || {
		check_cancel(&cancel)?;
		let mut analyzer = ANALYZER.lock().map_err(message)?;
		if let Some((runtime, demucs, harmonix)) = models {
			if let Some(runtime) = runtime {
				ort::init_from(runtime).map_err(message)?.commit();
				let _ = RUNTIME_READY.set(());
			}
			*analyzer = Some(Analyzer::load(&demucs, &harmonix)?);
		}
		analyzer
			.as_mut()
			.ok_or("Wrapped analyzer is unavailable")?
			.infer(&bytes, &cancel)
	})
	.await
	.map_err(message)?;
	drop(queue);
	result
}

async fn model_file(root: &Path, model: &Model, cancel: &CancelToken) -> Result<PathBuf, String> {
	let path = root.join(model.file);
	if let Ok(mut file) = std::fs::File::open(&path) {
		if file.metadata().map_err(message)?.len() == model.bytes as u64 {
			let mut digest = Sha256::new();
			let mut buffer = vec![0; 128 * 1024];
			loop {
				check_cancel(cancel)?;
				let count = file.read(&mut buffer).map_err(message)?;
				if count == 0 {
					break;
				}
				digest.update(&buffer[..count]);
			}
			if format!("{:x}", digest.finalize()) == model.sha256 {
				return Ok(path);
			}
		}
	}
	let mut response = reqwest::Client::builder()
		.timeout(Duration::from_secs(180))
		.build()
		.map_err(message)?
		.get(model.url)
		.send()
		.await
		.map_err(message)?
		.error_for_status()
		.map_err(message)?;
	let mut download = tempfile::NamedTempFile::new_in(root).map_err(message)?;
	let mut digest = Sha256::new();
	let mut size = 0;
	while let Some(chunk) = response.chunk().await.map_err(message)? {
		check_cancel(cancel)?;
		size += chunk.len();
		if size > model.bytes {
			return Err("Unexpected Wrapped model size".into());
		}
		digest.update(&chunk);
		download.write_all(&chunk).map_err(message)?;
	}
	if size != model.bytes || format!("{:x}", digest.finalize()) != model.sha256 {
		return Err("Wrapped model checksum mismatch".into());
	}
	download.persist(&path).map_err(message)?;
	Ok(path)
}

struct Analyzer {
	separation: Separator,
	structure: Session,
}

impl Analyzer {
	fn load(demucs: &Path, harmonix: &Path) -> Result<Self, String> {
		let threads = std::thread::available_parallelism().map_or(2, |n| n.get().min(MAX_THREADS));
		let mut config = SeparatorConfig::htdemucs(demucs);
		config.model.onnx.intra_threads = Some(threads);
		let separation = Separator::new(config).map_err(message)?;
		let structure = Session::builder()
			.map_err(message)?
			.with_intra_threads(threads)
			.map_err(message)?
			.commit_from_file(harmonix)
			.map_err(message)?;
		Ok(Self {
			separation,
			structure,
		})
	}

	fn infer(&mut self, audio: &[u8], cancel: &CancelToken) -> Result<Option<Highlight>, String> {
		let samples = audio.len() / 4;
		let pcm = ndarray::Array2::from_shape_fn((2, samples), |(channel, sample)| {
			let offset = sample * 4 + channel * 2;
			f32::from(i16::from_le_bytes([audio[offset], audio[offset + 1]])) / 32768.0
		});
		let stems = self
			.separation
			.separate_with(
				&AudioBuffer::new(pcm, SAMPLE_RATE as u32),
				&Control::new().with_cancel(cancel.clone()),
			)
			.map_err(message)?;
		let frames = samples.div_ceil(structure::HOP);
		let mut boundaries = Vec::with_capacity(frames);
		let mut labels = Vec::with_capacity(frames);
		// Inference windows overlap so each result has context on either side.
		const WINDOW: usize = 6_000;
		const CONTEXT: usize = 1_200;
		for start in (0..frames).step_by(WINDOW) {
			check_cancel(cancel)?;
			let end = (start + WINDOW).min(frames);
			let from = start.saturating_sub(CONTEXT);
			let to = (end + CONTEXT).min(frames);
			let length = to - from;
			let mut features = Vec::with_capacity(4 * length * structure::BANDS);
			for name in STEMS {
				let stem = stems.get(name).ok_or("A Demucs stem is missing")?;
				structure::spectrogram(stem, from..to, &mut features);
			}
			let input = Tensor::from_array(([1, 4, length, structure::BANDS], features))
				.map_err(message)?;
			let output = self
				.structure
				.run(ort::inputs!["spec" => input])
				.map_err(message)?;
			let (_, boundary) = output["logits_section"]
				.try_extract_tensor::<f32>()
				.map_err(message)?;
			let (_, function) = output["logits_function"]
				.try_extract_tensor::<f32>()
				.map_err(message)?;
			if boundary.len() != length || function.len() != length * structure::LABELS.len() {
				return Err("Unexpected Harmonix output shape".into());
			}
			for i in start - from..end - from {
				boundaries.push(boundary[i]);
				labels.push(std::array::from_fn(|label| function[label * length + i]));
			}
		}
		check_cancel(cancel)?;
		let duration_ms = samples * 1000 / SAMPLE_RATE;
		Ok(Some(
			structure::highlight(&boundaries, &labels, duration_ms).unwrap_or(Highlight {
				start_ms: 0,
				end_ms: duration_ms,
				duration_ms,
				label: "start",
			}),
		))
	}
}

fn check_cancel(cancel: &CancelToken) -> Result<(), String> {
	if cancel.is_cancelled() {
		Err("Wrapped analysis was cancelled".into())
	} else {
		Ok(())
	}
}

fn message(error: impl std::fmt::Display) -> String {
	error.to_string()
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	#[ignore = "requires the pinned ONNX runtime and both model files"]
	fn runs_both_models_on_audio() {
		let root =
			PathBuf::from(std::env::var_os("YUMUSIC_WRAPPED_MODEL_DIR").expect("model directory"));
		ort::init_from(
			root.join(std::env::var("YUMUSIC_WRAPPED_ORT_LIBRARY").expect("runtime library")),
		)
		.unwrap()
		.commit();
		let mut analyzer =
			Analyzer::load(&root.join(DEMUCS.file), &root.join(HARMONIX.file)).unwrap();
		let audio = if let Some(path) = std::env::var_os("YUMUSIC_WRAPPED_PCM") {
			std::fs::read(path).unwrap()
		} else {
			let mut audio = Vec::new();
			for i in 0..SAMPLE_RATE * 12 {
				let time = i as f32 / SAMPLE_RATE as f32;
				let sample = ((time * 220.0 * std::f32::consts::TAU).sin() * 4000.0) as i16;
				audio.extend_from_slice(&sample.to_le_bytes());
				audio.extend_from_slice(&sample.to_le_bytes());
			}
			audio
		};
		let began = std::time::Instant::now();
		let highlight = analyzer
			.infer(&audio, &CancelToken::new())
			.unwrap()
			.unwrap();
		eprintln!(
			"{} {}..{} ms in {:?}",
			highlight.label,
			highlight.start_ms,
			highlight.end_ms,
			began.elapsed()
		);
		assert_eq!(highlight.duration_ms, audio.len() / 4 * 1000 / SAMPLE_RATE);
		assert!(highlight.start_ms < highlight.end_ms && highlight.end_ms <= highlight.duration_ms);
	}
}
