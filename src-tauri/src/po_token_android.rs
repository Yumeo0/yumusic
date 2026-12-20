use std::time::Duration;

use reqwest::Url;
use tauri_runtime_wry::wry::prelude::{dispatch, jni::objects::JValue};

use crate::android_activity;

pub async fn consent(url: Url) -> Result<(), String> {
	android_activity::call(move |env, activity| {
		let url = env.new_string(url.as_str())?;
		env.call_method(
			activity,
			"showPlaybackConsent",
			"(Ljava/lang/String;)V",
			&[JValue::Object(url.as_ref())],
		)?;
		Ok(())
	})
	.await?;
	while android_activity::call(|env, activity| {
		env.call_method(activity, "isPlaybackConsentOpen", "()Z", &[])?
			.z()
	})
	.await?
	{
		tokio::time::sleep(Duration::from_millis(250)).await;
	}
	Ok(())
}

pub fn close_consent(_app: &tauri::AppHandle) {
	dispatch(|env, activity, _| {
		if let Err(error) = env.call_method(activity, "closePlaybackConsent", "()V", &[]) {
			let _ = env.exception_clear();
			log::warn!("Could not close YouTube consent: {error}");
		}
	});
}
