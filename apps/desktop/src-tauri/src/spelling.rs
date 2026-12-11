//! Spelling in the window's text fields, as in Safari and Mail.
//!
//! WKWebView keeps its spelling settings in the app's own defaults, and checking while typing is off until the app turns it on: a
//! page's `spellcheck` attribute alone draws no underline. Registering the defaults (never writing them) before the first webview turns
//! it on, and a choice the user makes in a field's Spelling and Grammar menu is saved over them. Correcting while typing follows the
//! Mac's own "Correct spelling automatically" (Keyboard, Text Input), which WebKit would otherwise read from "Text replacement"; text
//! replacements, smart quotes and dashes keep following the system. Fields for code, IDs and keys opt out with `spellcheck="false"`.

use objc2::runtime::AnyObject;
use objc2_app_kit::NSSpellChecker;
use objc2_foundation::{NSDictionary, NSNumber, NSString, NSUserDefaults};

/// Call before any webview exists: WebKit reads these once per process.
pub fn register_defaults() {
    let check = NSString::from_str("WebContinuousSpellCheckingEnabled");
    let correct = NSString::from_str("WebAutomaticSpellingCorrectionEnabled");
    let on = NSNumber::new_bool(true);
    let system_correct = NSNumber::new_bool(NSSpellChecker::isAutomaticSpellingCorrectionEnabled());
    let values: [&AnyObject; 2] = [&on, &system_correct];
    let defaults = NSDictionary::<NSString, AnyObject>::from_slices(&[&*check, &*correct], &values);
    // SAFETY: the dictionary is NSString keys to NSNumber values, what -registerDefaults: takes.
    unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&defaults) };
}
