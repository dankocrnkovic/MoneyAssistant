//! Fetches price quotes and exchange rates for the portfolio. Only these hosts can be reached,
//! so the web view cannot use this command to send data anywhere else.

const ALLOWED_HOSTS: &[&str] = &["query1.finance.yahoo.com", "query2.finance.yahoo.com", "www.ecb.europa.eu"];

#[tauri::command]
pub async fn http_get(url: String) -> Result<String, String> {
    let parsed = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
    let host = parsed.host_str().unwrap_or_default();
    if parsed.scheme() != "https" || !ALLOWED_HOSTS.contains(&host) {
        return Err(format!("Adresa nije dopuštena: {host}"));
    }
    let client = reqwest::Client::builder()
        // Yahoo answers 429 to some default client names.
        .user_agent("Mozilla/5.0 (Money Assistant desktop)")
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client.get(parsed).send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("HTTP {status}"));
    }
    Ok(body)
}
