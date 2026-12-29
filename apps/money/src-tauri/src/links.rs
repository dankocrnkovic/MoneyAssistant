//! The project's pages, and Google's list of apps with access, opened in the system browser from Settings. Only these fixed
//! addresses: the web view cannot ask for any other.

const PAGES: &[(&str, &str)] = &[
    ("repository", "https://github.com/dankocrnkovic/MoneyAssistant"),
    ("issues", "https://github.com/dankocrnkovic/MoneyAssistant/issues"),
    ("privacy", "https://moneyassistant.dcdev.cc/privacy.html"),
    ("coffee", "https://buymeacoffee.com/dankocrnkovic"),
    ("google-account", "https://myaccount.google.com/connections"),
];

/// Opens one of the project's pages (by name) in the system browser.
#[tauri::command]
pub fn open_project_page(page: String) -> Result<(), String> {
    let (_, url) = PAGES.iter().find(|(name, _)| *name == page).ok_or("Nepoznata stranica.")?;
    open::that_detached(url).map_err(|e| format!("Preglednik se ne može otvoriti: {e}"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn refuses_other_pages() {
        assert!(super::open_project_page("https://example.com".into()).is_err());
    }
}
