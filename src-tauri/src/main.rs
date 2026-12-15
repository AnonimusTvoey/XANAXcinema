#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod api;
mod commands;
mod db;
mod player;
mod providers;
mod state;

use std::sync::atomic::Ordering;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WindowEvent};

use state::AppState;

fn main() {
    player::mark_main_thread();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();

            let app_state = tauri::async_runtime::block_on(AppState::new(&handle))
                .map_err(|error| error.to_string())?;
            app.manage(app_state);

            player::style_main_window(&handle);

            // System tray: keep playback alive when the window is hidden.
            let show = MenuItem::with_id(app, "show", "Открыть XANAX Cinema", true, None::<&str>)?;
            let hide = MenuItem::with_id(app, "hide", "Скрыть в трей", true, None::<&str>)?;
            let sep = tauri::menu::PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "Выйти", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &hide, &sep, &quit])?;

            let mut tray_builder = TrayIconBuilder::with_id("xanax-tray")
                .tooltip("XANAX Cinema")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                        player::show_overlay_if_exists(app);
                    }
                    "hide" => {
                        player::hide_overlay(app);
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.hide();
                        }
                    }
                    "quit" => {
                        if let Some(state) = app.try_state::<AppState>() {
                            state.quitting.store(true, Ordering::SeqCst);
                            state.mpv.shutdown();
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                        player::show_overlay_if_exists(app);
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            // The dock is a top-level transparent window glued over the
            // main client rect. Glue it synchronously on the main thread
            // for every move/resize (direct Win32, no JS IPC lag), and
            // hide it whenever the main window itself leaves the screen
            // (minimize / focus loss to another app) so it can never
            // float over other applications.
            if window.label() == "main" {
                match event {
                    WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                        player::sync_overlay_to_client(window.app_handle());
                    }
                    // (No Minimized event in Tauri 2: minimizing fires
                    // Focused(false) and the delayed check hides the dock;
                    // restoring fires Focused(true) which shows it again.)
                    WindowEvent::Focused(false) => {
                        // Delayed foreground check: clicking the dock moves
                        // focus off main but the dock IS the foreground —
                        // only hide when another app took over (alt-tab,
                        // minimize, fullscreen elsewhere).
                        let app = window.app_handle().clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(150));
                            player::hide_overlay_unless_foreground(&app);
                        });
                    }
                    WindowEvent::Focused(true) => {
                        player::show_overlay_if_exists(window.app_handle());
                    }
                    _ => {}
                }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Main window ONLY: intercepting the overlay's close used
                // to prevent_close()+hide it, leaving a zombie registered
                // window that could never be destroyed (the dock's own
                // close-on-session-end then silently failed forever).
                if window.label() == "main" {
                    let state = window.state::<AppState>();
                    let to_tray = state.bool_setting("close_to_tray", true);
                    if to_tray && !state.quitting.load(Ordering::SeqCst) {
                        api.prevent_close();
                        player::hide_overlay(window.app_handle());
                        let _ = window.hide();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::win_minimize,
            commands::win_toggle_maximize,
            commands::win_close,
            commands::win_set_fullscreen,
            commands::win_is_maximized,
            commands::win_cursor_over_player,
            commands::app_quit,
            commands::settings_all,
            commands::settings_set,
            commands::settings_set_many,
            commands::app_info,
            commands::tmdb_test,
            commands::torr_test,
            commands::provider_list,
            commands::tmdb_home,
            commands::tmdb_discover,
            commands::tmdb_trending,
            commands::tmdb_details,
            commands::tmdb_season,
            commands::tmdb_genres,
            commands::provider_search,
            commands::provider_translations,
            commands::provider_streams,
            commands::torr_list,
            commands::torr_add,
            commands::torr_stream,
            commands::library_list,
            commands::library_get,
            commands::library_upsert,
            commands::library_remove,
            commands::library_stats,
            commands::progress_upsert,
            commands::progress_continue,
            commands::progress_get,
            commands::progress_for_title,
            commands::progress_remove,
            commands::history_clear,
            commands::source_for,
            commands::source_remember,
            commands::source_forget,
            commands::player_probe,
            commands::player_init,
            commands::player_destroy,
            commands::player_load,
            commands::player_pause,
            commands::player_toggle_pause,
            commands::player_seek,
            commands::player_volume,
            commands::player_mute,
            commands::player_speed,
            commands::player_track,
            commands::player_set_bounds,
            commands::player_state,
            commands::player_stop,
            commands::player_upscale,
            commands::player_night,
            commands::player_sub_style,
            commands::player_sub_load,
            commands::update_download,
            commands::update_apply,
            commands::update_run_installer,
            commands::torrserver_start,
            commands::skip_times,
            commands::skip_introdb,
            commands::health_check,
            commands::cache_size,
            commands::cache_clear,
        ])
        .build(tauri::generate_context!())
        .expect("error while building XANAX Cinema")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                providers::torrserv::kill_started_server();
                if let Some(state) = app.try_state::<AppState>() {
                    state.mpv.shutdown();
                }
            }
        });
}
