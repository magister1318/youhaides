// ADE desktop: the hub's web app in a window, this PC's runner in the background, a tray icon.
// The runner and its pinned Windows Node runtime are bundled as resources.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::path::BaseDirectory;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{DownloadEvent, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, State, Url, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::DialogExt;

const DEFAULT_HUB: &str = "https://ade.aiytn.net";
/// Where new versions are announced: {"version", "url", "sha256"}.
const UPDATE_URL: &str = "https://aiytn.net/download/latest.json";
const LOG_LINES: usize = 40;

#[derive(Clone, Serialize, Default)]
struct RunnerState {
    /// starting | pairing | connected | disconnected | replaced | stopped | no-node
    status: String,
    /// Code to type into ADE's "PC 추가" while pairing.
    code: Option<String>,
    hub: String,
    node: Option<String>,
    log: Vec<String>,
}

struct Runner {
    state: Arc<Mutex<RunnerState>>,
    child: Arc<Mutex<Option<Child>>>,
    /// Bumped on every start, so a watcher of an earlier runner stands down.
    generation: Arc<AtomicU64>,
}

fn hub_url() -> String {
    std::env::var("ADE_HUB").unwrap_or_else(|_| DEFAULT_HUB.to_string())
}

/// The runner's folder (~/.ade): its token, worktrees and uploads, and this app's log.
fn data_dir(app: &AppHandle) -> PathBuf {
    std::env::var_os("ADE_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| app.path().home_dir().ok().map(|h| h.join(".ade")))
        .unwrap_or_else(|| PathBuf::from(".ade"))
}

/// This PC was added to the hub before: the runner has a token and needs no code.
fn paired(app: &AppHandle) -> bool {
    data_dir(app).join("runner.json").exists()
}

/// The bundled start page (connection state, pairing code). `stay` keeps it from moving on to the app.
fn start_page(stay: bool) -> Url {
    let base = if cfg!(windows) { "http://tauri.localhost/index.html" } else { "tauri://localhost/index.html" };
    Url::parse(&format!("{base}{}", if stay { "?stay=1" } else { "" })).expect("start page url")
}

fn navigate(app: &AppHandle, url: Url) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.navigate(url);
    }
}

#[derive(Deserialize)]
struct StatusLine {
    state: String,
    code: Option<String>,
}

/// Applies one line of runner output. Returns the new status when it changed.
fn apply_line(state: &mut RunnerState, line: &str) -> Option<String> {
    let before = state.status.clone();
    if let Some(json) = line.strip_prefix("@@ade ") {
        if let Ok(s) = serde_json::from_str::<StatusLine>(json) {
            state.status = s.state;
            state.code = if state.status == "pairing" { s.code } else { None };
        }
    } else {
        state.log.push(line.to_string());
        if state.log.len() > LOG_LINES {
            state.log.remove(0);
        }
    }
    (state.status != before).then(|| state.status.clone())
}

fn open_log(app: &AppHandle) -> Option<std::fs::File> {
    let dir = data_dir(app);
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("desktop.log");
    // Start over once it grows past a megabyte.
    let truncate = std::fs::metadata(&path).map(|m| m.len() > 1_000_000).unwrap_or(false);
    let fresh = truncate || !path.exists();
    let mut file = std::fs::OpenOptions::new().create(true).append(!truncate).write(true).truncate(truncate).open(path).ok()?;
    // A byte-order mark so Windows tools read the Korean text as UTF-8.
    if fresh {
        let _ = file.write_all("\u{feff}".as_bytes());
    }
    Some(file)
}

fn start_runner(app: &AppHandle, pair: bool) {
    let runner = app.state::<Runner>();
    let state = runner.state.clone();
    let child_slot = runner.child.clone();
    let generation = runner.generation.clone();
    let mine = generation.fetch_add(1, Ordering::SeqCst) + 1;
    let script = match app.path().resolve("resources/runner.mjs", BaseDirectory::Resource) {
        Ok(p) => p,
        Err(e) => {
            let mut s = state.lock().unwrap();
            s.status = "stopped".into();
            s.log.push(format!("runner script missing: {e}"));
            return;
        }
    };
    let hub = hub_url();
    // Windows resource paths come as \\?\C:\..., which Node cannot start a script from.
    // Run from the script's folder and name the file alone.
    let folder = script.parent().map(|p| PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\").to_string()));
    let bundled = app.path().resolve("resources/node/node.exe", BaseDirectory::Resource).ok()
        .filter(|p| cfg!(windows) && p.is_file())
        .map(|p| PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\").to_string()));
    // Use PATH only when the bundled runtime is absent. A damaged runtime must surface
    // as an error, rather than silently running a different version.
    let node = bundled.clone().unwrap_or_else(|| PathBuf::from("node"));
    let source = if bundled.is_some() { "bundled" } else { "system" };
    let mut cmd = Command::new(&node);
    if let Some(runtime) = &bundled {
        let mut paths = vec![runtime.parent().unwrap().to_path_buf()];
        if let Some(current) = std::env::var_os("PATH") {
            paths.extend(std::env::split_paths(&current));
        }
        if let Ok(path) = std::env::join_paths(paths) { cmd.env("PATH", path); }
    }
    cmd.env("ADE_NODE_SOURCE", source);
    if let Some(folder) = &folder {
        cmd.current_dir(folder);
    }
    cmd.arg(script.file_name().map(|n| n.to_os_string()).unwrap_or_else(|| script.clone().into_os_string()));
    cmd.arg("--hub").arg(&hub);
    if pair {
        cmd.arg("--pair");
    }
    cmd.env("ADE_STATUS_LINES", "1").env("ADE_APP_VERSION", app.package_info().version.to_string()).stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    {
        let mut s = state.lock().unwrap();
        s.hub = hub;
        s.status = "starting".into();
        s.code = None;
        s.node = Some(format!("{} · {}", if source == "bundled" { "포함된 Node" } else { "시스템 Node" }, node.display()));
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let mut s = state.lock().unwrap();
            s.status = "no-node".into();
            s.log.push(format!("Node를 실행하지 못했습니다 ({}): {e}", node.display()));
            navigate(app, start_page(false));
            return;
        }
    };
    let log = Arc::new(Mutex::new(open_log(app)));
    let pipes: Vec<Box<dyn Read + Send>> = [
        child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>),
        child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .flatten()
    .collect();
    for pipe in pipes {
        let state = state.clone();
        let log = log.clone();
        let app = app.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(pipe);
            let mut buf = Vec::new();
            // Lossy, so one odd byte never stops the reading.
            while reader.read_until(b'\n', &mut buf).map(|n| n > 0).unwrap_or(false) {
                let line = String::from_utf8_lossy(&buf).trim_end().to_string();
                buf.clear();
                if let Some(f) = log.lock().unwrap().as_mut() {
                    let _ = writeln!(f, "{line}");
                }
                // Someone pressed "update" in ADE (on any device): get it and restart into it.
                if line == "@@ade-update" {
                    let app = app.clone();
                    std::thread::spawn(move || check_update(&app, true));
                    continue;
                }
                let changed = apply_line(&mut state.lock().unwrap(), &line);
                // A code to type in: show it, wherever the window was.
                if changed.as_deref() == Some("pairing") {
                    navigate(&app, start_page(false));
                }
            }
        });
    }
    *child_slot.lock().unwrap() = Some(child);

    // Bring the runner back when it stops. If another runner for this PC took over, try again
    // a minute later, so the app ends up connected once that one goes away.
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        if generation.load(Ordering::SeqCst) != mine {
            return;
        }
        let exited = {
            let mut slot = child_slot.lock().unwrap();
            match slot.as_mut().map(|c| c.try_wait()) {
                Some(Ok(Some(status))) => {
                    *slot = None;
                    Some(status.code())
                }
                None => return, // stopped on purpose
                _ => None,
            }
        };
        if let Some(code) = exited {
            {
                let mut s = state.lock().unwrap();
                if code != Some(3) {
                    s.status = "stopped".into();
                }
                s.log.push(format!("runner exited ({code:?})"));
            }
            let (wait, pair) = match code {
                Some(3) => (60, false),
                // The hub no longer knows this PC: ask for a new code.
                Some(2) => (1, true),
                _ => (5, false),
            };
            std::thread::sleep(Duration::from_secs(wait));
            if generation.load(Ordering::SeqCst) == mine {
                start_runner(&app, pair);
            }
            return;
        }
    });
}

fn stop_runner(app: &AppHandle) {
    let runner = app.state::<Runner>();
    runner.generation.fetch_add(1, Ordering::SeqCst);
    let child = runner.child.lock().unwrap().take();
    if let Some(mut child) = child {
        let _ = child.kill();
    }
}

#[tauri::command]
fn runner_status(runner: State<Runner>) -> RunnerState {
    runner.state.lock().unwrap().clone()
}

#[tauri::command]
fn restart_runner(app: AppHandle) {
    stop_runner(&app);
    start_runner(&app, false);
}

/// Opens the hub in the default browser, e.g. to add this PC while the code stays on screen here.
#[tauri::command]
fn open_hub_in_browser() -> Result<(), String> {
    let url = hub_url();
    #[cfg(windows)]
    let result = {
        use std::os::windows::process::CommandExt;
        Command::new("cmd").args(["/C", "start", "", &url]).creation_flags(0x0800_0000).spawn()
    };
    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(&url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = Command::new("xdg-open").arg(&url).spawn();
    result.map(|_| ()).map_err(|e| e.to_string())
}

/// Leaves the bundled start page for the hub's web app.
#[tauri::command]
fn open_hub(app: AppHandle) -> Result<(), String> {
    let url = Url::parse(&hub_url()).map_err(|e| e.to_string())?;
    navigate(&app, url);
    Ok(())
}

/// A Windows notification from the hub page. Clicking it brings ADE up on that thread.
#[tauri::command]
fn notify(app: AppHandle, title: String, body: String, thread: String) {
    #[cfg(windows)]
    {
        use tauri_winrt_notification::Toast;
        let id = app.config().identifier.clone();
        let handle = app.clone();
        let shown = Toast::new(&id)
            .title(&title)
            .text1(&body)
            .on_activated(move |_| {
                show_main(&handle);
                if let Some(w) = handle.get_webview_window("main") {
                    let detail = serde_json::to_string(&thread).unwrap_or_default();
                    let _ = w.eval(format!("window.dispatchEvent(new CustomEvent('ade-open-thread', {{ detail: {detail} }}))"));
                }
                Ok(())
            })
            .show();
        if let Err(e) = shown {
            eprintln!("notification failed: {e}");
        }
    }
    #[cfg(not(windows))]
    let _ = (app, title, body, thread);
}

/// How many approvals and decisions wait for the person: on the tray's tooltip, and as a dot
/// on the taskbar button.
#[tauri::command]
fn set_waiting(app: AppHandle, count: u32) {
    let version = app.package_info().version.to_string();
    if let Some(tray) = app.tray_by_id("ade") {
        let tip = if count > 0 { format!("ADE {version} · 확인이 필요한 일 {count}개") } else { format!("ADE {version}") };
        let _ = tray.set_tooltip(Some(tip));
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_overlay_icon(if count > 0 { Some(waiting_dot()) } else { None });
    }
}

/// A small amber dot for the taskbar button.
fn waiting_dot() -> tauri::image::Image<'static> {
    const SIZE: u32 = 16;
    let mut rgba = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    for y in 0..SIZE {
        for x in 0..SIZE {
            let (dx, dy) = (x as f32 - 7.5, y as f32 - 7.5);
            let inside = dx * dx + dy * dy <= 7.5 * 7.5;
            rgba.extend_from_slice(if inside { &[0xE8, 0x8A, 0x1A, 0xFF] } else { &[0, 0, 0, 0] });
        }
    }
    tauri::image::Image::new_owned(rgba, SIZE, SIZE)
}

// ───────────────────────────── window place ─────────────────────────────

/// Where the window was and how big, so ADE opens there again (logical pixels).
#[derive(Serialize, Deserialize, Clone, Copy, Default)]
struct Place {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    maximized: bool,
}

struct LastPlace(Mutex<Option<Place>>);

fn place_file(app: &AppHandle) -> PathBuf {
    data_dir(app).join("window.json")
}

fn read_place(app: &AppHandle) -> Option<Place> {
    let place: Place = serde_json::from_str(&std::fs::read_to_string(place_file(app)).ok()?).ok()?;
    (place.width >= 400.0 && place.height >= 300.0).then_some(place)
}

/// The window's place now; a maximized or minimized window keeps the size it had before.
fn note_place(window: &tauri::Window) {
    let Some(last) = window.try_state::<LastPlace>() else { return };
    let mut last = last.0.lock().unwrap();
    let maximized = window.is_maximized().unwrap_or(false);
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    if maximized {
        if let Some(p) = last.as_mut() {
            p.maximized = true;
        }
        return;
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    if let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) {
        let (pos, size) = (pos.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
        *last = Some(Place { x: pos.x, y: pos.y, width: size.width, height: size.height, maximized: false });
    }
}

fn save_place(app: &AppHandle) {
    let place = *app.state::<LastPlace>().0.lock().unwrap();
    if let Some(place) = place {
        let _ = std::fs::create_dir_all(data_dir(app));
        let _ = std::fs::write(place_file(app), serde_json::to_string(&place).unwrap_or_default());
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// ───────────────────────────── updates ─────────────────────────────

#[derive(Deserialize)]
struct Release {
    version: String,
    url: String,
    sha256: String,
}

fn newer(candidate: &str, current: &str) -> bool {
    let parse = |v: &str| v.split('.').map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    parse(candidate) > parse(current)
}

/// Holds the tray item that turns into "install update" once one is downloaded.
struct UpdateItem(Mutex<Option<MenuItem<tauri::Wry>>>);

fn updates_dir(app: &AppHandle) -> PathBuf {
    data_dir(app).join("updates")
}

/// A downloaded, checked installer newer than this app, if there is one.
fn pending_update(app: &AppHandle) -> Option<(String, PathBuf)> {
    let current = app.package_info().version.to_string();
    let marker = std::fs::read_to_string(updates_dir(app).join("pending.json")).ok()?;
    let release: Release = serde_json::from_str(&marker).ok()?;
    let path = updates_dir(app).join(format!("ADE-setup-{}.exe", release.version));
    if newer(&release.version, &current) && path.exists() {
        Some((release.version, path))
    } else {
        let _ = std::fs::remove_dir_all(updates_dir(app));
        None
    }
}

/// Runs the installer without its window, then starts ADE again. The app quits so its files can be replaced.
fn install_update(app: &AppHandle, installer: &PathBuf) {
    stop_runner(app);
    let exe = std::env::current_exe().unwrap_or_default();
    #[cfg(windows)]
    let started = {
        use std::os::windows::process::CommandExt;
        let line = format!("start \"\" /wait \"{}\" /S & start \"\" \"{}\"", installer.display(), exe.display());
        Command::new("cmd").arg("/C").raw_arg(line).creation_flags(0x0800_0000).spawn()
    };
    #[cfg(not(windows))]
    let started = Command::new("open").arg(installer).spawn();
    let _ = exe;
    match started {
        Ok(_) => app.exit(0),
        Err(e) => {
            app.dialog().message(format!("업데이트를 설치하지 못했습니다: {e}")).title("ADE").blocking_show();
            start_runner(app, false);
        }
    }
}

/// Looks for a new version on aiytn.net and downloads it in the background. It is installed,
/// without asking, the next time ADE starts; the tray offers to do it right away.
/// `asked` is true when the person chose the tray item, so the outcome is said out loud.
fn check_update(app: &AppHandle, asked: bool) {
    if let Some((version, path)) = pending_update(app) {
        if asked {
            install_update(app, &path);
        } else {
            offer_update(app, &version);
        }
        return;
    }
    let current = app.package_info().version.to_string();
    let say = |text: String| {
        if asked {
            app.dialog().message(text).title("ADE").blocking_show();
        }
    };
    let release: Release = match ureq::get(UPDATE_URL).call().map_err(|e| e.to_string()).and_then(|mut r| r.body_mut().read_json().map_err(|e| e.to_string())) {
        Ok(r) => r,
        Err(e) => return say(format!("업데이트를 확인하지 못했습니다: {e}")),
    };
    if !newer(&release.version, &current) {
        return say(format!("최신 버전입니다 ({current})."));
    }
    let downloaded = (|| -> Result<PathBuf, String> {
        let mut res = ureq::get(&release.url).call().map_err(|e| e.to_string())?;
        let bytes = res.body_mut().with_config().limit(200 * 1024 * 1024).read_to_vec().map_err(|e| e.to_string())?;
        let digest = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect::<String>();
        if !digest.eq_ignore_ascii_case(release.sha256.trim()) {
            return Err("받은 파일이 손상되었습니다. 나중에 다시 해 주세요.".into());
        }
        let dir = updates_dir(app);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join(format!("ADE-setup-{}.exe", release.version));
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        let marker = serde_json::json!({ "version": release.version, "url": release.url, "sha256": release.sha256 });
        std::fs::write(dir.join("pending.json"), marker.to_string()).map_err(|e| e.to_string())?;
        Ok(path)
    })();
    match downloaded {
        Ok(path) if asked => install_update(app, &path),
        Ok(_) => offer_update(app, &release.version),
        Err(e) => say(e),
    }
}

fn offer_update(app: &AppHandle, version: &str) {
    if let Some(item) = app.state::<UpdateItem>().0.lock().unwrap().as_ref() {
        let _ = item.set_text(format!("업데이트 {version} 설치 (다시 시작)"));
    }
}

/// A download from the app asks where to save it, starting from the folder and name the
/// webview suggested; cancelling the dialog cancels the download.
fn ask_where_to_save(_webview: tauri::Webview, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { destination, .. } => {
            let mut dialog = rfd::FileDialog::new().set_title("저장할 위치 선택");
            if let Some(dir) = destination.parent() {
                dialog = dialog.set_directory(dir);
            }
            if let Some(name) = destination.file_name() {
                dialog = dialog.set_file_name(name.to_string_lossy());
            }
            match dialog.save_file() {
                Some(path) => {
                    *destination = path;
                    true
                }
                None => false,
            }
        }
        _ => true,
    }
}

fn follow_title(window: tauri::WebviewWindow, title: String) {
    if !title.trim().is_empty() {
        let _ = window.set_title(&title);
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_dialog::init())
        .manage(UpdateItem(Mutex::new(None)))
        .manage(Runner {
            state: Arc::new(Mutex::new(RunnerState::default())),
            child: Arc::new(Mutex::new(None)),
            generation: Arc::new(AtomicU64::new(0)),
        })
        .invoke_handler(tauri::generate_handler![runner_status, restart_runner, open_hub, open_hub_in_browser, notify, set_waiting])
        .setup(|app| {
            let handle = app.handle();
            // The window from tauri.conf.json, made here so downloads ask where to save.
            // If that fails, the plain window still comes up, so ADE and its updates keep working.
            let mut config = app.config().app.windows.iter().find(|w| w.label == "main").expect("main window config").clone();
            // Open where the window was last time.
            let place = read_place(handle);
            if let Some(p) = place {
                config.width = p.width;
                config.height = p.height;
                config.x = Some(p.x);
                config.y = Some(p.y);
                config.maximized = p.maximized;
            }
            app.manage(LastPlace(Mutex::new(place)));
            // The window's title follows the page's, which names the open project.
            let made = WebviewWindowBuilder::from_config(handle, &config).and_then(|b| b.on_download(ask_where_to_save).on_document_title_changed(follow_title).build());
            if made.is_err() && handle.get_webview_window("main").is_none() {
                WebviewWindowBuilder::from_config(handle, &config)?.on_document_title_changed(follow_title).build()?;
            }
            // A screen that is gone since: back to the middle of this one.
            if let Some(w) = handle.get_webview_window("main") {
                if place.is_some() && !matches!(w.current_monitor(), Ok(Some(_))) {
                    let _ = w.center();
                }
            }
            let open = MenuItem::with_id(handle, "open", "ADE 열기", true, None::<&str>)?;
            let status = MenuItem::with_id(handle, "status", "PC 연결 상태", true, None::<&str>)?;
            let autostart_on = handle.autolaunch().is_enabled().unwrap_or(false);
            let autostart = CheckMenuItem::with_id(handle, "autostart", "로그인할 때 실행", true, autostart_on, None::<&str>)?;
            let update = MenuItem::with_id(handle, "update", "업데이트 확인", true, None::<&str>)?;
            let quit = MenuItem::with_id(handle, "quit", "종료", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(handle)?;
            let menu = Menu::with_items(handle, &[&open, &status, &autostart, &update, &sep, &quit])?;
            let autostart_item = autostart.clone();
            *app.state::<UpdateItem>().0.lock().unwrap() = Some(update.clone());
            TrayIconBuilder::with_id("ade")
                .icon(app.default_window_icon().cloned().expect("app icon"))
                .tooltip(format!("ADE {}", app.package_info().version))
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" => {
                        show_main(app);
                        let _ = open_hub(app.clone());
                    }
                    "status" => {
                        show_main(app);
                        navigate(app, start_page(true));
                    }
                    "autostart" => {
                        let launcher = app.autolaunch();
                        let on = launcher.is_enabled().unwrap_or(false);
                        let _ = if on { launcher.disable() } else { launcher.enable() };
                        let _ = autostart_item.set_checked(launcher.is_enabled().unwrap_or(false));
                    }
                    "update" => {
                        let app = app.clone();
                        std::thread::spawn(move || check_update(&app, true));
                    }
                    "quit" => {
                        stop_runner(app);
                        // A downloaded update goes in quietly as ADE closes.
                        if let Some((_, installer)) = pending_update(app) {
                            #[cfg(windows)]
                            {
                                use std::os::windows::process::CommandExt;
                                let _ = Command::new(&installer).arg("/S").creation_flags(0x0800_0000).spawn();
                            }
                            let _ = installer;
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;
            // An update downloaded last time goes in now, before anything starts.
            if let Some((_, installer)) = pending_update(handle) {
                install_update(handle, &installer);
                return Ok(());
            }
            // A PC added before goes straight to the app; the start page is for adding it.
            if paired(handle) {
                let _ = open_hub(handle.clone());
            }
            start_runner(handle, false);
            let h = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(15));
                check_update(&h, false);
                std::thread::sleep(Duration::from_secs(6 * 3600));
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps ADE (and this PC's connection) running in the tray.
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    note_place(window);
                    save_place(window.app_handle());
                    let _ = window.hide();
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => note_place(window),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building ADE")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                save_place(app);
                stop_runner(app);
            }
        });
}
