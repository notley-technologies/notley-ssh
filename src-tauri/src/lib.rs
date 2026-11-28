mod ai;
mod commands;
mod crypto;
mod error;
mod harden;
mod keys;
mod lockdown;
mod passkey;
mod pty;
mod secmem;
mod sk;
mod sftp;
mod ssh;
mod ssh_config;
mod vault;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(lockdown::plugin())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // Before any window or webview exists.
            harden::harden_process();
            harden::watch_os_lock(app.handle().clone());
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(std::sync::Arc::new(vault::Vault::new(dir.join("vault.ntv"))));
            app.manage(ssh::SshManager::default());
            app.manage(pty::PtyManager::default());
            app.manage(ai::AiManager::default());
            app.manage(commands::FleetRuns::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::vault_status,
            commands::vault_create,
            commands::vault_unlock,
            commands::vault_lock,
            commands::set_lock_with_os,
            commands::update_feed_configured,
            commands::vault_change_password,
            commands::host_list,
            commands::host_save,
            commands::host_delete,
            commands::credential_list,
            commands::credential_save,
            commands::credential_delete,
            commands::key_list,
            commands::key_generate,
            commands::key_import,
            commands::key_scan,
            commands::key_rename,
            commands::key_delete,
            commands::key_export_private,
            commands::key_export_public,
            commands::known_host_list,
            commands::known_host_delete,
            commands::history_get,
            commands::history_add,
            commands::history_clear,
            commands::settings_load,
            commands::settings_save,
            commands::read_text_file,
            commands::write_text_file,
            commands::ssh_connect,
            commands::ssh_write,
            commands::ssh_resize,
            commands::ssh_close,
            commands::ssh_respond,
            commands::ssh_exec,
            commands::sftp_home,
            commands::sftp_resolve,
            commands::sftp_list,
            commands::sftp_cancel,
            commands::sftp_stat,
            commands::sftp_mkdir,
            commands::sftp_touch,
            commands::sftp_rename,
            commands::sftp_chmod,
            commands::sftp_delete,
            commands::sftp_download,
            commands::sftp_upload,
            commands::sftp_read_text,
            commands::sftp_write_text,
            commands::forward_start,
            commands::forward_stop,
            commands::forward_list,
            commands::ssh_config_scan,
            commands::snippet_list,
            commands::snippet_save,
            commands::snippet_delete,
            commands::local_shells,
            commands::pty_spawn,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_close,
            commands::log_append,
            commands::host_ping,
            commands::vault_backup,
            commands::vault_restore,
            commands::workspace_save,
            commands::workspace_load,
            commands::ai_provider_list,
            commands::ai_provider_save,
            commands::ai_provider_delete,
            commands::ai_models,
            commands::ai_complete,
            commands::ai_cancel,
            commands::passkey_status,
            commands::passkey_list,
            commands::passkey_add,
            commands::passkey_unlock,
            commands::passkey_remove,
            commands::fleet_run,
            commands::fleet_cancel,
            commands::history_all,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Notley SSH");
}
