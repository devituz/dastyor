//! What a person has chosen. Stored as one JSON file; no file means defaults, and what cannot be read in it counts as
//! the private choice (`Settings::careful`).

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

/// Where the bar opens: the top of the screen, or under the tray icon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Appearance {
    #[default]
    Pill,
    Popover,
}

/// Where a task goes once it is sent: the steady pill, or the full panel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum View {
    #[default]
    Pill,
    Panel,
}

/// How the overlay runs a task. Background is Act that leaves the app where it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum OverlayMode {
    #[default]
    Act,
    Background,
    Dry,
    Guide,
}

/// The language of the windows, the menu and their messages. One this version does not know reads as Uzbek.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum UiLanguage {
    #[serde(rename = "en")]
    English,
    #[default]
    #[serde(rename = "uz", other)]
    Uzbek,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub ui_language: UiLanguage,
    #[serde(deserialize_with = "known_or_default")]
    pub appearance: Appearance,
    #[serde(deserialize_with = "known_or_default")]
    pub default_view: View,
    /// The mode the person last picked in the overlay, which starts in it.
    #[serde(deserialize_with = "known_or_default")]
    pub mode: OverlayMode,
    pub confirm_risky: bool,
    /// Ask before every step that clicks or types, not only the ones that look risky.
    pub confirm_all: bool,
    /// Pause before a click or keystroke when you have just used the mouse or keyboard.
    pub pause_on_input: bool,
    /// Private mode: the agent sees and uses only `private_app`, and nothing is written to History.
    pub private_mode: bool,
    /// The app Private mode shares, as computer-use names it; none until the person picks one.
    pub private_app: Option<String>,
    pub keep_history: bool,
    /// Whether other programs on this computer, such as Claude, may ask for tasks. Nothing else starts one.
    pub mcp_enabled: bool,
    /// Only the shortcuts a person changed; the rest come from the platform defaults.
    pub shortcuts: BTreeMap<String, String>,
    /// Draw each button's shortcut on it in the overlay.
    pub show_shortcut_hints: bool,
    /// Whether the setup window was shown. On Windows and Linux it opens once even when nothing is missing.
    pub setup_seen: bool,
}

/// A choice this version does not know (a file from a newer one) reads as the default, and the rest of the
/// file is kept: it never resets the other settings, Private mode among them.
fn known_or_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned + Default,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

pub trait SettingsStore: Send + Sync {
    fn load(&self) -> Settings;
    fn save(&self, settings: &Settings) -> io::Result<()>;
}

/// Where a file that could not be read is copied before a save replaces it.
const UNREADABLE_COPY: &str = "settings-unreadable.json";

pub struct FileStore {
    path: PathBuf,
    known: Mutex<Known>,
}

/// What the app remembers of the file while it runs.
#[derive(Default)]
struct Known {
    /// The choices last read from the file or saved to it, or the defaults without one; and the file as it was then.
    good: Option<Settings>,
    bytes: Vec<u8>,
    /// The choices in use while the file cannot be read.
    instead: Option<Settings>,
    /// Whether the file was wrong since the last save.
    was_wrong: bool,
    /// Where the file was wrong, until the person is told.
    untold: Option<String>,
}

enum Parsed {
    Whole(Settings),
    /// `readable`: what is left of the file, and careful choices for the rest.
    Damaged { readable: Settings, place: String },
}

impl FileStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path, known: Mutex::default() }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            ui_language: UiLanguage::default(),
            appearance: Appearance::default(),
            default_view: View::default(),
            mode: OverlayMode::default(),
            confirm_risky: true,
            confirm_all: false,
            pause_on_input: true,
            private_mode: false,
            private_app: None,
            keep_history: true,
            mcp_enabled: true,
            shortcuts: BTreeMap::new(),
            show_shortcut_hints: true,
            setup_seen: false,
        }
    }
}

impl Settings {
    /// What stands in for choices that cannot be read: nothing is shared or kept, no other program may ask for a task, and
    /// every step is asked about, until the person chooses again.
    fn careful() -> Self {
        Self {
            private_mode: true,
            private_app: None,
            confirm_risky: true,
            confirm_all: true,
            pause_on_input: true,
            keep_history: false,
            mcp_enabled: false,
            ..Self::default()
        }
    }

    /// The one app the agent may see, while Private mode is on; empty when none is picked, which shares nothing.
    pub fn shared_app(&self) -> Option<&str> {
        self.private_mode.then(|| self.private_app.as_deref().unwrap_or(""))
    }

    /// These settings as a window saves them, without what windows never change: it may have read them before setup was
    /// shown, or before the person picked another mode in the overlay.
    pub fn from_window(self, before: &Settings) -> Self {
        Self { setup_seen: self.setup_seen || before.setup_seen, mode: before.mode, ..self }
    }

    /// Whether going to `after` puts the bar in another place.
    pub fn moves_bar(&self, after: &Settings) -> bool {
        self.appearance != after.appearance
    }

    /// Whether an agent that was started with this shared app, or with none and so all of them, sees no more than these
    /// settings allow.
    pub fn allows(&self, started_with: Option<&str>) -> bool {
        self.shared_app().is_none() || self.shared_app() == started_with
    }

    /// Whether going to `after` needs a new bridge, which reads these settings only when it starts. A bridge running
    /// a task is replaced once the task ends, so a change applies from the next task.
    pub fn restarts_bridge(&self, after: &Settings) -> bool {
        self.confirm_risky != after.confirm_risky
            || self.confirm_all != after.confirm_all
            || self.pause_on_input != after.pause_on_input
            || self.shared_app() != after.shared_app()
    }
}

/// The settings the bar shows and the agent works with. The file can be ahead of them after an edit by hand.
pub struct InForce(Mutex<Settings>);

impl InForce {
    pub fn new(settings: Settings) -> Self {
        Self(Mutex::new(settings))
    }

    pub fn get(&self) -> Settings {
        self.0.lock().unwrap().clone()
    }

    /// Puts these in force and returns those before.
    pub fn replace(&self, settings: &Settings) -> Settings {
        std::mem::replace(&mut *self.0.lock().unwrap(), settings.clone())
    }

    pub fn is_behind(&self, file: &Settings) -> bool {
        *self.0.lock().unwrap() != *file
    }

    /// Whether Private mode is on for the person: in force, or in a file edited by hand that is not in force yet.
    pub fn is_private(&self, file: &Settings) -> bool {
        self.0.lock().unwrap().private_mode || file.private_mode
    }

    pub fn hides_history(&self, file: &Settings) -> bool {
        !file.keep_history || self.is_private(file)
    }
}

type Fields = serde_json::Map<String, serde_json::Value>;

/// The file's JSON without the byte order mark some editors put first.
fn json_in(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)
}

/// The settings in a file, or what is left of them and where the file is wrong when it cannot be read in full. The
/// values that can be read are kept, and Private mode then shares nothing, so no task starts before the person has looked.
fn parse(bytes: &[u8]) -> Parsed {
    let json = json_in(bytes);
    // Only the place: the parser's own words can quote the file.
    let place = |error: serde_json::Error| format!("line {}, column {}", error.line(), error.column());
    let fields = match serde_json::from_slice::<Fields>(json) {
        Ok(fields) => fields,
        Err(error) => return Parsed::Damaged { readable: Settings::careful(), place: place(error) },
    };
    match serde_json::from_slice(json) {
        Ok(settings) => Parsed::Whole(settings),
        Err(error) => {
            let kept = readable_values(fields).unwrap_or_else(Settings::careful);
            let readable = Settings { private_mode: true, private_app: None, ..kept };
            Parsed::Damaged { readable, place: place(error) }
        }
    }
}

/// The settings with the careful choice for each value that cannot be read.
fn readable_values(mut fields: Fields) -> Option<Settings> {
    let careful = serde_json::to_value(Settings::careful()).ok()?;
    for (name, value) in &mut fields {
        let alone = Fields::from_iter([(name.clone(), value.clone())]);
        if serde_json::from_value::<Settings>(alone.into()).is_err() {
            value.clone_from(careful.get(name)?);
        }
    }
    serde_json::from_value(fields.into()).ok()
}

/// The file a path leads to through its links, which may not be there yet. It follows as many links as the systems do; a
/// longer chain or a circle then fails as it is opened.
fn behind_links(path: &Path) -> PathBuf {
    let next = |link: &PathBuf| Some(link.with_file_name("").join(fs::read_link(link).ok()?));
    std::iter::successors(Some(path.to_path_buf()), next).take(40).last().unwrap_or_else(|| path.into())
}

/// Puts these bytes in the file's place in one step: when they cannot all be written, the earlier file stays. The file
/// gets the access rights of `like`, where that exists.
fn replace(path: &Path, bytes: &[u8], like: &Path) -> io::Result<()> {
    #[cfg(windows)]
    for delay in [20, 50, 100, 200] {
        match replace_once(path, bytes, like) {
            Err(error) if matches!(error.raw_os_error(), Some(32 | 33)) => {
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }
            result => return result,
        }
    }
    replace_once(path, bytes, like)
}

fn replace_once(path: &Path, bytes: &[u8], like: &Path) -> io::Result<()> {
    let target = behind_links(path);
    let beside = target.with_extension(format!("{}.tmp", crate::remote::new_token()));
    let replaced = write_beside(&beside, bytes, like).and_then(|()| fs::rename(&beside, &target));
    let Err(error) = replaced else { return Ok(()) };
    let _ = fs::remove_file(&beside);
    match error.kind() {
        // The folder takes no new file, or the file is a mount of its own: it can still be written itself.
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem | io::ErrorKind::ResourceBusy => {
            write_in_place(&target, bytes).map_err(|_| error)
        }
        _ => Err(error),
    }
}

/// A file's access rights; none without a file. One made read-only is an error, since a rename would replace it too.
fn access_to(path: &Path) -> io::Result<Option<fs::Permissions>> {
    match fs::OpenOptions::new().write(true).open(path) {
        Ok(file) => Ok(Some(file.metadata()?.permissions())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn write_beside(beside: &Path, bytes: &[u8], like: &Path) -> io::Result<()> {
    let access = access_to(like)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    if access.is_some() {
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    }
    let mut file = options.open(beside)?;
    if let Some(access) = access {
        fs::set_permissions(beside, access)?;
    }
    file.write_all(bytes)?;
    file.sync_all()
}

/// Writes over a file that is there; when that fails, its earlier bytes go back into the room they had.
fn write_in_place(target: &Path, bytes: &[u8]) -> io::Result<()> {
    let earlier = fs::read(target)?;
    let mut file = fs::OpenOptions::new().write(true).open(target)?;
    let mut put = |bytes: &[u8]| {
        file.rewind()?;
        file.write_all(bytes)?;
        file.set_len(bytes.len() as u64)?;
        file.sync_all()
    };
    put(bytes).inspect_err(|_| {
        let _ = put(&earlier);
    })
}

impl FileStore {
    /// Where the file is wrong, while the person was not told.
    pub fn problem(&self) -> Option<String> {
        self.known.lock().unwrap().untold.clone()
    }

    /// What to tell the person about the file, once for each time it goes wrong, true as it is asked for.
    pub fn untold_problem(&self) -> Option<String> {
        self.load();
        let mut known = self.known.lock().unwrap();
        let place = known.untold.take()?;
        let unread = format!("settings.json could not be read in full ({place}).");
        if known.instead.is_none() {
            return Some(format!(
                "{unread} Your last change replaced it, and the replaced file is kept as {UNREADABLE_COPY}. \
                 Check your choices in Settings. To use the replaced file again, repair that copy, put it back as \
                 settings.json, then open the bar."
            ));
        }
        let used = match known.good {
            Some(_) => "Dastyor goes on with the choices it had before.",
            None => {
                "Dastyor started with Private mode on, and no task starts until you change that in Settings → \
                 Privacy and safety. Check your other choices too."
            }
        };
        Some(match fs::read(&self.path).and_then(|bytes| self.keep_copy(&bytes)) {
            Ok(()) => format!(
                "{used} {unread} A copy of it is kept as {UNREADABLE_COPY}, and saving a change replaces it. \
                 If you repair the file, Dastyor uses it the next time you open the bar."
            ),
            Err(why) => format!(
                "{used} No change can be saved yet: Dastyor cannot read and replace settings.json ({why}). Give your \
                 account access to the file and its folder, then start Dastyor again. Or move the file away and \
                 choose again in Settings, which makes a new file. If you start Dastyor again before that, it uses \
                 its defaults: Private mode off, “Ask before every click” off, History on, and other programs may ask \
                 for tasks."
            ),
        })
    }

    /// The file's values by name, also those this version does not know; none without a file.
    fn fields(&self) -> io::Result<Option<Fields>> {
        match fs::read(&self.path) {
            Ok(bytes) => Ok(Some(serde_json::from_slice(json_in(&bytes))?)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// The one way anything is written to the settings file.
    fn write(&self, content: &impl Serialize) -> io::Result<Vec<u8>> {
        if let Some(dir) = self.path.parent() {
            fs::create_dir_all(dir)?;
        }
        let bytes = serde_json::to_vec_pretty(content)?;
        replace(&self.path, &bytes, &self.path)?;
        Ok(bytes)
    }

    /// Keeps a copy of the file for the same readers. A file that a save cannot replace is an error.
    fn keep_copy(&self, bytes: &[u8]) -> io::Result<()> {
        access_to(&self.path)?;
        replace(&self.path.with_file_name(UNREADABLE_COPY), bytes, &self.path)
    }

    /// Notes that the setup window was shown and keeps the rest of the file as written. A file that cannot be read is
    /// left as it is, for the person to repair.
    pub fn mark_setup_seen(&self) -> io::Result<()> {
        let mut fields = self.fields()?.unwrap_or_default();
        fields.insert("setupSeen".into(), true.into());
        self.write(&fields).map(drop)
    }
}

impl SettingsStore for FileStore {
    /// A file that cannot be read, or was deleted while the app runs, changes no choice.
    fn load(&self) -> Settings {
        let read = fs::read(&self.path);
        let known = &mut *self.known.lock().unwrap();
        let (readable, place) = match read {
            Ok(bytes) => match parse(&bytes) {
                Parsed::Whole(settings) => {
                    if known.instead.take().is_some() {
                        known.untold = None; // put right by hand before the person was told
                    }
                    known.bytes = bytes;
                    return known.good.insert(settings).clone();
                }
                Parsed::Damaged { readable, place } => (readable, place),
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return known.instead.as_ref().unwrap_or(known.good.get_or_insert_default()).clone();
            }
            Err(error) => (Settings::careful(), error.to_string()),
        };
        if known.instead.is_none() {
            known.untold = Some(place);
            known.was_wrong = true;
        }
        known.instead.get_or_insert(known.good.clone().unwrap_or(readable)).clone()
    }

    /// Saves, and keeps a copy of a file that was wrong since the last save, or is not as this app last read or wrote it.
    fn save(&self, settings: &Settings) -> io::Result<()> {
        let mut known = self.known.lock().unwrap();
        match fs::read(&self.path) {
            Ok(bytes) if known.was_wrong || bytes != known.bytes => self.keep_copy(&bytes)?,
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            Ok(_) | Err(_) => {}
        }
        *known = Known {
            good: Some(settings.clone()),
            bytes: self.write(settings)?,
            untold: known.untold.take(),
            ..Known::default()
        };
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, FileStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::new(dir.path().join("nested").join("settings.json"));
        (dir, store)
    }

    #[test]
    fn showing_setup_is_noted_without_touching_the_rest_of_the_file() {
        let (_dir, store) = store();
        assert!(!store.load().setup_seen);
        store.mark_setup_seen().unwrap();
        assert_eq!(store.load(), Settings { setup_seen: true, ..Settings::default() });

        fs::write(&store.path, r#"{"keepHistory":false,"fromANewerVersion":1}"#).unwrap();
        assert!(!store.load().setup_seen);
        store.mark_setup_seen().unwrap();
        assert!(store.load().setup_seen && !store.load().keep_history);
        assert!(fs::read_to_string(&store.path).unwrap().contains("fromANewerVersion"));

        fs::write(&store.path, "{broken").unwrap();
        assert!(store.mark_setup_seen().is_err());
        assert_eq!(fs::read_to_string(&store.path).unwrap(), "{broken");
    }

    #[test]
    fn defaults_are_the_top_pill_with_confirmations_on_and_the_door_open_to_other_programs() {
        let settings = Settings::default();
        assert_eq!(settings.appearance, Appearance::Pill);
        assert!(settings.confirm_risky && settings.keep_history && settings.mcp_enabled);
        assert!(!settings.private_mode && !settings.confirm_all);
        assert_eq!(settings.default_view, View::Pill);
        assert!(settings.pause_on_input);
    }

    #[test]
    fn the_windows_get_these_settings_and_no_others() {
        let json = serde_json::to_value(Settings::default()).unwrap();
        let mut names: Vec<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
        names.sort_unstable();
        let expected = [
            "appearance", "confirmAll", "confirmRisky", "defaultView", "keepHistory", "mcpEnabled", "mode",
            "pauseOnInput", "privateApp", "privateMode", "setupSeen", "shortcuts", "showShortcutHints", "uiLanguage",
        ];
        assert_eq!(names, expected);
    }

    #[test]
    fn the_mode_is_loaded_back_and_an_older_or_newer_file_starts_in_act() {
        let (_dir, store) = store();
        for (mode, name) in [
            (OverlayMode::Act, "act"),
            (OverlayMode::Background, "background"),
            (OverlayMode::Dry, "dry"),
            (OverlayMode::Guide, "guide"),
        ] {
            let settings = Settings { mode, ..Settings::default() };
            store.save(&settings).unwrap();
            assert_eq!(store.load(), settings);
            assert_eq!(serde_json::to_value(&settings).unwrap()["mode"], name);
        }
        fs::write(&store.path, r#"{"privateMode":true}"#).unwrap();
        assert_eq!((store.load().mode, store.load().private_mode), (OverlayMode::Act, true));
        fs::write(&store.path, r#"{"privateMode":true,"mode":"later"}"#).unwrap();
        assert_eq!((store.load().mode, store.load().private_mode), (OverlayMode::Act, true));
    }

    #[test]
    fn the_panel_can_be_chosen_and_is_stored_in_lowercase() {
        let settings = Settings {
            default_view: View::Panel,
            ..Settings::default()
        };
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["defaultView"], "panel");
    }

    #[test]
    fn a_missing_file_loads_defaults() {
        let (_dir, store) = store();
        assert_eq!(store.load(), Settings::default());
    }

    #[test]
    fn what_is_saved_is_loaded_back() {
        let (_dir, store) = store();
        let mut settings = Settings {
            appearance: Appearance::Popover,
            show_shortcut_hints: false,
            ..Settings::default()
        };
        settings.shortcuts.insert("pause".into(), "Ctrl+Alt+K".into());
        store.save(&settings).unwrap();
        assert_eq!(store.load(), settings);
    }

    #[test]
    fn only_another_place_moves_the_bar() {
        let before = Settings::default();
        assert!(before.moves_bar(&Settings { appearance: Appearance::Popover, ..before.clone() }));
        assert!(!before.moves_bar(&Settings { default_view: View::Panel, ..before.clone() }));
    }

    /// Every choice a damaged file must not undo, the way a careful person left them.
    fn guarded() -> Settings {
        Settings {
            default_view: View::Panel,
            private_mode: true,
            private_app: Some("Mail".into()),
            confirm_all: true,
            keep_history: false,
            mcp_enabled: false,
            ..Settings::default()
        }
    }

    fn assert_on_the_private_side(loaded: &Settings, what: &str) {
        assert_eq!(loaded.shared_app(), Some(""), "{what}: no task starts until the person chooses");
        assert!(loaded.confirm_all && loaded.confirm_risky && loaded.pause_on_input, "{what}: {loaded:?}");
        assert!(!loaded.keep_history && !loaded.mcp_enabled, "{what}: {loaded:?}");
    }

    /// The app started again on the same file.
    fn restarted(store: &FileStore) -> FileStore {
        FileStore::new(store.path.clone())
    }

    fn written(store: &FileStore) -> String {
        store.save(&guarded()).unwrap();
        fs::read_to_string(&store.path).unwrap()
    }

    #[test]
    fn a_file_that_cannot_be_read_loads_on_the_private_side() {
        let (_dir, store) = store();
        let good = written(&store);
        for (what, bytes) in [
            ("cut off half way", good.as_bytes()[..good.len() / 2].to_vec()),
            ("empty", Vec::new()),
            ("without its last brace", good.trim_end_matches('}').as_bytes().to_vec()),
            ("not text", vec![0xff, 0xfe, b'{', 0]),
            ("not an object", b"[]".to_vec()),
        ] {
            fs::write(&store.path, bytes).unwrap();
            assert_on_the_private_side(&restarted(&store).load(), what);
        }
        fs::remove_file(&store.path).unwrap();
        fs::create_dir(&store.path).unwrap();
        assert_on_the_private_side(&restarted(&store).load(), "not a file");
    }

    #[test]
    fn a_value_that_cannot_be_read_keeps_the_others_and_shares_nothing() {
        let (_dir, store) = store();
        let good = written(&store);
        for (from, to) in [
            (r#""mcpEnabled": false"#, r#""mcpEnabled": 1"#),
            (r#""keepHistory": false"#, r#""keepHistory": "30 days""#),
            (r#""confirmAll": true"#, r#""confirmAll": "typing""#),
            (r#""privateMode": true"#, r#""privateMode": ["Mail"]"#),
            (r#""shortcuts": {}"#, r#""shortcuts": {"pause": 1}"#),
        ] {
            assert!(good.contains(from));
            fs::write(&store.path, good.replace(from, to)).unwrap();
            let loaded = restarted(&store).load();
            assert_on_the_private_side(&loaded, to);
            assert_eq!(loaded.default_view, guarded().default_view, "{to}");
        }
    }

    #[test]
    fn a_look_only_a_newer_version_knows_resets_nothing_else() {
        let (_dir, store) = store();
        let good = written(&store);
        for (from, to) in [
            (r#""appearance": "pill""#, r#""appearance": "island""#),
            (r#""defaultView": "panel""#, r#""defaultView": "sidebar""#),
        ] {
            assert!(good.contains(from));
            fs::write(&store.path, good.replace(from, to)).unwrap();
            let expected = Settings { default_view: store.load().default_view, ..guarded() };
            assert_eq!(store.load(), expected, "{to}");
        }
    }

    #[test]
    fn a_file_saved_with_a_byte_order_mark_reads_as_written() {
        let (_dir, store) = store();
        let good = written(&store);
        fs::write(&store.path, format!("\u{feff}{good}")).unwrap();
        assert_eq!(store.load(), guarded());
    }

    #[test]
    fn a_save_over_a_file_that_cannot_be_read_keeps_a_copy_of_it() {
        let (dir, store) = store();
        let copy = dir.path().join("nested").join("settings-unreadable.json");
        let good = written(&store);
        store.save(&guarded()).unwrap();
        assert!(!copy.exists(), "a file that can be read needs no copy");
        for damaged in [good[..good.len() - 3].to_string(), good.replace(r#""keepHistory": false"#, r#""keepHistory": 1"#)] {
            fs::write(&store.path, &damaged).unwrap();
            let store = restarted(&store);
            store.save(&Settings { mode: OverlayMode::Dry, ..store.load() }).unwrap();
            assert_eq!(fs::read_to_string(&copy).unwrap(), damaged);
            assert_eq!((store.load().mode, store.load().private_mode), (OverlayMode::Dry, true));
        }
    }

    #[test]
    fn a_file_that_cannot_be_read_or_copied_is_not_saved_over() {
        let (dir, store) = store();
        let good = written(&store);
        let damaged = &good[..good.len() / 2];
        fs::write(&store.path, damaged).unwrap();
        fs::create_dir(dir.path().join("nested").join("settings-unreadable.json")).unwrap();
        assert!(store.save(&Settings::default()).is_err());
        assert_eq!(fs::read_to_string(&store.path).unwrap(), damaged);
        fs::remove_file(&store.path).unwrap();
        fs::create_dir(&store.path).unwrap();
        assert!(store.save(&Settings::default()).is_err(), "a file the system does not let it read");
    }

    #[test]
    fn the_person_is_told_once_each_time_the_file_goes_wrong() {
        let (_dir, store) = store();
        assert_eq!((store.untold_problem(), store.problem()), (None, None), "no file yet");
        let good = written(&store);
        assert_eq!(store.untold_problem(), None);
        for _ in 0..2 {
            fs::write(&store.path, good.replace(r#""keepHistory": false"#, r#""keepHistory": "a-secret""#)).unwrap();
            let told = store.untold_problem().unwrap();
            assert!(told.contains("line ") && !told.contains("a-secret"), "{told}");
            assert_eq!(store.untold_problem(), None);
            store.save(&guarded()).unwrap();
            assert_eq!(store.untold_problem(), None);
        }
    }

    #[test]
    fn a_file_that_breaks_while_the_app_runs_changes_no_choice_and_the_words_say_so() {
        let (_dir, store) = store();
        let mine = Settings { private_mode: false, ..guarded() };
        store.save(&mine).unwrap();
        fs::write(&store.path, "{").unwrap();
        assert_eq!(store.load(), mine, "the core, the bar and an open Settings window go on with the same choices");
        assert!(store.problem().is_some_and(|place| place.contains("line 1")));
        let told = store.untold_problem().unwrap();
        assert!(told.contains("goes on with the choices it had before") && !told.contains("Private mode"), "{told}");
        assert!(told.contains("If you repair the file, Dastyor uses it the next time you open the bar."), "{told}");
        store.save(&Settings { mode: OverlayMode::Dry, ..store.load() }).unwrap();
        assert_eq!(restarted(&store).load(), Settings { mode: OverlayMode::Dry, ..mine });
    }

    #[test]
    fn a_file_deleted_while_the_app_runs_changes_no_choice() {
        let (_dir, store) = store();
        written(&store);
        fs::remove_file(&store.path).unwrap();
        assert_eq!((store.load(), store.untold_problem()), (guarded(), None));
        store.save(&Settings { mode: OverlayMode::Dry, ..store.load() }).unwrap();
        assert_eq!(restarted(&store).load(), Settings { mode: OverlayMode::Dry, ..guarded() });
    }

    #[test]
    fn what_is_told_after_a_save_says_that_it_replaced_the_file() {
        for broke_at_the_start in [true, false] {
            let (_dir, store) = store();
            let good = written(&store);
            fs::write(&store.path, "{").unwrap();
            let store = if broke_at_the_start { restarted(&store) } else { store };
            store.save(&Settings { private_mode: false, ..store.load() }).unwrap();
            let told = store.untold_problem().unwrap();
            assert!(told.contains("Your last change replaced it"), "{told}");
            assert!(!told.contains("If you repair the file"), "Dastyor never reads the copy: {told}");
            assert!(told.contains("repair that copy, put it back as settings.json, then open the bar"), "{told}");
            assert!(!told.contains("Private mode on") && !told.contains("goes on"), "{told}");
            assert_eq!(store.untold_problem(), None);
            let copy = store.path.with_file_name(UNREADABLE_COPY);
            assert_eq!(fs::read_to_string(&copy).unwrap(), "{");
            fs::write(&copy, &good).unwrap();
            fs::rename(&copy, &store.path).unwrap();
            assert_eq!((store.load(), store.untold_problem()), (guarded(), None));
        }
    }

    #[test]
    fn a_damaged_file_a_save_can_replace_is_told_with_a_copy_that_is_already_there() {
        let (_dir, store) = store();
        written(&store);
        fs::write(&store.path, "{").unwrap();
        let store = restarted(&store);
        let told = store.untold_problem().unwrap();
        assert!(told.contains("started with Private mode on") && told.contains("saving a change replaces it"), "{told}");
        assert_eq!(fs::read_to_string(store.path.with_file_name(UNREADABLE_COPY)).unwrap(), "{");
        store.save(&guarded()).unwrap();
        assert_eq!(restarted(&store).load(), guarded());
    }

    #[cfg(unix)]
    fn mode(path: &Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_file_a_save_cannot_replace_is_told_with_ways_out_that_do_what_they_say() {
        for (text, access) in [("good", 0o000), ("{", 0o444)] {
            for way_out in ["access", "moved, then a choice", "moved, then started again"] {
                let (_dir, store) = store();
                let good = written(&store);
                fs::write(&store.path, if text == "good" { &good } else { text }).unwrap();
                mode(&store.path, access);
                let store = restarted(&store);
                let told = store.untold_problem().unwrap();
                assert!(told.contains("No change can be saved yet") && !told.contains("saving a change"), "{told}");
                assert!(told.contains("Give your account access") && told.contains("move the file away"), "{told}");
                assert!(told.contains("Private mode off, “Ask before every click” off, History on"), "{told}");
                assert_on_the_private_side(&store.load(), "until then");
                assert!(store.save(&store.load()).is_err());

                let chosen = Settings { private_mode: false, ..store.load() };
                if way_out == "access" {
                    mode(&store.path, 0o600);
                    let store = restarted(&store);
                    let named = store.untold_problem();
                    assert_eq!(named.is_none(), text == "good");
                    if let Some(told) = named {
                        assert!(told.contains("If you repair the file, Dastyor uses it the next time you open the bar."), "{told}");
                        fs::write(&store.path, &good).unwrap();
                        assert_eq!(store.load(), guarded(), "as the bar opens");
                    }
                    store.save(&Settings { private_mode: false, ..store.load() }).unwrap();
                    assert_eq!(restarted(&store).load().shared_app(), None, "tasks start again");
                    continue;
                }
                fs::rename(&store.path, store.path.with_extension("old")).unwrap();
                assert_on_the_private_side(&store.load(), "moved away, nothing chosen yet");
                if way_out == "moved, then a choice" {
                    store.save(&chosen).unwrap();
                    assert_eq!(restarted(&store).load(), chosen);
                } else {
                    assert_eq!(restarted(&store).load(), Settings::default());
                }
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_damaged_file_that_cannot_be_copied_is_told_with_the_same_ways_out() {
        let (dir, store) = store();
        written(&store);
        fs::write(&store.path, "{").unwrap();
        mode(&dir.path().join("nested"), 0o500);
        let stuck = restarted(&store);
        let told = stuck.untold_problem().unwrap();
        let refused = stuck.save(&guarded());
        mode(&dir.path().join("nested"), 0o700);
        assert!(told.contains("access to the file and its folder"), "{told}");
        assert!(refused.is_err() && fs::read_to_string(&store.path).unwrap() == "{");
        let again = restarted(&store);
        assert!(again.untold_problem().unwrap().contains("saving a change replaces it"));
        again.save(&guarded()).unwrap();
        assert_eq!(restarted(&store).load(), guarded());
    }

    #[test]
    fn a_file_put_right_by_hand_is_used_at_once_and_kept_when_a_save_replaces_it() {
        for started_damaged in [false, true] {
            let (_dir, store) = store();
            let private = written(&store);
            store.save(&Settings { private_mode: false, ..guarded() }).unwrap();
            fs::write(&store.path, "{").unwrap();
            let store = if started_damaged { restarted(&store) } else { store };
            let shown = store.load();
            assert_eq!(shown.private_mode, started_damaged);
            assert!(store.untold_problem().is_some());
            fs::write(&store.path, &private).unwrap();
            for _ in 0..2 {
                assert_eq!(store.load(), guarded(), "Private mode turned on by hand is on at once");
            }
            store.save(&Settings { mode: OverlayMode::Dry, ..shown }).unwrap();
            let copy = store.path.with_file_name(UNREADABLE_COPY);
            assert_eq!(fs::read_to_string(&copy).unwrap(), private);
            fs::remove_file(&copy).unwrap();
            store.save(&guarded()).unwrap();
            assert!(!copy.exists(), "only the first save after the damage");
        }
    }

    #[test]
    fn a_file_put_right_before_the_person_was_told_is_not_told_as_wrong() {
        let (_dir, store) = store();
        let good = written(&store);
        fs::write(&store.path, "{").unwrap();
        store.load();
        fs::write(&store.path, good).unwrap();
        assert_eq!(store.untold_problem(), None);
    }

    #[test]
    fn a_damaged_file_made_where_there_was_none_changes_no_choice() {
        let (_dir, store) = store();
        assert_eq!(store.load(), Settings::default());
        fs::create_dir_all(store.path.parent().unwrap()).unwrap();
        fs::write(&store.path, "{").unwrap();
        assert_eq!(store.load(), Settings::default());
        let told = store.untold_problem().unwrap();
        assert!(told.contains("goes on with the choices it had before") && !told.contains("Private mode"), "{told}");
    }

    #[test]
    fn a_file_edited_well_by_hand_is_read_and_needs_no_copy() {
        let (_dir, store) = store();
        let good = written(&store);
        fs::write(&store.path, good.replace(r#""confirmAll": true"#, r#""confirmAll": false"#)).unwrap();
        let edited = store.load();
        assert!(!edited.confirm_all);
        store.save(&Settings { mode: OverlayMode::Dry, ..edited }).unwrap();
        assert!(!store.path.with_file_name(UNREADABLE_COPY).exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_file_in_a_folder_that_takes_no_new_file_is_still_saved() {
        let (dir, store) = store();
        written(&store);
        mode(&dir.path().join("nested"), 0o500);
        let shorter = Settings { shortcuts: BTreeMap::new(), private_app: None, ..Settings::default() };
        let saved = store.save(&shorter).and_then(|()| store.mark_setup_seen());
        mode(&dir.path().join("nested"), 0o700);
        saved.unwrap();
        assert_eq!(restarted(&store).load(), Settings { setup_seen: true, ..shorter });
    }

    #[cfg(unix)]
    #[test]
    fn a_save_through_a_link_to_a_file_not_there_yet_makes_that_file() {
        use std::os::unix::fs::symlink;
        let (dir, store) = store();
        written(&store);
        fs::remove_file(&store.path).unwrap();
        symlink("../second.json", &store.path).unwrap();
        symlink(dir.path().join("real.json"), dir.path().join("second.json")).unwrap();
        store.save(&guarded()).unwrap();
        assert!(fs::symlink_metadata(&store.path).unwrap().is_symlink());
        assert!(fs::symlink_metadata(dir.path().join("real.json")).unwrap().is_file());
        assert_eq!(restarted(&store).load(), guarded());
    }

    #[test]
    fn two_saves_at_once_do_not_write_into_each_other() {
        let (dir, store) = store();
        written(&store);
        let long = "x".repeat(200_000);
        std::thread::scope(|scope| {
            for name in ["a", long.as_str()] {
                let store = restarted(&store);
                scope.spawn(move || {
                    let mine = Settings { private_app: Some(name.into()), ..guarded() };
                    for _ in 0..20 {
                        store.save(&mine).unwrap();
                    }
                });
            }
        });
        let kept = restarted(&store).load().private_app.unwrap();
        assert!(kept == "a" || kept == long);
        let left = fs::read_dir(dir.path().join("nested")).unwrap().map(|entry| entry.unwrap().file_name());
        assert!(left.into_iter().all(|name| name == "settings.json" || name == UNREADABLE_COPY));
    }

    #[cfg(unix)]
    #[test]
    fn no_file_a_save_makes_is_ever_open_to_more_readers_than_the_settings() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::atomic::{AtomicBool, Ordering};
        let (dir, store) = store();
        written(&store);
        mode(&store.path, 0o600);
        let folder = dir.path().join("nested");
        let copy = folder.join(UNREADABLE_COPY);
        let done = AtomicBool::new(false);
        let open_to_others = |entry: io::Result<fs::DirEntry>| {
            let found = entry.and_then(|entry| Ok((entry.file_name(), entry.metadata()?.permissions().mode() & 0o077)));
            found.ok().filter(|(_, others)| *others != 0)
        };
        let seen = std::thread::scope(|scope| {
            let watcher = scope.spawn(|| {
                let mut seen = Vec::new();
                while !done.load(Ordering::Relaxed) {
                    seen.extend(fs::read_dir(&folder).unwrap().filter_map(open_to_others));
                }
                seen
            });
            for _ in 0..30 {
                let _ = fs::remove_file(&copy);
                fs::write(&store.path, "{").unwrap();
                restarted(&store).save(&guarded()).unwrap();
            }
            done.store(true, Ordering::Relaxed);
            watcher.join().unwrap()
        });
        assert!(seen.is_empty(), "{seen:?}");
    }

    #[test]
    fn choices_that_cannot_be_read_let_no_other_program_in() {
        let (_dir, store) = store();
        store.save(&Settings::default()).unwrap();
        assert!(restarted(&store).load().mcp_enabled);
        for text in ["{", r#"{"mcpEnabled":"yes"}"#] {
            fs::write(&store.path, text).unwrap();
            assert!(!restarted(&store).load().mcp_enabled, "{text}");
        }
    }

    /// Runs again as a child whose files may only be so long, which stands in for a full disk.
    #[cfg(unix)]
    #[test]
    fn a_save_that_runs_out_of_room_leaves_the_settings_as_they_were() {
        use std::os::unix::process::CommandExt;
        const FILE: &str = "DASTYOR_TEST_FULL_DISK";
        if let Some(path) = std::env::var_os(FILE) {
            let store = FileStore::new(path.into());
            assert!(store.load().private_mode);
            assert!(store.save(&Settings::default()).is_err());
            assert!(store.mark_setup_seen().is_err());
            return;
        }
        let before = r#"{"privateMode":true,"privateApp":"Mail","fromANewerVersion":true}"#;
        let a_little_room = before.len() as libc::rlim_t + 5;
        for (room, folder) in [(0, 0o700), (a_little_room, 0o700), (a_little_room, 0o500)] {
            let (dir, store) = store();
            written(&store);
            fs::write(&store.path, before).unwrap();
            mode(&dir.path().join("nested"), folder);
            let mut child = std::process::Command::new(std::env::current_exe().unwrap());
            child.args(["--exact", "settings::tests::a_save_that_runs_out_of_room_leaves_the_settings_as_they_were"]);
            child.env(FILE, &store.path);
            // SAFETY: both calls are async-signal-safe and change only the child.
            unsafe {
                child.pre_exec(move || {
                    libc::signal(libc::SIGXFSZ, libc::SIG_IGN);
                    let limit = libc::rlimit { rlim_cur: room, rlim_max: room };
                    match libc::setrlimit(libc::RLIMIT_FSIZE, &limit) {
                        0 => Ok(()),
                        _ => Err(io::Error::last_os_error()),
                    }
                });
            }
            let ran = child.output().unwrap();
            mode(&dir.path().join("nested"), 0o700);
            assert!(ran.status.success(), "{}", String::from_utf8_lossy(&ran.stdout));
            assert_eq!(fs::read_to_string(&store.path).unwrap(), before, "{room} {folder:o}");
            assert_eq!(fs::read_dir(dir.path().join("nested")).unwrap().count(), 1, "no half-written file stays");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_save_follows_a_link_and_keeps_who_may_read_the_file() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let (dir, store) = store();
        written(&store);
        let real = dir.path().join("dotfiles.json");
        fs::rename(&store.path, &real).unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&real, &store.path).unwrap();
        store.save(&Settings::default()).unwrap();
        assert!(fs::symlink_metadata(&store.path).unwrap().is_symlink());
        assert_eq!(fs::read(&real).unwrap(), fs::read(&store.path).unwrap());
        assert_eq!(fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(store.load(), Settings::default());
    }

    #[cfg(unix)]
    #[test]
    fn the_copy_of_a_file_only_the_person_may_read_is_as_private() {
        use std::os::unix::fs::PermissionsExt;
        let (_dir, store) = store();
        written(&store);
        fs::write(&store.path, "{").unwrap();
        fs::set_permissions(&store.path, fs::Permissions::from_mode(0o600)).unwrap();
        store.save(&Settings::default()).unwrap();
        let copy = fs::metadata(store.path.with_file_name(UNREADABLE_COPY)).unwrap();
        assert_eq!(copy.permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn a_file_made_read_only_is_neither_replaced_nor_copied() {
        let (_dir, store) = store();
        for text in [written(&store), "{".into()] {
            fs::write(&store.path, &text).unwrap();
            let open = fs::metadata(&store.path).unwrap().permissions();
            let mut locked = open.clone();
            locked.set_readonly(true);
            fs::set_permissions(&store.path, locked).unwrap();
            assert!(store.save(&Settings::default()).is_err());
            assert_eq!(fs::read_to_string(&store.path).unwrap(), text);
            assert!(!store.path.with_file_name(UNREADABLE_COPY).exists());
            fs::set_permissions(&store.path, open).unwrap();
        }
    }

    #[test]
    fn a_file_with_fields_that_are_gone_loads_whole_and_the_next_save_drops_them() {
        let (_dir, store) = store();
        written(&store);
        let older = r#"{
            "uiLanguage": "zh-CN", "model": {"provider": "ollama", "model": "qwen3-vl"}, "customAddress": "http://127.0.0.1:9/v1",
            "taskModel": "configured", "appearance": "popover", "showMascot": false, "defaultView": "panel",
            "micOn": false, "confirmRisky": false, "confirmAll": true, "pauseOnInput": false,
            "voiceSource": "qwen", "language": "zh-CN", "backgroundInput": true, "privateMode": false,
            "privateApp": "Mail", "keepHistory": false, "mcpEnabled": false, "shortcuts": {"pause": "Ctrl+Alt+K"},
            "showShortcutHints": false, "checkUpdates": false, "aSwitchSinceRemoved": true
        }"#;
        fs::write(&store.path, older).unwrap();
        let expected = Settings {
            ui_language: UiLanguage::Uzbek,
            appearance: Appearance::Popover,
            default_view: View::Panel,
            confirm_risky: false,
            confirm_all: true,
            pause_on_input: false,
            private_app: Some("Mail".into()),
            keep_history: false,
            mcp_enabled: false,
            shortcuts: BTreeMap::from([("pause".into(), "Ctrl+Alt+K".into())]),
            show_shortcut_hints: false,
            ..Settings::default()
        };
        assert_eq!((store.load(), store.untold_problem()), (expected.clone(), None));
        store.save(&store.load()).unwrap();
        assert_eq!(store.load(), expected);
        let kept = fs::read_to_string(&store.path).unwrap();
        assert!(!["model", "voiceSource", "micOn", "checkUpdates"].iter().any(|gone| kept.contains(gone)), "{kept}");
    }

    #[test]
    fn a_file_from_an_older_version_keeps_what_it_has_and_fills_the_rest() {
        let (_dir, store) = store();
        store.save(&Settings::default()).unwrap();
        fs::write(&store.path, r#"{"appearance":"popover","someRemovedField":1}"#).unwrap();
        let loaded = store.load();
        assert_eq!(loaded, Settings { appearance: Appearance::Popover, ..Settings::default() });
    }

    #[test]
    fn shortcut_hints_are_shown_unless_switched_off_even_in_an_older_file() {
        let (_dir, store) = store();
        store.save(&Settings::default()).unwrap();
        fs::write(&store.path, r#"{"appearance":"popover"}"#).unwrap();
        assert!(store.load().show_shortcut_hints);
        let json = serde_json::to_value(Settings::default()).unwrap();
        assert_eq!(json["showShortcutHints"], true);
    }

    #[test]
    fn a_window_that_read_the_settings_earlier_brings_back_no_older_mode_and_no_setup() {
        let dry = Settings { mode: OverlayMode::Dry, ..Settings::default() };
        assert_eq!(Settings::default().from_window(&dry).mode, OverlayMode::Dry);
        let seen = Settings { setup_seen: true, ..Settings::default() };
        assert!(Settings::default().from_window(&seen).setup_seen && seen.clone().from_window(&Settings::default()).setup_seen);
        let saved = Settings { keep_history: false, ..Settings::default() }.from_window(&seen);
        assert!(!saved.keep_history, "what the window changed is kept");
    }

    #[test]
    fn the_windows_speak_uzbek_unless_english_was_picked() {
        let read = |text: &str| serde_json::from_str::<Settings>(text).unwrap();
        assert_eq!(read("{}").ui_language, UiLanguage::Uzbek);
        assert_eq!(read(r#"{"uiLanguage":"en"}"#).ui_language, UiLanguage::English);
        for other in ["uz", "zh-CN", "fr"] {
            let settings = read(&format!(r#"{{"uiLanguage":"{other}","privateMode":true}}"#));
            assert_eq!((settings.ui_language, settings.private_mode), (UiLanguage::Uzbek, true), "{other}");
            assert_eq!(serde_json::to_value(&settings).unwrap()["uiLanguage"], "uz");
        }
        let english = Settings { ui_language: UiLanguage::English, ..Settings::default() };
        assert_eq!(serde_json::to_value(&english).unwrap()["uiLanguage"], "en");
    }

    #[test]
    fn a_private_mode_file_from_before_the_shared_app_loads_into_private_mode_with_no_app_picked() {
        let (_dir, store) = store();
        store.save(&Settings::default()).unwrap();
        let older = r#"{
            "appearance": "pill", "defaultView": "panel", "confirmRisky": true,
            "confirmAll": false, "pauseOnInput": true, "privateMode": true, "keepHistory": true,
            "mcpEnabled": false, "shortcuts": {}, "showShortcutHints": true
        }"#;
        fs::write(&store.path, older).unwrap();
        let loaded = store.load();
        assert_eq!(loaded.default_view, View::Panel);
        assert!(loaded.private_mode);
        assert_eq!(loaded.private_app, None);
        assert_eq!(loaded.shared_app(), Some(""));
    }

    #[test]
    fn only_private_mode_limits_the_agent_to_the_picked_app() {
        let picked = Settings {
            private_app: Some("Mail".into()),
            ..Settings::default()
        };
        assert_eq!(picked.shared_app(), None);
        let private = Settings {
            private_mode: true,
            ..picked
        };
        assert_eq!(private.shared_app(), Some("Mail"));
    }

    #[test]
    fn private_mode_counts_from_the_edit_by_hand_and_until_it_is_no_longer_in_force() {
        let (open, private) = (Settings::default(), Settings { private_mode: true, ..Settings::default() });
        let in_force = InForce::new(open.clone());
        assert!(!in_force.is_behind(&open) && !in_force.is_private(&open) && !in_force.hides_history(&open));
        assert!(in_force.is_behind(&private) && in_force.is_private(&private) && in_force.hides_history(&private));
        assert!(in_force.hides_history(&Settings { keep_history: false, ..open.clone() }));
        assert_eq!(in_force.replace(&private), open);
        assert_eq!(in_force.get(), private);
        assert!(in_force.is_private(&open) && in_force.hides_history(&open), "the bar still says private");
    }

    #[test]
    fn private_mode_allows_an_agent_of_its_one_app_only_and_without_it_any_is_allowed() {
        let all = Settings::default();
        let share = |app: Option<&str>| Settings { private_mode: true, private_app: app.map(String::from), ..all.clone() };
        for (started_with, settings, allowed) in [
            (None, share(Some("Mail")), false),
            (None, share(None), false),
            (Some("Mail"), share(Some("Notes")), false),
            (Some("Mail"), share(None), false),
            (Some("Mail"), share(Some("Mail")), true),
            (Some("Mail"), all.clone(), true),
            (None, all.clone(), true),
        ] {
            assert_eq!(settings.allows(started_with), allowed, "{started_with:?} with {:?}", settings.shared_app());
        }
    }

    #[test]
    fn a_change_the_bridge_reads_at_start_restarts_it_and_others_do_not() {
        let before = Settings::default();
        let changed = [
            Settings {
                confirm_risky: false,
                ..before.clone()
            },
            Settings {
                confirm_all: true,
                ..before.clone()
            },
            Settings {
                pause_on_input: false,
                ..before.clone()
            },
            Settings {
                private_mode: true,
                ..before.clone()
            },
        ];
        for after in &changed {
            assert!(before.restarts_bridge(after), "{after:?}");
        }
        let unpicked = Settings {
            private_mode: true,
            ..before.clone()
        };
        let picked = Settings {
            private_app: Some("Mail".into()),
            ..unpicked.clone()
        };
        assert!(unpicked.restarts_bridge(&picked));
        let unread = [
            // It goes with each task.
            Settings {
                mode: OverlayMode::Dry,
                ..before.clone()
            },
            Settings {
                private_app: Some("Mail".into()),
                ..before.clone()
            },
            // The core reads these itself.
            Settings {
                ui_language: UiLanguage::English,
                mcp_enabled: false,
                keep_history: false,
                ..before.clone()
            },
        ];
        for after in &unread {
            assert!(!before.restarts_bridge(after), "{after:?}");
        }
    }

    #[test]
    fn the_picked_app_is_saved_and_loaded_back() {
        let (_dir, store) = store();
        let settings = Settings {
            private_mode: true,
            private_app: Some("Mail".into()),
            ..Settings::default()
        };
        store.save(&settings).unwrap();
        assert_eq!(store.load(), settings);
        let json = serde_json::to_value(Settings::default()).unwrap();
        assert_eq!(json["privateApp"], serde_json::Value::Null);
    }
}
