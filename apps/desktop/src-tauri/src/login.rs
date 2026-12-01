//! Removes the login item that older releases added for local schedules.

use dorks_shell_core::settings::Settings;

#[cfg(target_os = "macos")]
pub fn remove_legacy(settings: &mut Settings) -> bool {
    use objc2_service_management::{SMAppService, SMAppServiceStatus};

    if !settings.login_item_registered || !objc2::available!(macos = 13.0) {
        return false;
    }

    // SAFETY: this service belongs to the running app.
    let result = unsafe {
        let service = SMAppService::mainAppService();
        if service.status() == SMAppServiceStatus::NotRegistered {
            Ok(())
        } else {
            service.unregisterAndReturnError()
        }
    };
    if let Err(error) = result {
        eprintln!("dorks: could not remove old login item: {}", error.localizedDescription());
        return false;
    }

    settings.login_item_registered = false;
    true
}

#[cfg(not(target_os = "macos"))]
pub fn remove_legacy(_settings: &mut Settings) -> bool {
    false
}
