// XANAX Cinema — liquid-glass installer (tao + wry, no frontend build).
// Embeds the freshly built app exe, copies it into %LOCALAPPDATA%,
// creates desktop/start-menu shortcuts and can launch the app.

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};

use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop};
use tao::window::WindowBuilder;
use wry::WebViewBuilder;

const APP_EXE: &[u8] = include_bytes!("../../../XANAX Cinema.exe");
const WINDOW_WIDTH: f64 = 520.0;
const WINDOW_HEIGHT: f64 = 384.0;

#[derive(Debug, Clone)]
enum Msg {
    InstallJob { dir: PathBuf, desktop: bool, start_menu: bool },
    UninstallJob { dir: PathBuf },
    PickFolder,
    Launch,
    Close,
    Drag,
    Progress(u32),
    Stage(&'static str),
    Done,
    Failed(String),
}

const UNINSTALL_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\XANAXCinema";

fn reg_add(values: &[(&str, &str, &str)]) {
    for (name, kind, value) in values {
        let _ = Command::new("reg")
            .args(["add", UNINSTALL_KEY, "/v", name, "/t", kind, "/d", value, "/f"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

fn reg_delete_key() {
    let _ = Command::new("reg")
        .args(["delete", UNINSTALL_KEY, "/f"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

/// Register in Settings → Installed apps + copy this installer into the
/// install dir as its own uninstaller (Discord-style self-uninstall).
fn register_uninstall(dir: &std::path::Path, exe: &std::path::Path) {
    let uninstaller = dir.join("Uninstall XANAX Cinema.exe");
    if let Ok(self_exe) = std::env::current_exe() {
        if self_exe != uninstaller {
            let _ = fs::copy(&self_exe, &uninstaller);
        }
    }
    let dir_str = dir.to_string_lossy().to_string();
    let exe_str = exe.to_string_lossy().to_string();
    let uninstall_str = format!("\"{}\" /uninstall", uninstaller.to_string_lossy());
    reg_add(&[
        ("DisplayName", "REG_SZ", "XANAX Cinema"),
        ("DisplayVersion", "REG_SZ", env!("CARGO_PKG_VERSION")),
        ("Publisher", "REG_SZ", "XANAX"),
        ("InstallLocation", "REG_SZ", &dir_str),
        ("DisplayIcon", "REG_SZ", &format!("{},0", exe_str)),
        ("UninstallString", "REG_SZ", &uninstall_str),
        ("QuietUninstallString", "REG_SZ", &uninstall_str),
        ("NoModify", "REG_DWORD", "1"),
        ("NoRepair", "REG_DWORD", "1"),
    ]);
}

fn remove_shortcuts() {
    let script = r#"
$desk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'XANAX Cinema.lnk'
$menu = Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs\XANAX Cinema.lnk'
Remove-Item $desk -Force -ErrorAction SilentlyContinue
Remove-Item $menu -Force -ErrorAction SilentlyContinue
"#;
    let _ = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

fn run_uninstall(proxy: tao::event_loop::EventLoopProxy<Msg>, dir: PathBuf) {
    std::thread::spawn(move || {
        let _ = proxy.send_event(Msg::Stage("Остановка приложения…"));
        // Stop a running copy installed in this dir (files are locked).
        let dir_str = dir.to_string_lossy().to_string();
        let stop_script = format!(
            "Get-Process | Where-Object {{ $_.Path -like '{}*' }} | Stop-Process -Force -ErrorAction SilentlyContinue",
            dir_str.replace('\'', "''")
        );
        let _ = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &stop_script])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        std::thread::sleep(std::time::Duration::from_millis(400));
        let _ = proxy.send_event(Msg::Stage("Удаление файлов…"));
        remove_shortcuts();
        reg_delete_key();
        let self_inside = std::env::current_exe()
            .map(|p| p.starts_with(&dir))
            .unwrap_or(false);
        if self_inside {
            // We are running from inside the dir being deleted: schedule
            // removal for just after this uninstaller exits.
            let escaped = dir_str.replace('\'', "''");
            let script = format!(
                "Start-Sleep -Seconds 1; Remove-Item -LiteralPath '{}' -Recurse -Force -ErrorAction SilentlyContinue",
                escaped
            );
            let _ = Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command", &script])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn();
        } else {
            for _ in 0..5 {
                if fs::remove_dir_all(&dir).is_ok() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(300));
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
        let _ = proxy.send_event(Msg::Done);
    });
}

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        out.push(TABLE[(b[0] >> 2) as usize] as char);
        out.push(TABLE[(((b[0] & 0b11) << 4) | (b[1] >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b[1] & 0b1111) << 2) | (b[2] >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b[2] & 0b111111) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn install_dir() -> PathBuf {
    match std::env::var_os("LOCALAPPDATA") {
        Some(base) => PathBuf::from(base).join("XANAX Cinema"),
        None => PathBuf::from("XANAX Cinema"),
    }
}

fn install_exe_path() -> PathBuf {
    install_dir().join("XANAX Cinema.exe")
}

fn js_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('\'', "\\'")
}

fn create_shortcuts(exe: &std::path::Path, desktop: bool, start_menu: bool) {
    if !desktop && !start_menu {
        return;
    }
    let dir = exe.parent().unwrap_or(exe).to_string_lossy().to_string();
    let exe_str = exe.to_string_lossy().to_string();
    let mut targets = String::from("$targets = @(\n");
    if desktop {
        targets.push_str("  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'XANAX Cinema.lnk')\n");
    }
    if start_menu {
        targets.push_str("  (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs\\XANAX Cinema.lnk')\n");
    }
    targets.push_str(")\n");
    let script = format!(
        r#"
$ws = New-Object -ComObject WScript.Shell
$exe = $env:XANAX_EXE
$dir = $env:XANAX_DIR
{targets}foreach ($t in $targets) {{
  $s = $ws.CreateShortcut($t)
  $s.TargetPath = $exe
  $s.WorkingDirectory = $dir
  $s.IconLocation = "$exe,0"
  $s.Save()
}}
"#
    );
    let _ = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .env("XANAX_EXE", &exe_str)
        .env("XANAX_DIR", &dir)
        .status();
}

fn run_install(
    proxy: tao::event_loop::EventLoopProxy<Msg>,
    dir: PathBuf,
    desktop: bool,
    start_menu: bool,
) {
    std::thread::spawn(move || {
        let result = (|| -> Result<(), String> {
            let _ = proxy.send_event(Msg::Stage("Установка файлов…"));
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let exe_path = dir.join("XANAX Cinema.exe");
            let mut file = fs::File::create(&exe_path).map_err(|e| e.to_string())?;
            let total = APP_EXE.len().max(1);
            let chunk_size = 128 * 1024;
            let mut written = 0usize;
            for chunk in APP_EXE.chunks(chunk_size) {
                file.write_all(chunk).map_err(|e| e.to_string())?;
                written += chunk.len();
                let pct = ((written as u64 * 100) / total as u64) as u32;
                let _ = proxy.send_event(Msg::Progress(pct));
            }
            drop(file);
            let _ = proxy.send_event(Msg::Stage("Создание ярлыков и регистрация…"));
            create_shortcuts(&exe_path, desktop, start_menu);
            register_uninstall(&dir, &exe_path);
            Ok(())
        })();
        match result {
            Ok(()) => {
                let _ = proxy.send_event(Msg::Done);
            }
            Err(message) => {
                let _ = proxy.send_event(Msg::Failed(message));
            }
        }
    });
}

const HTML: &str = r##"<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; -webkit-user-select: none; user-select: none; }
  html, body { height: 100%; overflow: hidden; }
  body {
    font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
    background:
      radial-gradient(ellipse 420px 260px at 18% -10%, rgba(120, 210, 190, 0.16), transparent 65%),
      radial-gradient(ellipse 420px 300px at 88% 115%, rgba(140, 130, 220, 0.14), transparent 65%),
      linear-gradient(160deg, #0d1119 0%, #05070b 100%);
    color: #f2f6fb;
    display: flex; align-items: center; justify-content: center;
  }
  .dragbar { position: fixed; inset: 0 0 auto 0; height: 44px; cursor: grab; }
  .dragbar:active { cursor: grabbing; }
  .close {
    position: fixed; top: 12px; right: 12px; z-index: 5;
    width: 30px; height: 30px; display: grid; place-items: center;
    border-radius: 999px; border: 1px solid rgba(255,255,255,0.12);
    background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.55);
    font-size: 14px; line-height: 1; cursor: pointer;
    backdrop-filter: blur(12px); transition: all .18s ease;
  }
  .close:hover { background: rgba(255,255,255,0.14); color: #fff; }
  .close.disabled { opacity: .3; pointer-events: none; }
  .card {
    width: 400px; text-align: center; padding: 10px 8px 4px;
    animation: rise .55s cubic-bezier(.22,1.36,.36,1) both;
  }
  @keyframes rise { from { opacity: 0; transform: translateY(14px) scale(.98); } to { opacity: 1; transform: none; } }
  .logo {
    width: 92px; height: 92px; border-radius: 24px; margin: 0 auto 18px;
    box-shadow: 0 24px 60px -18px rgba(0,0,0,.85), inset 0 1px 0 rgba(255,255,255,.18);
    display: block;
  }
  h1 {
    font-size: 21px; font-weight: 600; letter-spacing: .22em; text-indent: .22em;
    background: linear-gradient(180deg, #ffffff, rgba(255,255,255,.55));
    -webkit-background-clip: text; background-clip: text; color: transparent;
  }
  .sub { margin-top: 6px; font-size: 10px; letter-spacing: .34em; text-indent: .34em; text-transform: uppercase; color: rgba(255,255,255,.35); }
  .path { margin-top: 14px; font-size: 11px; color: rgba(255,255,255,.38); }
  .btn {
    margin-top: 22px; height: 42px; padding: 0 34px; border-radius: 999px;
    border: 1px solid rgba(255,255,255,0.22);
    background: rgba(255,255,255,0.10); color: #fff;
    font-size: 13.5px; font-weight: 600; cursor: pointer;
    box-shadow: inset 0 1px 0 rgba(255,255,255,.18), 0 12px 32px -12px rgba(0,0,0,.7);
    backdrop-filter: blur(18px) saturate(150%);
    transition: all .18s ease;
  }
  .btn:hover { background: rgba(255,255,255,0.17); transform: translateY(-1px); }
  .btn:active { transform: scale(.97); }
  .btn.primary { background: rgba(255,255,255,0.16); }
  .bar {
    margin: 26px auto 0; width: 260px; height: 5px; border-radius: 999px;
    background: rgba(255,255,255,0.10); overflow: hidden;
  }
  .bar > div {
    height: 100%; width: 0%; border-radius: 999px; background: #fff;
    box-shadow: 0 0 14px rgba(255,255,255,.4);
    transition: width .25s ease;
  }
  .pct { margin-top: 12px; font-size: 11px; color: rgba(255,255,255,.45); font-variant-numeric: tabular-nums; }
  .hidden { display: none !important; }
  .check {
    width: 64px; height: 64px; margin: 4px auto 16px; border-radius: 999px;
    display: grid; place-items: center;
    background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.18);
    box-shadow: inset 0 1px 0 rgba(255,255,255,.18);
    font-size: 26px; color: #fff;
    animation: pop .5s cubic-bezier(.22,1.36,.36,1) both;
  }
  @keyframes pop { from { transform: scale(.6); opacity: 0; } to { transform: scale(1); opacity: 1; } }
  .err { margin-top: 14px; font-size: 11.5px; color: #f3b8c6; word-break: break-word; }
  .pathrow {
    margin-top: 14px; display: flex; align-items: center; gap: 8px; justify-content: center;
  }
  .pathtext {
    max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-size: 11px; color: rgba(255,255,255,.42);
  }
  .smallbtn {
    height: 28px; padding: 0 14px; border-radius: 999px; flex-shrink: 0;
    border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.07);
    color: rgba(255,255,255,.75); font-size: 11px; font-weight: 600; cursor: pointer;
    backdrop-filter: blur(12px); transition: all .18s ease;
  }
  .smallbtn:hover { background: rgba(255,255,255,0.14); color: #fff; }
  .opts { margin: 16px auto 0; width: 280px; display: flex; flex-direction: column; gap: 8px; }
  .optrow {
    display: flex; align-items: center; justify-content: space-between;
    padding: 8px 12px; border-radius: 16px;
    border: 1px solid rgba(255,255,255,0.08); background: rgba(255,255,255,0.045);
    font-size: 12px; color: rgba(255,255,255,.75); cursor: pointer;
    transition: all .18s ease; text-align: left; width: 100%;
  }
  .optrow:hover { background: rgba(255,255,255,0.08); }
  .switch {
    width: 38px; height: 22px; border-radius: 999px; flex-shrink: 0; position: relative;
    background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.14);
    transition: all .22s ease;
  }
  .switch::after {
    content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px;
    border-radius: 999px; background: rgba(255,255,255,.65);
    transition: all .22s cubic-bezier(.22,1.36,.36,1);
  }
  .optrow.on .switch { background: rgba(255,255,255,0.30); border-color: rgba(255,255,255,0.35); }
  .optrow.on .switch::after { left: 18px; background: #fff; }
  .stage { margin-top: 10px; font-size: 11px; color: rgba(255,255,255,.4); height: 14px; }
  .mascot {
    position: fixed; right: 14px; bottom: 6px; width: 76px; z-index: 4;
    pointer-events: none; animation: mbob 2.6s ease-in-out infinite;
    transform-origin: 80% 90%;
  }
  .mascot:hover { animation: mwaving .9s ease-in-out infinite; }
  @keyframes mbob { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
  @keyframes mwaving { 0%,100% { transform: rotate(0deg); } 25% { transform: rotate(-7deg); } 55% { transform: rotate(4deg); } 75% { transform: rotate(-8deg); } }
  .m-eyes { transform-box: fill-box; transform-origin: center; animation: mblink 4.6s infinite; }
  @keyframes mblink { 0%,91%,98%,100% { transform: scaleY(1); } 94% { transform: scaleY(.08); } }
  .sad-mascot { width: 92px; margin: 0 auto 10px; animation: mbob 2.8s ease-in-out infinite; }
  .m-tear { animation: mtear 2.2s ease-in-out infinite; }
  @keyframes mtear { 0% { transform: translateY(0); opacity: 0; } 25% { opacity: 1; } 80% { opacity: 1; } 100% { transform: translateY(7px); opacity: 0; } }
</style>
</head>
<body>
  <div class="dragbar" id="dragbar"></div>
  <button class="close" id="closeBtn" title="Закрыть">&#10005;</button>

  <div class="card" id="welcome">
    <img class="logo" src="data:image/png;base64,__LOGO_B64__" alt="XANAX Cinema" />
    <h1>XANAX</h1>
    <p class="sub">Cinema</p>
    <div class="pathrow">
      <span class="pathtext" id="pathText">__DEFAULT_PATH__</span>
      <button class="smallbtn" id="pickBtn">Изменить…</button>
    </div>
    <div class="opts">
      <button type="button" class="optrow on" id="optDesktop">
        <span>Ярлык на рабочем столе</span><span class="switch"></span>
      </button>
      <button type="button" class="optrow on" id="optStart">
        <span>Ярлык в меню Пуск</span><span class="switch"></span>
      </button>
    </div>
    <button class="btn primary" id="installBtn">Установить</button>
  </div>

  <div class="card hidden" id="progressView">
    <img class="logo" src="data:image/png;base64,__LOGO_B64__" alt="XANAX Cinema" />
    <h1>XANAX</h1>
    <p class="sub">Cinema</p>
    <div class="bar"><div id="barFill"></div></div>
    <p class="pct" id="pct">0%</p>
    <p class="stage" id="stageText">Установка файлов…</p>
  </div>

  <div class="card hidden" id="uninstallView">
    <div class="sad-mascot" title="Не удаляй меня!">
      <svg viewBox="0 0 120 150" width="92" height="115" aria-hidden="true">
        <defs>
          <linearGradient id="sBody" x1="0" y1="0" x2="0.7" y2="1">
            <stop offset="0%" stop-color="#ffffff"/>
            <stop offset="100%" stop-color="#c9d4e2"/>
          </linearGradient>
          <clipPath id="sClip"><rect x="34" y="14" width="52" height="108" rx="26"/></clipPath>
        </defs>
        <ellipse cx="50" cy="132" rx="10" ry="5" fill="#aebccb"/>
        <ellipse cx="72" cy="132" rx="10" ry="5" fill="#aebccb"/>
        <rect x="34" y="14" width="52" height="108" rx="26" fill="url(#sBody)"/>
        <g clip-path="url(#sClip)">
          <polygon points="34,14 86,14 86,40 34,122" fill="#f0b9ca" opacity="0.85"/>
          <ellipse cx="50" cy="34" rx="17" ry="26" fill="#ffffff" opacity="0.55"/>
        </g>
        <rect x="34" y="14" width="52" height="108" rx="26" fill="none" stroke="#ffffff" stroke-opacity="0.75" stroke-width="2.5"/>
        <!-- sad brows: inner ends raised -->
        <path d="M43 56 L57 61" stroke="#5b6a7a" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M79 56 L65 61" stroke="#5b6a7a" stroke-width="2.6" stroke-linecap="round"/>
        <!-- droopy half-closed eyes -->
        <path d="M44 70 Q50 75 56 70" fill="none" stroke="#232a34" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M66 70 Q72 75 78 70" fill="none" stroke="#232a34" stroke-width="2.6" stroke-linecap="round"/>
        <circle cx="50" cy="69" r="2.2" fill="#141a22"/>
        <circle cx="72" cy="69" r="2.2" fill="#141a22"/>
        <!-- tear -->
        <path class="m-tear" d="M43 76 C43 76 39 81 39 84.5 C39 87 40.6 88.4 43 88.4 C45.4 88.4 47 87 47 84.5 C47 81 43 76 43 76Z" fill="#8ad8ff"/>
        <ellipse cx="42" cy="83" rx="5.5" ry="3" fill="#f5a9c0" opacity="0.65"/>
        <ellipse cx="79" cy="83" rx="5.5" ry="3" fill="#f5a9c0" opacity="0.65"/>
        <!-- pleading frown -->
        <path d="M55 92 Q61 86 67 92" fill="none" stroke="#7c4a5a" stroke-width="2.4" stroke-linecap="round"/>
        <g transform="rotate(-24 78 16)">
          <rect x="66" y="9" width="24" height="12" rx="6" fill="#ffffff" stroke="#d7e0ea" stroke-width="1.4"/>
          <path d="M78 9 L78 21 L84 21 A6 6 0 0 0 84 9 Z" fill="#f0b9ca"/>
        </g>
      </svg>
    </div>
    <h1 style="font-size:16px;">УДАЛИТЬ XANAX CINEMA?</h1>
    <p class="path">Подожди… Мы только начали смотреть вместе!<br/>Приложение будет полностью удалено с этого компьютера.</p>
    <button class="btn primary" id="uninstallBtn" style="border-color:rgba(243,168,188,.45);">Удалить</button>
    <div><button class="btn" id="cancelUninstallBtn" style="margin-top:10px;">Отмена</button></div>
  </div>

  <div class="card hidden" id="doneView">
    <div class="check">&#10003;</div>
    <h1 style="font-size:18px;" id="doneTitle">ГОТОВО</h1>
    <p class="path" id="doneSub">Приложение установлено</p>
    <button class="btn primary" id="launchBtn">Запустить</button>
    <div><button class="btn" id="finishBtn" style="margin-top:10px;">Завершить</button></div>
  </div>

  <div class="card hidden" id="errorView">
    <div class="check" style="color:#f3b8c6;">!</div>
    <h1 style="font-size:16px;">НЕ УДАЛОСЬ</h1>
    <p class="err" id="errText"></p>
    <button class="btn" id="retryBtn">Ещё раз</button>
  </div>

<div class="mascot" title="Пилюля XANAX">
  <svg viewBox="0 0 120 150" width="76" height="95" aria-hidden="true">
    <defs>
      <linearGradient id="mBody" x1="0" y1="0" x2="0.7" y2="1">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="100%" stop-color="#c9d4e2"/>
      </linearGradient>
      <clipPath id="mClip"><rect x="34" y="14" width="52" height="108" rx="26"/></clipPath>
    </defs>
    <ellipse cx="50" cy="132" rx="10" ry="5" fill="#aebccb"/>
    <ellipse cx="72" cy="132" rx="10" ry="5" fill="#aebccb"/>
    <path d="M38 92 C26 88 20 78 22 66" fill="none" stroke="#d7e0ea" stroke-width="8" stroke-linecap="round"/>
    <circle cx="22" cy="63" r="6" fill="#e8eff6"/>
    <rect x="34" y="14" width="52" height="108" rx="26" fill="url(#mBody)"/>
    <g clip-path="url(#mClip)">
      <polygon points="34,14 86,14 86,40 34,122" fill="#f0b9ca" opacity="0.85"/>
      <ellipse cx="50" cy="34" rx="17" ry="26" fill="#ffffff" opacity="0.55"/>
    </g>
    <rect x="34" y="14" width="52" height="108" rx="26" fill="none" stroke="#ffffff" stroke-opacity="0.75" stroke-width="2.5"/>
    <path d="M84 94 C96 92 102 84 100 74" fill="none" stroke="#d7e0ea" stroke-width="8" stroke-linecap="round"/>
    <circle cx="100" cy="71" r="6" fill="#e8eff6"/>
    <path d="M44 56 Q50 52 56 56" fill="none" stroke="#5b6a7a" stroke-width="2.4" stroke-linecap="round"/>
    <path d="M66 56 Q72 52 78 56" fill="none" stroke="#5b6a7a" stroke-width="2.4" stroke-linecap="round"/>
    <g class="m-eyes">
      <ellipse cx="50" cy="68" rx="6.4" ry="10" fill="#141a22"/>
      <ellipse cx="72" cy="68" rx="6.4" ry="10" fill="#141a22"/>
      <circle cx="52.4" cy="63.6" r="2.6" fill="#ffffff"/>
      <circle cx="74.4" cy="63.6" r="2.6" fill="#ffffff"/>
      <circle cx="47.8" cy="72.4" r="1.3" fill="#ffffff" opacity="0.85"/>
      <circle cx="69.8" cy="72.4" r="1.3" fill="#ffffff" opacity="0.85"/>
    </g>
    <ellipse cx="43" cy="82" rx="7" ry="3.6" fill="#f5a9c0" opacity="0.65"/>
    <ellipse cx="79" cy="82" rx="7" ry="3.6" fill="#f5a9c0" opacity="0.65"/>
    <path d="M56 84 Q61 90 66 84" fill="none" stroke="#7c4a5a" stroke-width="2.4" stroke-linecap="round"/>
    <g transform="rotate(-24 78 16)">
      <rect x="66" y="9" width="24" height="12" rx="6" fill="#ffffff" stroke="#d7e0ea" stroke-width="1.4"/>
      <path d="M78 9 L78 21 L84 21 A6 6 0 0 0 84 9 Z" fill="#f0b9ca"/>
    </g>
  </svg>
</div>

<script>
  function post(msg) { window.ipc.postMessage(msg); }
  var currentPath = "__DEFAULT_PATH_JS__";
  var optDesktop = true, optStart = true;
  function bindToggle(id, get, set) {
    var el = document.getElementById(id);
    el.addEventListener("click", function(){
      var next = !get();
      set(next);
      el.classList.toggle("on", next);
    });
  }
  bindToggle("optDesktop", function(){ return optDesktop; }, function(v){ optDesktop = v; });
  bindToggle("optStart", function(){ return optStart; }, function(v){ optStart = v; });
  document.getElementById("pickBtn").addEventListener("click", function(){ post("pick"); });
  function show(id) {
    ["welcome","progressView","doneView","errorView","uninstallView"].forEach(function(k){
      document.getElementById(k).classList.toggle("hidden", k !== id);
    });
  }
  var MODE = "__MODE__";
  if (MODE === "uninstall") show("uninstallView");
  document.getElementById("uninstallBtn").addEventListener("click", function(){
    document.getElementById("closeBtn").classList.add("disabled");
    show("progressView");
    window.setProgress(8);
    post("uninstall-confirm");
  });
  document.getElementById("cancelUninstallBtn").addEventListener("click", function(){ post("close"); });
  document.getElementById("dragbar").addEventListener("mousedown", function(e){
    if (e.target.closest("button")) return;
    post("drag");
  });
  document.getElementById("closeBtn").addEventListener("click", function(){ post("close"); });
  document.getElementById("installBtn").addEventListener("click", function(){
    document.getElementById("closeBtn").classList.add("disabled");
    show("progressView");
    window.setProgress(2);
    post("install|" + currentPath + "|" + (optDesktop ? "1" : "0") + "|" + (optStart ? "1" : "0"));
  });
  document.getElementById("retryBtn").addEventListener("click", function(){
    document.getElementById("closeBtn").classList.remove("disabled");
    show("welcome");
  });
  document.getElementById("launchBtn").addEventListener("click", function(){ post("launch"); });
  document.getElementById("finishBtn").addEventListener("click", function(){ post("close"); });
  window.setProgress = function(p) {
    document.getElementById("barFill").style.width = p + "%";
    document.getElementById("pct").textContent = p + "%";
  };
  window.setStage = function(t) {
    document.getElementById("stageText").textContent = t;
  };
  window.setPath = function(p) {
    currentPath = p;
    document.getElementById("pathText").textContent = p;
  };
  window.setDone = function() {
    document.getElementById("closeBtn").classList.remove("disabled");
    show("doneView");
  };
  window.setDoneTexts = function(title, sub) {
    document.getElementById("doneTitle").textContent = title;
    document.getElementById("doneSub").textContent = sub;
  };
  window.setFailed = function(message) {
    document.getElementById("closeBtn").classList.remove("disabled");
    document.getElementById("errText").textContent = message;
    show("errorView");
  };
</script>
</body>
</html>
"##;

fn main() {
    let event_loop = tao::event_loop::EventLoopBuilder::<Msg>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let window = WindowBuilder::new()
        .with_title("XANAX Cinema — установка")
        .with_inner_size(tao::dpi::LogicalSize::new(WINDOW_WIDTH, WINDOW_HEIGHT))
        .with_decorations(false)
        .with_resizable(false)
        .build(&event_loop)
        .expect("failed to create installer window");

    if let Some(monitor) = window.current_monitor() {
        let scale = window.scale_factor();
        let size = monitor.size();
        let pos = monitor.position();
        let w = (WINDOW_WIDTH * scale) as i32;
        let h = (WINDOW_HEIGHT * scale) as i32;
        let _ = window.set_outer_position(tao::dpi::PhysicalPosition::new(
            pos.x + (size.width as i32 - w) / 2,
            pos.y + (size.height as i32 - h) / 2,
        ));
    }

    let uninstall_mode = std::env::args().any(|arg| arg == "--uninstall" || arg == "/uninstall");
    let initial_dir = if uninstall_mode {
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(|p| p.to_path_buf()))
            .filter(|dir| dir.join("XANAX Cinema.exe").exists())
            .unwrap_or_else(install_dir)
    } else {
        install_dir()
    };
    let install_path = Arc::new(Mutex::new(initial_dir));
    let logo_b64 = base64_encode(include_bytes!("../../../src-tauri/icons/icon-256.png"));
    let default_path = install_path.lock().unwrap().to_string_lossy().to_string();
    let html = HTML
        .replace("__LOGO_B64__", &logo_b64)
        .replace("__MODE__", if uninstall_mode { "uninstall" } else { "install" })
        .replace("__DEFAULT_PATH_JS__", &js_escape(&default_path))
        .replace("__DEFAULT_PATH__", &default_path);

    let ipc_proxy = proxy.clone();
    let handler_path = install_path.clone();
    let webview = WebViewBuilder::new()
        .with_html(html)
        .with_ipc_handler(move |request| {
            let body = request.body().as_str();
            if body == "uninstall-confirm" {
                let dir = handler_path.lock().unwrap().clone();
                let _ = ipc_proxy.send_event(Msg::UninstallJob { dir });
                return;
            }
            if let Some(rest) = body.strip_prefix("install|") {
                let parts: Vec<&str> = rest.split('|').collect();
                if parts.len() >= 3 {
                    let _ = ipc_proxy.send_event(Msg::InstallJob {
                        dir: PathBuf::from(parts[0]),
                        desktop: parts[1] == "1",
                        start_menu: parts[2] == "1",
                    });
                }
                return;
            }
            match body {
                "pick" => {
                    let _ = ipc_proxy.send_event(Msg::PickFolder);
                }
                "launch" => {
                    let _ = ipc_proxy.send_event(Msg::Launch);
                }
                "close" => {
                    let _ = ipc_proxy.send_event(Msg::Close);
                }
                "drag" => {
                    let _ = ipc_proxy.send_event(Msg::Drag);
                }
                _ => {}
            }
        })
        .build(&window)
        .expect("failed to create webview");

    event_loop.run(move |event, _target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(Msg::Drag) => {
                let _ = window.drag_window();
            }
            Event::UserEvent(Msg::Close) => {
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(Msg::PickFolder) => {
                if let Some(picked) = rfd::FileDialog::new()
                    .set_title("Папка установки XANAX Cinema")
                    .pick_folder()
                {
                    *install_path.lock().unwrap() = picked.clone();
                    let escaped = js_escape(&picked.to_string_lossy());
                    let _ = webview.evaluate_script(&format!("window.setPath('{}')", escaped));
                }
            }
            Event::UserEvent(Msg::InstallJob {
                dir,
                desktop,
                start_menu,
            }) => {
                *install_path.lock().unwrap() = dir.clone();
                run_install(proxy.clone(), dir, desktop, start_menu);
            }
            Event::UserEvent(Msg::Stage(text)) => {
                let _ = webview.evaluate_script(&format!("window.setStage('{}')", js_escape(text)));
            }
            Event::UserEvent(Msg::Progress(pct)) => {
                let _ = webview.evaluate_script(&format!("window.setProgress({})", pct));
            }
            Event::UserEvent(Msg::UninstallJob { dir }) => {
                run_uninstall(proxy.clone(), dir);
            }
            Event::UserEvent(Msg::Done) => {
                if uninstall_mode {
                    let _ = webview.evaluate_script(
                        "window.setDoneTexts('УДАЛЕНО','XANAX Cinema удалён с этого компьютера')",
                    );
                    let _ = webview.evaluate_script("window.setDone()");
                    let close_proxy = proxy.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(1100));
                        let _ = close_proxy.send_event(Msg::Close);
                    });
                } else {
                    let _ = webview.evaluate_script("window.setDone()");
                }
            }
            Event::UserEvent(Msg::Failed(message)) => {
                let escaped = message.replace('\\', "\\\\").replace('\'', "\\'").replace('"', "\\\"");
                let _ = webview.evaluate_script(&format!("window.setFailed('{}')", escaped));
            }
            Event::UserEvent(Msg::Launch) => {
                let exe = install_path.lock().unwrap().join("XANAX Cinema.exe");
                let exe = if exe.exists() { exe } else { install_exe_path() };
                let _ = Command::new(&exe)
                    .current_dir(exe.parent().unwrap_or(std::path::Path::new(".")))
                    .spawn();
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
}
