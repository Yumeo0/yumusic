use base64::Engine;
use std::time::Duration;

use crate::download_artwork::ArtworkStore;
use serde_json::Value;
use tauri::http::{HeaderMap, HeaderName, HeaderValue, Method, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};
use tokio::sync::OnceCell;

#[path = "proxy_artwork.rs"]
pub(crate) mod artwork;

const ALLOWED_HEADERS: &str = "Origin, X-Requested-With, Content-Type, Accept, Authorization, x-goog-visitor-id, x-goog-api-key, x-origin, x-youtube-client-version, x-youtube-client-name, x-goog-api-format-version, x-goog-authuser, x-user-agent, Accept-Language, X-Goog-FieldMask, Range, Referer, Cookie, X-Proxy-Headers, X-Proxy-Body, X-Proxy-Media-Fallback";

const PRIMARY_CONNECT_TIMEOUT: Duration = Duration::from_millis(350);

async fn client(host: &str, has_fallback: bool) -> Result<&'static reqwest::Client, String> {
	static CLIENT: OnceCell<reqwest::Client> = OnceCell::const_new();
	static MEDIA_CLIENT: OnceCell<reqwest::Client> = OnceCell::const_new();
	static PRIMARY_MEDIA_CLIENT: OnceCell<reqwest::Client> = OnceCell::const_new();
	let media = host.ends_with(".googlevideo.com");
	let pool = match (media, has_fallback) {
		(true, true) => &PRIMARY_MEDIA_CLIENT,
		(true, false) => &MEDIA_CLIENT,
		_ => &CLIENT,
	};
	pool.get_or_try_init(|| async {
		let mut builder = super::http_client::builder().await?;
		if media {
			// Only shorten DNS/TCP/TLS setup when SABR has another endpoint.
			// A connected server still gets the full time to send audio.
			builder = builder
				.connect_timeout(if has_fallback {
					PRIMARY_CONNECT_TIMEOUT
				} else {
					Duration::from_secs(5)
				})
				.read_timeout(Duration::from_secs(10));
		}
		builder
			.pool_max_idle_per_host(2)
			.pool_idle_timeout(Duration::from_secs(30))
			.build()
			.map_err(|e| e.to_string())
	})
	.await
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn https_client_initializes_without_panicking() {
		// A providerless TLS backend compiles but panics on the first proxy request.
		tauri::async_runtime::block_on(client("www.youtube.com", false))
			.expect("proxy HTTP client");
	}

	#[test]
	fn stalled_primary_handshake_signals_immediate_fallback_without_leaking_the_url() {
		tauri::async_runtime::block_on(async {
			let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
			let address = listener.local_addr().unwrap();
			let request = client("rr4.googlevideo.com", true)
				.await
				.unwrap()
				.post(format!("https://{address}/videoplayback?sig=private"));
			let response =
				tokio::time::timeout(Duration::from_secs(2), send_primary_media(request))
					.await
					.expect("a primary with a backup must not wait five seconds")
					.unwrap();
			assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
			assert_eq!(response.headers()["x-proxy-connect-error"], "1");
			assert!(response.body().is_empty());
		});
	}

	#[test]
	fn a_connected_primary_can_take_longer_than_the_connect_timeout_to_send_audio() {
		use tokio::io::{AsyncReadExt, AsyncWriteExt};
		tauri::async_runtime::block_on(async {
			let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
			let address = listener.local_addr().unwrap();
			let server = tokio::spawn(async move {
				let (mut socket, _) = listener.accept().await.unwrap();
				let mut buffer = Vec::new();
				while !buffer.ends_with(b"\r\n\r\n") {
					buffer.push(socket.read_u8().await.unwrap());
				}
				tokio::time::sleep(PRIMARY_CONNECT_TIMEOUT + Duration::from_millis(100)).await;
				socket
					.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\naudio")
					.await
					.unwrap();
			});
			let request = client("rr4.googlevideo.com", true)
				.await
				.unwrap()
				.post(format!("http://{address}/videoplayback"));
			let response = send_primary_media(request).await.unwrap();
			assert_eq!(response.status(), StatusCode::OK);
			assert_eq!(&response.body()[..], b"audio");
			server.await.unwrap();
		});
	}

	#[test]
	fn stalled_media_connection_times_out_before_playback_and_redacts_the_query() {
		tauri::async_runtime::block_on(async {
			// The listening socket completes TCP but never answers the TLS handshake.
			let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
			let address = listener.local_addr().unwrap();
			let request = client("rr4.googlevideo.com", false)
				.await
				.unwrap()
				.post(format!("https://{address}/videoplayback?sig=private"));
			let error = tokio::time::timeout(Duration::from_secs(8), request.send())
				.await
				.expect("a stalled media connection should leave time for fallback")
				.unwrap_err();
			assert!(error.is_timeout());
			let message = upstream_error(error);
			assert!(message.contains("127.0.0.1"));
			assert!(!message.contains("private"));
		});
	}

	#[test]
	fn proxy_errors_remain_readable_across_origins() {
		for (uri, headers) in [
			("http://proxy.localhost/iframe_api", "{}"),
			(
				"http://proxy.localhost/iframe_api?__host=www.youtube.com",
				"invalid json",
			),
		] {
			let request = Request::builder()
				.uri(uri)
				.header("origin", "http://localhost:5173")
				.header("x-proxy-headers", headers)
				.body(Vec::new())
				.unwrap();
			let response = tauri::async_runtime::block_on(process_with_cors(request, None));
			assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
			assert_eq!(
				response.headers()["access-control-allow-origin"],
				"http://localhost:5173"
			);
			assert_eq!(
				response.headers()["access-control-allow-credentials"],
				"true"
			);
			assert!(!response.body().is_empty());
		}
	}

	#[test]
	fn proxy_preflight_allows_the_frontend_headers() {
		let request = Request::builder()
			.method(Method::OPTIONS)
			.uri("http://proxy.localhost/iframe_api?__host=www.youtube.com")
			.header("origin", "http://localhost:5173")
			.body(Vec::new())
			.unwrap();
		let response = tauri::async_runtime::block_on(process_with_cors(request, None));
		assert_eq!(response.status(), StatusCode::OK);
		assert_eq!(
			response.headers()["access-control-allow-origin"],
			"http://localhost:5173"
		);
		let allowed = response.headers()["access-control-allow-headers"]
			.to_str()
			.unwrap();
		assert!(allowed.contains("X-Proxy-Headers"));
		assert!(allowed.contains("X-Proxy-Media-Fallback"));
		assert!(response.headers()["access-control-expose-headers"]
			.to_str()
			.unwrap()
			.contains("X-Proxy-Connect-Error"));
	}

	#[test]
	#[ignore = "requires a live YouTube connection"]
	fn youtube_player_bootstrap_smoke_test() {
		let request = Request::builder()
			.uri("http://proxy.localhost/iframe_api?__host=www.youtube.com")
			.header("origin", "http://localhost:5173")
			.body(Vec::new())
			.unwrap();
		let response = tauri::async_runtime::block_on(process_with_cors(request, None));
		assert_eq!(
			response.status(),
			StatusCode::OK,
			"{}",
			String::from_utf8_lossy(response.body())
		);
		assert_eq!(
			response.headers()["access-control-allow-origin"],
			"http://localhost:5173"
		);
		assert!(String::from_utf8_lossy(response.body()).contains("YT"));
	}
}

pub fn handle<R: Runtime>(
	ctx: UriSchemeContext<'_, R>,
	request: Request<Vec<u8>>,
	responder: UriSchemeResponder,
) {
	let app = ctx.app_handle().clone();
	tauri::async_runtime::spawn(async move {
		let store = app.try_state::<ArtworkStore>();
		let response = process_with_cors(request, store.as_deref()).await;
		responder.respond(response);
	});
}

async fn process_with_cors(
	request: Request<Vec<u8>>,
	store: Option<&ArtworkStore>,
) -> Response<Vec<u8>> {
	let origin = request
		.headers()
		.get("origin")
		.and_then(|value| value.to_str().ok())
		.unwrap_or_default()
		.to_owned();
	let mut response = process(request, store).await.unwrap_or_else(|error| {
		log::warn!("Proxy request failed: {error}");
		internal_error(error)
	});
	// Without CORS on errors, the browser hides them as "Failed to fetch".
	apply_cors(&mut response, &origin);
	response
}

fn internal_error(message: String) -> Response<Vec<u8>> {
	Response::builder()
		.status(StatusCode::INTERNAL_SERVER_ERROR)
		.body(message.into_bytes())
		.unwrap_or_else(|_| Response::new(b"Internal Server Error".to_vec()))
}

fn apply_cors(response: &mut Response<Vec<u8>>, origin: &str) {
	let headers = response.headers_mut();
	if !origin.is_empty() {
		if let Ok(value) = HeaderValue::from_str(origin) {
			headers.insert("access-control-allow-origin", value);
		}
	}
	headers.insert(
		"access-control-allow-headers",
		HeaderValue::from_static(ALLOWED_HEADERS),
	);
	// Expose upload session IDs and ListenBrainz rate limits to the WebView.
	headers.insert(
		"access-control-expose-headers",
		HeaderValue::from_static(concat!(
			"X-Goog-Upload-Id, X-Guploader-Uploadid, ",
			"X-RateLimit-Remaining, X-RateLimit-Reset-In, Retry-After, X-Proxy-Connect-Error"
		)),
	);
	headers.insert(
		"access-control-allow-methods",
		HeaderValue::from_static("GET, POST, OPTIONS"),
	);
	headers.insert(
		"access-control-allow-credentials",
		HeaderValue::from_static("true"),
	);
	headers.insert("access-control-max-age", HeaderValue::from_static("86400"));
}

fn percent_decode(input: &str) -> String {
	let bytes = input.as_bytes();
	let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
	let mut i = 0;
	while i < bytes.len() {
		match bytes[i] {
			b'+' => {
				out.push(b' ');
				i += 1;
			}
			b'%' if i + 2 < bytes.len() => {
				let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
				match u8::from_str_radix(hex, 16) {
					Ok(byte) => {
						out.push(byte);
						i += 3;
					}
					Err(_) => {
						out.push(b'%');
						i += 1;
					}
				}
			}
			byte => {
				out.push(byte);
				i += 1;
			}
		}
	}
	String::from_utf8_lossy(&out).into_owned()
}

async fn process(
	request: Request<Vec<u8>>,
	store: Option<&ArtworkStore>,
) -> Result<Response<Vec<u8>>, String> {
	if request.method() == Method::OPTIONS {
		return Ok(Response::new(Vec::new()));
	}

	let url = tauri::Url::parse(&request.uri().to_string()).map_err(|e| e.to_string())?;
	let raw_query = url.query().unwrap_or_default();

	let mut host: Option<String> = None;
	let mut headers_json: Option<String> = None;
	let mut kept: Vec<&str> = Vec::new();
	for pair in raw_query.split('&').filter(|pair| !pair.is_empty()) {
		let (key, value) = match pair.split_once('=') {
			Some((key, value)) => (key, Some(value)),
			None => (pair, None),
		};
		match key {
			"__host" => host = value.map(percent_decode),
			"__headers" => headers_json = value.map(percent_decode),
			_ => kept.push(pair),
		}
	}

	let host = host.ok_or("missing __host parameter")?;
	let mut target = format!("https://{}{}", host, url.path());
	if !kept.is_empty() {
		target.push('?');
		target.push_str(&kept.join("&"));
	}

	let response = if host.ends_with(".googlevideo.com")
		&& request.method() == Method::POST
		&& url.path() == "/videoplayback"
		&& request.headers().contains_key("x-proxy-media-fallback")
	{
		let upstream = prepare_upstream(&request, &target, &host, headers_json, true).await?;
		send_primary_media(upstream()).await?
	} else {
		artwork::serve(&request, &host, &target, store, async || {
			prepare_upstream(&request, &target, &host, headers_json, false).await
		})
		.await?
	};
	Ok(response.map(|body| body.to_vec()))
}

async fn send_primary_media(
	request: reqwest::RequestBuilder,
) -> Result<Response<bytes::Bytes>, String> {
	match request.send().await {
		Ok(response) => read_upstream(response).await,
		// No POST was sent. Let SABR try the advertised backup immediately.
		// Upstream HTTP errors and stalled reads retain normal retry handling.
		Err(error) if error.is_connect() => {
			log::debug!("Trying alternate media host: {}", upstream_error(error));
			Response::builder()
				.status(StatusCode::BAD_GATEWAY)
				.header("X-Proxy-Connect-Error", "1")
				.body(bytes::Bytes::new())
				.map_err(|e| e.to_string())
		}
		Err(error) => Err(upstream_error(error)),
	}
}

async fn prepare_upstream<'a>(
	request: &Request<Vec<u8>>,
	target: &'a str,
	host: &str,
	headers_json: Option<String>,
	has_fallback: bool,
) -> Result<impl Fn() -> reqwest::RequestBuilder + 'a, String> {
	let mut upstream_headers = HeaderMap::new();
	let headers_source = headers_json.or_else(|| {
		request
			.headers()
			.get("x-proxy-headers")
			.and_then(|value| value.to_str().ok())
			.map(String::from)
	});
	if let Some(source) = headers_source {
		let parsed: Value = serde_json::from_str(&source).map_err(|e| e.to_string())?;
		if let Value::Object(map) = parsed {
			for (key, value) in map {
				let Some(value) = value.as_str() else {
					continue;
				};
				if let (Ok(name), Ok(header_value)) = (
					HeaderName::from_bytes(key.as_bytes()),
					HeaderValue::from_str(value),
				) {
					upstream_headers.insert(name, header_value);
				}
			}
		}
	}

	if let Some(range) = request.headers().get("range") {
		upstream_headers.insert("range", range.clone());
	}
	for name in ["if-none-match", "if-modified-since"] {
		if let Some(value) = request.headers().get(name) {
			upstream_headers.insert(HeaderName::from_static(name), value.clone());
		}
	}
	if !upstream_headers.contains_key("user-agent") {
		if let Some(agent) = request.headers().get("user-agent") {
			upstream_headers.insert("user-agent", agent.clone());
		}
	}
	if host == "youtube.com" || host.ends_with(".youtube.com") || host.ends_with(".googlevideo.com")
	{
		upstream_headers.insert(
			"origin",
			HeaderValue::from_static("https://www.youtube.com"),
		);
		upstream_headers.insert(
			"referer",
			HeaderValue::from_static("https://www.youtube.com/"),
		);
	}
	upstream_headers.remove("host");
	if let Some(auth) = request.headers().get("authorization") {
		upstream_headers.insert("authorization", auth.clone());
	}

	// Android's WebView API (shouldInterceptRequest) does not expose request
	// bodies to custom protocol handlers, so wry always hands us an empty body
	// there. The frontend works around this by sending the body base64-encoded
	// in the X-Proxy-Body header; fall back to it when the body is empty.
	let body = if request.body().is_empty() {
		request
			.headers()
			.get("x-proxy-body")
			.and_then(|value| {
				base64::engine::general_purpose::STANDARD
					.decode(value.as_bytes())
					.ok()
			})
			.map(bytes::Bytes::from)
			.unwrap_or_default()
	} else {
		bytes::Bytes::copy_from_slice(request.body())
	};

	let method = request.method().clone();
	let client = client(host, has_fallback).await?;
	Ok(move || {
		let request = client
			.request(method.clone(), target)
			.headers(upstream_headers.clone());
		if body.is_empty() {
			request
		} else {
			request.body(body.clone())
		}
	})
}

fn upstream_error(error: reqwest::Error) -> String {
	// Both the log and the WebView receive this message. Signed playback
	// URLs contain the listener's IP address and temporary credentials.
	let host = error
		.url()
		.and_then(|url| url.host_str())
		.unwrap_or("unknown host")
		.to_owned();
	format!(
		"Upstream request failed for {host}: {:?}",
		error.without_url()
	)
}

async fn read_upstream(
	upstream_response: reqwest::Response,
) -> Result<Response<bytes::Bytes>, String> {
	let status = upstream_response.status();

	let mut passthrough = HeaderMap::new();
	for name in [
		"content-type",
		"content-disposition",
		"accept-ranges",
		"content-range",
		"x-goog-upload-id",
		"x-guploader-uploadid",
		"x-ratelimit-remaining",
		"x-ratelimit-reset-in",
		"retry-after",
		"cache-control",
		"etag",
		"last-modified",
		"expires",
		"date",
		"age",
	] {
		if let Some(value) = upstream_response.headers().get(name) {
			passthrough.insert(HeaderName::from_static(name), value.clone());
		}
	}

	let bytes = upstream_response.bytes().await.map_err(upstream_error)?;
	let mut response = Response::new(bytes);
	*response.status_mut() = status;
	*response.headers_mut() = passthrough;
	Ok(response)
}
