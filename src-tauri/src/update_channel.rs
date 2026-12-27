use tauri::{Manager, Webview};
use tauri_plugin_updater::UpdaterExt;

#[tauri::command]
pub fn is_package_managed() -> bool {
    cfg!(target_os = "linux")
        && std::env::current_exe().is_ok_and(|path| path.starts_with("/usr/bin"))
        && std::path::Path::new("/usr/share/haejeok-risuai/package-managed").is_file()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    rid: tauri::ResourceId,
    current_version: String,
    version: String,
}

#[tauri::command]
pub async fn check_channel_update(
    webview: Webview,
    tag: String,
) -> Result<Option<UpdateMetadata>, String> {
    if is_package_managed() {
        return Ok(None);
    }
    let valid = match tag.as_bytes().split_first() {
        Some((b'b', number)) => !number.is_empty() && number.iter().all(u8::is_ascii_digit),
        Some((b'v', version)) => {
            let mut parts = version.split(|byte| *byte == b'.');
            (0..3).all(|_| {
                parts
                    .next()
                    .is_some_and(|part| !part.is_empty() && part.iter().all(u8::is_ascii_digit))
            }) && parts.next().is_none()
        }
        _ => false,
    };
    if !valid {
        return Err("Invalid release tag".into());
    }
    let endpoint = url::Url::parse(&format!(
        "https://github.com/nevaeh5379/HaejeokRisuAI/releases/download/{tag}/latest.json"
    ))
    .map_err(|error| error.to_string())?;
    let updater = webview
        .updater_builder()
        .endpoints(vec![endpoint])
        .and_then(|builder| builder.build())
        .map_err(|error| error.to_string())?;
    let update = updater.check().await.map_err(|error| error.to_string())?;
    Ok(update.map(|update| UpdateMetadata {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        rid: webview.resources_table().add(update),
    }))
}
