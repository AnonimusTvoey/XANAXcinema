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
                    }
                    "hide" => {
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
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            // Player dock is a child window of main: resizes are mirrored
            // here on the main thread synchronously (no JS IPC lag). Moves
            // need nothing — the child is carried by the parent natively.
            if window.label() == "main" {
                if let WindowEvent::Resized(_) = event {
                    player::sync_overlay_to_client(window.app_handle());
                }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                let to_tray = state.bool_setting("close_to_tray", true);
                if to_tray && !state.quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::win_minimize,
            commands::win_toggle_maximize,
            commands::win_close,
            commands::win_set_fullscreen,
            commands::win_is_maximized,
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
