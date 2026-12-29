//! Bills from Gmail (gmail.rs) and the sync folder in Google Drive (google.rs, gdrive.rs) are two
//! sign-ins with the same Google Cloud project, because Google ties an Android app's package and
//! key to one project. Each may do only its own: the mail sign-in must not reach files, nor the
//! sync sign-in mail, also when the user has allowed both. Each asks Google only for its own scope,
//! and here a sign-in that got more is refused.

/// Reading mail, not sending, changing or deleting it.
pub const MAIL: &str = "https://www.googleapis.com/auth/gmail.readonly";
/// Only the files this app makes, not the rest of the user's Drive.
pub const FILES: &str = "https://www.googleapis.com/auth/drive.file";

pub const MIXED: &str = "Google je ovoj prijavi dao zajedno pristup pošti i Google Driveu, pa nije spremljena. Prijavi problem na GitHubu.";

pub fn has(granted: &str, scope: &str) -> bool {
    granted.split(' ').any(|s| s == scope)
}

/// Whether a token with these scopes reaches both mail and files.
pub fn mixed(granted: &str) -> bool {
    has(granted, MAIL) && has(granted, FILES)
}

/// The scopes a token really has. On Android the answer to a sign-in can also name what the user
/// allowed earlier, so Google is asked about the token itself. It goes in the body, not in the address.
#[cfg(target_os = "android")]
pub async fn of_token(token: &str) -> Result<String, String> {
    let failed = |e: reqwest::Error| format!("Google nije dostupan: {e}");
    let http = reqwest::Client::builder().timeout(std::time::Duration::from_secs(30)).build().map_err(failed)?;
    let res = http.post("https://oauth2.googleapis.com/tokeninfo").form(&[("access_token", token)]).send().await.map_err(failed)?;
    let status = res.status();
    let json: serde_json::Value = serde_json::from_str(&res.text().await.map_err(failed)?).unwrap_or_default();
    json["scope"].as_str().map(str::to_string).ok_or_else(|| format!("Google nije dostupan: HTTP {}", status.as_u16()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mail_and_files_are_apart() {
        assert!(!mixed(MAIL) && !mixed(FILES) && !mixed(""));
        assert!(mixed(&format!("openid {FILES} {MAIL}")));
        assert!(!has("https://www.googleapis.com/auth/drive.file.other", FILES));
    }

    /// Play services add what was allowed earlier unless told not to: each plugin must say so.
    #[test]
    fn android_asks_for_each_alone() {
        for (plugin, own, other) in [("GmailPlugin", MAIL, FILES), ("DrivePlugin", FILES, MAIL)] {
            let kt = std::fs::read_to_string(format!("{}/gen/android/app/src/main/java/hr/money/app/{plugin}.kt", env!("CARGO_MANIFEST_DIR"))).unwrap();
            assert!(kt.contains(own) && !kt.contains(other), "{plugin}");
            assert_eq!(kt.matches("AuthorizationRequest.builder()").count(), 1, "{plugin}");
            assert!(kt.contains(".setOptOutIncludingGrantedScopes(true)"), "{plugin}");
        }
    }
}
