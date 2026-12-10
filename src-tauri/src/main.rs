#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_opener::OpenerExt;

#[derive(Clone, Serialize)]
struct LaunchStatus {
    phase: String,
    message: String,
    detail: Option<String>,
    port: Option<u16>,
    token: Option<String>,
}

struct Backend {
    child: Option<Child>,
    attempt: u64,
    port: Option<u16>,
    token: Option<String>,
    stopping: bool,
    status: LaunchStatus,
}

struct DesktopState {
    backend: Mutex<Backend>,
    data_dir: PathBuf,
    log_dir: PathBuf,
}

fn stop_child(backend: &mut Backend) {
    if let Some(mut child) = backend.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    backend.port = None;
    backend.token = None;
}

fn set_status(app: &tauri::AppHandle, attempt: u64, phase: &str, message: impl Into<String>, detail: Option<String>) {
    let state = app.state::<DesktopState>();
    let mut backend = state.backend.lock().unwrap();
    if backend.attempt != attempt || backend.stopping {
        return;
    }
    backend.status = LaunchStatus {
        phase: phase.into(),
        message: message.into(),
        detail,
        port: backend.port,
        token: backend.token.clone(),
    };
}

#[tauri::command]
fn desktop_status(state: tauri::State<DesktopState>) -> LaunchStatus {
    state.backend.lock().unwrap().status.clone()
}

#[tauri::command]
fn desktop_retry(app: tauri::AppHandle) {
    start_backend(&app, false);
}

#[tauri::command]
fn desktop_upgrade_runtime(app: tauri::AppHandle) {
    start_backend(&app, true);
}

#[tauri::command]
fn desktop_open_logs(
    app: tauri::AppHandle,
    state: tauri::State<DesktopState>,
) -> Result<(), String> {
    app.opener()
        .open_path(state.log_dir.to_string_lossy(), None::<&str>)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn desktop_open_image(
    app: tauri::AppHandle,
    state: tauri::State<DesktopState>,
    filename: String,
) -> Result<(), String> {
    if filename.contains(['/', '\\']) || filename.contains("..") || !filename.ends_with(".png") {
        return Err("非法图片文件名".into());
    }
    let image = state.data_dir.join("images").join(&filename);
    if !image.is_file() {
        return Err("图片文件不存在".into());
    }
    app.opener()
        .open_path(image.to_string_lossy(), None::<&str>)
        .map_err(|error| error.to_string())
}

fn runtime_source_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    {
        let _ = app;
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."))
    }
    #[cfg(not(debug_assertions))]
    {
        app.path()
            .resource_dir()
            .map(|path| path.join("runtime"))
            .map_err(|error| error.to_string())
    }
}

fn find_existing_uv(app: &tauri::AppHandle, data_dir: &Path) -> Option<PathBuf> {
    let mut candidates = vec![data_dir.join("bin/uv")];
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("bin/uv"));
    }
    if let Ok(home) = std::env::var("HOME") {
        candidates.push(PathBuf::from(&home).join(".local/bin/uv"));
        candidates.push(PathBuf::from(&home).join(".cargo/bin/uv"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/uv"));
    candidates.push(PathBuf::from("/usr/local/bin/uv"));

    for path in candidates {
        if path.is_file() {
            return Some(path);
        }
    }
    if let Ok(output) = Command::new("which").arg("uv").output() {
        if output.status.success() {
            let resolved = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !resolved.is_empty() {
                return Some(PathBuf::from(resolved));
            }
        }
    }
    None
}

fn ensure_uv(app: &tauri::AppHandle, attempt: u64, data_dir: &Path) -> Result<PathBuf, String> {
    if let Some(uv) = find_existing_uv(app, data_dir) {
        return Ok(uv);
    }
    set_status(
        app,
        attempt,
        "provisioning",
        "首次启动：正在下载轻量级运行时管理器 uv（约 15 MB）…",
        None,
    );
    let bin_dir = data_dir.join("bin");
    fs::create_dir_all(&bin_dir).map_err(|e| e.to_string())?;
    let archive = data_dir.join("tmp/uv-aarch64-apple-darwin.tar.gz");
    fs::create_dir_all(data_dir.join("tmp")).map_err(|e| e.to_string())?;

    let status = Command::new("curl")
        .args([
            "-fsSL",
            "https://github.com/astral-sh/uv/releases/latest/download/uv-aarch64-apple-darwin.tar.gz",
            "-o",
        ])
        .arg(&archive)
        .status()
        .map_err(|e| format!("无法调用 curl 下载 uv：{e}"))?;
    if !status.success() {
        return Err("下载 uv 运行时管理器失败，请检查网络连接后重试。".into());
    }

    let extract = Command::new("tar")
        .args(["-xzf"])
        .arg(&archive)
        .args(["-C"])
        .arg(&bin_dir)
        .args(["--strip-components=1"])
        .status()
        .map_err(|e| format!("无法解压 uv：{e}"))?;
    let _ = fs::remove_file(&archive);
    if !extract.success() {
        return Err("解压 uv 失败。".into());
    }
    let uv_bin = bin_dir.join("uv");
    if !uv_bin.is_file() {
        return Err("未在解压目录中找到 uv 可执行文件。".into());
    }
    Ok(uv_bin)
}

fn ensure_managed_venv(
    app: &tauri::AppHandle,
    attempt: u64,
    uv_bin: &Path,
    runtime_src: &Path,
    data_dir: &Path,
    force_upgrade: bool,
) -> Result<PathBuf, String> {
    let runtime_root = data_dir.join("runtime");
    let venv_dir = runtime_root.join(".venv");
    let python_bin = venv_dir.join("bin/python");
    let stamp_file = runtime_root.join(".uv-lock-stamp");
    let lock_bytes = fs::read(runtime_src.join("uv.lock")).unwrap_or_default();

    let needs_sync = force_upgrade
        || !python_bin.is_file()
        || fs::read(&stamp_file).map(|prev| prev != lock_bytes).unwrap_or(true);

    if !needs_sync {
        return Ok(python_bin);
    }

    fs::create_dir_all(&runtime_root).map_err(|e| e.to_string())?;
    // 把 pyproject.toml 与 uv.lock 拷贝到可写的应用数据目录中执行 sync，避免写入只读 .app 包内部。
    let _ = fs::copy(runtime_src.join("pyproject.toml"), runtime_root.join("pyproject.toml"));
    if runtime_src.join("uv.lock").is_file() {
        let _ = fs::copy(runtime_src.join("uv.lock"), runtime_root.join("uv.lock"));
    }

    set_status(
        app,
        attempt,
        "provisioning",
        if force_upgrade {
            "正在热更新 Apple Silicon MLX 推理运行时…"
        } else {
            "首次启动：正在装配锁定版本的 Python 3.11 + MLX 推理运行时（仅首次需要，后续秒开）…"
        },
        None,
    );

    let mut cmd = Command::new(uv_bin);
    cmd.current_dir(&runtime_root)
        .env("UV_PROJECT_ENVIRONMENT", &venv_dir)
        .env("MACOSX_DEPLOYMENT_TARGET", "14.0")
        .arg("sync")
        .arg("--no-dev")
        .args(["--python", "3.11"]);
    if force_upgrade {
        cmd.arg("--upgrade");
    } else {
        cmd.arg("--locked");
    }

    let output = cmd
        .output()
        .map_err(|e| format!("执行 uv sync 失败：{e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("装配 MLX 运行时失败：\n{}", stderr.trim()));
    }

    if !lock_bytes.is_empty() {
        let _ = fs::write(&stamp_file, &lock_bytes);
    }
    if !python_bin.is_file() {
        return Err("运行时装配完成但未找到 Python 可执行文件。".into());
    }
    Ok(python_bin)
}

fn log_tail(path: &Path, lines: usize) -> String {
    let Ok(content) = fs::read_to_string(path) else {
        return String::new();
    };
    let cleaned = content.replace('\r', "\n");
    let mut tail: Vec<&str> = cleaned
        .lines()
        .filter(|line| !line.trim().is_empty() && !line.contains("it/s"))
        .rev()
        .take(lines)
        .collect();
    tail.reverse();
    tail.join("\n")
}

fn fail(app: &tauri::AppHandle, attempt: u64, message: String, detail: Option<String>) {
    let state = app.state::<DesktopState>();
    let mut backend = state.backend.lock().unwrap();
    if backend.attempt != attempt || backend.stopping {
        return;
    }
    let was_ready = backend.port.is_some();
    stop_child(&mut backend);
    backend.status = LaunchStatus {
        phase: "failed".into(),
        message: message.clone(),
        detail,
        port: None,
        token: None,
    };
    drop(backend);
    if was_ready {
        let mut dialog = app
            .dialog()
            .message(message)
            .title("本地推理引擎已停止")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "重新启动".into(),
                "退出".into(),
            ));
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.parent(&window);
        }
        if dialog.blocking_show() {
            start_backend(app, false);
        } else {
            app.exit(0);
        }
    }
}

fn start_backend(app: &tauri::AppHandle, force_upgrade: bool) {
    let state = app.state::<DesktopState>();
    let mut backend = state.backend.lock().unwrap();
    stop_child(&mut backend);
    backend.attempt += 1;
    let attempt = backend.attempt;
    backend.status = LaunchStatus {
        phase: "starting".into(),
        message: "正在检查 Apple Silicon MLX 运行时…".into(),
        detail: None,
        port: None,
        token: None,
    };
    drop(backend);

    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(error) = launch_and_monitor(&app, attempt, force_upgrade) {
            let state = app.state::<DesktopState>();
            let tail = log_tail(&state.log_dir.join("backend.log"), 8);
            let detail = if tail.is_empty() { None } else { Some(tail) };
            fail(&app, attempt, error, detail);
        }
    });
}

fn launch_and_monitor(app: &tauri::AppHandle, attempt: u64, force_upgrade: bool) -> Result<(), String> {
    let state = app.state::<DesktopState>();
    let runtime_src = runtime_source_dir(app)?;
    let uv_bin = ensure_uv(app, attempt, &state.data_dir)?;
    let python_bin = ensure_managed_venv(
        app,
        attempt,
        &uv_bin,
        &runtime_src,
        &state.data_dir,
        force_upgrade,
    )?;

    set_status(app, attempt, "starting", "正在启动本地 FastAPI 推理服务…", None);

    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let log_path = state.log_dir.join("backend.log");
    let stderr = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|error| error.to_string())?;
    let temp_dir = state.data_dir.join("tmp");
    fs::create_dir_all(&temp_dir).map_err(|error| error.to_string())?;

    let backend_script = runtime_src.join("desktop/backend.py");
    let mut child = Command::new(&python_bin)
        .arg(&backend_script)
        .current_dir(&state.data_dir)
        .env("PYTHONUNBUFFERED", "1")
        .env("TMPDIR", &temp_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(stderr)
        .spawn()
        .map_err(|error| format!("启动 Python 后端失败：{error}"))?;

    let stdout = child.stdout.take().unwrap();
    let config = serde_json::json!({"token": token, "dataDir": state.data_dir});
    if let Err(error) = writeln!(child.stdin.as_mut().unwrap(), "{config}") {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error.to_string());
    }

    {
        let mut backend = state.backend.lock().unwrap();
        if backend.attempt != attempt || backend.stopping {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(());
        }
        backend.child = Some(child);
    }

    let (sender, receiver) = mpsc::channel();
    let log_path_clone = log_path.clone();
    std::thread::spawn(move || {
        let mut log = OpenOptions::new().append(true).open(log_path_clone).ok();
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
                if value["event"] == "ready" {
                    let _ = sender.send(value["port"].as_u64());
                    continue;
                }
            }
            if let Some(log) = log.as_mut() {
                let _ = writeln!(log, "{line}");
            }
        }
    });

    let deadline = Instant::now() + Duration::from_secs(45);
    let port = loop {
        match receiver.recv_timeout(Duration::from_millis(150)) {
            Ok(Some(port)) if port > 0 && port <= u16::MAX as u64 => break port as u16,
            Ok(_) => return Err("后端返回了无效端口".into()),
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err("本地服务在启动期间意外退出".into()),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        let backend = state.backend.lock().unwrap();
        if backend.attempt != attempt || backend.stopping {
            return Ok(());
        }
        if Instant::now() > deadline {
            return Err("启动等待超时（45 秒）".into());
        }
    };

    {
        let mut backend = state.backend.lock().unwrap();
        if backend.attempt != attempt || backend.stopping {
            return Ok(());
        }
        backend.port = Some(port);
        backend.token = Some(token.clone());
        backend.status = LaunchStatus {
            phase: "ready".into(),
            message: "本地推理引擎已就绪。".into(),
            detail: None,
            port: Some(port),
            token: Some(token),
        };
    }

    loop {
        std::thread::sleep(Duration::from_secs(1));
        let mut backend = state.backend.lock().unwrap();
        if backend.attempt != attempt || backend.stopping {
            return Ok(());
        }
        if let Some(child) = backend.child.as_mut() {
            if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
                return Err(format!("本地推理引擎意外退出（{status}）"));
            }
        }
    }
}

fn open_external(app: &tauri::AppHandle, url: &tauri::Url) {
    if matches!(url.scheme(), "https" | "http") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            desktop_status,
            desktop_retry,
            desktop_open_logs,
            desktop_open_image,
            desktop_upgrade_runtime
        ])
        .setup(|app| {
            if app.config().plugins.0.contains_key("updater") {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            let data_dir = app.path().app_data_dir()?;
            let log_dir = data_dir.join("logs");
            fs::create_dir_all(&log_dir)?;
            app.manage(DesktopState {
                backend: Mutex::new(Backend {
                    child: None,
                    attempt: 0,
                    port: None,
                    token: None,
                    stopping: false,
                    status: LaunchStatus {
                        phase: "starting".into(),
                        message: "正在启动 Solis Studio…".into(),
                        detail: None,
                        port: None,
                        token: None,
                    },
                }),
                data_dir,
                log_dir,
            });

            let navigation_app = app.handle().clone();
            let new_window_app = app.handle().clone();
            let mut window_builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("Solis Studio")
                    .inner_size(1280.0, 840.0)
                    .min_inner_size(840.0, 580.0)
                    .resizable(true)
                    .maximizable(true)
                    .minimizable(true)
                    .closable(true);

            #[cfg(target_os = "macos")]
            {
                window_builder = window_builder
                    .hidden_title(true)
                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                    .traffic_light_position(tauri::Position::Logical(
                        tauri::LogicalPosition::new(16.0, 19.0),
                    ));
            }

            let window = window_builder
                .on_navigation(move |url| {
                    if url.scheme() == "tauri"
                        || url.host_str() == Some("tauri.localhost")
                        || url.host_str() == Some("localhost")
                    {
                        return true;
                    }
                    open_external(&navigation_app, url);
                    false
                })
                .on_new_window(move |url, _features| {
                    open_external(&new_window_app, &url);
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;

            let close_app = app.handle().clone();
            window.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                    close_app.exit(0);
                }
            });

            start_backend(app.handle(), false);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("无法创建 Solis Studio 桌面应用");

    app.run(|app, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            let state = app.state::<DesktopState>();
            let mut backend = state.backend.lock().unwrap();
            backend.stopping = true;
            stop_child(&mut backend);
        }
    });
}
