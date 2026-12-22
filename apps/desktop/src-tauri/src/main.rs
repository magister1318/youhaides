// The desktop owns the local core process and shows it in the main window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::path::BaseDirectory;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, Url, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::DialogExt;

const UPDATE_URL: &str = "https://github.com/magister1318/youhaides/releases/latest/download/latest.json";

#[derive(Default)]
struct Core {
    child: Mutex<Option<Child>>,
    port: AtomicU16,
    generation: AtomicU64,
    /// Exits in a row without the core ever answering, and the reason it gave, for the start page.
    failures: AtomicU32,
    problem: Mutex<Option<String>>,
}

#[derive(Clone, Copy)]
enum Locale { Ko, En, Ja }

impl Locale {
    fn system() -> Self {
        #[cfg(windows)]
        {
            #[link(name = "kernel32")]
            extern "system" { fn GetUserDefaultUILanguage() -> u16; }
            match unsafe { GetUserDefaultUILanguage() } & 0x03ff {
                0x12 => return Self::Ko,
                0x11 => return Self::Ja,
                _ => {}
            }
        }
        Self::En
    }

    fn code(self) -> &'static str { self.text("ko", "en", "ja") }

    fn text<'a>(self, ko: &'a str, en: &'a str, ja: &'a str) -> &'a str {
        match self { Self::Ko => ko, Self::En => en, Self::Ja => ja }
    }

    fn title(self) -> &'static str { self.text("유하네스", "Youhaness", "ユハネス") }
}

#[derive(Clone)]
struct TrayItems {
    open: MenuItem<tauri::Wry>,
    autostart: CheckMenuItem<tauri::Wry>,
    update: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

struct Shell {
    locale: Mutex<Locale>,
    tray: Mutex<Option<TrayItems>>,
    update: Mutex<Option<String>>,
    waiting: AtomicU32,
}

impl Shell {
    fn new() -> Self {
        Self {
            locale: Mutex::new(Locale::system()),
            tray: Mutex::new(None),
            update: Mutex::new(None),
            waiting: AtomicU32::new(0),
        }
    }
}

fn language(app: &AppHandle) -> Locale { *app.state::<Shell>().locale.lock().unwrap() }

fn update_tray_labels(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let items = shell.tray.lock().unwrap().clone();
    let version = shell.update.lock().unwrap().clone();
    let locale = language(app);
    if let Some(items) = items {
        let _ = items.open.set_text(locale.text("유하네스 열기", "Open Youhaness", "ユハネスを開く"));
        let _ = items.autostart.set_text(locale.text("로그인할 때 실행", "Start at sign-in", "サインイン時に起動"));
        let _ = items.quit.set_text(locale.text("종료", "Quit", "終了"));
        let update = match version {
            Some(v) => match locale {
                Locale::Ko => format!("업데이트 {v} 설치 (다시 시작)"),
                Locale::En => format!("Install update {v} (restart)"),
                Locale::Ja => format!("更新 {v} をインストール（再起動）"),
            },
            None => locale.text("업데이트 확인", "Check for updates", "更新を確認").into(),
        };
        let _ = items.update.set_text(update);
    }
    set_waiting(app.clone(), shell.waiting.load(Ordering::Relaxed));
}

fn data_dir(app: &AppHandle) -> PathBuf {
    let dir = std::env::var_os("YOUHANESS_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| app.path().home_dir().ok().map(|h| h.join(".youhaness")))
        .unwrap_or_else(|| PathBuf::from(".youhaness"));
    std::path::absolute(&dir).unwrap_or(dir)
}

fn local_url(port: u16) -> Url {
    Url::parse(&format!("http://127.0.0.1:{port}/")).expect("loopback URL")
}

fn start_page() -> Url {
    let url = if cfg!(windows) { "http://tauri.localhost/index.html" } else { "tauri://localhost/index.html" };
    Url::parse(url).expect("startup page URL")
}

/// The start page, with what is wrong when the core said so or keeps ending before it answers.
/// It goes in the fragment: the page stays in place while the core is tried again.
fn start_page_after_exit(app: &AppHandle, core: &Core) -> Url {
    let failures = core.failures.fetch_add(1, Ordering::SeqCst) + 1;
    let mut url = start_page();
    if let Some(problem) = core.problem.lock().unwrap().take() {
        url.set_fragment(Some(&format!("problem={}", encode(&problem))));
    } else if failures >= 3 {
        url.set_fragment(Some(&format!("log={}", encode(&data_dir(app).join("desktop.log").to_string_lossy()))));
    }
    url
}

fn encode(text: &str) -> String {
    tauri::Url::parse_with_params("http://localhost/", [("v", text)])
        .ok().and_then(|url| url.query().map(|q| q[2..].to_string())).unwrap_or_default()
}

fn navigate(app: &AppHandle, url: Url) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.navigate(url);
    }
}

fn core_answers(port: u16, access: &str) -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let timeout = Duration::from_secs(2);
    let result = (|| -> std::io::Result<bool> {
        let mut socket = TcpStream::connect_timeout(&address, timeout)?;
        socket.set_read_timeout(Some(timeout))?;
        socket.set_write_timeout(Some(timeout))?;
        write!(socket, "GET /health?ready HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {access}\r\nConnection: close\r\n\r\n")?;
        let mut line = String::new();
        BufReader::new(socket).read_line(&mut line)?;
        Ok(line.starts_with("HTTP/1.1 204 "))
    })();
    result.unwrap_or(false)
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

fn start_core(app: &AppHandle, previous: Option<u64>) {
    let core = app.state::<Core>();
    let mut slot = core.child.lock().unwrap();
    if slot.is_some() || previous.is_some_and(|id| core.generation.load(Ordering::SeqCst) != id) {
        return;
    }
    let generation = core.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let script = match app.path().resolve("resources/core.mjs", BaseDirectory::Resource) {
        Ok(path) => path,
        Err(error) => {
            if let Some(mut log) = open_log(app) { let _ = writeln!(log, "Core path: {error}"); }
            return;
        }
    };
    let bundled = app.path().resolve("resources/node/node.exe", BaseDirectory::Resource).ok()
        .filter(|path| cfg!(windows) && path.is_file());
    let node = bundled.clone().unwrap_or_else(|| PathBuf::from("node"));
    let mut entropy = [0u8; 32];
    if getrandom::fill(&mut entropy).is_err() {
        if let Some(mut log) = open_log(app) { let _ = writeln!(log, "Could not generate local access credentials"); }
        return;
    }
    let access = URL_SAFE_NO_PAD.encode(entropy);
    let mut cmd = Command::new(&node);
    if let Some(runtime) = &bundled {
        let mut paths = vec![runtime.parent().expect("runtime directory").to_path_buf()];
        if let Some(current) = std::env::var_os("PATH") {
            paths.extend(std::env::split_paths(&current));
        }
        if let Ok(path) = std::env::join_paths(paths) { cmd.env("PATH", path); }
    }
    // Pass the relative entry point so Node can resolve it from Windows resource paths.
    let folder = script.parent().expect("resource directory").to_string_lossy();
    cmd.current_dir(PathBuf::from(folder.trim_start_matches(r"\\?\")))
        .arg("core.mjs")
        .arg("--desktop")
        .env("YOUHANESS_DATA_DIR", data_dir(app))
        .env("YOUHANESS_TOKEN", &access)
        .env("YOUHANESS_SYSTEM_LOCALE", Locale::system().code())
        .env("YOUHANESS_NODE_SOURCE", if bundled.is_some() { "bundled" } else { "system" })
        .env("YOUHANESS_APP_VERSION", app.package_info().version.to_string())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let log = Arc::new(Mutex::new(open_log(app)));
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => {
            if let Some(log) = log.lock().unwrap().as_mut() { let _ = writeln!(log, "Node를 실행하지 못했습니다: {error}"); }
            return;
        }
    };
    let pipes: [(bool, Box<dyn Read + Send>); 2] = [
        (true, Box::new(child.stdout.take().expect("stdout pipe"))),
        (false, Box::new(child.stderr.take().expect("stderr pipe"))),
    ];
    *slot = Some(child);
    drop(slot);
    for (stdout, pipe) in pipes {
        let log = log.clone();
        let app = app.clone();
        let access = access.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(pipe);
            let mut buf = Vec::new();
            while reader.read_until(b'\n', &mut buf).map(|n| n > 0).unwrap_or(false) {
                let line = String::from_utf8_lossy(&buf).trim_end().to_string();
                buf.clear();
                let core = app.state::<Core>();
                if core.generation.load(Ordering::SeqCst) != generation { break; }
                if !stdout || !handle_core_line(&app, &core, &line, generation, &access) {
                    if let Some(f) = log.lock().unwrap().as_mut() { let _ = writeln!(f, "{}", line.replace(access.as_str(), "[redacted]")); }
                }
            }
        });
    }

    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        let core = app.state::<Core>();
        let exited = {
            let mut slot = core.child.lock().unwrap();
            if core.generation.load(Ordering::SeqCst) != generation { return; }
            let Some(child) = slot.as_mut() else { return; };
            match child.try_wait() {
                Ok(Some(status)) => {
                    core.port.store(0, Ordering::SeqCst);
                    *slot = None;
                    Some(status)
                }
                _ => None,
            }
        };
        if let Some(status) = exited {
            navigate(&app, start_page_after_exit(&app, &core));
            if let Some(f) = log.lock().unwrap().as_mut() { let _ = writeln!(f, "Core exited: {status}"); }
            std::thread::sleep(Duration::from_secs(if status.success() { 1 } else { 5 }));
            start_core(&app, Some(generation));
            return;
        }
    });
}

fn handle_core_line(app: &AppHandle, core: &Core, line: &str, generation: u64, access: &str) -> bool {
    if let Some(code) = line.strip_prefix("@@youhaness-locale ") {
        let locale = match code { "ko" => Locale::Ko, "ja" => Locale::Ja, _ => Locale::En };
        *app.state::<Shell>().locale.lock().unwrap() = locale;
        update_tray_labels(app);
        if core.port.load(Ordering::SeqCst) == 0 {
            if let Some(w) = app.get_webview_window("main") { let _ = w.set_title(locale.title()); }
        }
        return true;
    }
    if let Some(port) = line.strip_prefix("@@youhaness-ready ").and_then(|port| port.parse::<u16>().ok()) {
        if port != 0 && core_answers(port, access) {
            let slot = core.child.lock().unwrap();
            if slot.is_some() && core.generation.load(Ordering::SeqCst) == generation {
                core.port.store(port, Ordering::SeqCst);
                core.failures.store(0, Ordering::SeqCst);
                drop(slot);
                let mut url = local_url(port);
                url.query_pairs_mut().append_pair("token", access);
                navigate(app, url);
            }
        }
        return true;
    }
    if let Some(data) = line.strip_prefix("@@youhaness-fatal ") {
        *core.problem.lock().unwrap() = serde_json::from_str::<String>(data).ok();
        return true;
    }
    if let Some(data) = line.strip_prefix("@@youhaness-notification ") {
        #[derive(Deserialize)]
        struct Notice { title: String, body: String, thread: String }
        if let Ok(notice) = serde_json::from_str::<Notice>(data) {
            notify(app.clone(), notice.title, notice.body, notice.thread);
        }
        return true;
    }
    if let Some(count) = line.strip_prefix("@@youhaness-waiting ").and_then(|n| n.parse::<u32>().ok()) {
        set_waiting(app.clone(), count);
        return true;
    }
    if line == "@@youhaness-update" {
        let app = app.clone();
        std::thread::spawn(move || check_update(&app, true));
        return true;
    }
    false
}

fn stop_core(app: &AppHandle) {
    let core = app.state::<Core>();
    let mut slot = core.child.lock().unwrap();
    core.generation.fetch_add(1, Ordering::SeqCst);
    core.port.store(0, Ordering::SeqCst);
    if let Some(mut child) = slot.take() {
        drop(child.stdin.take());
        for _ in 0..20 {
            if matches!(child.try_wait(), Ok(Some(_))) { return; }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn open_browser(url: &Url) {
    if !matches!(url.scheme(), "http" | "https") { return; }
    #[cfg(windows)]
    let _ = Command::new("explorer.exe").arg(url.as_str()).spawn();
    #[cfg(target_os = "macos")]
    let _ = Command::new("open").arg(url.as_str()).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = Command::new("xdg-open").arg(url.as_str()).spawn();
}

/// A Windows notification from the local core. Clicking it brings Youhaness up on that thread.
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
                    if thread.is_empty() { return Ok(()); }
                    let detail = serde_json::to_string(&thread).unwrap_or_default();
                    let _ = w.eval(format!("window.__youhanessPendingThread = {detail}; window.dispatchEvent(new CustomEvent('youhaness-open-thread', {{ detail: {detail} }}))"));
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
fn set_waiting(app: AppHandle, count: u32) {
    app.state::<Shell>().waiting.store(count, Ordering::Relaxed);
    let locale = language(&app);
    let version = app.package_info().version.to_string();
    if let Some(tray) = app.tray_by_id("youhaness") {
        let title = locale.title();
        let tip = if count == 0 { format!("{title} {version}") } else {
            match locale {
                Locale::Ko => format!("{title} {version} · 확인이 필요한 일 {count}개"),
                Locale::En => format!("{title} {version} · {count} waiting for you"),
                Locale::Ja => format!("{title} {version} · 確認が必要な項目{count}件"),
            }
        };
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

/// Where the window was and how big, so Youhaness opens there again (logical pixels).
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

fn valid_release(release: &Release) -> bool {
    let parts: Vec<_> = release.version.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|p| p.parse::<u64>().is_ok() && p.bytes().all(|b| b.is_ascii_digit()))
        && release.sha256.trim().len() == 64
        && release.sha256.trim().bytes().all(|b| b.is_ascii_hexdigit())
        && release.url == format!(
            "https://github.com/magister1318/youhaides/releases/download/v{0}/Youhaness-setup-{0}.exe",
            release.version
        )
}

fn sha256_matches(bytes: &[u8], expected: &str) -> bool {
    let digest = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect::<String>();
    digest.eq_ignore_ascii_case(expected.trim())
}

fn updates_dir(app: &AppHandle) -> PathBuf {
    data_dir(app).join("updates")
}

/// A downloaded, checked installer newer than this app, if there is one.
fn pending_update(app: &AppHandle) -> Option<(String, PathBuf)> {
    let current = app.package_info().version.to_string();
    let marker = std::fs::read_to_string(updates_dir(app).join("pending.json")).ok()?;
    let release: Release = serde_json::from_str(&marker).ok()?;
    if !valid_release(&release) || !newer(&release.version, &current) {
        return None;
    }
    let path = updates_dir(app).join(format!("Youhaness-setup-{}.exe", release.version));
    let bytes = std::fs::read(&path).ok()?;
    sha256_matches(&bytes, &release.sha256).then_some((release.version, path))
}

/// Runs the installer without its window, then starts Youhaness again. The app quits so its files can be replaced.
fn install_update(app: &AppHandle, installer: &PathBuf) {
    stop_core(app);
    let exe = std::env::current_exe().unwrap_or_default();
    #[cfg(windows)]
    let exe = exe.with_file_name("Youhaness.exe");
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
            let lang = language(app);
            let text = lang.text("업데이트를 설치하지 못했습니다", "Could not install the update", "アップデートをインストールできませんでした");
            app.dialog().message(format!("{text}: {e}")).title(lang.title()).blocking_show();
            start_core(app, None);
        }
    }
}

/// Looks for a new version in GitHub Releases and downloads it in the background. It is installed,
/// without asking, the next time Youhaness starts; the tray offers to do it right away.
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
    let lang = language(app);
    let say = |text: String| {
        if asked {
            app.dialog().message(text).title(lang.title()).blocking_show();
        }
    };
    let release: Release = match ureq::get(UPDATE_URL).call().map_err(|e| e.to_string()).and_then(|mut r| r.body_mut().read_json().map_err(|e| e.to_string())) {
        Ok(r) => r,
        Err(e) => return say(format!("{}: {e}", lang.text("업데이트를 확인하지 못했습니다", "Could not check for updates", "アップデートを確認できませんでした"))),
    };
    if !valid_release(&release) {
        return say(lang.text("업데이트 정보가 올바르지 않습니다.", "The update information is not valid.", "アップデート情報が正しくありません。").into());
    }
    if !newer(&release.version, &current) {
        return say(format!("{} ({current})", lang.text("최신 버전입니다", "You have the latest version", "最新バージョンです")));
    }
    let downloaded = (|| -> Result<PathBuf, String> {
        let mut res = ureq::get(&release.url).call().map_err(|e| e.to_string())?;
        let bytes = res.body_mut().with_config().limit(200 * 1024 * 1024).read_to_vec().map_err(|e| e.to_string())?;
        if !sha256_matches(&bytes, &release.sha256) {
            return Err(lang.text("받은 파일이 손상되었습니다. 나중에 다시 해 주세요.", "The download was damaged. Please try again later.", "ダウンロードしたファイルが壊れています。しばらくしてからもう一度お試しください。").into());
        }
        let dir = updates_dir(app);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join(format!("Youhaness-setup-{}.exe", release.version));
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
    *app.state::<Shell>().update.lock().unwrap() = Some(version.into());
    update_tray_labels(app);
}

/// A download from the app asks where to save it, starting from the folder and name the
/// webview suggested; cancelling the dialog cancels the download.
fn ask_where_to_save(webview: tauri::Webview, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { destination, .. } => {
            let mut dialog = rfd::FileDialog::new().set_title(language(webview.app_handle()).text("저장할 위치 선택", "Choose where to save", "保存先を選択"));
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
    if window.state::<Core>().port.load(Ordering::SeqCst) == 0 {
        let _ = window.set_title(language(window.app_handle()).title());
    } else if !title.trim().is_empty() {
        let _ = window.set_title(&title);
    }
}

/// Whether the main window has been shown once since the app started.
static FIRST_SHOWN: AtomicBool = AtomicBool::new(false);

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_dialog::init())
        .manage(Shell::new())
        .manage(Core::default())
        .setup(|app| {
            let handle = app.handle();
            let mut config = app.config().app.windows.iter().find(|w| w.label == "main").expect("main window config").clone();
            let locale = language(handle);
            config.title = locale.title().into();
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
            // Stay hidden until the startup page has painted, so the window never opens as a blank white frame.
            config.visible = false;
            let navigation = handle.clone();
            WebviewWindowBuilder::from_config(handle, &config)?
                .on_navigation(move |url| {
                    let port = navigation.state::<Core>().port.load(Ordering::SeqCst);
                    let startup = start_page();
                    let is_startup = url.scheme() == startup.scheme()
                        && url.host_str() == startup.host_str()
                        && url.port() == startup.port()
                        && matches!(url.path(), "/" | "/index.html");
                    is_startup || (port != 0 && url.origin() == local_url(port).origin())
                })
                .on_new_window(|url, _| {
                    open_browser(&url);
                    NewWindowResponse::Deny
                })
                .initialization_script("if (location.protocol === 'http:' && location.hostname === '127.0.0.1') window.__YOUHANESS_DESKTOP__ = true;")
                .on_page_load(|window, payload| {
                    if payload.event() == PageLoadEvent::Finished && !FIRST_SHOWN.swap(true, Ordering::SeqCst) {
                        let _ = window.show();
                    }
                })
                .on_download(ask_where_to_save)
                .on_document_title_changed(follow_title)
                .build()?;
            // If the startup page never reports that it loaded, show the window anyway.
            let late = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(3));
                if !FIRST_SHOWN.swap(true, Ordering::SeqCst) {
                    if let Some(w) = late.get_webview_window("main") { let _ = w.show(); }
                }
            });
            // A screen that is gone since: back to the middle of this one.
            if let Some(w) = handle.get_webview_window("main") {
                if place.is_some() && !matches!(w.current_monitor(), Ok(Some(_))) {
                    let _ = w.center();
                }
            }
            let open = MenuItem::with_id(handle, "open", locale.text("유하네스 열기", "Open Youhaness", "ユハネスを開く"), true, None::<&str>)?;
            let launcher = handle.autolaunch();
            let autostart_on = launcher.is_enabled().unwrap_or(false);
            // Rewrite the existing Run value with the current executable after an upgrade.
            #[cfg(windows)]
            if autostart_on {
                let _ = launcher.enable();
            }
            let autostart = CheckMenuItem::with_id(handle, "autostart", locale.text("로그인할 때 실행", "Start at sign-in", "サインイン時に起動"), true, autostart_on, None::<&str>)?;
            let update = MenuItem::with_id(handle, "update", locale.text("업데이트 확인", "Check for updates", "更新を確認"), true, None::<&str>)?;
            let quit = MenuItem::with_id(handle, "quit", locale.text("종료", "Quit", "終了"), true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(handle)?;
            let menu = Menu::with_items(handle, &[&open, &autostart, &update, &sep, &quit])?;
            let autostart_item = autostart.clone();
            *app.state::<Shell>().tray.lock().unwrap() = Some(TrayItems { open, update, autostart, quit });
            TrayIconBuilder::with_id("youhaness")
                .icon(app.default_window_icon().cloned().expect("app icon"))
                .tooltip(format!("{} {}", locale.title(), app.package_info().version))
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" => show_main(app),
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
                        stop_core(app);
                        // A downloaded update goes in quietly as Youhaness closes.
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
            start_core(handle, None);
            let h = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(15));
                check_update(&h, false);
                std::thread::sleep(Duration::from_secs(6 * 3600));
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Youhaness (and this PC's connection) running in the tray.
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
        .expect("error while building Youhaness")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                save_place(app);
                stop_core(app);
            }
        });
}
