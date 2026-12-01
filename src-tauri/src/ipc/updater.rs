//! 应用内更新：检查版本、流式下载（带实时进度与取消）、校验与安装引导。

use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

use super::misc::make_curl_command;

const GITHUB_REPO: &str = "Arbor4/ArborMark";

#[derive(Clone, Debug, PartialEq, Eq)]
struct ReleaseAsset {
    name: String,
    download_url: String,
    size: u64,
}

#[derive(Clone)]
struct ActiveDownload {
    generation: u64,
    cancelled: Arc<AtomicBool>,
    pid: Arc<Mutex<Option<u32>>>,
}

static DOWNLOAD_GEN: AtomicU64 = AtomicU64::new(0);
static ACTIVE_DOWNLOAD: OnceLock<Mutex<Option<ActiveDownload>>> = OnceLock::new();

fn active_download_slot() -> &'static Mutex<Option<ActiveDownload>> {
    ACTIVE_DOWNLOAD.get_or_init(|| Mutex::new(None))
}

fn kill_pid(pid: u32) {
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status();
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("taskkill")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["/F", "/PID", &pid.to_string()])
            .status();
    }
}

fn cancel_active_download_internal() {
    if let Ok(mut guard) = active_download_slot().lock() {
        if let Some(active) = guard.take() {
            active.cancelled.store(true, Ordering::SeqCst);
            if let Ok(pid_guard) = active.pid.lock() {
                if let Some(pid) = *pid_guard {
                    kill_pid(pid);
                }
            }
        }
    }
}

struct DownloadSlotCleanup {
    generation: u64,
}

impl Drop for DownloadSlotCleanup {
    fn drop(&mut self) {
        if let Ok(mut guard) = active_download_slot().lock() {
            if guard.as_ref().is_some_and(|a| a.generation == self.generation) {
                *guard = None;
            }
        }
    }
}

fn updates_dir() -> PathBuf {
    dirs::cache_dir()
        .or_else(dirs::download_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("ArborMark")
        .join("updates")
}

fn is_safe_asset_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 180
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.starts_with('.')
}

fn is_allowed_download_url(url: &str) -> bool {
    url.starts_with("https://github.com/")
        || url.starts_with("https://objects.githubusercontent.com/")
        || url.starts_with("https://release-assets.githubusercontent.com/")
}

fn parse_release_assets_array(items: &[Value]) -> Vec<ReleaseAsset> {
    items
        .iter()
        .filter_map(|item| {
            let name = item.get("name").and_then(Value::as_str)?.trim().to_string();
            let download_url = item
                .get("browser_download_url")
                .and_then(Value::as_str)?
                .trim()
                .to_string();
            let size = item.get("size").and_then(Value::as_u64).unwrap_or(0);
            if name.is_empty() || download_url.is_empty() {
                return None;
            }
            Some(ReleaseAsset {
                name,
                download_url,
                size,
            })
        })
        .collect()
}

fn parse_github_release_json(body: &str) -> Option<(String, String, String, String, Vec<ReleaseAsset>)> {
    let v: Value = serde_json::from_str(body).ok()?;
    let tag = v.get("tag_name").and_then(Value::as_str)?.trim();
    let latest = tag.trim_start_matches(['v', 'V']).to_string();
    if latest.is_empty() {
        return None;
    }
    let release_url = v
        .get("html_url")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("https://github.com/{GITHUB_REPO}/releases/tag/{tag}"));
    let notes = v
        .get("body")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let published_at = v
        .get("published_at")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let assets = v
        .get("assets")
        .and_then(Value::as_array)
        .map(|arr| parse_release_assets_array(arr))
        .unwrap_or_default();
    Some((latest, release_url, notes, published_at, assets))
}

fn xml_between<'a>(src: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let start = src.find(open)? + open.len();
    let rest = &src[start..];
    let end = rest.find(close)?;
    Some(&rest[..end])
}

fn strip_basic_html(raw: &str) -> String {
    let decoded = raw
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");
    let mut out = String::with_capacity(decoded.len());
    let mut in_tag = false;
    for ch in decoded.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.trim().to_string()
}

pub(crate) fn parse_releases_atom(xml: &str) -> Option<(String, String, String, String)> {
    let entry = xml_between(xml, "<entry>", "</entry>")?;
    let href = entry
        .split("href=\"")
        .nth(1)
        .and_then(|s| s.split('"').next())?;
    let tag = href.rsplit('/').next()?.trim();
    let latest = tag.trim_start_matches(['v', 'V']).to_string();
    if latest.is_empty() {
        return None;
    }
    let published_at = xml_between(entry, "<updated>", "</updated>")
        .unwrap_or("")
        .trim()
        .to_string();
    let notes = entry
        .find("<content")
        .and_then(|i| {
            let after = &entry[i..];
            let gt = after.find('>')?;
            let inner = &after[gt + 1..];
            let end = inner.find("</content>")?;
            Some(strip_basic_html(&inner[..end]))
        })
        .unwrap_or_default();
    Some((latest, href.to_string(), notes, published_at))
}

pub(crate) fn parse_latest_redirect_headers(headers: &str) -> Option<(String, String)> {
    for line in headers.lines() {
        let Some((name, val)) = line.split_once(':') else {
            continue;
        };
        if name.trim().eq_ignore_ascii_case("location") {
            let loc = val.trim();
            if loc.contains("/releases/tag/") {
                let tag = loc.rsplit('/').next()?.trim();
                let latest = tag.trim_start_matches(['v', 'V']).to_string();
                if !latest.is_empty() {
                    let url = if loc.starts_with("http") {
                        loc.to_string()
                    } else {
                        format!("https://github.com{loc}")
                    };
                    return Some((latest, url));
                }
            }
        }
    }
    None
}

fn parse_expanded_assets_html(html: &str) -> Vec<ReleaseAsset> {
    let prefix = format!("/{GITHUB_REPO}/releases/download/");
    let mut assets = Vec::new();
    let mut rest = html;
    while let Some(idx) = rest.find(&prefix) {
        let after = &rest[idx..];
        let end = after.find('"').unwrap_or(after.len());
        let rel = &after[..end];
        let file_name = rel.rsplit('/').next().unwrap_or("").trim().to_string();
        if !file_name.is_empty() && !assets.iter().any(|a: &ReleaseAsset| a.name == file_name) {
            assets.push(ReleaseAsset {
                name: file_name,
                download_url: format!("https://github.com{rel}"),
                size: 0,
            });
        }
        rest = &after[end..];
    }
    assets
}

fn fetch_expanded_assets(tag: &str) -> Vec<ReleaseAsset> {
    let url = format!("https://github.com/{GITHUB_REPO}/releases/expanded_assets/{tag}");
    let Ok(out) = make_curl_command(10).args(["-sL", &url]).output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let html = String::from_utf8_lossy(&out.stdout);
    parse_expanded_assets_html(&html)
}

fn current_linux_pkg_preference() -> Vec<&'static str> {
    if std::env::var_os("APPIMAGE").is_some() {
        return vec![".AppImage", ".deb", ".rpm"];
    }
    if Path::new("/usr/bin/dpkg").exists() {
        return vec![".deb", ".AppImage", ".rpm"];
    }
    if Path::new("/usr/bin/rpm").exists() {
        return vec![".rpm", ".AppImage", ".deb"];
    }
    vec![".AppImage", ".deb", ".rpm"]
}

fn select_platform_asset_for(
    assets: &[ReleaseAsset],
    os: &str,
    arch: &str,
    linux_prefs: &[&str],
) -> (Option<ReleaseAsset>, Option<String>) {
    let sha256_url = assets
        .iter()
        .find(|a| a.name == "SHA256SUMS.txt")
        .map(|a| a.download_url.clone());

    let picked = match (os, arch) {
        ("macos", "aarch64") => assets
            .iter()
            .find(|a| a.name.ends_with(".dmg") && (a.name.contains("aarch64") || a.name.contains("arm64")))
            .or_else(|| assets.iter().find(|a| a.name.ends_with(".dmg"))),
        ("macos", "x86_64") => assets
            .iter()
            .find(|a| a.name.ends_with(".dmg") && (a.name.contains("x64") || a.name.contains("x86_64")))
            .or_else(|| assets.iter().find(|a| a.name.ends_with(".dmg"))),
        ("windows", "x86_64") => assets
            .iter()
            .find(|a| a.name.ends_with("x64-setup.exe"))
            .or_else(|| assets.iter().find(|a| a.name.ends_with("x64-setup-offline.exe")))
            .or_else(|| assets.iter().find(|a| a.name.ends_with(".exe") && a.name.contains("x64")))
            .or_else(|| assets.iter().find(|a| a.name.ends_with(".msi") && a.name.contains("x64"))),
        ("windows", "aarch64") => assets
            .iter()
            .find(|a| a.name.ends_with("arm64-setup.exe"))
            .or_else(|| assets.iter().find(|a| a.name.ends_with("arm64-setup-offline.exe")))
            .or_else(|| assets.iter().find(|a| a.name.ends_with(".exe") && a.name.contains("arm64")))
            .or_else(|| assets.iter().find(|a| a.name.ends_with(".msi") && a.name.contains("arm64"))),
        ("linux", "x86_64") => {
            let mut matched = None;
            for ext in linux_prefs {
                matched = assets.iter().find(|a| {
                    a.name.ends_with(ext)
                        && (a.name.contains("amd64") || a.name.contains("x86_64") || a.name.contains("x64"))
                });
                if matched.is_some() {
                    break;
                }
            }
            matched
        }
        ("linux", "aarch64") => {
            let mut matched = None;
            for ext in linux_prefs {
                matched = assets
                    .iter()
                    .find(|a| a.name.ends_with(ext) && (a.name.contains("aarch64") || a.name.contains("arm64")));
                if matched.is_some() {
                    break;
                }
            }
            matched
        }
        _ => None,
    };

    (picked.cloned(), sha256_url)
}

fn fallback_asset_for(latest: &str, release_url: &str) -> (Option<ReleaseAsset>, Option<String>) {
    let tag = release_url
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("v{latest}"));
    let expanded = fetch_expanded_assets(&tag);
    if !expanded.is_empty() {
        let prefs = current_linux_pkg_preference();
        return select_platform_asset_for(&expanded, std::env::consts::OS, std::env::consts::ARCH, &prefs);
    }

    let suffix = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some(format!("ArborMark_{latest}_aarch64.dmg")),
        ("macos", "x86_64") => Some(format!("ArborMark_{latest}_x64.dmg")),
        ("windows", "x86_64") => Some(format!("ArborMark_{latest}_x64-setup.exe")),
        ("windows", "aarch64") => Some(format!("ArborMark_{latest}_arm64-setup.exe")),
        ("linux", "x86_64") => Some(format!("ArborMark_{latest}_amd64.AppImage")),
        ("linux", "aarch64") => Some(format!("ArborMark_{latest}_aarch64.AppImage")),
        _ => None,
    };

    let asset = suffix.map(|name| ReleaseAsset {
        download_url: format!("https://github.com/{GITHUB_REPO}/releases/download/{tag}/{name}"),
        name,
        size: 0,
    });
    let sha_url = Some(format!(
        "https://github.com/{GITHUB_REPO}/releases/download/{tag}/SHA256SUMS.txt"
    ));
    (asset, sha_url)
}

fn fetch_latest_release_sync(
    include_beta: bool,
) -> Result<(String, String, String, String, Vec<ReleaseAsset>), String> {
    // 1. 首选 GitHub REST API（提供完整 Markdown 更新日志与安装包资产列表）
    let api_url = if include_beta {
        format!("https://api.github.com/repos/{GITHUB_REPO}/releases?per_page=10")
    } else {
        format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest")
    };
    if let Ok(out) = make_curl_command(10)
        .args([
            "-sL",
            "-H",
            "Accept: application/vnd.github.v3+json",
            "-w",
            "\n%{http_code}",
            &api_url,
        ])
        .output()
    {
        if out.status.success() {
            let raw = String::from_utf8_lossy(&out.stdout);
            if let Some((body, code)) = raw.rsplit_once('\n') {
                if code.trim() == "200" {
                    if include_beta {
                        if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(body) {
                            if let Some(first) = items.first() {
                                if let Some(parsed) = parse_github_release_json(&first.to_string()) {
                                    return Ok(parsed);
                                }
                            }
                        }
                    } else if let Some(parsed) = parse_github_release_json(body) {
                        return Ok(parsed);
                    }
                }
            }
        }
    }

    // 2. 备用：GitHub Releases Atom Feed（无 60 次/小时 API 限流，返回最新标签与简要说明）
    let atom_url = format!("https://github.com/{GITHUB_REPO}/releases.atom");
    if let Ok(out) = make_curl_command(10).args(["-sL", &atom_url]).output() {
        if out.status.success() {
            let xml = String::from_utf8_lossy(&out.stdout);
            if let Some((latest, release_url, notes, published_at)) = parse_releases_atom(&xml) {
                return Ok((latest, release_url, notes, published_at, Vec::new()));
            }
        }
    }

    // 3. 兜底：轻量 HEAD 请求抓取 /releases/latest 的 302 Location（无 API 限流，体积极小）
    let latest_url = format!("https://github.com/{GITHUB_REPO}/releases/latest");
    if let Ok(out) = make_curl_command(10).args(["-sI", &latest_url]).output() {
        if out.status.success() {
            let headers = String::from_utf8_lossy(&out.stdout);
            if let Some((latest, release_url)) = parse_latest_redirect_headers(&headers) {
                return Ok((latest, release_url, String::new(), String::new(), Vec::new()));
            }
        }
    }

    Err("无法连接到 GitHub Releases".to_string())
}

/// `updater.checkForUpdates` / `setting.checkUpdates`
pub async fn check_for_updates(payload: &Value) -> Result<Value, String> {
    let include_beta = payload
        .get("channel")
        .and_then(Value::as_str)
        .map(|s| s == "beta")
        .unwrap_or(false);
    let current = env!("CARGO_PKG_VERSION").to_string();
    let (latest, release_url, notes, published_at, assets) =
        tauri::async_runtime::spawn_blocking(move || fetch_latest_release_sync(include_beta))
            .await
            .map_err(|e| format!("检查更新任务异常: {e}"))??;

    let (asset, sha256_url) = if assets.is_empty() {
        let l = latest.clone();
        let ru = release_url.clone();
        tauri::async_runtime::spawn_blocking(move || fallback_asset_for(&l, &ru))
            .await
            .unwrap_or((None, None))
    } else {
        let prefs = current_linux_pkg_preference();
        select_platform_asset_for(&assets, std::env::consts::OS, std::env::consts::ARCH, &prefs)
    };

    let (download_url, asset_name, asset_size) = match asset {
        Some(a) => (Some(a.download_url), Some(a.name), a.size),
        None => (None, None, 0),
    };

    Ok(json!({
        "currentVersion": current,
        "latestVersion": latest,
        "releaseUrl": release_url,
        "releaseNotes": notes,
        "publishedAt": published_at,
        "downloadUrl": download_url,
        "assetName": asset_name,
        "assetSize": asset_size,
        "sha256Url": sha256_url,
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "upToDate": latest == current,
        "version": current,
    }))
}

fn parse_last_content_length(headers_text: &str) -> u64 {
    let mut length = 0u64;
    for line in headers_text.lines() {
        let Some((name, val)) = line.split_once(':') else {
            continue;
        };
        if name.trim().eq_ignore_ascii_case("content-length") {
            if let Ok(parsed) = val.trim().parse::<u64>() {
                if parsed > 0 {
                    length = parsed;
                }
            }
        }
    }
    length
}

fn parse_sha256_for_asset(sums_text: &str, asset_name: &str) -> Option<String> {
    for line in sums_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let hash = parts.next()?;
        let name = parts.next()?.trim_start_matches('*');
        if name == asset_name && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

fn compute_file_sha256(path: &Path) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("shasum")
            .args(["-a", "256"])
            .arg(path)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        return text
            .split_whitespace()
            .next()
            .map(|s| s.to_ascii_lowercase());
    }
    #[cfg(target_os = "linux")]
    {
        let out = std::process::Command::new("sha256sum")
            .arg(path)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        return text
            .split_whitespace()
            .next()
            .map(|s| s.to_ascii_lowercase());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("certutil")
            .creation_flags(CREATE_NO_WINDOW)
            .arg("-hashfile")
            .arg(path)
            .arg("SHA256")
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            let clean: String = line.chars().filter(|c| !c.is_whitespace()).collect();
            if clean.len() == 64 && clean.chars().all(|c| c.is_ascii_hexdigit()) {
                return Some(clean.to_ascii_lowercase());
            }
        }
        return None;
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        let _ = path;
        None
    }
}

fn verify_sha256_against_url(file_path: &Path, asset_name: &str, sha256_url: &str) -> Result<bool, String> {
    if !is_allowed_download_url(sha256_url) {
        return Ok(false);
    }
    let Ok(out) = make_curl_command(15).args(["-sL", "--fail", sha256_url]).output() else {
        return Ok(false);
    };
    if !out.status.success() {
        return Ok(false);
    }
    let sums = String::from_utf8_lossy(&out.stdout);
    let Some(expected_hash) = parse_sha256_for_asset(&sums, asset_name) else {
        return Ok(false);
    };
    let Some(actual_hash) = compute_file_sha256(file_path) else {
        return Ok(false);
    };
    if actual_hash != expected_hash {
        return Err("安装包 SHA-256 校验和不匹配，文件可能已损坏".to_string());
    }
    Ok(true)
}

fn cleanup_old_updates(dir: &Path, keep_name: &str) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str != keep_name {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn emit_progress(app: &AppHandle, payload: Value) {
    let _ = app.emit("updater:progress", payload);
}

fn download_update_sync(
    app: &AppHandle,
    url: String,
    asset_name: String,
    expected_size: u64,
    sha256_url: Option<String>,
) -> Result<Value, String> {
    if !is_allowed_download_url(&url) {
        return Err("不支持的更新下载地址".to_string());
    }
    if !is_safe_asset_filename(&asset_name) {
        return Err("无效的安装包文件名".to_string());
    }

    let dir = updates_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建更新缓存目录: {e}"))?;
    cleanup_old_updates(&dir, &asset_name);

    let dest_path = dir.join(&asset_name);
    let part_path = dir.join(format!("{asset_name}.part"));
    let hdr_path = dir.join(format!("{asset_name}.headers"));
    let _ = std::fs::remove_file(&part_path);
    let _ = std::fs::remove_file(&hdr_path);

    // 若已完整缓存目标安装包且大小一致，直接复用
    if expected_size > 0 && dest_path.exists() {
        if let Ok(meta) = std::fs::metadata(&dest_path) {
            if meta.len() == expected_size {
                let verified = match sha256_url.as_deref() {
                    Some(s_url) if !s_url.is_empty() => verify_sha256_against_url(&dest_path, &asset_name, s_url),
                    _ => Ok(false),
                };
                match verified {
                    Ok(v) => {
                        let path_str = dest_path.to_string_lossy().to_string();
                        emit_progress(
                            app,
                            json!({
                                "status": "downloaded",
                                "downloaded": expected_size,
                                "total": expected_size,
                                "percent": 100.0,
                                "speed": 0,
                                "filePath": path_str,
                                "assetName": asset_name,
                                "verified": v,
                            }),
                        );
                        return Ok(json!({
                            "filePath": dest_path,
                            "assetName": asset_name,
                            "size": expected_size,
                            "verified": v,
                        }));
                    }
                    Err(_) => {
                        let _ = std::fs::remove_file(&dest_path);
                    }
                }
            }
        }
    }

    cancel_active_download_internal();
    let generation = DOWNLOAD_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let cancelled = Arc::new(AtomicBool::new(false));
    let pid_holder = Arc::new(Mutex::new(None));
    if let Ok(mut guard) = active_download_slot().lock() {
        *guard = Some(ActiveDownload {
            generation,
            cancelled: Arc::clone(&cancelled),
            pid: Arc::clone(&pid_holder),
        });
    }
    let _cleanup = DownloadSlotCleanup { generation };

    emit_progress(
        app,
        json!({
            "status": "downloading",
            "downloaded": 0u64,
            "total": expected_size,
            "percent": 0.0,
            "speed": 0u64,
            "assetName": asset_name,
        }),
    );

    let mut cmd = make_curl_command(600);
    cmd.args(["-L", "--fail", "--silent", "--show-error", "-D"])
        .arg(&hdr_path)
        .arg("-o")
        .arg(&part_path)
        .arg(&url)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| format!("启动下载进程失败: {e}"))?;
    if let Ok(mut guard) = pid_holder.lock() {
        *guard = Some(child.id());
    }

    let mut last_bytes = 0u64;
    let mut last_tick = std::time::Instant::now();
    let mut smoothed_speed = 0.0f64;
    let mut total = expected_size;

    let exit_status = loop {
        if cancelled.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = std::fs::remove_file(&part_path);
            let _ = std::fs::remove_file(&hdr_path);
            emit_progress(app, json!({ "status": "cancelled", "assetName": asset_name }));
            return Err("已取消下载".to_string());
        }

        if total == 0 {
            if let Ok(hdrs) = std::fs::read_to_string(&hdr_path) {
                let parsed = parse_last_content_length(&hdrs);
                if parsed > 0 {
                    total = parsed;
                }
            }
        }

        let downloaded = std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        let now = std::time::Instant::now();
        let elapsed = now.duration_since(last_tick).as_secs_f64();
        if elapsed >= 0.14 {
            let delta = downloaded.saturating_sub(last_bytes) as f64;
            let inst_speed = if elapsed > 0.0 { delta / elapsed } else { 0.0 };
            smoothed_speed = if smoothed_speed <= 0.0 {
                inst_speed
            } else {
                smoothed_speed * 0.65 + inst_speed * 0.35
            };
            last_bytes = downloaded;
            last_tick = now;

            let percent = if total > 0 {
                ((downloaded as f64 / total as f64) * 100.0).clamp(0.0, 99.5)
            } else {
                0.0
            };
            emit_progress(
                app,
                json!({
                    "status": "downloading",
                    "downloaded": downloaded,
                    "total": total,
                    "percent": percent,
                    "speed": smoothed_speed.round() as u64,
                    "assetName": asset_name,
                }),
            );
        }

        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(120)),
            Err(e) => {
                let _ = child.kill();
                let _ = std::fs::remove_file(&part_path);
                let _ = std::fs::remove_file(&hdr_path);
                return Err(format!("监控下载进程失败: {e}"));
            }
        }
    };

    let _ = std::fs::remove_file(&hdr_path);

    if cancelled.load(Ordering::SeqCst) {
        let _ = std::fs::remove_file(&part_path);
        emit_progress(app, json!({ "status": "cancelled", "assetName": asset_name }));
        return Err("已取消下载".to_string());
    }

    if !exit_status.success() {
        let mut stderr_buf = String::new();
        if let Some(mut err) = child.stderr.take() {
            let _ = err.read_to_string(&mut stderr_buf);
        }
        let _ = std::fs::remove_file(&part_path);
        let msg = if stderr_buf.trim().is_empty() {
            "下载安装包失败，请检查网络连接".to_string()
        } else {
            format!("下载失败: {}", stderr_buf.trim())
        };
        emit_progress(
            app,
            json!({ "status": "error", "error": msg, "assetName": asset_name }),
        );
        return Err(msg);
    }

    let final_size = std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
    if final_size == 0 {
        let _ = std::fs::remove_file(&part_path);
        let msg = "下载的安装包为空，请重试".to_string();
        emit_progress(
            app,
            json!({ "status": "error", "error": msg, "assetName": asset_name }),
        );
        return Err(msg);
    }

    let verified = if let Some(s_url) = sha256_url.as_deref().filter(|s| !s.is_empty()) {
        emit_progress(
            app,
            json!({
                "status": "verifying",
                "downloaded": final_size,
                "total": final_size,
                "percent": 100.0,
                "speed": 0u64,
                "assetName": asset_name,
            }),
        );
        match verify_sha256_against_url(&part_path, &asset_name, s_url) {
            Ok(v) => v,
            Err(err_msg) => {
                let _ = std::fs::remove_file(&part_path);
                emit_progress(
                    app,
                    json!({ "status": "error", "error": err_msg, "assetName": asset_name }),
                );
                return Err(err_msg);
            }
        }
    } else {
        false
    };

    if dest_path.exists() {
        let _ = std::fs::remove_file(&dest_path);
    }
    std::fs::rename(&part_path, &dest_path).map_err(|e| format!("保存安装包失败: {e}"))?;

    #[cfg(unix)]
    if asset_name.ends_with(".AppImage") {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(&dest_path) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = std::fs::set_permissions(&dest_path, perms);
        }
    }

    let dest_str = dest_path.to_string_lossy().to_string();
    emit_progress(
        app,
        json!({
            "status": "downloaded",
            "downloaded": final_size,
            "total": final_size,
            "percent": 100.0,
            "speed": 0u64,
            "filePath": dest_str,
            "assetName": asset_name,
            "verified": verified,
        }),
    );

    Ok(json!({
        "filePath": dest_path,
        "assetName": asset_name,
        "size": final_size,
        "verified": verified,
    }))
}

/// `updater.downloadUpdate`：下载当前平台更新安装包并持续派发 `updater:progress` 事件。
pub async fn download_update(app: &AppHandle, payload: &Value) -> Result<Value, String> {
    let url = payload
        .get("url")
        .and_then(Value::as_str)
        .ok_or("缺少下载地址")?
        .trim()
        .to_string();
    let asset_name = payload
        .get("assetName")
        .or_else(|| payload.get("fileName"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| url.rsplit('/').next().map(str::to_string))
        .ok_or("缺少安装包文件名")?;
    let expected_size = payload
        .get("assetSize")
        .or_else(|| payload.get("expectedSize"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let sha256_url = payload
        .get("sha256Url")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string());

    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        download_update_sync(&app_clone, url, asset_name, expected_size, sha256_url)
    })
    .await
    .map_err(|e| format!("下载更新任务异常: {e}"))?
}

/// `updater.cancelDownload`：取消正在进行的安装包下载。
pub fn cancel_download() -> Result<Value, String> {
    cancel_active_download_internal();
    Ok(json!(true))
}

#[cfg(target_os = "macos")]
fn find_writable_macos_app_bundle() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        return None;
    }
    let exe = std::env::current_exe().ok()?;
    let contents = exe.parent()?.parent()?;
    if contents.file_name()?.to_str()? != "Contents" {
        return None;
    }
    let app_bundle = contents.parent()?;
    if app_bundle.extension()?.to_str()? != "app" {
        return None;
    }
    let s = app_bundle.to_string_lossy();
    if s.starts_with("/Volumes/") || s.contains("/target/") {
        return None;
    }
    let parent = app_bundle.parent()?;
    // 探测父目录与当前 .app 是否可写（比如系统 /Applications 下标准用户可能无权限）
    let probe = parent.join(".arbormark-write-probe");
    if std::fs::write(&probe, b"ok").is_ok() {
        let _ = std::fs::remove_file(&probe);
        Some(app_bundle.to_path_buf())
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
fn try_macos_seamless_dmg_install(dmg_path: &Path, target_app: &Path) -> Result<(), String> {
    let parent = target_app.parent().ok_or("无效的应用目录")?;
    let mount_dir = std::env::temp_dir().join(format!("arbormark-mount-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&mount_dir);
    std::fs::create_dir_all(&mount_dir).map_err(|e| format!("创建临时挂载点失败: {e}"))?;

    let attach_out = std::process::Command::new("hdiutil")
        .arg("attach")
        .args(["-nobrowse", "-readonly", "-mountpoint"])
        .arg(&mount_dir)
        .arg(dmg_path)
        .output()
        .map_err(|e| format!("挂载 DMG 失败: {e}"))?;

    if !attach_out.status.success() {
        let _ = std::fs::remove_dir_all(&mount_dir);
        return Err("hdiutil 挂载失败".to_string());
    }

    let source_app = mount_dir.join("ArborMark.app");
    let staging_app = parent.join(".ArborMark-update.app");
    let _ = std::fs::remove_dir_all(&staging_app);

    let copy_res = if source_app.exists() {
        std::process::Command::new("ditto")
            .arg(&source_app)
            .arg(&staging_app)
            .status()
    } else {
        Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "DMG 中未找到 ArborMark.app",
        ))
    };

    let _ = std::process::Command::new("hdiutil")
        .args(["detach", "-force"])
        .arg(&mount_dir)
        .status();
    let _ = std::fs::remove_dir_all(&mount_dir);

    match copy_res {
        Ok(st) if st.success() && staging_app.exists() => {}
        _ => {
            let _ = std::fs::remove_dir_all(&staging_app);
            return Err("暂存新版应用包失败".to_string());
        }
    }

    let pid = std::process::id();
    let script = r#"
PID="$1"
APP="$2"
STAGE="$3"
BAK="${APP}.bak"
i=0
while kill -0 "$PID" 2>/dev/null && [ $i -lt 50 ]; do
  sleep 0.2
  i=$((i+1))
done
rm -rf "$BAK"
if [ -d "$APP" ]; then
  mv "$APP" "$BAK" || exit 1
fi
if mv "$STAGE" "$APP"; then
  xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true
  rm -rf "$BAK"
  open -n "$APP"
else
  [ -d "$BAK" ] && mv "$BAK" "$APP"
fi
"#;
    std::process::Command::new("sh")
        .arg("-c")
        .arg(script)
        .arg("--")
        .arg(pid.to_string())
        .arg(target_app)
        .arg(&staging_app)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| {
            let _ = std::fs::remove_dir_all(&staging_app);
            format!("启动替换脚本失败: {e}")
        })?;

    Ok(())
}

fn schedule_app_exit(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(300));
        app.exit(0);
    });
}

fn install_update_sync(app: &AppHandle, file_path_str: String) -> Result<Value, String> {
    let dir = updates_dir();
    let canon_dir = std::fs::canonicalize(&dir).map_err(|_| "更新缓存目录不存在".to_string())?;
    let canon_file = std::fs::canonicalize(&file_path_str).map_err(|_| "更新安装包不存在".to_string())?;
    if !canon_file.starts_with(&canon_dir) || !canon_file.is_file() {
        return Err("无效的安装包路径".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        if canon_file.extension().and_then(|e| e.to_str()) == Some("dmg") {
            if let Some(target_app) = find_writable_macos_app_bundle() {
                if try_macos_seamless_dmg_install(&canon_file, &target_app).is_ok() {
                    schedule_app_exit(app.clone());
                    return Ok(json!({
                        "mode": "restarting",
                        "shouldExit": true,
                        "message": "正在替换应用并自动重启…"
                    }));
                }
            }
            std::process::Command::new("open")
                .arg(&canon_file)
                .spawn()
                .map_err(|e| format!("打开安装包失败: {e}"))?;
            return Ok(json!({
                "mode": "opened_installer",
                "shouldExit": false,
                "message": "已打开 DMG 安装包，请将 ArborMark 拖入“应用程序”完成更新"
            }));
        }
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        let ext = canon_file
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "msi" {
            std::process::Command::new("msiexec")
                .arg("/i")
                .arg(&canon_file)
                .creation_flags(DETACHED_PROCESS)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("启动安装程序失败: {e}"))?;
        } else {
            std::process::Command::new(&canon_file)
                .creation_flags(DETACHED_PROCESS)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("启动安装程序失败: {e}"))?;
        }
        schedule_app_exit(app.clone());
        return Ok(json!({
            "mode": "launched_installer",
            "shouldExit": true,
            "message": "已启动安装程序，应用即将退出以完成更新"
        }));
    }

    #[cfg(target_os = "linux")]
    {
        if canon_file
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("AppImage"))
        {
            std::process::Command::new(&canon_file)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("启动新版本 AppImage 失败: {e}"))?;
            schedule_app_exit(app.clone());
            return Ok(json!({
                "mode": "launched_installer",
                "shouldExit": true,
                "message": "正在启动新版本 AppImage…"
            }));
        }
    }

    open::that(&canon_file).map_err(|e| format!("打开安装包失败: {e}"))?;
    let _ = app;
    Ok(json!({
        "mode": "opened_installer",
        "shouldExit": false,
        "message": "已调用系统安装器打开更新包"
    }))
}

/// `updater.installUpdate`：启动或自动应用已下载的更新安装包。
pub async fn install_update(app: &AppHandle, payload: &Value) -> Result<Value, String> {
    let file_path = payload
        .get("filePath")
        .and_then(Value::as_str)
        .ok_or("缺少安装包路径")?
        .trim()
        .to_string();
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || install_update_sync(&app_clone, file_path))
        .await
        .map_err(|e| format!("执行安装更新失败: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_platform_specific_assets() {
        let assets = vec![
            ReleaseAsset {
                name: "ArborMark_4.0.6_aarch64.dmg".into(),
                download_url: "https://github.com/Arbor4/ArborMark/releases/download/v4.0.6/ArborMark_4.0.6_aarch64.dmg".into(),
                size: 100,
            },
            ReleaseAsset {
                name: "ArborMark_4.0.6_x64-setup.exe".into(),
                download_url: "https://github.com/Arbor4/ArborMark/releases/download/v4.0.6/ArborMark_4.0.6_x64-setup.exe".into(),
                size: 200,
            },
            ReleaseAsset {
                name: "ArborMark_4.0.6_amd64.deb".into(),
                download_url: "https://github.com/Arbor4/ArborMark/releases/download/v4.0.6/ArborMark_4.0.6_amd64.deb".into(),
                size: 300,
            },
            ReleaseAsset {
                name: "SHA256SUMS.txt".into(),
                download_url: "https://github.com/Arbor4/ArborMark/releases/download/v4.0.6/SHA256SUMS.txt".into(),
                size: 50,
            },
        ];

        let (mac, sha) = select_platform_asset_for(&assets, "macos", "aarch64", &[".AppImage"]);
        assert_eq!(mac.unwrap().name, "ArborMark_4.0.6_aarch64.dmg");
        assert!(sha.unwrap().ends_with("SHA256SUMS.txt"));

        let (win, _) = select_platform_asset_for(&assets, "windows", "x86_64", &[".AppImage"]);
        assert_eq!(win.unwrap().name, "ArborMark_4.0.6_x64-setup.exe");

        let (deb, _) = select_platform_asset_for(&assets, "linux", "x86_64", &[".deb", ".AppImage"]);
        assert_eq!(deb.unwrap().name, "ArborMark_4.0.6_amd64.deb");
    }

    #[test]
    fn parses_expanded_assets_and_headers_and_sha() {
        let html = r#"<a href="/Arbor4/ArborMark/releases/download/v4.0.6/ArborMark_4.0.6_aarch64.dmg">dmg</a>
                      <a href="/Arbor4/ArborMark/releases/download/v4.0.6/SHA256SUMS.txt">sums</a>"#;
        let parsed = parse_expanded_assets_html(html);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].name, "ArborMark_4.0.6_aarch64.dmg");

        let headers = "HTTP/2 302 \r\nLocation: https://cdn\r\n\r\nHTTP/2 200 \r\nContent-Length: 18432000\r\n";
        assert_eq!(parse_last_content_length(headers), 18432000);

        let sums = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  ArborMark_4.0.6_aarch64.dmg\n";
        assert_eq!(
            parse_sha256_for_asset(sums, "ArborMark_4.0.6_aarch64.dmg").as_deref(),
            Some("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        );
    }

    #[test]
    fn parses_atom_and_redirect_headers() {
        let atom = r#"<feed><entry><link href="https://github.com/Arbor4/ArborMark/releases/tag/v4.0.6"/><updated>2026-12-01T00:00:00Z</updated><content type="html">&lt;p&gt;Fix update&lt;/p&gt;</content></entry></feed>"#;
        let (ver, url, notes, updated) = parse_releases_atom(atom).unwrap();
        assert_eq!(ver, "4.0.6");
        assert!(url.ends_with("/v4.0.6"));
        assert_eq!(notes, "Fix update");
        assert_eq!(updated, "2026-12-01T00:00:00Z");

        let hdrs = "HTTP/2 302\r\nlocation: https://github.com/Arbor4/ArborMark/releases/tag/v4.0.6\r\n";
        let (v, u) = parse_latest_redirect_headers(hdrs).unwrap();
        assert_eq!(v, "4.0.6");
        assert!(u.ends_with("/v4.0.6"));
    }

    #[test]
    fn validates_safe_asset_filenames() {
        assert!(is_safe_asset_filename("ArborMark_4.0.6_aarch64.dmg"));
        assert!(!is_safe_asset_filename("../evil"));
        assert!(!is_safe_asset_filename("a/b.dmg"));
        assert!(!is_safe_asset_filename(".hidden"));
    }
}
