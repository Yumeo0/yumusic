use std::{
	sync::{Arc, Mutex},
	time::{Duration, Instant},
};

use botguard::{BotGuard, Challenge};
use reqwest::{
	cookie::{CookieStore, Jar},
	redirect::Policy,
	RequestBuilder, Response, Url,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::{http_client, login_session, youtube_session};

#[cfg(target_os = "android")]
#[path = "po_token_android.rs"]
mod android;

#[cfg(not(target_os = "android"))]
const CONSENT_WINDOW: &str = "youtube-consent";
const PAGE: &str = "https://www.youtube.com/?hl=en";
const USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PoToken {
	token: String,
	context: Value,
	account_index: u64,
	cookie: String,
}

struct Session {
	minter: BotGuard,
	context: Value,
	account_index: u64,
	cookie: String,
	issued: Instant,
	ttl: Duration,
}

struct Cache {
	revision: u64,
	session: Option<Session>,
}

impl Cache {
	fn take(&mut self) -> (u64, Option<Session>) {
		let valid = self.session.take().filter(|s| s.issued.elapsed() < s.ttl);
		(self.revision, valid)
	}

	fn store(&mut self, revision: u64, session: Session) -> Result<(), String> {
		if self.revision != revision {
			return Err("YouTube session changed during playback attestation".into());
		}
		self.session = Some(session);
		Ok(())
	}

	fn clear(&mut self) {
		self.revision = self.revision.wrapping_add(1);
		self.session = None;
	}
}

// Serialize initialization and minting. Reset must also work during a network
// request, so the cache lock itself is never held across an await.
static MINT_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static CACHE: Mutex<Cache> = Mutex::new(Cache {
	revision: 0,
	session: None,
});

pub fn reset(app: &AppHandle) {
	CACHE.lock().unwrap().clear();
	#[cfg(target_os = "android")]
	android::close_consent(app);
	#[cfg(not(target_os = "android"))]
	if let Some(window) = app.get_webview_window(CONSENT_WINDOW) {
		let _ = window.destroy();
	}
}

#[tauri::command]
pub async fn mint_po_token(app: AppHandle, binding: String) -> Result<PoToken, String> {
	if binding.is_empty() || binding.len() > 1024 {
		return Err("Invalid PO token binding".into());
	}
	let _lock = MINT_LOCK.lock().await;
	let (revision, cached) = CACHE.lock().unwrap().take();
	// Only put a working VM back. Errors and timeouts discard the entire session.
	let (session, proof) = tokio::time::timeout(Duration::from_secs(35), async {
		let session = match cached {
			Some(session) => session,
			None => start_session(&app, revision).await?,
		};
		let proof = session.mint(binding).await?;
		Ok::<_, String>((session, proof))
	})
	.await
	.map_err(|_| "YouTube PO token minting timed out")??;
	CACHE.lock().unwrap().store(revision, session)?;
	Ok(proof)
}

async fn start_session(app: &AppHandle, revision: u64) -> Result<Session, String> {
	let cookie = match youtube_session::get_cookie(app.clone())? {
		Some(saved) => saved,
		None => browser_cookie(app)?,
	};
	create_session(&cookie, async |url| {
		if CACHE.lock().unwrap().revision != revision {
			return Err("YouTube session changed".into());
		}
		#[cfg(target_os = "android")]
		android::consent(url).await?;
		#[cfg(not(target_os = "android"))]
		consent(app, url).await?;
		browser_cookie(app)
	})
	.await
}

fn browser_cookie(app: &AppHandle) -> Result<String, String> {
	// A signed-out visitor can still have a consent choice in the shared store.
	let window = app
		.get_webview_window("main")
		.ok_or("Main window not found")?;
	let cookies = window
		.cookies_for_url(Url::parse(PAGE).unwrap())
		.map_err(|e| e.to_string())?;
	Ok(login_session::dedup_cookie_header(
		&cookies
			.iter()
			.map(|c| format!("{}={}", c.name(), c.value()))
			.collect::<Vec<_>>()
			.join("; "),
	))
}

fn is_consent(url: &Url) -> bool {
	url.scheme() == "https"
		&& url.port().is_none()
		&& matches!(
			url.host_str(),
			Some("consent.youtube.com" | "consent.google.com")
		)
}

#[cfg(not(target_os = "android"))]
async fn consent(app: &AppHandle, url: Url) -> Result<(), String> {
	// A user may still be reading the prompt after the playback timeout.
	if app.get_webview_window(CONSENT_WINDOW).is_none() {
		crate::session_window::session_window(app, CONSENT_WINDOW, url)
			.title("YouTube playback consent")
			.on_navigation(|url| is_consent(url) || login_session::is_youtube_page(url))
			.on_page_load(|view, payload| {
				if login_session::is_youtube_page(payload.url()) {
					let _ = view.close();
				}
			})
			.build()
			.map_err(|e| e.to_string())?;
	}
	while app.get_webview_window(CONSENT_WINDOW).is_some() {
		tokio::time::sleep(Duration::from_millis(250)).await;
	}
	Ok(())
}

impl Session {
	async fn mint(&self, binding: String) -> Result<PoToken, String> {
		let minter = self.minter.clone();
		let token = blocking(move || minter.mint(binding)).await?;
		if token.is_empty() {
			return Err("YouTube did not return a PO token".into());
		}
		Ok(PoToken {
			token,
			context: self.context.clone(),
			account_index: self.account_index,
			cookie: self.cookie.clone(),
		})
	}
}

// BotGuard dispatches work to its own QuickJS thread, but waits synchronously.
async fn blocking<T: Send + 'static>(
	job: impl FnOnce() -> Result<T, botguard::Error> + Send + 'static,
) -> Result<T, String> {
	tauri::async_runtime::spawn_blocking(job)
		.await
		.map_err(|e| e.to_string())?
		.map_err(|e| e.to_string())
}

async fn send(request: RequestBuilder, stage: &str) -> Result<Response, String> {
	request
		.send()
		.await
		.map_err(|e| format!("{stage}: {}", e.without_url()))
}

async fn read_body(response: Response, stage: &str) -> Result<String, String> {
	if !response.status().is_success() {
		return Err(format!("{stage}: HTTP {}", response.status()));
	}
	response
		.text()
		.await
		.map_err(|e| format!("{stage}: {}", e.without_url()))
}

fn seed_cookies(jar: &Jar, cookie: &str) {
	let page = Url::parse(PAGE).unwrap();
	for pair in cookie.split(';').map(str::trim).filter(|s| !s.is_empty()) {
		jar.add_cookie_str(
			&format!("{pair}; Domain=youtube.com; Path=/; Secure"),
			&page,
		);
	}
}

async fn create_session(
	cookie: &str,
	prompt: impl AsyncFnOnce(Url) -> Result<String, String>,
) -> Result<Session, String> {
	let page = Url::parse(PAGE).unwrap();
	let jar = Arc::new(Jar::default());
	seed_cookies(&jar, cookie);
	let client = http_client::builder()
		.await?
		.user_agent(USER_AGENT)
		.cookie_provider(jar.clone())
		.redirect(Policy::none())
		.timeout(Duration::from_secs(10))
		.build()
		.map_err(|e| e.to_string())?;
	let mut response = send(client.get(page.clone()), "YouTube challenge").await?;
	if response.status().is_redirection() {
		let url = response
			.headers()
			.get(reqwest::header::LOCATION)
			.and_then(|v| v.to_str().ok())
			.and_then(|location| page.join(location).ok())
			.filter(is_consent)
			.ok_or("Unexpected YouTube challenge redirect")?;
		seed_cookies(&jar, &prompt(url).await?);
		response = send(client.get(page.clone()), "YouTube challenge").await?;
	}
	let html = read_body(response, "YouTube challenge").await?;
	let (mut config, challenge) = parse_page(&html)?;
	let url = interpreter_url(&challenge.interpreter_url)?;
	let response = send(client.get(url), "YouTube challenge interpreter").await?;
	let interpreter = read_body(response, "YouTube challenge interpreter").await?;

	let minter = BotGuard::new();
	let vm = minter.clone();
	let yt_config = config.to_string();
	let snapshot = blocking(move || vm.snapshot(interpreter, challenge, Some(yt_config))).await?;
	let mut request = client.post(botguard::GENERATE_IT_URL);
	for (name, value) in botguard::GENERATE_IT_HEADERS {
		request = request.header(name, value);
	}
	let response = send(
		request.body(botguard::generate_it_request(&snapshot)),
		"YouTube attestation",
	)
	.await?;
	let body = read_body(response, "YouTube attestation").await?;
	// Upstream errors can include the raw response. Keep it out of IPC and logs.
	let integrity =
		botguard::parse_generate_it(&body).map_err(|_| "YouTube refused playback attestation")?;
	if integrity.token.is_empty() {
		return Err("YouTube returned an empty integrity token".into());
	}
	let issued = Instant::now();
	let vm = minter.clone();
	blocking(move || vm.install(integrity.token)).await?;

	let (context, account_index) = playback_context(&mut config);
	let cookie = jar
		.cookies(&page)
		.and_then(|v| v.to_str().ok().map(login_session::dedup_cookie_header))
		.unwrap_or_default();
	Ok(Session {
		minter,
		context,
		account_index,
		cookie,
		issued,
		ttl: integrity.ttl,
	})
}

fn playback_context(config: &mut Value) -> (Value, u64) {
	let mut context = config["INNERTUBE_CONTEXT"].take();
	context["client"]["userAgent"] = USER_AGENT.into();
	let index = &config["SESSION_INDEX"];
	let account_index = index
		.as_u64()
		.or_else(|| index.as_str()?.parse().ok())
		.unwrap_or(0);
	(context, account_index)
}

fn interpreter_url(raw: &str) -> Result<Url, String> {
	let url = Url::parse(PAGE)
		.unwrap()
		.join(raw)
		.map_err(|_| "Invalid challenge interpreter URL")?;
	if url.scheme() != "https"
		|| url.port().is_some()
		|| !url.username().is_empty()
		|| url.password().is_some()
		|| !matches!(
			url.host_str(),
			Some("www.youtube.com" | "www.google.com" | "www.gstatic.com")
		) {
		return Err("Unexpected challenge interpreter origin".into());
	}
	Ok(url)
}

fn parse_page(html: &str) -> Result<(Value, Challenge), String> {
	// The challenge is tied to this page's EVENT_ID. Parse the data arguments
	// only, without executing any of the surrounding page scripts.
	let config = html
		.split("ytcfg.set(")
		.skip(1)
		.filter_map(|arg| Value::deserialize(&mut serde_json::Deserializer::from_str(arg)).ok())
		.find(|cfg| {
			cfg["EVENT_ID"].as_str().is_some_and(|s| !s.is_empty())
				&& cfg["INNERTUBE_CONTEXT"]["client"]["visitorData"]
					.as_str()
					.is_some_and(|s| !s.is_empty())
		})
		.ok_or("YouTube did not return a visitor context and event ID")?;
	// ytAtN wraps the JSON response in a JS string with hex escapes.
	let challenge = html
		.split("window.ytAtN(")
		.skip(1)
		.find_map(|arg| {
			let mut data = Value::deserialize(&mut json5::Deserializer::from_str(arg)).ok()?;
			let response = match data.get_mut("R")?.take() {
				Value::String(json) => serde_json::from_str(&json).ok()?,
				value => value,
			};
			response.get("bgChallenge").map(Value::to_string)
		})
		.ok_or("YouTube did not return a BotGuard challenge")?;
	Ok((
		config,
		Challenge::parse(&challenge).map_err(|e| e.to_string())?,
	))
}

#[cfg(test)]
mod tests {
	use super::*;

	const CONFIG: &str = r#"ytcfg.set({"EVENT_ID":"event","SESSION_INDEX":"2","INNERTUBE_CONTEXT":{"client":{"visitorData":"visitor","userAgent":"server,gzip(gfe)"}}});"#;
	const CHALLENGE: &str = r#"window.ytAtN({'R':'\x7b\x22bgChallenge\x22:{"interpreterUrl":{"privateDoNotAccessOrElseTrustedResourceUrlWrappedValue":"\/\/www.google.com\/js\/test.js"},"program":"program","globalName":"vm"}}',});"#;

	#[test]
	fn reads_page_bound_challenge_and_returns_matching_playback_context() {
		let html = format!("ytcfg.set('key', 1); {CONFIG} window.ytAtN(); {CHALLENGE} otherJS();");
		let (mut config, challenge) = parse_page(&html).unwrap();
		assert_eq!(config["EVENT_ID"], "event");
		assert_eq!(
			challenge.interpreter_url,
			"https://www.google.com/js/test.js"
		);
		assert_eq!(challenge.program, "program");
		let (context, index) = playback_context(&mut config);
		assert_eq!(index, 2);
		assert_eq!(context["client"]["visitorData"], "visitor");
		assert_eq!(context["client"]["userAgent"], USER_AGENT);
	}

	#[test]
	fn rejects_missing_or_malformed_page_data() {
		assert!(parse_page(CHALLENGE).is_err());
		assert!(parse_page(CONFIG).is_err());
		assert!(parse_page(&format!("{CONFIG} window.ytAtN(42);")).is_err());
		let page = format!("{CONFIG}{CHALLENGE}");
		assert!(parse_page(&page.replace("visitorData", "unknown")).is_err());
		assert!(parse_page(&page.replace("EVENT_ID", "unknown")).is_err());
		assert!(parse_page(&page.replace("globalName", "unknown")).is_err());
	}

	#[test]
	fn limits_interpreter_and_consent_origins() {
		assert!(interpreter_url("/js/example.js").is_ok());
		assert!(interpreter_url("//www.gstatic.com/test.js").is_ok());
		for url in [
			"http://www.google.com/",
			"https://www.youtube.com.example.org/",
			"https://www.google.com:444/",
			"https://www.google.com@untrusted.example/",
			"data:text/javascript,test",
		] {
			assert!(interpreter_url(url).is_err());
		}
		assert!(is_consent(
			&Url::parse("https://consent.youtube.com/").unwrap()
		));
		assert!(!is_consent(
			&Url::parse("https://consent.google.com.example.org/").unwrap()
		));
	}

	#[test]
	fn youtube_cookies_rotate_without_leaking_to_interpreter_hosts() {
		let jar = Jar::default();
		let page = Url::parse(PAGE).unwrap();
		seed_cookies(&jar, "SID=saved; YSC=old");
		jar.add_cookie_str("YSC=current; Domain=.youtube.com; Path=/; Secure", &page);
		let header = jar.cookies(&page).unwrap();
		let cookie = header.to_str().unwrap();
		assert!(cookie.contains("SID=saved") && cookie.contains("YSC=current"));
		assert!(!cookie.contains("YSC=old"));
		assert!(jar
			.cookies(&Url::parse("https://www.google.com/").unwrap())
			.is_none());
	}

	#[test]
	fn cache_rejects_expired_sessions_and_mints_completed_after_reset() {
		let mut cache = Cache {
			revision: 0,
			session: None,
		};
		let session = |ttl| Session {
			minter: BotGuard::new(),
			context: Value::Null,
			account_index: 0,
			cookie: String::new(),
			issued: Instant::now(),
			ttl,
		};
		cache.store(0, session(Duration::ZERO)).unwrap();
		assert!(cache.take().1.is_none());
		cache.store(0, session(Duration::from_secs(60))).unwrap();
		let (revision, cached) = cache.take();
		cache.clear();
		assert!(cache.store(revision, cached.unwrap()).is_err());
		assert!(cache.take().1.is_none());
	}

	#[test]
	#[ignore = "uses the live YouTube guest session"]
	fn live_guest_minter() {
		tauri::async_runtime::block_on(async {
			let session = create_session("", async |_| Err("Consent required".into()))
				.await
				.unwrap();
			let a = session.mint("jNQXAC9IVRw".into()).await.unwrap();
			let b = session.mint("dQw4w9WgXcQ".into()).await.unwrap();
			assert!(!a.token.is_empty() && !b.token.is_empty() && a.token != b.token);
			assert!(a.context == b.context && a.cookie == b.cookie);
			assert!(a.context["client"]["userAgent"] == USER_AGENT);
			assert!(!a.cookie.is_empty());
		});
	}
}
