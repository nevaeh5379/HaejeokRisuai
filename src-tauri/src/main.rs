// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(desktop)]
mod app_data_migration;
#[cfg(desktop)]
mod desktop_startup;
#[cfg(desktop)]
mod legacy_instance;
#[cfg(target_os = "linux")]
mod linux_wayland;
#[cfg(target_os = "linux")]
mod linux_renderer;
#[cfg(target_os = "macos")]
mod macos_vibrancy;
mod sqlite_transaction;
#[cfg(target_os = "windows")]
mod windows_installed_app;
mod windows_shortcut;
#[cfg(target_os = "windows")]
mod windows_titlebar;

#[tauri::command]
fn get_safe_mode() -> bool {
    std::env::var("HAEJEOK_SAFE_MODE").as_deref() == Ok("1")
}

#[tauri::command]
fn get_app_display_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        windows_installed_app::current_display_name()
    }
    #[cfg(not(target_os = "windows"))]
    {
        "HaejeokRisuai"
    }
}

use base64::{engine::general_purpose, Engine as _};
use oauth2::basic::BasicClient;
use oauth2::{
    AuthUrl, AuthorizationCode, ClientId, ClientSecret, CsrfToken, PkceCodeChallenge, RedirectUrl,
    Scope, TokenResponse, TokenUrl,
};
use futures::future::{AbortHandle, Abortable};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::Deserialize;
use serde_json::json;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};
use std::{path::Path, time::Duration};
#[cfg(target_os = "macos")]
use tauri::menu::{
    AboutMetadata, MenuBuilder, MenuItemBuilder, MenuItemKind, PredefinedMenuItem, Submenu,
    SubmenuBuilder,
};
use tauri::{AppHandle, Emitter};
use tauri::{Listener, Manager};

#[tauri::command]
async fn set_macos_native_sidebar_blur(app: AppHandle, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos_vibrancy::set_native_sidebar_blur(&app, enabled).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, enabled);
        Ok(())
    }
}

#[tauri::command]
fn set_risu_native_appearance(app: AppHandle, appearance: String) -> Result<(), String> {
    let dark = match appearance.as_str() {
        "dark" => true,
        "light" => false,
        _ => return Err(format!("Unsupported Risu appearance: {appearance}")),
    };

    #[cfg(target_os = "macos")]
    {
        macos_vibrancy::set_risu_native_appearance(&app, dark).map_err(|error| error.to_string())
    }

    #[cfg(target_os = "windows")]
    {
        windows_titlebar::set_risu_native_appearance(&app, dark)
    }

    #[cfg(target_os = "linux")]
    {
        linux_wayland::set_risu_native_appearance(&app, dark)
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, dark);
        Ok(())
    }
}

#[tauri::command]
fn set_risu_windows_backdrop(app: AppHandle, effect: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        windows_titlebar::set_risu_windows_backdrop(&app, &effect)
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, effect);
        Ok(())
    }
}

#[tauri::command]
fn set_linux_window_decoration_preference(
    app: AppHandle,
    decoration: String,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        linux_wayland::set_decoration_preference(&app, &decoration)
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, decoration);
        Ok(())
    }
}

#[tauri::command]
fn set_linux_decoration_colors(
    app: AppHandle,
    background: String,
    foreground: String,
    inactive_foreground: String,
    accent: String,
    negative: String,
) -> Result<Option<u8>, String> {
    #[cfg(target_os = "linux")]
    {
        linux_wayland::set_linux_decoration_colors(
            &app,
            &background,
            &foreground,
            &inactive_foreground,
            &accent,
            &negative,
        )
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = (
            app,
            background,
            foreground,
            inactive_foreground,
            accent,
            negative,
        );
        Ok(None)
    }
}

#[tauri::command]
fn get_linux_window_capabilities(label: String) -> Value {
    #[cfg(target_os = "linux")]
    {
        serde_json::to_value(linux_wayland::capabilities_for(&label)).unwrap_or_else(|_| {
            json!({
                "wayland": false,
                "serverSideDecoration": false,
                "backgroundBlur": "none",
                "decoration": "ssd",
                "decorationAlpha": null
            })
        })
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = label;
        json!({
            "wayland": false,
            "serverSideDecoration": false,
            "backgroundBlur": "none",
            "decoration": "ssd",
            "decorationAlpha": null
        })
    }
}

#[tauri::command]
async fn native_request(url: String, body: String, header: String, method: String) -> String {
    let headers_json: Value = match serde_json::from_str(&header) {
        Ok(h) => h,
        Err(e) => return format!(r#"{{"success":false,"body":"{}"}}"#, e.to_string()),
    };

    let mut headers = HeaderMap::new();
    let method = method.to_string();
    if let Some(obj) = headers_json.as_object() {
        for (key, value) in obj {
            let header_name = match HeaderName::from_bytes(key.as_bytes()) {
                Ok(name) => name,
                Err(e) => return format!(r#"{{"success":false,"body":"{}"}}"#, e.to_string()),
            };
            let header_value = match HeaderValue::from_str(value.as_str().unwrap_or("")) {
                Ok(value) => value,
                Err(e) => return format!(r#"{{"success":false,"body":"{}"}}"#, e.to_string()),
            };
            headers.insert(header_name, header_value);
        }
    } else {
        return format!(r#"{{"success":false,"body":"Invalid header JSON"}}"#);
    }

    let client = reqwest::Client::new();
    let response: Result<reqwest::Response, reqwest::Error>;

    if method == "POST" {
        response = client
            .post(&url)
            .headers(headers)
            .timeout(Duration::from_secs(120))
            .body(body)
            .send()
            .await;
    } else {
        response = client
            .get(&url)
            .headers(headers)
            .timeout(Duration::from_secs(120))
            .send()
            .await;
    }

    match response {
        Ok(resp) => {
            let headers = resp.headers();
            let header_json = header_map_to_json(headers);
            let status = resp.status().as_u16().to_string();
            let bytes = match resp.bytes().await {
                Ok(b) => b,
                Err(e) => return format!(r#"{{"success":false,"body":"{}"}}"#, e.to_string()),
            };
            let encoded = general_purpose::STANDARD.encode(&bytes);

            format!(
                // r#"{{"success":true,"body":"{}","headers":{}}}"#,
                r#"{{"success":true,"body":"{}","headers":{},"status":{}}}"#,
                encoded, header_json, status
            )
        }
        Err(e) => format!(
            r#"{{"success":false,"body":"{}","status":400}}"#,
            e.to_string()
        ),
    }
}

use oauth2::{
    EmptyExtraTokenFields, EndpointNotSet, EndpointSet, RevocationErrorResponseType,
    StandardErrorResponse, StandardRevocableToken, StandardTokenIntrospectionResponse,
    StandardTokenResponse,
};

use oauth2::basic::{BasicErrorResponseType, BasicTokenType};

fn get_oauth_client() -> oauth2::Client<
    StandardErrorResponse<BasicErrorResponseType>,
    StandardTokenResponse<EmptyExtraTokenFields, BasicTokenType>,
    StandardTokenIntrospectionResponse<EmptyExtraTokenFields, BasicTokenType>,
    StandardRevocableToken,
    StandardErrorResponse<RevocationErrorResponseType>,
    EndpointSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointSet,
> {
    let auth_url = AuthUrl::new("http://authorize".to_string()).unwrap();
    let token_url = TokenUrl::new("http://token".to_string()).unwrap();
    let redirection_url = RedirectUrl::new("http://redirect".to_string()).unwrap();
    let client = BasicClient::new(ClientId::new("client_id".to_string()))
        .set_client_secret(ClientSecret::new("client_secret".to_string()))
        .set_auth_uri(auth_url)
        .set_token_uri(token_url)
        // Set the URL the user will be redirected to after the authorization process.
        .set_redirect_uri(redirection_url);

    return client;
}

#[tauri::command]
async fn oauth_login(app: AppHandle) -> Result<String, String> {
    let (pkce_challenge, pkce_verifier) = PkceCodeChallenge::new_random_sha256();
    let client = get_oauth_client();
    // Write pkce_verifier to a file or session for later use.
    std::fs::write("pkce_verifier.txt", pkce_verifier.secret()).unwrap();

    let (auth_url, _csrf_token) = client
        .authorize_url(CsrfToken::new_random)
        // Set the desired scopes.
        .add_scope(Scope::new("read".to_string()))
        .add_scope(Scope::new("write".to_string()))
        // Set the PKCE code challenge.
        .set_pkce_challenge(pkce_challenge)
        .url();

    let http_client = oauth2::reqwest::ClientBuilder::new()
        // Following redirects opens the client up to SSRF vulnerabilities.
        .redirect(oauth2::reqwest::redirect::Policy::none())
        .build()
        .expect("Client should build");

    app.emit("oauth_open_url", auth_url.to_string()).unwrap();

    let auth_code = Arc::new(Mutex::new(String::new()));
    let auth_code_clone = Arc::clone(&auth_code);

    let handle = app.app_handle().clone();
    //promise
    app.listen("oauth_callback_event", move |event| {
        // Handle the event
        let mut code = auth_code_clone.lock().unwrap();
        *code = event.payload().to_string();
        handle.unlisten(event.id());
    });

    //wait for auth_code to be set
    loop {
        {
            let code = auth_code.lock().unwrap();
            if !code.is_empty() {
                break;
            }
        } // MutexGuard is dropped here before await
        tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
    }

    // Now you can trade it for an access token.
    let auth_code_value = auth_code.lock().unwrap().clone();
    let token_result = client
        .exchange_code(AuthorizationCode::new(auth_code_value))
        // Set the PKCE code verifier.
        .set_pkce_verifier(pkce_verifier)
        .request_async(&http_client)
        .await;

    return Ok(token_result.unwrap().access_token().secret().to_string());
}

// How long streamed_fetch waits for the next data when no total timeout is given
const STREAMED_FETCH_IDLE_TIMEOUT_SECS: u64 = 600;

async fn with_idle_timeout<F: std::future::Future>(
    idle_timeout: Option<Duration>,
    future: F,
) -> Result<F::Output, String> {
    match idle_timeout {
        Some(duration) => tokio::time::timeout(duration, future).await.map_err(|_| {
            streamed_fetch_failure(format!(
                "No data received for {} seconds",
                duration.as_secs()
            ))
        }),
        None => Ok(future.await),
    }
}

// The frontend JSON.parses this, so the message must be a quoted JSON string
fn streamed_fetch_failure(body: impl std::fmt::Display) -> String {
    json!({ "success": false, "body": body.to_string() }).to_string()
}

// Abort handles of in-flight streamed_fetch calls, keyed by fetch id
static STREAMED_FETCH_ABORTS: LazyLock<Mutex<HashMap<String, AbortHandle>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

// Recently started fetch ids. When a page reloads mid-stream, Tauri's IPC script
// resends the still pending invoke over postMessage, which would start the same
// request a second time and orphan the first one.
static STREAMED_FETCH_SEEN_IDS: LazyLock<Mutex<VecDeque<String>>> =
    LazyLock::new(|| Mutex::new(VecDeque::new()));
const STREAMED_FETCH_SEEN_IDS_LIMIT: usize = 1000;

#[tauri::command]
async fn streamed_fetch(
    id: String,
    url: String,
    headers: String,
    body: String,
    app: AppHandle,
    method: String,
    timeout_secs: Option<u64>,
) -> String {
    {
        let mut seen = STREAMED_FETCH_SEEN_IDS.lock().unwrap();
        if seen.contains(&id) {
            return r#"{"success":false,"body":"duplicate streamed_fetch id"}"#.to_string();
        }
        if seen.len() >= STREAMED_FETCH_SEEN_IDS_LIMIT {
            seen.pop_front();
        }
        seen.push_back(id.clone());
    }

    let (abort_handle, abort_registration) = AbortHandle::new_pair();
    STREAMED_FETCH_ABORTS
        .lock()
        .unwrap()
        .insert(id.clone(), abort_handle);

    // Dropping the inner future on abort also closes the upstream connection
    let result = Abortable::new(
        streamed_fetch_inner(id.clone(), url, headers, body, app, method, timeout_secs),
        abort_registration,
    )
    .await;

    STREAMED_FETCH_ABORTS.lock().unwrap().remove(&id);

    match result {
        Ok(res) => res,
        Err(_) => r#"{"success":false,"body":"aborted"}"#.to_string(),
    }
}

#[tauri::command]
fn cancel_streamed_fetch(id: String) {
    if let Some(handle) = STREAMED_FETCH_ABORTS.lock().unwrap().remove(&id) {
        handle.abort();
    }
}

// Called when the webview (re)loads: requests from a previous page load
// have nobody left to read or cancel them
#[tauri::command]
fn cancel_all_streamed_fetch() {
    for (_, handle) in STREAMED_FETCH_ABORTS.lock().unwrap().drain() {
        handle.abort();
    }
}

async fn streamed_fetch_inner(
    id: String,
    url: String,
    headers: String,
    body: String,
    app: AppHandle,
    method: String,
    timeout_secs: Option<u64>,
) -> String {
    //parse headers
    let headers_json: Value = match serde_json::from_str(&headers) {
        Ok(h) => h,
        Err(e) => return streamed_fetch_failure(e),
    };

    let mut headers = HeaderMap::new();
    if let Some(obj) = headers_json.as_object() {
        for (key, value) in obj {
            let header_name = match HeaderName::from_bytes(key.as_bytes()) {
                Ok(name) => name,
                Err(e) => return streamed_fetch_failure(e),
            };
            let header_value = match HeaderValue::from_str(value.as_str().unwrap_or("")) {
                Ok(value) => value,
                Err(e) => return streamed_fetch_failure(e),
            };
            headers.insert(header_name, header_value);
        }
    } else {
        return format!(r#"{{"success":false,"body":"Invalid header JSON"}}"#);
    }

    let client = reqwest::Client::new();
    let builder: reqwest::RequestBuilder;
    if method == "POST" {
        let body_decoded = general_purpose::STANDARD.decode(body.as_bytes()).unwrap();

        builder = client.post(&url).headers(headers).body(body_decoded)
    } else if method == "GET" {
        builder = client.get(&url).headers(headers);
    } else if method == "PUT" {
        let body_decoded = general_purpose::STANDARD.decode(body.as_bytes()).unwrap();

        builder = client.put(&url).headers(headers).body(body_decoded)
    } else if method == "DELETE" {
        let body_decoded = general_purpose::STANDARD.decode(body.as_bytes()).unwrap();

        builder = client.delete(&url).headers(headers).body(body_decoded)
    } else {
        return streamed_fetch_failure("Invalid method");
    }

    // Local Network Timeout is a total limit, as on the Node server. Otherwise only
    // give up when no data arrives for a while, so long generations are not cut off.
    let (builder, idle_timeout) = match timeout_secs {
        Some(secs) => (builder.timeout(Duration::from_secs(secs)), None),
        None => (
            builder,
            Some(Duration::from_secs(STREAMED_FETCH_IDLE_TIMEOUT_SECS)),
        ),
    };

    let response = match with_idle_timeout(idle_timeout, builder.send()).await {
        Ok(response) => response,
        Err(e) => return e,
    };

    match response {
        Ok(mut resp) => {
            let headers = resp.headers();
            let header_json = header_map_to_json(headers);
            app.emit(
                "streamed_fetch",
                &format!(
                    r#"{{"type": "headers", "body": {}, "id": "{}", "status": {}}}"#,
                    header_json,
                    id,
                    resp.status().as_u16()
                ),
            )
            .unwrap();
            loop {
                let byt = match with_idle_timeout(idle_timeout, resp.chunk()).await {
                    Ok(byt) => byt,
                    Err(e) => return e,
                };
                match byt {
                    Ok(chunk) => {
                        if chunk.is_none() {
                            break;
                        }
                        let chunk = chunk.unwrap();
                        let encoded = general_purpose::STANDARD.encode(chunk);
                        let emited = app.emit(
                            "streamed_fetch",
                            &format!(
                                r#"{{"type": "chunk", "body": "{}", "id": "{}"}}"#,
                                encoded, id
                            ),
                        );

                        match emited {
                            Ok(_) => {}
                            Err(e) => return streamed_fetch_failure(e),
                        }
                    }
                    Err(e) => return streamed_fetch_failure(e),
                }
            }
            app.emit(
                "streamed_fetch",
                &format!(r#"{{"type": "end", "id": "{}"}}"#, id),
            )
            .unwrap();
            return "{\"success\":true}".to_string();
        }
        Err(e) => return streamed_fetch_failure(e),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppMenuEntry {
    id: String,
    label: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppNavigationMenuModel {
    open_tabs: Vec<AppMenuEntry>,
    recent_chats: Vec<AppMenuEntry>,
    recent_bots: Vec<AppMenuEntry>,
}

#[cfg(target_os = "macos")]
fn locale_uses_korean(locale: Option<&str>) -> bool {
    locale
        .and_then(|locale| locale.split(['-', '_']).next())
        .is_some_and(|language| language.eq_ignore_ascii_case("ko"))
}

#[cfg(target_os = "macos")]
fn app_menu_uses_korean() -> bool {
    locale_uses_korean(tauri_plugin_os::locale().as_deref())
}

#[cfg(target_os = "macos")]
fn app_menu_label(korean: bool, english: &'static str, korean_text: &'static str) -> &'static str {
    if korean {
        korean_text
    } else {
        english
    }
}

#[cfg(target_os = "macos")]
fn find_app_submenu(
    items: Vec<MenuItemKind<tauri::Wry>>,
    submenu_id: &str,
) -> Option<Submenu<tauri::Wry>> {
    for item in items {
        let Some(submenu) = item.as_submenu() else {
            continue;
        };
        if submenu.id().as_ref() == submenu_id {
            return Some(submenu.clone());
        }
        if let Ok(children) = submenu.items() {
            if let Some(found) = find_app_submenu(children, submenu_id) {
                return Some(found);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn replace_app_menu_entries(
    app: &AppHandle,
    submenu_id: &str,
    entries: &[AppMenuEntry],
    empty_id: &str,
    empty_label: &str,
) -> tauri::Result<()> {
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    let Some(submenu) = find_app_submenu(menu.items()?, submenu_id) else {
        return Ok(());
    };
    while !submenu.items()?.is_empty() {
        let _ = submenu.remove_at(0)?;
    }
    if entries.is_empty() {
        let placeholder = MenuItemBuilder::with_id(empty_id, empty_label)
            .enabled(false)
            .build(app)?;
        submenu.append(&placeholder)?;
        return Ok(());
    }
    for entry in entries.iter().take(50) {
        if !entry.id.starts_with("risu.nav.") {
            continue;
        }
        let item = MenuItemBuilder::with_id(&entry.id, &entry.label).build(app)?;
        submenu.append(&item)?;
    }
    Ok(())
}

#[tauri::command]
fn update_app_navigation_menu(app: AppHandle, model: AppNavigationMenuModel) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let korean = app_menu_uses_korean();
        replace_app_menu_entries(
            &app,
            "risu.menu.chat.open-tabs",
            &model.open_tabs,
            "risu.empty.open-tabs",
            app_menu_label(korean, "No Open Tabs", "열린 탭 없음"),
        )
        .map_err(|e| e.to_string())?;
        replace_app_menu_entries(
            &app,
            "risu.menu.chat.recent-chats",
            &model.recent_chats,
            "risu.empty.recent-chats",
            app_menu_label(korean, "No Recent Chats", "최근 채팅 없음"),
        )
        .map_err(|e| e.to_string())?;
        replace_app_menu_entries(
            &app,
            "risu.menu.bots.recent",
            &model.recent_bots,
            "risu.empty.recent-bots",
            app_menu_label(korean, "No Recent Bots", "최근 봇 없음"),
        )
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, model);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn install_haejeok_app_menu(app: &AppHandle) -> tauri::Result<()> {
    let korean = app_menu_uses_korean();
    let label = |english, korean_text| app_menu_label(korean, english, korean_text);
    let package = app.package_info();
    let app_name = package.name.clone();
    let about_metadata = AboutMetadata {
        name: Some(app_name.clone()),
        version: Some(package.version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        authors: app
            .config()
            .bundle
            .publisher
            .clone()
            .map(|publisher| vec![publisher]),
        ..Default::default()
    };

    let about_text = if korean {
        format!("{app_name}에 관하여")
    } else {
        format!("About {app_name}")
    };
    let hide_text = if korean {
        format!("{app_name} 가리기")
    } else {
        format!("Hide {app_name}")
    };
    let quit_text = if korean {
        format!("{app_name} 종료")
    } else {
        format!("Quit {app_name}")
    };
    let about = PredefinedMenuItem::about(app, Some(&about_text), Some(about_metadata))?;
    let app_services = PredefinedMenuItem::services(app, Some(label("Services", "서비스")))?;
    let hide = PredefinedMenuItem::hide(app, Some(&hide_text))?;
    let hide_others =
        PredefinedMenuItem::hide_others(app, Some(label("Hide Others", "기타 가리기")))?;
    let quit = PredefinedMenuItem::quit(app, Some(&quit_text))?;
    let app_menu = SubmenuBuilder::new(app, &app_name)
        .item(&about)
        .separator()
        .item(&app_services)
        .separator()
        .item(&hide)
        .item(&hide_others)
        .separator()
        .item(&quit)
        .build()?;

    let close_window =
        PredefinedMenuItem::close_window(app, Some(label("Close Window", "윈도우 닫기")))?;
    let file_menu = SubmenuBuilder::new(app, label("File", "파일"))
        .item(&close_window)
        .build()?;

    let undo = PredefinedMenuItem::undo(app, Some(label("Undo", "실행 취소")))?;
    let redo = PredefinedMenuItem::redo(app, Some(label("Redo", "다시 실행")))?;
    let cut = PredefinedMenuItem::cut(app, Some(label("Cut", "오려두기")))?;
    let copy = PredefinedMenuItem::copy(app, Some(label("Copy", "복사")))?;
    let paste = PredefinedMenuItem::paste(app, Some(label("Paste", "붙여넣기")))?;
    let select_all = PredefinedMenuItem::select_all(app, Some(label("Select All", "모두 선택")))?;
    let edit_menu = SubmenuBuilder::new(app, label("Edit", "편집"))
        .item(&undo)
        .item(&redo)
        .separator()
        .item(&cut)
        .item(&copy)
        .item(&paste)
        .item(&select_all)
        .build()?;

    let fullscreen =
        PredefinedMenuItem::fullscreen(app, Some(label("Toggle Full Screen", "전체 화면 전환")))?;
    let view_menu = SubmenuBuilder::new(app, label("View", "보기"))
        .item(&fullscreen)
        .build()?;

    let no_tabs = MenuItemBuilder::with_id(
        "risu.empty.open-tabs",
        label("No Open Tabs", "열린 탭 없음"),
    )
    .enabled(false)
    .build(app)?;
    let open_tabs = SubmenuBuilder::with_id(
        app,
        "risu.menu.chat.open-tabs",
        label("Open Tabs", "열린 탭"),
    )
    .item(&no_tabs)
    .build()?;
    let no_recent_chats = MenuItemBuilder::with_id(
        "risu.empty.recent-chats",
        label("No Recent Chats", "최근 채팅 없음"),
    )
    .enabled(false)
    .build(app)?;
    let recent_chats = SubmenuBuilder::with_id(
        app,
        "risu.menu.chat.recent-chats",
        label("Recent Chats", "최근 채팅"),
    )
    .item(&no_recent_chats)
    .build()?;
    let chat_menu = SubmenuBuilder::with_id(app, "risu.menu.chat", label("Chat", "채팅"))
        .items(&[&open_tabs, &recent_chats])
        .build()?;

    let no_recent_bots = MenuItemBuilder::with_id(
        "risu.empty.recent-bots",
        label("No Recent Bots", "최근 봇 없음"),
    )
    .enabled(false)
    .build(app)?;
    let recent_bots = SubmenuBuilder::with_id(
        app,
        "risu.menu.bots.recent",
        label("Recent Bots", "최근 봇"),
    )
    .item(&no_recent_bots)
    .build()?;
    let bot_settings =
        MenuItemBuilder::with_id("risu.bots.settings", label("Bot Settings…", "봇 설정…"))
            .accelerator("CmdOrCtrl+Shift+B")
            .build(app)?;
    let personas = MenuItemBuilder::with_id("risu.bots.personas", label("Personas…", "페르소나…"))
        .build(app)?;
    let lorebook = MenuItemBuilder::with_id(
        "risu.bots.lorebook",
        label("Global Lorebook…", "전역 로어북…"),
    )
    .build(app)?;
    let prompts = MenuItemBuilder::with_id(
        "risu.bots.prompts",
        label("Prompt Templates…", "프롬프트 템플릿…"),
    )
    .build(app)?;
    let bots = SubmenuBuilder::with_id(app, "risu.menu.bots", label("Bots", "봇"))
        .items(&[&recent_bots, &bot_settings, &personas, &lorebook, &prompts])
        .build()?;

    let modules = MenuItemBuilder::with_id(
        "risu.modules.settings",
        label("Module Settings…", "모듈 설정…"),
    )
    .accelerator("CmdOrCtrl+Shift+M")
    .build(app)?;
    let plugins = MenuItemBuilder::with_id(
        "risu.modules.plugins",
        label("Plugin Settings…", "플러그인 설정…"),
    )
    .build(app)?;
    let modules_menu = SubmenuBuilder::with_id(app, "risu.menu.modules", label("Modules", "모듈"))
        .items(&[&modules, &plugins])
        .build()?;

    let settings = MenuItemBuilder::with_id("risu.tools.settings", label("Settings…", "설정…"))
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let advanced = MenuItemBuilder::with_id(
        "risu.tools.advanced",
        label("Advanced Settings…", "고급 설정…"),
    )
    .build(app)?;
    let hotkeys = MenuItemBuilder::with_id(
        "risu.tools.hotkeys",
        label("Hotkey Settings…", "단축키 설정…"),
    )
    .build(app)?;
    let account_files = MenuItemBuilder::with_id(
        "risu.tools.account-files",
        label("Account & Files…", "계정 및 파일…"),
    )
    .build(app)?;
    let tools = SubmenuBuilder::with_id(app, "risu.menu.tools", label("Tools", "도구"))
        .items(&[&settings, &advanced, &hotkeys, &account_files])
        .build()?;

    let minimize = PredefinedMenuItem::minimize(app, Some(label("Minimize", "최소화")))?;
    let maximize = PredefinedMenuItem::maximize(app, Some(label("Zoom", "확대/축소")))?;
    let window_close =
        PredefinedMenuItem::close_window(app, Some(label("Close Window", "윈도우 닫기")))?;
    let window_menu = SubmenuBuilder::with_id(
        app,
        tauri::menu::WINDOW_SUBMENU_ID,
        label("Window", "윈도우"),
    )
    .item(&minimize)
    .item(&maximize)
    .separator()
    .item(&window_close)
    .build()?;
    let help_menu =
        SubmenuBuilder::with_id(app, tauri::menu::HELP_SUBMENU_ID, label("Help", "도움말"))
            .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &chat_menu,
            &bots,
            &modules_menu,
            &tools,
            &window_menu,
            &help_menu,
        ])
        .build()?;
    let _ = app.set_menu(menu)?;
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod app_menu_tests {
    use super::locale_uses_korean;

    #[test]
    fn recognizes_korean_bcp47_locales() {
        assert!(locale_uses_korean(Some("ko")));
        assert!(locale_uses_korean(Some("ko-KR")));
        assert!(locale_uses_korean(Some("KO_kr")));
    }

    #[test]
    fn leaves_non_korean_or_missing_locales_in_english() {
        assert!(!locale_uses_korean(Some("en-KR")));
        assert!(!locale_uses_korean(Some("ja-JP")));
        assert!(!locale_uses_korean(None));
    }
}

#[cfg(target_os = "macos")]
fn handle_haejeok_app_menu(app: &AppHandle, menu_id: &str) {
    if !menu_id.starts_with("risu.") || menu_id.starts_with("risu.empty.") {
        return;
    }
    if !menu_id.starts_with("risu.nav.tab:") {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.set_focus();
        }
    }
    let _ = app.emit_to("main", "risu://app-menu", menu_id.to_string());
}

#[derive(Default)]
struct SidebarMenuWindowState {
    ready: Mutex<HashMap<String, bool>>,
    last_blur_hide: Mutex<HashMap<String, std::time::Instant>>,
    first_open_pending: Mutex<HashMap<String, bool>>,
}

fn validate_sidebar_menu_label(popup_label: &str) -> Result<(), String> {
    if popup_label.starts_with("sidebar-menu-") {
        Ok(())
    } else {
        Err(format!("invalid sidebar menu label: {popup_label}"))
    }
}

#[tauri::command]
async fn prepare_sidebar_menu_window(
    app: AppHandle,
    state: tauri::State<'_, SidebarMenuWindowState>,
    source_label: String,
    popup_label: String,
    query: String,
    trigger_left: f64,
    trigger_top: f64,
    trigger_width: f64,
    trigger_height: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    validate_sidebar_menu_label(&popup_label)?;
    if app.get_webview_window(&popup_label).is_some() {
        return Ok(());
    }

    if let Ok(mut ready) = state.ready.lock() {
        ready.remove(&popup_label);
    }
    if let Ok(mut hidden) = state.last_blur_hide.lock() {
        hidden.remove(&popup_label);
    }
    if let Ok(mut first_open) = state.first_open_pending.lock() {
        first_open.remove(&popup_label);
    }

    let parent = app
        .get_webview_window(&source_label)
        .ok_or_else(|| format!("source window not found: {source_label}"))?;
    let source_scale = parent
        .scale_factor()
        .map_err(|error| format!("failed to read source scale factor: {error}"))?;
    let source_position = parent
        .inner_position()
        .map_err(|error| format!("failed to read source inner position: {error}"))?;
    let source_x = source_position.x as f64 / source_scale;
    let source_y = source_position.y as f64 / source_scale;
    let gap = 8.0;
    let mut x = source_x + trigger_left + trigger_width / 2.0 - width / 2.0;
    let mut y = source_y + trigger_top - height - gap;

    if let Some(monitor) = parent
        .current_monitor()
        .map_err(|error| format!("failed to read source monitor: {error}"))?
    {
        let work_area = monitor.work_area();
        let work_scale = monitor.scale_factor();
        let work_x = work_area.position.x as f64 / work_scale;
        let work_y = work_area.position.y as f64 / work_scale;
        let work_width = work_area.size.width as f64 / work_scale;
        let work_height = work_area.size.height as f64 / work_scale;
        if y < work_y {
            y = source_y + trigger_top + trigger_height + gap;
        }
        let max_x = work_x.max(work_x + work_width - width);
        let max_y = work_y.max(work_y + work_height - height);
        x = x.clamp(work_x, max_x);
        y = y.clamp(work_y, max_y);
    }

    let app_url = format!("index.html?{}", query.trim_start_matches('?'));
    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        &popup_label,
        tauri::WebviewUrl::App(app_url.into()),
    )
    .title("RisuAI Menu")
    // macOS may briefly expose a newly-created child window even with
    // visible(false). Keep the first construction safely offscreen, then move
    // it to the trigger only after the popup UI reports ready.
    .position(-10_000.0, -10_000.0)
    .inner_size(width, height)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(true)
    .focused(false)
    .visible(false);
    let builder = builder.parent(&parent).map_err(|error| {
        let message = format!("failed to attach sidebar menu parent: {error}");
        eprintln!("[TauriSidebarMenu] {message}");
        message
    })?;

    builder.build().map_err(|error| {
        let message = format!("failed to preload sidebar menu window: {error}");
        eprintln!("[TauriSidebarMenu] {message}");
        message
    })?;
    state
        .first_open_pending
        .lock()
        .map_err(|_| "sidebar menu first-open state is poisoned".to_string())?
        .insert(popup_label.clone(), true);
    eprintln!(
        "[TauriSidebarMenu] Prepared first-click popup {popup_label} offscreen; target=({x:.0},{y:.0})"
    );
    Ok(())
}

#[tauri::command]
async fn mark_sidebar_menu_window_ready(
    state: tauri::State<'_, SidebarMenuWindowState>,
    popup_label: String,
) -> Result<(), String> {
    validate_sidebar_menu_label(&popup_label)?;
    state
        .ready
        .lock()
        .map_err(|_| "sidebar menu ready state is poisoned".to_string())?
        .insert(popup_label.clone(), true);
    eprintln!("[TauriSidebarMenu] Popup mounted and ready {popup_label}");
    Ok(())
}

#[tauri::command]
fn is_sidebar_menu_window_ready(
    state: tauri::State<'_, SidebarMenuWindowState>,
    popup_label: String,
) -> bool {
    state
        .ready
        .lock()
        .map(|ready| ready.get(&popup_label).copied().unwrap_or(false))
        .unwrap_or(false)
}

#[tauri::command]
async fn toggle_sidebar_menu_window(
    app: AppHandle,
    state: tauri::State<'_, SidebarMenuWindowState>,
    source_label: String,
    popup_label: String,
    trigger_left: f64,
    trigger_top: f64,
    trigger_width: f64,
    trigger_height: f64,
    width: f64,
    height: f64,
) -> Result<String, String> {
    validate_sidebar_menu_label(&popup_label)?;
    let popup = app
        .get_webview_window(&popup_label)
        .ok_or_else(|| format!("sidebar menu window is not prepared: {popup_label}"))?;
    let ready = state
        .ready
        .lock()
        .map_err(|_| "sidebar menu ready state is poisoned".to_string())?
        .get(&popup_label)
        .copied()
        .unwrap_or(false);
    if !ready {
        return Err(format!("sidebar menu window is not ready: {popup_label}"));
    }

    let first_open = state
        .first_open_pending
        .lock()
        .map_err(|_| "sidebar menu first-open state is poisoned".to_string())?
        .remove(&popup_label)
        .unwrap_or(false);

    if !first_open
        && popup
            .is_visible()
            .map_err(|error| format!("failed to read sidebar menu visibility: {error}"))?
    {
        popup
            .hide()
            .map_err(|error| format!("failed to hide sidebar menu window: {error}"))?;
        if let Ok(mut hidden) = state.last_blur_hide.lock() {
            hidden.remove(&popup_label);
        }
        eprintln!("[TauriSidebarMenu] Hid popup from trigger {popup_label}");
        return Ok("closed".to_string());
    }

    let suppress_reopen = !first_open
        && state
            .last_blur_hide
            .lock()
            .map(|mut hidden| {
                hidden
                    .remove(&popup_label)
                    .map(|at| at.elapsed() < Duration::from_millis(300))
                    .unwrap_or(false)
            })
            .unwrap_or(false);
    if suppress_reopen {
        eprintln!("[TauriSidebarMenu] Suppressed blur-trigger reopen {popup_label}");
        return Ok("closed".to_string());
    }

    let parent = app
        .get_webview_window(&source_label)
        .ok_or_else(|| format!("source window not found: {source_label}"))?;
    let source_scale = parent
        .scale_factor()
        .map_err(|error| format!("failed to read source scale factor: {error}"))?;
    let source_position = parent
        .inner_position()
        .map_err(|error| format!("failed to read source inner position: {error}"))?;
    let source_x = source_position.x as f64 / source_scale;
    let source_y = source_position.y as f64 / source_scale;
    let gap = 8.0;
    let mut x = source_x + trigger_left + trigger_width / 2.0 - width / 2.0;
    let mut y = source_y + trigger_top - height - gap;

    if let Some(monitor) = parent
        .current_monitor()
        .map_err(|error| format!("failed to read source monitor: {error}"))?
    {
        let work_area = monitor.work_area();
        let work_scale = monitor.scale_factor();
        let work_x = work_area.position.x as f64 / work_scale;
        let work_y = work_area.position.y as f64 / work_scale;
        let work_width = work_area.size.width as f64 / work_scale;
        let work_height = work_area.size.height as f64 / work_scale;
        if y < work_y {
            y = source_y + trigger_top + trigger_height + gap;
        }
        let max_x = work_x.max(work_x + work_width - width);
        let max_y = work_y.max(work_y + work_height - height);
        x = x.clamp(work_x, max_x);
        y = y.clamp(work_y, max_y);
    }

    popup
        .set_position(tauri::LogicalPosition::new(x, y))
        .map_err(|error| format!("failed to position sidebar menu window: {error}"))?;
    popup
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|error| format!("failed to resize sidebar menu window: {error}"))?;
    if let Err(error) = app.emit_to(&popup_label, "risu://sidebar-menu-blur-arm", false) {
        eprintln!("[TauriSidebarMenu] Failed to disarm popup blur close {popup_label}: {error}");
    }
    popup
        .show()
        .map_err(|error| format!("failed to show sidebar menu window: {error}"))?;
    popup
        .set_focus()
        .map_err(|error| format!("failed to focus sidebar menu window: {error}"))?;
    if let Err(error) = app.emit_to(&popup_label, "risu://sidebar-menu-blur-arm", true) {
        eprintln!("[TauriSidebarMenu] Failed to arm popup blur close {popup_label}: {error}");
    }
    eprintln!("[TauriSidebarMenu] Reused and showed popup {popup_label}");
    Ok("opened".to_string())
}

#[tauri::command]
async fn hide_sidebar_menu_window(
    app: AppHandle,
    state: tauri::State<'_, SidebarMenuWindowState>,
    popup_label: String,
    reason: String,
) -> Result<(), String> {
    validate_sidebar_menu_label(&popup_label)?;
    if let Some(popup) = app.get_webview_window(&popup_label) {
        popup
            .hide()
            .map_err(|error| format!("failed to hide sidebar menu window: {error}"))?;
        if reason == "blur" {
            if let Ok(mut hidden) = state.last_blur_hide.lock() {
                hidden.insert(popup_label.clone(), std::time::Instant::now());
            }
        } else if let Ok(mut hidden) = state.last_blur_hide.lock() {
            hidden.remove(&popup_label);
        }
        eprintln!("[TauriSidebarMenu] Hid popup {popup_label} ({reason})");
    }
    Ok(())
}

#[tauri::command]
async fn close_sidebar_menu_window(
    app: AppHandle,
    state: tauri::State<'_, SidebarMenuWindowState>,
    popup_label: String,
) -> Result<(), String> {
    validate_sidebar_menu_label(&popup_label)?;
    if let Some(popup) = app.get_webview_window(&popup_label) {
        popup
            .close()
            .map_err(|error| format!("failed to close sidebar menu window: {error}"))?;
    }
    if let Ok(mut ready) = state.ready.lock() {
        ready.remove(&popup_label);
    }
    if let Ok(mut hidden) = state.last_blur_hide.lock() {
        hidden.remove(&popup_label);
    }
    if let Ok(mut first_open) = state.first_open_pending.lock() {
        first_open.remove(&popup_label);
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn configure_linux_gstreamer_paths() {
    // Ensure GStreamer can locate host plugins across various Linux distros (Arch, Fedora, Debian/Ubuntu)
    // when running from an AppImage or standalone binary where plugin paths differ.
    let candidate_gst_paths = [
        "/usr/lib/gstreamer-1.0",
        "/usr/lib64/gstreamer-1.0",
        "/usr/lib/x86_64-linux-gnu/gstreamer-1.0",
        "/usr/lib/aarch64-linux-gnu/gstreamer-1.0",
    ];
    let existing_gst_paths: Vec<String> = candidate_gst_paths
        .iter()
        .filter(|p| Path::new(p).is_dir())
        .map(|p| p.to_string())
        .collect();

    if !existing_gst_paths.is_empty() {
        match std::env::var("GST_PLUGIN_SYSTEM_PATH_1_0") {
            Ok(current) if !current.is_empty() => {
                let mut paths: Vec<String> = current.split(':').map(|s| s.to_string()).collect();
                for p in existing_gst_paths {
                    if !paths.contains(&p) {
                        paths.push(p);
                    }
                }
                std::env::set_var("GST_PLUGIN_SYSTEM_PATH_1_0", paths.join(":"));
            }
            _ => {
                std::env::set_var("GST_PLUGIN_SYSTEM_PATH_1_0", existing_gst_paths.join(":"));
            }
        }
    }
}

struct TauriOpenedFiles(String);
fn handle_file_associations(app: AppHandle, files: Vec<PathBuf>) {
    let asset_protocol_scope = app.asset_protocol_scope();

    for file in &files {
        asset_protocol_scope.allow_file(file);
    }

    app.emit_to("main", "tauri-opened-files", &files);

    let files = serde_json::to_string(&files)
    .expect("failed to serialize file paths");

    app.manage(TauriOpenedFiles(files));


}

fn main() {
    #[cfg(target_os = "windows")]
    {
        use windows::core::w;
        use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
        unsafe {
            let _ = SetCurrentProcessExplicitAppUserModelID(w!("com.github.nevaeh5379.haejeokrisuai"));
        }
    }

    #[cfg(target_os = "linux")]
    {
        linux_renderer::configure();
        std::env::set_var("GDK_BACKEND", "wayland");
        configure_linux_gstreamer_paths();
        // KWin resolves the titlebar icon through the Wayland app-id, which
        // is derived from the executable name. Portable launches (AppImage,
        // bare binary) have no installed desktop entry, so register a hidden
        // user-level entry before the window is created.
        linux_wayland::app_icon::register();
    }

    let mut context = tauri::generate_context!();
    #[cfg(desktop)]
    desktop_startup::configure_directories(&mut context);

    let mut builder = tauri::Builder::default();

    // Reserve the new identifier before starting any migration work.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }

            let (remaining_args, shortcut_target) =
                windows_shortcut::extract_args_and_chat_target(args.into_iter().skip(1));
            if let Some(target) = shortcut_target {
                windows_shortcut::handle_chat_shortcut_target(app, target);
            }

            let base_dir = PathBuf::from(cwd);
            let file_path: Vec<PathBuf> = remaining_args
                .into_iter()
                .filter(|arg| !arg.starts_with('-'))
                .filter_map(|arg| {
                    let path = PathBuf::from(arg);

                    let full_path = if path.is_relative() {
                        base_dir.join(path)
                    } else {
                        path
                    };

                    std::fs::canonicalize(full_path).ok()
                })
                .collect();
            if !file_path.is_empty() {
                handle_file_associations(app.clone(), file_path);
            }
        }));
        builder = builder.setup(|app| {
            #[cfg(target_os = "windows")]
            windows_installed_app::sync_display_name();
            desktop_startup::start(app.handle());
            let (remaining_args, shortcut_target) =
                windows_shortcut::extract_args_and_chat_target(std::env::args().skip(1));
            if let Some(target) = shortcut_target {
                windows_shortcut::handle_chat_shortcut_target(app.handle(), target);
            }

            let mut files = Vec::new();

            for maybe_file in remaining_args {
                if maybe_file.starts_with('-') {
                    continue;
                }

                if let Ok(url) = url::Url::parse(&maybe_file) {
                    if let Ok(path) = url.to_file_path() {
                        files.push(path);
                    } 
                } else {
                    files.push(PathBuf::from(maybe_file));
                }
            }
            handle_file_associations(app.handle().clone(), files);
            Ok(())
        });
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(macos_vibrancy::init());
    }

    #[cfg(target_os = "windows")]
    {
        builder = builder.plugin(windows_titlebar::init());
    }

    #[cfg(target_os = "linux")]
    {
        builder = builder.plugin(linux_wayland::init());
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder.on_menu_event(|app, event| {
            handle_haejeok_app_menu(app, event.id().as_ref());
        });
    }

    builder
        .manage(SidebarMenuWindowState::default())
        .manage(windows_shortcut::PendingChatShortcutState::default())
        .manage(sqlite_transaction::SqliteStreamTransactionState::default())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            get_safe_mode,
            get_app_display_name,
            native_request,
            streamed_fetch,
            cancel_streamed_fetch,
            cancel_all_streamed_fetch,
            oauth_login,
            sqlite_transaction::sqlite_execute_transaction,
            sqlite_transaction::sqlite_begin_stream_transaction,
            sqlite_transaction::sqlite_execute_stream_transaction_chunk,
            sqlite_transaction::sqlite_commit_stream_transaction,
            sqlite_transaction::sqlite_rollback_stream_transaction,
            set_risu_native_appearance,
            set_macos_native_sidebar_blur,
            set_risu_windows_backdrop,
            set_linux_window_decoration_preference,
            set_linux_decoration_colors,
            get_linux_window_capabilities,
            update_app_navigation_menu,
            prepare_sidebar_menu_window,
            mark_sidebar_menu_window_ready,
            is_sidebar_menu_window_ready,
            toggle_sidebar_menu_window,
            hide_sidebar_menu_window,
            close_sidebar_menu_window,
            windows_shortcut::take_pending_chat_shortcut,
            windows_shortcut::create_windows_chat_shortcut
        ])
        .run(context)
        .expect("error while running tauri application")
}

fn header_map_to_json(header_map: &HeaderMap) -> serde_json::Value {
    let mut map = HashMap::new();
    for (key, value) in header_map {
        map.insert(
            key.as_str().to_string(),
            value.to_str().unwrap().to_string(),
        );
    }
    json!(map)
}
