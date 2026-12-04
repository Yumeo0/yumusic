use base64::Engine;
use tauri_runtime_wry::wry::prelude::jni::objects::JValue;

#[tauri::command]
pub async fn share_wrapped_image(filename: String, data: String) -> Result<&'static str, String> {
	let valid_name = filename
		.strip_prefix("YuMusic-Wrapped-")
		.and_then(|name| name.strip_suffix(".png"))
		.is_some_and(|name| {
			!name.is_empty()
				&& name
					.bytes()
					.all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
		});
	// Covers a 1080 × 1350 RGBA PNG, including its base64 overhead.
	if !valid_name || filename.len() > 80 || data.len() > 8 * 1024 * 1024 {
		return Err("Invalid Wrapped image".into());
	}
	let bytes = base64::engine::general_purpose::STANDARD
		.decode(data)
		.map_err(|error| error.to_string())?;
	if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
		return Err("Invalid Wrapped PNG".into());
	}
	let opened_share_sheet = crate::android_activity::call(move |env, activity| {
		let filename = env.new_string(filename)?;
		let bytes = env.byte_array_from_slice(&bytes)?;
		env.call_method(
			activity,
			"shareWrappedImage",
			"(Ljava/lang/String;[B)Z",
			&[
				JValue::Object(filename.as_ref()),
				JValue::Object(bytes.as_ref()),
			],
		)?
		.z()
	})
	.await?;
	Ok(if opened_share_sheet {
		"shared"
	} else {
		"copied"
	})
}
