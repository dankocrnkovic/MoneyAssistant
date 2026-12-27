//! All secrets of the app on a Mac in one keychain item. macOS asks for the keychain password
//! once for each item whenever the app changed, and without an Apple signature every update is
//! another app to it. So one item instead of one for each key, read once while the app runs.
//!
//! Secrets of versions up to 0.7.0, which had an item each, move here when they are first read.

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

/// Items of the app's service, by account name.
pub trait Items {
    fn read(&self, account: &str) -> Result<Option<String>, String>;
    fn write(&self, account: &str, value: &str) -> Result<(), String>;
    /// Without reading it, so that macOS does not ask. No item is fine.
    fn delete(&self, account: &str) -> Result<(), String>;
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct Bundle {
    /// The version of the app that made the item: only that one reads it without being asked.
    version: String,
    /// None: deleted, but its old item is still there and must not come back.
    secrets: BTreeMap<String, Option<String>>,
}

pub struct Store<I> {
    items: I,
    account: &'static str,
    version: &'static str,
    /// Read from the keychain on first use; the lock also keeps two threads from asking twice.
    bundle: Mutex<Option<Bundle>>,
}

impl<I: Items> Store<I> {
    pub const fn new(items: I, account: &'static str, version: &'static str) -> Self {
        Store { items, account, version, bundle: Mutex::new(None) }
    }

    /// The copy kept while the item is made again.
    fn spare(&self) -> String {
        format!("{} copy", self.account)
    }

    pub fn get(&self, name: &str) -> Result<Option<String>, String> {
        self.with(|bundle| {
            if let Some(value) = bundle.secrets.get(name) {
                return Ok(value.clone());
            }
            let Some(value) = self.items.read(name)? else { return Ok(None) };
            bundle.secrets.insert(name.to_string(), Some(value.clone()));
            // The old item goes only once the secret is safe in the new one.
            match self.save(bundle) {
                Ok(()) => drop(self.items.delete(name)),
                Err(e) => eprintln!("Secrets not joined: {e}"),
            }
            Ok(Some(value))
        })
    }

    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.with(|bundle| {
            let mut next = bundle.clone();
            next.secrets.insert(name.to_string(), Some(value.to_string()));
            self.save(&next)?;
            *bundle = next;
            let _ = self.items.delete(name);
            Ok(())
        })
    }

    pub fn delete(&self, name: &str) -> Result<(), String> {
        self.with(|bundle| {
            let mut next = bundle.clone();
            let changed = match self.items.delete(name) {
                Ok(()) => next.secrets.remove(name).is_some(),
                Err(_) => next.secrets.insert(name.to_string(), None) != Some(None),
            };
            if changed {
                self.save(&next)?;
                *bundle = next;
            }
            Ok(())
        })
    }

    fn with<T>(&self, f: impl FnOnce(&mut Bundle) -> Result<T, String>) -> Result<T, String> {
        let mut guard = self.bundle.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = Some(self.load()?);
        }
        f(guard.as_mut().expect("loaded above"))
    }

    fn load(&self) -> Result<Bundle, String> {
        let text = match self.items.read(self.account)? {
            Some(text) => Some(text),
            None => self.items.read(&self.spare())?,
        };
        let Some(text) = text.map(Zeroizing::new) else {
            return Ok(Bundle { version: self.version.into(), ..Default::default() });
        };
        let mut bundle: Bundle = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        if bundle.version != self.version {
            bundle.version = self.version.into();
            // An item this version made: macOS does not ask again, also after a plain "Allow".
            if let Err(e) = self.make_again(&bundle) {
                eprintln!("Secrets not renewed: {e}");
            }
        }
        Ok(bundle)
    }

    fn save(&self, bundle: &Bundle) -> Result<(), String> {
        self.items.write(self.account, &text(bundle)?)
    }

    /// There is a readable copy at every moment: these keys may be the only way to the database.
    fn make_again(&self, bundle: &Bundle) -> Result<(), String> {
        let spare = self.spare();
        self.items.delete(&spare)?;
        self.items.write(&spare, &text(bundle)?)?;
        self.items.delete(self.account)?;
        self.save(bundle)?;
        self.items.delete(&spare)
    }
}

fn text(bundle: &Bundle) -> Result<Zeroizing<String>, String> {
    serde_json::to_string(bundle).map(Zeroizing::new).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
pub struct Keychain;

#[cfg(target_os = "macos")]
impl Items for Keychain {
    fn read(&self, account: &str) -> Result<Option<String>, String> {
        match security_framework::passwords::get_generic_password(crate::secrets::SERVICE, account) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|e| e.to_string()),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    fn write(&self, account: &str, value: &str) -> Result<(), String> {
        security_framework::passwords::set_generic_password(crate::secrets::SERVICE, account, value.as_bytes())
            .map_err(|e| e.to_string())
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        match security_framework::passwords::delete_generic_password(crate::secrets::SERVICE, account) {
            Err(e) if e.code() != NOT_FOUND => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

/// errSecItemNotFound
#[cfg(target_os = "macos")]
const NOT_FOUND: i32 = -25300;

/// The development build is another app to macOS, so it has its own item.
#[cfg(target_os = "macos")]
pub static STORE: Store<Keychain> = Store::new(
    Keychain,
    if cfg!(debug_assertions) { "secrets dev" } else { "secrets" },
    env!("CARGO_PKG_VERSION"),
);

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    /// A keychain where each item is asked about until the version that made it reads it.
    #[derive(Default)]
    struct Fake {
        /// account → (value, version that made it)
        items: BTreeMap<String, (String, String)>,
        asked: Vec<String>,
        deny: bool,
        fail_writes: bool,
        fail_deletes: bool,
    }

    struct App(Rc<RefCell<Fake>>, &'static str);

    impl Items for App {
        fn read(&self, account: &str) -> Result<Option<String>, String> {
            let mut f = self.0.borrow_mut();
            let Some((value, by)) = f.items.get(account).cloned() else { return Ok(None) };
            if by != self.1 {
                f.asked.push(account.into());
                if f.deny {
                    return Err("denied".into());
                }
            }
            Ok(Some(value))
        }
        fn write(&self, account: &str, value: &str) -> Result<(), String> {
            let mut f = self.0.borrow_mut();
            if f.fail_writes {
                return Err("write".into());
            }
            let by = f.items.get(account).map_or(self.1.to_string(), |(_, by)| by.clone());
            f.items.insert(account.into(), (value.into(), by));
            Ok(())
        }
        fn delete(&self, account: &str) -> Result<(), String> {
            let mut f = self.0.borrow_mut();
            if f.fail_deletes && f.items.contains_key(account) {
                return Err("delete".into());
            }
            f.items.remove(account);
            Ok(())
        }
    }

    fn app(k: &Rc<RefCell<Fake>>, version: &'static str) -> Store<App> {
        Store::new(App(k.clone(), version), "secrets", version)
    }

    fn old_items(k: &Rc<RefCell<Fake>>) {
        for (name, value) in [("db-1", "key"), ("sync-1", "sync"), ("gmail", "token")] {
            k.borrow_mut().items.insert(name.into(), (value.into(), "0.7.0".into()));
        }
    }

    fn asked(k: &Rc<RefCell<Fake>>) -> Vec<String> {
        std::mem::take(&mut k.borrow_mut().asked)
    }

    #[test]
    fn joins_old_items_and_then_asks_once_per_update() {
        let k = Rc::new(RefCell::new(Fake::default()));
        old_items(&k);
        let first = app(&k, "0.7.1");
        for _ in 0..3 {
            assert_eq!(first.get("db-1").unwrap().as_deref(), Some("key"));
            assert_eq!(first.get("sync-1").unwrap().as_deref(), Some("sync"));
            assert_eq!(first.get("gmail").unwrap().as_deref(), Some("token"));
            assert_eq!(first.get("nothing").unwrap(), None);
        }
        assert_eq!(asked(&k), ["db-1", "sync-1", "gmail"]);
        assert_eq!(k.borrow().items.keys().collect::<Vec<_>>(), ["secrets"]);
        // The same version again, then the next one, twice.
        assert_eq!(app(&k, "0.7.1").get("db-1").unwrap().as_deref(), Some("key"));
        assert!(asked(&k).is_empty());
        let next = app(&k, "0.7.2");
        assert_eq!(next.get("sync-1").unwrap().as_deref(), Some("sync"));
        assert_eq!(next.get("db-1").unwrap().as_deref(), Some("key"));
        assert_eq!(asked(&k), ["secrets"]);
        assert_eq!(app(&k, "0.7.2").get("gmail").unwrap().as_deref(), Some("token"));
        assert!(asked(&k).is_empty());
        assert_eq!(k.borrow().items.keys().collect::<Vec<_>>(), ["secrets"]);
    }

    #[test]
    fn sets_and_deletes() {
        let k = Rc::new(RefCell::new(Fake::default()));
        old_items(&k);
        let s = app(&k, "0.7.1");
        s.set("db-1", "new key").unwrap();
        s.delete("sync-1").unwrap();
        s.delete("nothing").unwrap();
        assert!(asked(&k).is_empty());
        let again = app(&k, "0.7.1");
        assert_eq!(again.get("db-1").unwrap().as_deref(), Some("new key"));
        assert_eq!(again.get("sync-1").unwrap(), None);
    }

    #[test]
    fn a_deleted_secret_stays_deleted_when_its_old_item_does_not_go() {
        let k = Rc::new(RefCell::new(Fake { fail_deletes: true, ..Default::default() }));
        old_items(&k);
        app(&k, "0.7.1").delete("gmail").unwrap();
        assert_eq!(app(&k, "0.7.1").get("gmail").unwrap(), None);
        assert_eq!(app(&k, "0.7.2").get("gmail").unwrap(), None);
    }

    #[test]
    fn loses_nothing_when_the_keychain_refuses() {
        let k = Rc::new(RefCell::new(Fake::default()));
        old_items(&k);
        k.borrow_mut().fail_writes = true;
        let s = app(&k, "0.7.1");
        assert_eq!(s.get("db-1").unwrap().as_deref(), Some("key"));
        assert!(s.set("db-1", "other").is_err());
        assert_eq!(s.get("db-1").unwrap().as_deref(), Some("key"));
        assert!(k.borrow().items.contains_key("db-1"));
        k.borrow_mut().fail_writes = false;
        app(&k, "0.7.1").get("db-1").unwrap();
        // Denied: an error, not an empty store that would write over the item.
        k.borrow_mut().deny = true;
        let denied = app(&k, "0.7.2");
        assert!(denied.get("db-1").is_err());
        assert!(denied.set("db-1", "other").is_err());
        k.borrow_mut().deny = false;
        assert_eq!(denied.get("db-1").unwrap().as_deref(), Some("key"));
    }

    #[test]
    fn uses_the_copy_when_making_the_item_again_was_cut_short() {
        let k = Rc::new(RefCell::new(Fake::default()));
        app(&k, "0.7.1").set("db-1", "key").unwrap();
        let item = k.borrow_mut().items.remove("secrets").unwrap();
        k.borrow_mut().items.insert("secrets copy".into(), item);
        assert_eq!(app(&k, "0.7.2").get("db-1").unwrap().as_deref(), Some("key"));
        assert_eq!(k.borrow().items.keys().collect::<Vec<_>>(), ["secrets"]);
    }

    /// Run by .github/workflows/macos.yml twice, the second time signed as another app, the way
    /// an update is: checks what the rest here takes for granted about the keychain itself.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn between_two_versions() {
        const OLD: &str = "test old item";
        const ITEM: &str = "test secrets";
        let _no_questions = security_framework::os::macos::keychain::SecKeychain::disable_user_interaction().unwrap();
        if std::env::var("MONEY_KEYCHAIN").as_deref() == Ok("before") {
            Keychain.write(OLD, "old").unwrap();
            Store::new(Keychain, ITEM, "1").set("db-1", "key").unwrap();
            assert_eq!(Store::new(Keychain, ITEM, "1").get("db-1").unwrap().as_deref(), Some("key"));
            return;
        }
        // With questions off, a question is an error.
        println!("old item: {:?}", Keychain.read(OLD));
        println!("joined item: {:?}", Keychain.read(ITEM));
        assert!(Keychain.read(ITEM).is_err(), "another app must be asked about");
        Keychain.delete(OLD).expect("deleting must not ask");
        Keychain.delete(ITEM).expect("deleting must not ask");
        let s = Store::new(Keychain, ITEM, "2");
        s.set("db-1", "again").unwrap();
        assert_eq!(Store::new(Keychain, ITEM, "2").get("db-1").unwrap().as_deref(), Some("again"));
        Keychain.delete(ITEM).unwrap();
    }
}
