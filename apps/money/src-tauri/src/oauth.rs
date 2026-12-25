//! Sign-in in the system browser for the desktop app (OAuth 2.0 for installed apps, RFC 8252):
//! PKCE, and a page on this computer that the browser returns to with the authorization code.
//! On iPhone and iPad the page is a sheet over the app instead (web_sign_in.rs). Used for Gmail (gmail.rs), OneDrive and Outlook.com (microsoft.rs) and Google Drive (google.rs).

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use sha2::{Digest, Sha256};
#[cfg(desktop)]
use std::io::{ErrorKind, Read, Write};
#[cfg(desktop)]
use std::net::{Ipv4Addr, Ipv6Addr, TcpListener, TcpStream};
#[cfg(desktop)]
use std::time::{Duration, Instant};

#[cfg(desktop)]
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);

fn random_b64(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| e.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

/// What ties the browser's answer to this sign-in: the PKCE verifier and `state`.
pub struct Request {
    pub verifier: String,
    pub challenge: String,
    pub state: String,
}

impl Request {
    pub fn new() -> Result<Self, String> {
        let verifier = random_b64(32)?;
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        Ok(Request { verifier, challenge, state: random_b64(16)? })
    }
}

/// What the page in the browser and the errors say.
pub struct Texts {
    /// Who asks for the sign-in ("Google").
    pub provider: &'static str,
    /// The page after a successful sign-in.
    pub done: &'static str,
}

/// The query parameters of the address the provider's page returns to.
pub fn params_of(address: &reqwest::Url) -> Vec<(String, String)> {
    address.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect()
}

/// The authorization code in them, when they answer the sign-in with this `state`.
pub fn code_of(params: &[(String, String)], state: &str, texts: &Texts) -> Result<String, String> {
    let get = |k: &str| params.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
    match (get("error"), get("code")) {
        (Some("access_denied"), _) => Err("Prijava je otkazana.".into()),
        (Some(err), _) => Err(format!("{} je odbio prijavu ({err}).", texts.provider)),
        (None, Some(code)) if get("state") == Some(state) => Ok(code.to_string()),
        _ => Err("Neispravan odgovor prijave.".into()),
    }
}

/// The address on this computer that the browser returns to.
#[cfg(desktop)]
pub struct Loopback {
    listeners: Vec<TcpListener>,
    port: u16,
}

#[cfg(desktop)]
impl Loopback {
    /// On a free port. Both of the computer's own addresses, where it has them: "localhost" can
    /// mean either one, by browser and system.
    pub fn new() -> Result<Self, String> {
        for _ in 0..10 {
            let v4 = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|e| e.to_string())?;
            let port = v4.local_addr().map_err(|e| e.to_string())?.port();
            let mut listeners = vec![v4];
            match TcpListener::bind((Ipv6Addr::LOCALHOST, port)) {
                Ok(v6) => listeners.push(v6),
                // Another program has this port there: it would get the browser's answer.
                Err(e) if e.kind() == ErrorKind::AddrInUse => continue,
                Err(_) => {} // no IPv6
            }
            for l in &listeners {
                l.set_nonblocking(true).map_err(|e| e.to_string())?;
            }
            return Ok(Loopback { listeners, port });
        }
        Err("Nema slobodnog porta za prijavu.".into())
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// Waits for the browser and returns the authorization code. `cancelled` ends the wait early.
    pub fn wait_for_code(self, state: &str, texts: &Texts, cancelled: impl Fn() -> bool) -> Result<String, String> {
        let deadline = Instant::now() + SIGN_IN_TIMEOUT;
        loop {
            for listener in &self.listeners {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if let Some(result) = answer(&mut stream, state, texts) {
                            return result;
                        }
                    }
                    Err(e) if e.kind() == ErrorKind::WouldBlock => {}
                    Err(e) => return Err(e.to_string()),
                }
            }
            if cancelled() {
                return Err("Prijava je prekinuta.".into());
            }
            if Instant::now() > deadline {
                return Err("Prijava nije dovršena u 5 minuta.".into());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}

/// Answers one request of the browser; None when it was not the redirect (e.g. /favicon.ico).
#[cfg(desktop)]
fn answer(stream: &mut TcpStream, state: &str, texts: &Texts) -> Option<Result<String, String>> {
    let Some(params) = read_redirect(stream) else {
        respond(stream, "404 Not Found", "");
        return None;
    };
    let code = code_of(&params, state, texts);
    if code.is_ok() {
        respond(stream, "200 OK", texts.done);
    } else if params.iter().any(|(k, _)| k == "error") {
        respond(stream, "200 OK", "Prijava je otkazana. Možeš zatvoriti ovu karticu.");
    } else {
        respond(stream, "400 Bad Request", "Neispravan odgovor prijave.");
    }
    Some(code)
}

#[cfg(desktop)]
/// Query parameters of the request on the loopback port, when it carries code, state or error.
fn read_redirect(stream: &mut TcpStream) -> Option<Vec<(String, String)>> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut buf = [0u8; 8192];
    let n = stream.read(&mut buf).ok()?;
    let request = String::from_utf8_lossy(&buf[..n]);
    let target = request.lines().next()?.split_whitespace().nth(1)?;
    let url = reqwest::Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    let params = params_of(&url);
    params.iter().any(|(k, _)| k == "code" || k == "error" || k == "state").then_some(params)
}

#[cfg(desktop)]
fn respond(stream: &mut TcpStream, status: &str, message: &str) {
    let body = format!(
        "<!doctype html><html lang=\"hr\"><meta charset=\"utf-8\"><title>Money Assistant</title>\
         <body style=\"font-family:system-ui,sans-serif;padding:3rem\"><p>{message}</p></body></html>"
    );
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.flush();
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;

    const TEXTS: Texts = Texts { provider: "Test", done: "Gotovo." };

    /// Sends the browser's requests, then returns what the sign-in got.
    fn sign_in(requests: &'static [&'static str]) -> Result<String, String> {
        let back = Loopback::new().unwrap();
        let port = back.port();
        let browser = std::thread::spawn(move || {
            for target in requests {
                let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
                write!(s, "GET {target} HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
                let _ = s.read_to_end(&mut Vec::new());
            }
        });
        let result = back.wait_for_code("abc", &TEXTS, || false);
        browser.join().unwrap();
        result
    }

    #[test]
    fn takes_the_code_of_its_own_sign_in() {
        assert_eq!(sign_in(&["/favicon.ico", "/?code=c%2F1&state=abc"]).unwrap(), "c/1");
        assert!(sign_in(&["/?code=c1&state=other"]).is_err());
        assert!(sign_in(&["/?code=c1"]).is_err());
        assert_eq!(sign_in(&["/?error=access_denied&state=abc"]).unwrap_err(), "Prijava je otkazana.");
        assert_eq!(sign_in(&["/?error=server_error&state=abc"]).unwrap_err(), "Test je odbio prijavu (server_error).");
    }

    #[test]
    fn reads_the_code_of_an_address_of_the_app() {
        let code = |address: &str| code_of(&params_of(&reqwest::Url::parse(address).unwrap()), "abc", &TEXTS);
        assert_eq!(code("msauth.hr.money.assistant://auth?code=c%2F1&state=abc&session_state=x").unwrap(), "c/1");
        assert!(code("msauth.hr.money.assistant://auth?code=c1&state=other").is_err());
        assert!(code("msauth.hr.money.assistant://auth").is_err());
    }

    #[test]
    fn stops_when_cancelled() {
        assert_eq!(Loopback::new().unwrap().wait_for_code("abc", &TEXTS, || true).unwrap_err(), "Prijava je prekinuta.");
    }

    #[test]
    fn the_challenge_belongs_to_the_verifier() {
        let r = Request::new().unwrap();
        assert_eq!(r.challenge, URL_SAFE_NO_PAD.encode(Sha256::digest(r.verifier.as_bytes())));
        assert_ne!(r.state, Request::new().unwrap().state);
    }
}
