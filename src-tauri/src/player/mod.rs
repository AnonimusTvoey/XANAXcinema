use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use libloading::Library;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use windows_sys::Win32::Foundation::{GetLastError, HWND, LRESULT, LPARAM, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
use windows_sys::Win32::Graphics::Gdi::ClientToScreen;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetAncestor, GetClientRect, GetCursorPos,
    GetForegroundWindow, GetTopWindow, GetWindow, GetWindowLongPtrW, GetWindowRect, GWL_EXSTYLE,
    GWLP_WNDPROC, GW_HWNDNEXT, GA_ROOT, IsIconic, IsWindowVisible, SetWindowPos,
    SetWindowLongPtrW, ShowWindow, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE,
    SW_SHOW, WM_NCHITTEST, WNDPROC, WS_CHILD, WS_CLIPSIBLINGS, WS_CLIPCHILDREN, WS_VISIBLE,
};

use crate::state::setting_of;

type MpvHandle = *mut c_void;

#[derive(Clone, Copy)]
struct MpvFns {
    create: unsafe extern "C" fn() -> MpvHandle,
    initialize: unsafe extern "C" fn(MpvHandle) -> c_int,
    set_option_string: unsafe extern "C" fn(MpvHandle, *const c_char, *const c_char) -> c_int,
    set_property_string: unsafe extern "C" fn(MpvHandle, *const c_char, *const c_char) -> c_int,
    get_property_string: unsafe extern "C" fn(MpvHandle, *const c_char) -> *mut c_char,
    command: unsafe extern "C" fn(MpvHandle, *const *const c_char) -> c_int,
    wait_event: unsafe extern "C" fn(MpvHandle, f64) -> *mut MpvEvent,
    terminate_destroy: unsafe extern "C" fn(MpvHandle),
    free: unsafe extern "C" fn(*mut c_void),
}

#[repr(C)]
struct MpvEvent {
    event_id: c_int,
    error: c_int,
    reply_userdata: u64,
    data: *mut c_void,
}

struct Instance {
    handle: MpvHandle,
    fns: MpvFns,
    _library: Arc<Library>,
    hwnd: isize,
    alive: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}

unsafe impl Send for Instance {}

#[derive(Default)]
pub struct MpvState {
    inner: Mutex<Option<Instance>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvAvailability {
    pub available: bool,
    pub path: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub lang: Option<String>,
    pub selected: bool,
    pub external: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub time: f64,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlayerState {
    pub ready: bool,
    pub time: f64,
    pub duration: f64,
    pub paused: bool,
    pub buffering: bool,
    pub volume: f64,
    pub muted: bool,
    pub speed: f64,
    pub audio_tracks: Vec<Track>,
    pub sub_tracks: Vec<Track>,
    pub audio_id: Option<i64>,
    pub sub_id: Option<i64>,
    pub eof: bool,
    pub title: Option<String>,
    pub video_width: i64,
    pub video_height: i64,
    pub hwdec: Option<String>,
    pub cache_secs: f64,
    pub chapters: Vec<Chapter>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadRequest {
    pub url: String,
    #[serde(default)]
    pub headers: Vec<Header>,
    pub start: Option<f64>,
    #[serde(default)]
    pub subtitles: Vec<SubtitleRef>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleRef {
    pub url: String,
    pub label: Option<String>,
}

fn find_library(app: &AppHandle) -> Option<PathBuf> {
    let names = ["libmpv-2.dll", "mpv-2.dll", "libmpv.dll"];
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(raw) = std::env::var("MPV_LIB_PATH") {
        let path = PathBuf::from(raw);
        if path.is_file() {
            return Some(path);
        }
        candidates.push(path);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.to_path_buf());
        }
    }
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir);
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("src-tauri"));
        candidates.push(cwd.join("resources"));
        candidates.push(cwd.clone());
    }

    for dir in candidates {
        for name in names {
            let path = dir.join(name);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    None
}

pub fn probe(app: &AppHandle) -> MpvAvailability {
    match find_library(app) {
        Some(path) => MpvAvailability {
            available: true,
            path: Some(path.display().to_string()),
            error: None,
        },
        None => MpvAvailability {
            available: false,
            path: None,
            error: Some(
                "libmpv-2.dll не найден. Положите его рядом с .exe, в resources или задайте MPV_LIB_PATH."
                    .to_string(),
            ),
        },
    }
}

fn load_functions(path: &PathBuf) -> Result<(Arc<Library>, MpvFns)> {
    unsafe {
        let library = Library::new(path)
            .with_context(|| format!("Не удалось загрузить {}", path.display()))?;

        let create = *library
            .get::<unsafe extern "C" fn() -> MpvHandle>(b"mpv_create\0")
            .context("В libmpv отсутствует mpv_create")?;
        let initialize = *library
            .get::<unsafe extern "C" fn(MpvHandle) -> c_int>(b"mpv_initialize\0")
            .context("В libmpv отсутствует mpv_initialize")?;
        let set_option_string = *library
            .get::<unsafe extern "C" fn(MpvHandle, *const c_char, *const c_char) -> c_int>(
                b"mpv_set_option_string\0",
            )
            .context("В libmpv отсутствует mpv_set_option_string")?;
        let set_property_string = *library
            .get::<unsafe extern "C" fn(MpvHandle, *const c_char, *const c_char) -> c_int>(
                b"mpv_set_property_string\0",
            )
            .context("В libmpv отсутствует mpv_set_property_string")?;
        let get_property_string = *library
            .get::<unsafe extern "C" fn(MpvHandle, *const c_char) -> *mut c_char>(
                b"mpv_get_property_string\0",
            )
            .context("В libmpv отсутствует mpv_get_property_string")?;
        let command = *library
            .get::<unsafe extern "C" fn(MpvHandle, *const *const c_char) -> c_int>(
                b"mpv_command\0",
            )
            .context("В libmpv отсутствует mpv_command")?;
        let wait_event = *library
            .get::<unsafe extern "C" fn(MpvHandle, f64) -> *mut MpvEvent>(b"mpv_wait_event\0")
            .context("В libmpv отсутствует mpv_wait_event")?;
        let terminate_destroy = *library
            .get::<unsafe extern "C" fn(MpvHandle)>(b"mpv_terminate_destroy\0")
            .context("В libmpv отсутствует mpv_terminate_destroy")?;
        let free = *library
            .get::<unsafe extern "C" fn(*mut c_void)>(b"mpv_free\0")
            .context("В libmpv отсутствует mpv_free")?;

        let fns = MpvFns {
            create,
            initialize,
            set_option_string,
            set_property_string,
            get_property_string,
            command,
            wait_event,
            terminate_destroy,
            free,
        };
        Ok((Arc::new(library), fns))
    }
}

fn set_option(fns: &MpvFns, handle: MpvHandle, name: &str, value: &str) {
    if let (Ok(name), Ok(value)) = (CString::new(name), CString::new(value)) {
        unsafe {
            let _ = (fns.set_option_string)(handle, name.as_ptr(), value.as_ptr());
        }
    }
}

fn set_property(fns: &MpvFns, handle: MpvHandle, name: &str, value: &str) -> Result<()> {
    let name = CString::new(name)?;
    let value = CString::new(value)?;
    let code = unsafe { (fns.set_property_string)(handle, name.as_ptr(), value.as_ptr()) };
    if code < 0 {
        return Err(anyhow!("mpv: не удалось установить {name:?}"));
    }
    Ok(())
}

fn command(fns: &MpvFns, handle: MpvHandle, args: &[String]) -> Result<()> {
    let cstrings: Vec<CString> = args
        .iter()
        .map(|arg| CString::new(arg.as_str()))
        .collect::<std::result::Result<_, _>>()
        .map_err(|_| anyhow!("Недопустимый аргумент команды mpv"))?;
    let mut pointers: Vec<*const c_char> = cstrings.iter().map(|value| value.as_ptr()).collect();
    pointers.push(std::ptr::null());
    let code = unsafe { (fns.command)(handle, pointers.as_ptr()) };
    if code < 0 {
        return Err(anyhow!("mpv command failed ({code})"));
    }
    Ok(())
}

fn get_property(fns: &MpvFns, handle: MpvHandle, name: &str) -> Option<String> {
    let name = CString::new(name).ok()?;
    unsafe {
        let pointer = (fns.get_property_string)(handle, name.as_ptr());
        if pointer.is_null() {
            return None;
        }
        let value = CStr::from_ptr(pointer).to_string_lossy().to_string();
        (fns.free)(pointer as *mut c_void);
        Some(value)
    }
}

fn prop_f64(fns: &MpvFns, handle: MpvHandle, name: &str) -> f64 {
    get_property(fns, handle, name)
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(0.0)
}

fn prop_bool(fns: &MpvFns, handle: MpvHandle, name: &str) -> bool {
    get_property(fns, handle, name)
        .map(|value| value == "yes" || value == "true")
        .unwrap_or(false)
}

fn tracks_of(fns: &MpvFns, handle: MpvHandle, kind: &str) -> Vec<Track> {
    let count = get_property(fns, handle, "track-list/count")
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0)
        .clamp(0, 32);
    let mut tracks = Vec::new();
    for index in 0..count {
        let track_kind = get_property(fns, handle, &format!("track-list/{index}/type"))
            .unwrap_or_default();
        if track_kind != kind {
            continue;
        }
        let id = get_property(fns, handle, &format!("track-list/{index}/id"))
            .and_then(|value| value.parse::<i64>().ok())
            .unwrap_or(0);
        let title = get_property(fns, handle, &format!("track-list/{index}/title"))
            .unwrap_or_default();
        let lang = get_property(fns, handle, &format!("track-list/{index}/lang"))
            .filter(|value| !value.is_empty());
        let selected = get_property(fns, handle, &format!("track-list/{index}/selected"))
            .map(|value| value == "yes")
            .unwrap_or(false);
        let external = get_property(fns, handle, &format!("track-list/{index}/external"))
            .map(|value| value == "yes")
            .unwrap_or(false);
        let label = if !title.is_empty() {
            title
        } else if let Some(lang) = &lang {
            format!("{} • {}", lang.to_uppercase(), if kind == "audio" { "Audio" } else { "Subs" })
        } else {
            format!("{} {}", if kind == "audio" { "Дорожка" } else { "Субтитры" }, index + 1)
        };
        tracks.push(Track {
            id,
            kind: track_kind,
            title: label,
            lang,
            selected,
            external,
        });
    }
    tracks
}

fn read_state(fns: &MpvFns, handle: MpvHandle) -> PlayerState {
    let duration = prop_f64(fns, handle, "duration");
    let audio_tracks = tracks_of(fns, handle, "audio");
    let sub_tracks = tracks_of(fns, handle, "sub");
    let chapter_count = prop_f64(fns, handle, "chapter-list/count").clamp(0.0, 200.0) as i64;
    let mut chapters = Vec::new();
    for i in 0..chapter_count {
        let time = prop_f64(fns, handle, &format!("chapter-list/{i}/time"));
        let title =
            get_property(fns, handle, &format!("chapter-list/{i}/title")).unwrap_or_default();
        chapters.push(Chapter { time, title });
    }
    PlayerState {
        ready: duration > 0.0,
        time: prop_f64(fns, handle, "time-pos"),
        duration,
        paused: prop_bool(fns, handle, "pause"),
        buffering: prop_bool(fns, handle, "paused-for-cache") || prop_bool(fns, handle, "core-idle"),
        volume: prop_f64(fns, handle, "volume"),
        muted: prop_bool(fns, handle, "mute"),
        speed: prop_f64(fns, handle, "speed"),
        audio_id: get_property(fns, handle, "current-tracks/audio/id")
            .and_then(|value| value.parse::<i64>().ok())
            .filter(|id| *id > 0),
        sub_id: get_property(fns, handle, "current-tracks/sub/id")
            .and_then(|value| value.parse::<i64>().ok())
            .filter(|id| *id > 0),
        audio_tracks,
        sub_tracks,
        eof: prop_bool(fns, handle, "eof-reached"),
        title: get_property(fns, handle, "media-title").filter(|value| !value.is_empty()),
        video_width: prop_f64(fns, handle, "video-params/w") as i64,
        video_height: prop_f64(fns, handle, "video-params/h") as i64,
        hwdec: get_property(fns, handle, "hwdec-current").filter(|value| !value.is_empty()),
        cache_secs: prop_f64(fns, handle, "demuxer-cache-time"),
        chapters,
    }
}

fn hwnd_of_main(app: &AppHandle) -> Result<HWND> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| anyhow!("Главное окно не найдено"))?;
    let handle = window.window_handle().context("Нет HWND окна")?;
    match handle.as_raw() {
        RawWindowHandle::Win32(win32) => Ok(win32.hwnd.get() as HWND),
        _ => Err(anyhow!("Платформа не Windows")),
    }
}

static MAIN_THREAD_ID: std::sync::OnceLock<std::thread::ThreadId> = std::sync::OnceLock::new();

/// Record the OS main thread (called once from `main()`), so `on_main`
/// can run work inline instead of asking the event loop to wake itself
/// up from the very thread that is blocked waiting for it — sync Tauri
/// commands execute on the main thread, and queueing from there used to
/// stall for the full timeout, landing every surface/dock move seconds
/// late (the "pieces chasing each other" desync).
pub fn mark_main_thread() {
    let _ = MAIN_THREAD_ID.set(std::thread::current().id());
}

fn on_main_thread() -> bool {
    MAIN_THREAD_ID.get() == Some(&std::thread::current().id())
}

fn on_main<T, F>(app: &AppHandle, work: F) -> Result<T>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T> + Send + 'static,
{
    if on_main_thread() {
        return work();
    }
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(work());
    })
    .map_err(|error| anyhow!("run_on_main_thread: {error}"))?;
    rx.recv_timeout(Duration::from_secs(6))
        .map_err(|_| anyhow!("Главный поток не ответил"))?
}

/// Original STATIC window proc of the current mpv surface (subclassed
/// for hit-testing, see below). Re-stored on every surface creation.
static SURFACE_ORIG_PROC: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

/// The mpv surface is a STATIC child with WS_EX_TRANSPARENT, but the
/// STATIC window procedure answers WM_NCHITTEST with HTCLIENT itself,
/// so mouse input never actually passed through (verified in
/// production: once the dock auto-hid on focus loss, clicking the
/// video did nothing at all until the taskbar icon was clicked to
/// force main-window activation). Returning HTTRANSPARENT here makes
/// clicks/moves reach the webviews below, as originally intended.
unsafe extern "system" fn surface_hit_test_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_NCHITTEST {
        return -1; // HTTRANSPARENT (LRESULT is an isize alias in windows-sys)
    }
    let orig = SURFACE_ORIG_PROC.load(Ordering::SeqCst);
    if orig != 0 {
        let prev: WNDPROC = std::mem::transmute(orig);
        if let Some(proc) = prev {
            return proc(hwnd, msg, wparam, lparam);
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn create_surface(app: &AppHandle, parent: HWND, bounds: &Bounds, scale: f64) -> Result<isize> {
    let width = (bounds.width * scale).round().max(0.0) as i32;
    let height = (bounds.height * scale).round().max(0.0) as i32;
    if width < 8 || height < 8 {
        return Err(anyhow!("Область видео слишком мала"));
    }
    let x = (bounds.x * scale).round() as i32;
    let y = (bounds.y * scale).round() as i32;
    let parent = parent as isize;

    on_main(app, move || {
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let title: Vec<u16> = "XANAX MPV\0".encode_utf16().collect();
        let style = WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | 0x0000_0004;
        let ex_style = 0x0000_0020 | 0x0800_0000; // transparent to hit-testing + no activate
        let hwnd = unsafe {
            CreateWindowExW(
                ex_style,
                class.as_ptr(),
                title.as_ptr(),
                style,
                x,
                y,
                width,
                height,
                parent as HWND,
                std::ptr::null_mut(),
                windows_sys::Win32::System::LibraryLoader::GetModuleHandleW(std::ptr::null()),
                std::ptr::null(),
            )
        };
        if hwnd.is_null() {
            return Err(anyhow!(
                "CreateWindowExW failed (Win32 error {})",
                unsafe { GetLastError() }
            ));
        }
        // Subclass for true click-through hit-testing (see proc above):
        // STATIC answers HTCLIENT itself, eating every click aimed at
        // the video area whenever the dock window is hidden.
        unsafe {
            let prev = SetWindowLongPtrW(
                hwnd,
                GWLP_WNDPROC,
                surface_hit_test_proc as *const () as isize,
            );
            if prev != 0 {
                SURFACE_ORIG_PROC.store(prev, Ordering::SeqCst);
            }
        }
        // Raise above the WebView2 child widget: it tends to re-assert itself
        // on top, which would hide the video surface behind a black webview.
        unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(), // HWND_TOP
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
        Ok(hwnd as isize)
    })
}

pub fn style_main_window(app: &AppHandle) {
    apply_rounding(app);
}

fn apply_rounding(app: &AppHandle) {
    if let Ok(hwnd) = hwnd_of_main(app) {
        let preference: i32 = 2; // DWMWCP_ROUND
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                33,
                &preference as *const i32 as *const c_void,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

fn overlay_hwnd(app: &AppHandle) -> Option<HWND> {
    let window = app.get_webview_window("player-overlay")?;
    let handle = window.window_handle().ok()?;
    match handle.as_raw() {
        RawWindowHandle::Win32(win32) => Some(win32.hwnd.get() as HWND),
        _ => None,
    }
}

/// Whether the main player window is currently a topmost (always-on-top)
/// window — true while the mini player / PiP is active.
fn main_is_topmost(app: &AppHandle) -> bool {
    match hwnd_of_main(app) {
        Ok(hwnd) => unsafe {
            GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & 0x0000_0008 != 0
        },
        Err(_) => false,
    }
}

/// True when the physical cursor is over the visible player window.
/// Used by the hover wake-up path so controls appear even when another
/// application owns the keyboard focus (second monitor, browser focused).
/// The dock window is always-on-top and glued over the video, so
/// `WindowFromPoint` alone would always answer "ours" — we walk the
/// top-level z-order instead, skipping our own dock, and stop at the
/// first visible window under the cursor. That answers the real
/// question: is OUR player the thing the user is pointing at?
pub fn cursor_over_player(app: &AppHandle) -> bool {
    let Ok(main) = hwnd_of_main(app) else {
        return false;
    };
    let overlay = overlay_hwnd(app);
    unsafe {
        if IsWindowVisible(main) == 0 || IsIconic(main) != 0 {
            return false;
        }
        let mut point = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut point) == 0 {
            return false;
        }
        let contains = |hwnd: HWND| -> bool {
            let mut rect = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            GetWindowRect(hwnd, &mut rect) != 0
                && point.x >= rect.left
                && point.x < rect.right
                && point.y >= rect.top
                && point.y < rect.bottom
        };
        let root_of = |hwnd: HWND| -> HWND {
            let root = GetAncestor(hwnd, GA_ROOT);
            if root.is_null() {
                hwnd
            } else {
                root
            }
        };
        let main_root = root_of(main);
        let overlay_root = overlay.map(root_of);
        let mut hwnd = GetTopWindow(std::ptr::null_mut());
        let mut guard = 0;
        while !hwnd.is_null() && guard < 4096 {
            guard += 1;
            // Our transparent dock is skipped: it covers the whole video
            // area and would otherwise shadow the real window beneath it.
            if Some(root_of(hwnd)) != overlay_root
                && IsWindowVisible(hwnd) != 0
                && IsIconic(hwnd) == 0
                && contains(hwnd)
            {
                return root_of(hwnd) == main_root;
            }
            hwnd = GetWindow(hwnd, GW_HWNDNEXT);
        }
        // Fallback: the window under the cursor is not enumerable
        // (owned popups, shell surfaces) — use the plain rectangle.
        contains(main)
    }
}

const HWND_TOPMOST: HWND = -1isize as HWND;

/// Glue the (top-level, transparent) dock window exactly over the main
/// window's client rect in screen coordinates. Must run on the main
/// thread (window events and `on_main` closures both qualify). Direct
/// Win32 calls keep this synchronous with the move/resize message —
/// no JS IPC round-trip, so the dock cannot lag behind while dragging.
/// Top-level (not WS_CHILD) is deliberate: transparent WebView2 child
/// windows paint opaque black over the video.
pub fn sync_overlay_to_client(app: &AppHandle) {
    let Some(hwnd) = overlay_hwnd(app) else {
        return;
    };
    unsafe {
        if IsWindowVisible(hwnd) == 0 {
            return;
        }
        let parent = match hwnd_of_main(app) {
            Ok(parent) => parent,
            Err(_) => return,
        };
        if IsIconic(parent) != 0 {
            // Minimized: client rect is the taskbar icon's, not the
            // screen's — and the dock must not float over other apps for
            // the 150-400ms until the focus-loss watchdog hides it.
            ShowWindow(hwnd, SW_HIDE);
            return;
        }
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetClientRect(parent, &mut rect) == 0 {
            return;
        }
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width <= 0 || height <= 0 {
            return;
        }
        let mut origin = POINT { x: 0, y: 0 };
        if ClientToScreen(parent, &mut origin) == 0 {
            return;
        }
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            origin.x,
            origin.y,
            width,
            height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

/// Show the dock window if a player session created one (tray restore,
/// focus regain), then glue it over the client area. Done as one
/// main-thread step (ShowWindow + SetWindowPos) so the sync that follows
/// a Tauri `show()` dispatch can never race ahead of the show itself and
/// bail out on the still-hidden window, leaving stale bounds behind.
pub fn show_overlay_if_exists(app: &AppHandle) {
    let app2 = app.clone();
    let _ = on_main(app, move || {
        if let Some(hwnd) = overlay_hwnd(&app2) {
            unsafe {
                ShowWindow(hwnd, SW_SHOW);
            }
        }
        sync_overlay_to_client(&app2);
        Ok(())
    });
}

/// Hide the dock only when a DIFFERENT application owns the foreground.
/// Clicking the dock itself moves focus away from the main window — the
/// previous `is_focused()` check misread that (focusable(false) overlay
/// reports unfocused) and hid the controls mid-interaction, after which
/// nothing brought them back while the movie kept playing.
pub fn hide_overlay_unless_foreground(app: &AppHandle) {
    let app2 = app.clone();
    let _ = on_main(app, move || {
        unsafe {
            let foreground = GetForegroundWindow();
            let main = hwnd_of_main(&app2).ok();
            let overlay = overlay_hwnd(&app2);
            // PiP: main is always-on-top BY DESIGN (mini player floats
            // over other apps) — the dock must stay with it. Hiding the
            // dock here left a dead video surface: returning to the PiP
            // window, clicks hit the mpv surface (no activation, no
            // controls) until a taskbar click forced focus back.
            let main_topmost = main
                .map(|h| GetWindowLongPtrW(h, GWL_EXSTYLE) as u32 & 0x0000_0008 != 0)
                .unwrap_or(false);
            // A NULL foreground (window lock / focus momentarily lost to
            // the shell) is UNKNOWN — hide only when a real other window
            // owns the foreground, otherwise the dock died permanently.
            let foreground_unknown = foreground.is_null();
            if !main_topmost
                && !foreground_unknown
                && Some(foreground) != main
                && Some(foreground) != overlay
                // Hover is explicit intent: keep the controls available
                // while the pointer is actually over our player, even
                // when another app owns focus (second monitor).
                && !cursor_over_player(&app2)
            {
                hide_overlay(&app2);
            }
        }
        Ok(())
    });
}

/// Hide the dock window without destroying it (tray hide, minimize,
/// focus loss to another app). Direct Win32 — safe on the main thread.
pub fn hide_overlay(app: &AppHandle) {
    if let Some(hwnd) = overlay_hwnd(app) {
        unsafe {
            ShowWindow(hwnd, SW_HIDE);
        }
    }
}

/// Transparent always-on-top window hosting the player dock above the
/// native mpv surface (the webview itself sits below the mpv child HWND,
/// so an in-page overlay over the video would be invisible). It is glued
/// to the main window's client rect synchronously in Rust on every
/// move/resize (see `sync_overlay_to_client`), so it cannot lag behind
/// during drags — unlike the old JS IPC sync.
fn ensure_overlay_window(app: &AppHandle) {
    if app.get_webview_window("player-overlay").is_some() {
        show_overlay_if_exists(app);
        return;
    }
    // NOTE: build() must be called from a non-main thread (player_init is
    // an async command): it dispatches creation to the main loop and waits.
    // Calling it on the main thread (sync command / run_on_main_thread
    // closure) deadlocks the main loop.
    let builder = tauri::WebviewWindowBuilder::new(
        app,
        "player-overlay",
        tauri::WebviewUrl::App("index.html#/player-overlay".into()),
    )
    .title("XANAX Player Controls")
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focusable(false)
    .shadow(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .visible(true);
    if builder.build().is_ok() {
        let app2 = app.clone();
        let _ = on_main(app, move || {
            sync_overlay_to_client(&app2);
            Ok(())
        });
    }
}

fn close_overlay_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("player-overlay") else {
        return;
    };
    // Destroy (not close): no CloseRequested interception, no lingering
    // over the main UI after the player exits. Hide first so the dock
    // disappears in the same frame the surface is torn down.
    let _ = window.hide();
    if window.destroy().is_err() {
        let _ = window.close();
    }
}

impl MpvState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn destroy(&self, app: &AppHandle) {
        let instance = self.inner.lock().ok().and_then(|mut guard| guard.take());
        if let Some(instance) = instance {
            let hwnd = instance.hwnd;
            // Hide first, tear down second: the video surface and the dock
            // vanish from the main UI in the same frame as the exit,
            // even while the mpv thread below is still stopping.
            let app2 = app.clone();
            let _ = on_main(app, move || {
                unsafe {
                    ShowWindow(hwnd as HWND, SW_HIDE);
                    if let Some(overlay) = overlay_hwnd(&app2) {
                        ShowWindow(overlay, SW_HIDE);
                    }
                }
                Ok(())
            });
            instance.alive.store(false, Ordering::SeqCst);
            let _ = instance.thread.join();
            unsafe {
                (instance.fns.terminate_destroy)(instance.handle);
            }
            let _ = on_main(app, move || {
                unsafe {
                    DestroyWindow(hwnd as HWND);
                }
                Ok(())
            });
        }
        close_overlay_window(app);
    }

    pub fn init(
        &self,
        app: &AppHandle,
        bounds: &Bounds,
        settings: &std::collections::HashMap<String, String>,
    ) -> Result<MpvAvailability> {
        self.destroy(app);
        apply_rounding(app);

        let path = find_library(app).ok_or_else(|| {
            anyhow!("libmpv-2.dll не найден. Скачайте mpv-dev-x86_64 и положите DLL рядом с приложением.")
        })?;
        let (library, fns) = load_functions(&path)?;
        let parent = hwnd_of_main(app)?;
        let window = app
            .get_webview_window("main")
            .ok_or_else(|| anyhow!("Главное окно не найдено"))?;
        let scale = window.scale_factor().unwrap_or(1.0);
        let hwnd = create_surface(app, parent, bounds, scale)?;

        let handle = unsafe { (fns.create)() };
        if handle.is_null() {
            let _ = on_main(app, move || {
                unsafe {
                    DestroyWindow(hwnd as HWND);
                }
                Ok(())
            });
            return Err(anyhow!("mpv_create вернул NULL"));
        }

        let hwdec = setting_of(settings, "hwdec");
        let hwdec = if hwdec.is_empty() { "auto-safe".to_string() } else { hwdec };
        let vo = setting_of(settings, "mpv_vo");
        let vo = if vo.is_empty() { "gpu-next".to_string() } else { vo };

        set_option(&fns, handle, "wid", &hwnd.to_string());
        set_option(&fns, handle, "vo", &vo);
        set_option(&fns, handle, "gpu-api", "d3d11");
        set_option(&fns, handle, "gpu-context", "d3d11");
        set_option(&fns, handle, "hwdec", &hwdec);
        set_option(&fns, handle, "hwdec-codecs", "h264,hevc,av1,vp9,mpeg2video");
        set_option(&fns, handle, "keep-open", "yes");
        set_option(&fns, handle, "idle", "yes");
        set_option(&fns, handle, "force-window", "yes");
        set_option(&fns, handle, "osc", "no");
        set_option(&fns, handle, "osd-level", "0");
        set_option(&fns, handle, "input-default-bindings", "no");
        set_option(&fns, handle, "input-vo-keyboard", "no");
        set_option(&fns, handle, "terminal", "no");
        set_option(&fns, handle, "config", "no");
        set_option(&fns, handle, "audio-client-name", "XANAX Cinema");
        set_option(&fns, handle, "volume-max", "130");
        set_option(&fns, handle, "cache", "yes");
        set_option(&fns, handle, "cache-secs", "60");
        set_option(&fns, handle, "demuxer-readahead-secs", "30");
        set_option(&fns, handle, "demuxer-max-bytes", "512MiB");
        set_option(&fns, handle, "demuxer-max-back-bytes", "128MiB");
        set_option(&fns, handle, "sub-auto", "fuzzy");
        set_option(&fns, handle, "slang", "uk,ru,en");
        set_option(&fns, handle, "alang", "uk,ru,en");
        set_option(&fns, handle, "target-colorspace-hint", "yes");
        set_option(&fns, handle, "hdr-compute-peak", "yes");
        set_option(&fns, handle, "tone-mapping", "bt.2446a");
        set_option(&fns, handle, "background-color", "#000000");
        set_option(&fns, handle, "screenshot-format", "png");
        set_option(&fns, handle, "osd-font", "Segoe UI");
        set_option(&fns, handle, "user-agent", crate::api::http::USER_AGENT);

        if let Some(extra) = settings.get("mpv_extra_args") {
            for token in extra.split_whitespace() {
                if let Some((key, value)) = token.split_once('=') {
                    set_option(&fns, handle, key.trim_start_matches('-'), value);
                }
            }
        }

        let code = unsafe { (fns.initialize)(handle) };
        if code < 0 {
            unsafe { (fns.terminate_destroy)(handle) };
            let _ = on_main(app, move || {
                unsafe {
                    DestroyWindow(hwnd as HWND);
                }
                Ok(())
            });
            return Err(anyhow!("mpv_initialize failed ({code}). Проверьте mpv_vo/hwdec."));
        }

        struct SendCtx {
            handle: MpvHandle,
            fns: MpvFns,
        }
        unsafe impl Send for SendCtx {}
        unsafe impl Sync for SendCtx {}

        let alive = Arc::new(AtomicBool::new(true));
        let alive_thread = alive.clone();
        let app_thread = app.clone();
        let ctx = Arc::new(SendCtx { handle, fns });
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let thread = thread::spawn(move || {
            let ctx = ctx;
            while alive_thread.load(Ordering::Relaxed) {
                let event = unsafe { (ctx.fns.wait_event)(ctx.handle, 0.15) };
                if event.is_null() {
                    break;
                }
                let event_id = unsafe { (*event).event_id };
                if event_id == 1 {
                    break;
                }
                if last_emit.elapsed() >= Duration::from_millis(220) {
                    let state = read_state(&ctx.fns, ctx.handle);
                    let _ = app_thread.emit("player:state", state);
                    last_emit = Instant::now();
                }
            }
        });

        // Dock watchdog: the focus-event hide only fires when the main
        // window HAD focus. If the user switches apps while main never
        // had focus (dock creation, tray restore), no event comes and
        // the always-on-top dock would float over the other app. Poll
        // the foreground every 400ms while this instance lives and hide
        // the dock whenever neither main nor dock owns the foreground
        // (or main is minimized/hidden). Show paths (focus regain,
        // wake poke) re-show it.
        //
        // Two exceptions keep the mini player usable:
        //  • PiP makes main topmost BY DESIGN; the dock must stay,
        //    otherwise the mini player loses its controls entirely while
        //    the user watches something else in a browser.
        //  • The pointer actually being over the player is explicit
        //    intent — hovering must reveal controls without a click and
        //    regardless of which app owns the keyboard focus.
        let alive_watch = alive.clone();
        let app_watch = app.clone();
        thread::spawn(move || {
            while alive_watch.load(Ordering::Relaxed) {
                thread::sleep(Duration::from_millis(400));
                let Some(overlay) = overlay_hwnd(&app_watch) else {
                    continue;
                };
                unsafe {
                    let main = hwnd_of_main(&app_watch).ok();
                    let main_hidden = match main {
                        Some(h) => IsWindowVisible(h) == 0 || IsIconic(h) != 0,
                        None => true,
                    };
                    let foreground = GetForegroundWindow();
                    // GetForegroundWindow() can legitimately return NULL
                    // (focus momentarily on the shell/another desktop, UAC,
                    // a fullscreen exclusive app, or the foreground lock
                    // dropping). Treat that as UNKNOWN, not "someone else":
                    // hiding the dock on NULL permanently killed the
                    // controls until the player was relaunched.
                    let foreground_unknown = foreground.is_null();
                    let ours =
                        Some(foreground) == main || Some(foreground) == Some(overlay);
                    let pinned = main_is_topmost(&app_watch);
                    let hovering = !pinned && cursor_over_player(&app_watch);
                    if main_hidden || (!pinned && !ours && !foreground_unknown && !hovering) {
                        if IsWindowVisible(overlay) != 0 {
                            ShowWindow(overlay, SW_HIDE);
                        }
                    } else if IsWindowVisible(overlay) == 0 {
                        // Self-heal deadlock: watchdog hid the dock while
                        // another app was foreground, then Windows kept
                        // the (now hidden) dock as foreground owner — no
                        // Focused(true) ever fires for main again, and
                        // wake pokes were gated off. Re-show it here.
                        ShowWindow(overlay, SW_SHOW);
                    }
                }
            }
        });

        *self
            .inner
            .lock()
            .map_err(|_| anyhow!("mpv state poisoned"))? = Some(Instance {
            handle,
            fns,
            _library: library,
            hwnd,
            alive,
            thread,
        });

        let state = read_state(&fns, handle);
        let _ = app.emit("player:state", state);
        ensure_overlay_window(app);

        Ok(MpvAvailability {
            available: true,
            path: Some(path.display().to_string()),
            error: None,
        })
    }

    fn with_instance<T>(&self, f: impl FnOnce(&Instance) -> Result<T>) -> Result<T> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| anyhow!("mpv не инициализирован"))?;
        let instance = guard
            .as_ref()
            .ok_or_else(|| anyhow!("Нативный плеер не запущен"))?;
        f(instance)
    }

    pub fn load(&self, request: &LoadRequest) -> Result<()> {
        self.with_instance(|instance| {
            if !request.headers.is_empty() {
                let joined = request
                    .headers
                    .iter()
                    .map(|header| {
                        format!(
                            "{}: {}",
                            header.name.replace([',', '\n'], " "),
                            header.value.replace([',', '\n'], " ")
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(",");
                let _ = set_property(&instance.fns, instance.handle, "http-header-fields", &joined);
            }
            let start = request.start.unwrap_or(0.0).max(0.0);
            // mpv >= 0.38 changed loadfile to
            // `loadfile <url> [<flags> [<index> [<options>]]]`.
            // The insertion index (-1 = unused for replace) must precede
            // per-file options; passing `start=...` as the index fails with
            // MPV_ERROR_INVALID_PARAMETER (-4).
            let mut args = vec![
                "loadfile".to_string(),
                request.url.clone(),
                "replace".to_string(),
                "-1".to_string(),
            ];
            if start > 0.25 {
                args.push(format!("start={start:.3}"));
            }
            command(&instance.fns, instance.handle, &args)?;
            for subtitle in &request.subtitles {
                // Pass our label as the track title: external VTT/SRT
                // files carry no metadata, so without it the player
                // menu shows meaningless «Дорожка N» entries.
                let mut args = vec![
                    "sub-add".to_string(),
                    subtitle.url.clone(),
                    "auto".to_string(),
                ];
                if let Some(label) = subtitle
                    .label
                    .as_deref()
                    .map(str::trim)
                    .filter(|label| !label.is_empty())
                {
                    args.push(label.to_string());
                }
                let _ = command(&instance.fns, instance.handle, &args);
            }
            Ok(())
        })
    }

    pub fn set_bounds(&self, app: &AppHandle, bounds: Bounds) -> Result<()> {
        let hwnd = self.with_instance(|instance| Ok(instance.hwnd))?;
        let window = app
            .get_webview_window("main")
            .ok_or_else(|| anyhow!("Главное окно не найдено"))?;
        let scale = window.scale_factor().unwrap_or(1.0);
        let x = (bounds.x * scale).round() as i32;
        let y = (bounds.y * scale).round() as i32;
        let width = (bounds.width * scale).round().max(0.0) as i32;
        let height = (bounds.height * scale).round().max(0.0) as i32;
        let app2 = app.clone();
        on_main(app, move || {
            unsafe {
                // No SWP_NOZORDER: every bounds push re-raises the surface
                // above WebView2 (it re-asserts its own z-order on focus).
                SetWindowPos(
                    hwnd as HWND,
                    std::ptr::null_mut(), // HWND_TOP
                    x,
                    y,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
                // Keep the dock child window above the mpv surface and
                // exactly covering the client area (both are siblings
                // under the main window; bounds pushes would otherwise
                // bury the dock under the video or leave it mis-sized).
                sync_overlay_to_client(&app2);
            }
            Ok(())
        })
    }

    pub fn set_property_str(&self, name: &str, value: &str) -> Result<()> {
        self.with_instance(|instance| set_property(&instance.fns, instance.handle, name, value))
    }

    pub fn set_sub_style(&self, size: f64, color: &str, backface: &str, delay: f64) -> Result<()> {
        self.with_instance(|instance| {
            let fns = instance.fns;
            let handle = instance.handle;
            set_property(&fns, handle, "sub-font-size", &size.to_string())?;
            set_property(&fns, handle, "sub-color", color)?;
            set_property(&fns, handle, "sub-backface-color", backface)?;
            set_property(&fns, handle, "sub-delay", &delay.to_string())?;
            set_property(&fns, handle, "sub-visibility", "yes")?;
            Ok(())
        })
    }

    pub fn command(&self, args: &[String]) -> Result<()> {
        self.with_instance(|instance| command(&instance.fns, instance.handle, args))
    }

    pub fn current_state(&self) -> Result<PlayerState> {
        self.with_instance(|instance| Ok(read_state(&instance.fns, instance.handle)))
    }

    pub fn shutdown(&self) {
        let instance = self.inner.lock().ok().and_then(|mut guard| guard.take());
        if let Some(instance) = instance {
            instance.alive.store(false, Ordering::SeqCst);
            let _ = instance.thread.join();
            unsafe {
                (instance.fns.terminate_destroy)(instance.handle);
            }
        }
    }
}
