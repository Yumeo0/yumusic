//! Private communication with the parent benchmark runner. No network listener.
use std::{env, fs, path::PathBuf, time::Duration};
use tauri::{utils::config::AppDirectoriesOverride, AppHandle, Context, Manager};

const IDENTIFIER: &str = "dev.yumeo.yumusic.benchmark";

pub fn configure(mut context: Context) -> (Context, String) {
	if context.config().identifier != IDENTIFIER {
		return (context, String::new());
	}
	let root = PathBuf::from(env::var_os("YUMUSIC_BENCH_DIR").expect("Use bun run bench"));
	assert!(root.is_absolute());
	context.config_mut().app.app_directories_override = Some(AppDirectoriesOverride::Root(root));
	let options: serde_json::Value =
		serde_json::from_str(&env::var("YUMUSIC_BENCH_OPTIONS").unwrap()).unwrap();
	(
		context,
		format!("window.__YUMUSIC_BENCHMARK__ = {options};"),
	)
}

#[tauri::command]
pub async fn benchmark_report(
	app: AppHandle,
	result: Option<serde_json::Value>,
) -> Result<(), String> {
	if app.config().identifier != IDENTIFIER {
		return Err("Benchmark profile required".into());
	}
	let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
	if let Some(result) = result {
		fs::write(root.join("result.json"), result.to_string()).map_err(|e| e.to_string())?;
		app.exit(0);
		return Ok(());
	}
	// Keep the scenario running while the external sampler observes the process tree.
	fs::write(root.join("ready"), []).map_err(|e| e.to_string())?;
	let done = root.join("sampled");
	tokio::time::timeout(Duration::from_secs(150), async {
		while !done.exists() {
			tokio::time::sleep(Duration::from_millis(100)).await;
		}
	})
	.await
	.map_err(|_| "Resource sampler timed out".into())
}
