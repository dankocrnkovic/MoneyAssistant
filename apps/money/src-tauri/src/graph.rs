//! Requests to Microsoft Graph, for the sync folder in OneDrive (onedrive.rs) and bills from
//! Outlook.com mail (outlook.rs). Each has its own sign-in, and so its own access token.

use reqwest::StatusCode;
use serde_json::Value;
use std::time::Duration;
use tauri::AppHandle;

pub const HOST: &str = "https://graph.microsoft.com";

/// How many times a request is sent when Microsoft says it is too busy.
const TRIES: u32 = 4;

/// How long to wait before the next try, or None when the answer is final. Microsoft says how long
/// in Retry-After; a longer wait than a minute is left to the next sync or scan.
fn retry_after(status: StatusCode, header: Option<&str>, tries: u32) -> Option<Duration> {
    if !matches!(status.as_u16(), 429 | 502 | 503 | 504) || tries >= TRIES {
        return None;
    }
    let seconds = header.and_then(|h| h.trim().parse::<u64>().ok()).unwrap_or(1 << tries);
    (seconds <= 60).then(|| Duration::from_secs(seconds))
}

async fn sleep(time: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(time)).await;
}

/// Whose access token is used.
pub enum Auth<'a> {
    OneDrive(&'a AppHandle),
    #[cfg(desktop)]
    Outlook(&'a AppHandle, &'static crate::account::Account),
    #[cfg(test)]
    Test,
}

/// An answer that is not a success, with a text for the user.
// On Android only the text is used.
#[cfg_attr(mobile, allow(dead_code))]
pub struct Refusal {
    pub status: StatusCode,
    /// Microsoft's own code, e.g. "ErrorItemNotFound".
    pub code: String,
    pub text: String,
}

pub struct Graph<'a> {
    pub http: reqwest::Client,
    pub host: String,
    auth: Auth<'a>,
}

impl<'a> Graph<'a> {
    pub fn new(auth: Auth<'a>) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .user_agent("Money Assistant")
            .connect_timeout(Duration::from_secs(20))
            // A whole snapshot of the database can take minutes on a slow connection.
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Graph { http, host: HOST.into(), auth })
    }

    fn name(&self) -> &'static str {
        match self.auth {
            Auth::OneDrive(_) => "OneDrive",
            #[cfg(desktop)]
            Auth::Outlook(..) => "Outlook.com",
            #[cfg(test)]
            Auth::Test => "Outlook.com",
        }
    }

    async fn token(&self, refused: Option<&str>) -> Result<String, String> {
        match self.auth {
            Auth::OneDrive(app) => crate::onedrive::token(app, refused).await,
            #[cfg(desktop)]
            Auth::Outlook(app, account) => account.token(app, refused).await,
            #[cfg(test)]
            Auth::Test => Ok(if refused.is_some() { "new" } else { "old" }.into()),
        }
    }

    /// Sends the request, again when the access token was refused (once) or Microsoft is too busy.
    pub async fn send(&self, req: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
        let mut token = self.token(None).await?;
        let mut renewed = false;
        let mut tries = 0;
        loop {
            let this = req.try_clone().ok_or("Zahtjev se ne može ponoviti.")?;
            let res = this.bearer_auth(&token).send().await.map_err(|e| format!("{} nije dostupan: {e}", self.name()))?;
            if res.status() == StatusCode::UNAUTHORIZED && !renewed {
                token = self.token(Some(&token)).await?;
                renewed = true;
                continue;
            }
            let header = res.headers().get("Retry-After").and_then(|h| h.to_str().ok());
            match retry_after(res.status(), header, tries) {
                Some(time) => sleep(time).await,
                None => return Ok(res),
            }
            tries += 1;
        }
    }

    pub async fn refusal(&self, res: reqwest::Response) -> Refusal {
        let status = res.status();
        let error = serde_json::from_str::<Value>(&res.text().await.unwrap_or_default()).map(|v| v["error"].clone()).unwrap_or_default();
        let text = |key: &str| error[key].as_str().unwrap_or_default().to_string();
        Refusal { status, code: text("code"), text: format!("{}: HTTP {} {}", self.name(), status.as_u16(), text("message")) }
    }

    /// The address of the next page of a list. Only on Graph itself: the token goes with it.
    pub fn next_page(&self, page: &Value) -> Option<String> {
        page["@odata.nextLink"].as_str().filter(|n| n.starts_with(&format!("{}/", self.host))).map(str::to_string)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_as_long_as_microsoft_says() {
        let busy = StatusCode::TOO_MANY_REQUESTS;
        assert_eq!(retry_after(busy, Some("7"), 0), Some(Duration::from_secs(7)));
        assert_eq!(retry_after(busy, None, 2), Some(Duration::from_secs(4)));
        assert_eq!(retry_after(busy, Some("3600"), 0), None);
        assert_eq!(retry_after(busy, Some("1"), TRIES), None);
        assert_eq!(retry_after(StatusCode::OK, None, 0), None);
        assert_eq!(retry_after(StatusCode::NOT_FOUND, Some("1"), 0), None);
    }

    #[test]
    fn follows_pages_only_on_graph() {
        let g = Graph::new(Auth::Test).unwrap();
        let next = |url: &str| g.next_page(&serde_json::json!({ "@odata.nextLink": url }));
        assert!(next("https://graph.microsoft.com/v1.0/me/messages?$skip=50").is_some());
        assert_eq!(next("https://graph.microsoft.com.evil.example/x"), None);
        assert_eq!(next("http://graph.microsoft.com/x"), None);
        assert_eq!(g.next_page(&Value::Null), None);
    }
}
