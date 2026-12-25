//! Tauri wiring: windows, tray, global shortcuts and the commands the web views call.
//! Decisions live in the tested modules; this file only connects them to the OS.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use tauri::menu::{Menu, MenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, RunEvent, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::agent::{bridge_dir, Agent};
use crate::backend::{Invocation, PRIVATE_APP};
use crate::bar_spot::SpotFile;
use crate::callers::{self, Callers};
use crate::esc_esc::EscEsc;
use crate::live_task::LiveTask;
use crate::focus::{system_focus, SystemFocus};
use crate::hands::{self, Hands, Received};
use crate::history::{History, HistoryEntry};
use crate::key_hold::{self, KeyLine};
use crate::layout::{
    area_of, bar_origin, bar_room, clamp_size, dragged, first_stop, moved_to, popover_origin, spot_of, spot_origin,
    Area, Drag, Placement, Spot, ToldRoom,
};
use crate::login_item;
use crate::one_copy::{self, Ask, Asks, Running, Start};
use crate::permissions::{self, Permissions};
use crate::remote::{self, BarInbox, RemoteAction, RemoteHub, Reply};
use crate::ring::{self, Marks, Ring};
use crate::running_apps;
use crate::settings::{Appearance, FileStore, InForce, OverlayMode, Settings, SettingsStore, UiLanguage};
use crate::shortcuts::{self, Platform};

const BAR: &str = "bar";
const INK: &str = "ink";
const SETTINGS: &str = "settings";
const WELCOME: &str = "welcome";
const ESCAPE: &str = "Escape";

struct Core {
    agent: Arc<Agent>,
    /// Commands for the bridge, handed to one worker thread so the UI never waits and order is kept.
    commands: Mutex<mpsc::Sender<String>>,
    /// Whether a task runs, so Esc should be held as a global shortcut.
    escape_on: AtomicBool,
    /// Whether a step of the agent is pressing keys, so Esc is let go until it is over.
    agent_keys: AtomicBool,
    /// Whether an area agreement holds Esc as its stop key.
    hands_esc: AtomicBool,
    /// The area agreement, while the bar lets the agent's clicks through. Used on the main thread only.
    hands: Mutex<Hands>,
    store: FileStore,
    live: Mutex<LiveTask>,
    /// `catch_up` brings an edit of the file by hand into force.
    in_force: InForce,
    history: History,
    focus: Mutex<SystemFocus>,
    esc: Mutex<EscEsc>,
    /// Shortcut id to action name.
    bound: Mutex<HashMap<u32, String>>,
    /// Present while other agents may connect (Settings → Privacy and safety).
    remote: Mutex<Option<RemoteHub>>,
    /// Another agent's request to start a task, while the overlay has yet to take it up.
    pending_remote: remote::Waiting<Reply>,
    /// Another agent's request to set the mode, while the overlay has yet to answer it.
    pending_mode: remote::Waiting<Reply>,
    /// The agent the running task is tied to.
    callers: Mutex<Callers>,
    /// Other agents' requests for the bar's page, held until the page listens for them.
    bar_inbox: Mutex<BarInbox>,
    /// Step id to the client that sent the step, until the bridge answers it.
    pending_steps: Mutex<HashMap<String, Reply>>,
    mcp_file: PathBuf,
    /// Where the bar was last put and the scale of that screen, so an unchanged size never touches the window.
    placed: Mutex<Option<(Placement, f64)>>,
    told_room: Mutex<ToldRoom>,
    /// Where the person dragged the bar; none puts it in its default place.
    spot: Mutex<Option<Spot>>,
    /// The current drag, while one is under way.
    drag_from: Mutex<Option<Drag>>,
    spot_file: SpotFile,
    /// The edge ring and whether the guide ink is up, as last asked by the overlay. Used on the main thread only.
    marks: Mutex<Marks>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Milliseconds since the app's first call, on a clock that setting the time cannot move.
fn clock_ms() -> u64 {
    static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64
}

/// The overlay stays out of screenshots, so the agent never sees itself; `DASTYOR_RECORDING` turns that off while the
/// overlay itself is being recorded.
fn hidden_from_capture() -> bool {
    std::env::var_os("DASTYOR_RECORDING").is_none()
}

/// Whether the scripted demo agent runs, which clicks nothing: started with `--demo` or `DASTYOR_FAKE=1`.
fn demo_forced() -> bool {
    asks_for_demo(std::env::var("DASTYOR_FAKE").ok().as_deref(), std::env::args_os().skip(1))
}

fn asks_for_demo(variable: Option<&str>, mut arguments: impl Iterator<Item = std::ffi::OsString>) -> bool {
    variable == Some("1") || arguments.any(|argument| argument == "--demo")
}

/// How to start the bridge for `settings`; `fake` starts the scripted demo agent (`--fake`).
fn invocation_for(settings: &Settings, dir: &std::path::Path, fake: bool, windows: bool) -> Invocation {
    let mut invocation = Invocation::bridge(dir, fake, windows);
    if !settings.confirm_risky {
        invocation.args.push("--no-confirm".into());
    }
    if settings.confirm_all {
        invocation.args.push("--confirm-all".into());
    }
    if let Some(app) = settings.shared_app() {
        invocation.args.extend([PRIVATE_APP.into(), app.into()]);
    }
    let pause = if settings.pause_on_input { "1" } else { "0" };
    for (name, value) in [("DASTYOR_PAUSE_ON_INPUT", pause), ("DASTYOR_BAR", "1"), ("PYTHONUNBUFFERED", "1")] {
        invocation.env.push((name.into(), value.into()));
    }
    invocation
}

fn bridge_invocation(app: &AppHandle) -> Invocation {
    let settings = app.state::<Core>().in_force.get();
    invocation_for(&settings, &bridge_dir(app.path().resource_dir().ok()), demo_forced(), cfg!(windows))
}

/// Starts the bridge ahead of the first command, off the main thread.
// ponytail: after a settings change during a task, the new bridge starts with the next command, not at the task's end
fn start_bridge(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || app.state::<Core>().agent.start());
}

fn window(app: &AppHandle, label: &str) -> Option<WebviewWindow> {
    app.get_webview_window(label)
}

/// A monitor's work area in logical pixels. On macOS and Linux those are the desktop's coordinates too; on Windows the
/// desktop counts in physical pixels.
fn logical_work_area(monitor: &tauri::Monitor) -> Area {
    let scale = monitor.scale_factor();
    let rect = monitor.work_area();
    Area {
        x: rect.position.x as f64 / scale,
        y: rect.position.y as f64 / scale,
        w: rect.size.width as f64 / scale,
        h: rect.size.height as f64 / scale,
        scale: desktop_scale(scale),
    }
}

/// The desktop's units in a logical pixel of a screen or window with this scale factor.
fn desktop_scale(scale: f64) -> f64 {
    if cfg!(windows) {
        scale
    } else {
        1.0
    }
}

fn work_area(win: &WebviewWindow) -> Option<(Area, f64)> {
    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())?;
    Some((logical_work_area(&monitor), monitor.scale_factor()))
}

fn work_areas(win: &WebviewWindow) -> Vec<Area> {
    win.available_monitors()
        .map(|monitors| monitors.iter().map(logical_work_area).collect())
        .unwrap_or_default()
}

fn cover_screen(win: &Window) {
    if let Some(monitor) = win.primary_monitor().ok().flatten() {
        let _ = win.set_position(*monitor.position());
        let _ = win.set_size(*monitor.size());
    }
}

// ---- commands -------------------------------------------------------------

#[tauri::command]
fn send_command(app: AppHandle, core: tauri::State<'_, Core>, line: String) {
    // Every task is one another agent asked for. The overlay starts it while that agent's request waits, and names the
    // request's id. A start that names none, or one no longer waited for, is not made, and the overlay hears so.
    let (line, asked) = remote::without_request(line);
    let reply = match remote::asker(&line, asked.as_deref(), &core.pending_remote, Instant::now()) {
        remote::Asker::NoStart => None,
        remote::Asker::Agent(reply) => Some(reply),
        remote::Asker::Lapsed(to_overlay) => {
            eprintln!("Dastyor: did not start another agent's task: its request was no longer waited for");
            let _ = app.emit_to(BAR, "agent-event", to_overlay);
            return;
        }
    };
    let Some(command) = hands::from_webview(&line, reply, &core.live, clock_ms(), &hands_on_main(&app)) else {
        eprintln!("Dastyor: dropped a line from the overlay's page: not one it may send, or a stop already sent");
        return;
    };
    core.history.begun(&command.line, core.in_force.is_private(&core.store.load()));
    if let (Some((task, _)), Some(hub)) = (&command.remote, core.remote.lock().unwrap().as_ref()) {
        hub.started(task);
    }
    // The person's own mode may be stricter than the one asked for: the agent hears the one that counts.
    let accepted = command.remote.as_ref().map(|(task, _)| remote::accepted(task, &command.line));
    let _ = core.commands.lock().unwrap().send(command.line);
    if let (Some((task, reply)), Some(accepted)) = (command.remote, accepted) {
        reply.send(&accepted);
        core.callers.lock().unwrap().began(&task, reply.caller);
        end_left_task(&core); // the agent may be gone by now
    }
}

/// Hands on what other agents ask for, but for their leaving, which ends the task of the one that left.
fn with_callers<F>(app: &AppHandle, next: F) -> impl Fn(RemoteAction, Reply) + Send + Sync
where
    F: Fn(RemoteAction, Reply) + Send + Sync,
{
    let app = app.clone();
    move |action, reply| {
        if let Some(action) = callers::note_leaving(action, &reply, || end_left_task(&app.state::<Core>())) {
            next(action, reply);
        }
    }
}

fn end_left_task(core: &Core) {
    let mut callers = core.callers.lock().unwrap();
    let stop = callers.ending(&mut core.live.lock().unwrap(), clock_ms());
    if let Some(stop) = stop {
        let _ = core.commands.lock().unwrap().send(stop);
    }
}

/// The overlay did not take up another agent's task (it was still showing one): that agent hears so now.
#[tauri::command]
fn remote_declined(core: tauri::State<'_, Core>, request: String) {
    if let Some(reply) = core.pending_remote.take(&request, Instant::now()) {
        reply.send(&remote::rejected(remote::NOT_TAKEN));
    }
}

/// The overlay took the mode another agent asked for, or says why it keeps its own: that agent hears so now.
#[tauri::command]
fn remote_mode_answered(core: tauri::State<'_, Core>, request: String, refusal: Option<String>) {
    if let Some(reply) = core.pending_mode.take(&request, Instant::now()) {
        reply.send(&remote::mode_answer(refusal.as_deref()));
    }
}

/// Where the person dragged the bar. The popover hangs from the tray icon, so a spot dragged in another style does not
/// apply to it.
fn bar_spot(core: &Core) -> Option<Spot> {
    match core.store.load().appearance {
        Appearance::Popover => None,
        _ => *core.spot.lock().unwrap(),
    }
}

/// The work area the bar goes to.
fn bar_area(bar: &WebviewWindow, spot: Option<Spot>) -> Option<Area> {
    spot.and_then(|spot| area_of(spot, &work_areas(bar)))
        .or_else(|| work_area(bar).map(|(area, _)| area))
}

/// Tells the bar's page how much room its screen has, when that changed: the window is cut to it.
fn tell_room(app: &AppHandle) {
    let Some(bar) = window(app, BAR) else { return };
    let core = app.state::<Core>();
    let Some(room) = bar_area(&bar, bar_spot(&core)).map(bar_room) else {
        return;
    };
    let news = core.told_room.lock().unwrap().news(room);
    if let Some(room) = news {
        let _ = app.emit_to(BAR, "bar-room", room);
    }
}

/// Sizes and places the bar; returns the most room it has there.
#[tauri::command]
fn place_bar(app: AppHandle, width: f64, height: f64) -> Option<(f64, f64)> {
    let bar = window(&app, BAR)?;
    let core = app.state::<Core>();
    let appearance = core.store.load().appearance;
    let spot = bar_spot(&core);
    let tray = (appearance == Appearance::Popover).then(|| tray_icon_area(&app, &bar)).flatten();
    let area = tray.map(|(_, work)| work).or_else(|| bar_area(&bar, spot))?;
    let (w, h) = clamp_size(area, width.ceil(), height.ceil());
    let (x, y) = match (appearance, spot) {
        (Appearance::Popover, _) => match tray {
            Some((icon, _)) => popover_origin(icon, area, w, h),
            None => bar_origin(area, w),
        },
        (_, Some(spot)) => spot_origin(spot, area, w, h),
        (_, None) => bar_origin(area, w),
    };
    move_bar(&bar, &core, (x, y, w, h), area);
    let room = bar_room(area);
    core.told_room.lock().unwrap().news(room); // the page reads it from this answer
    Some(room)
}

fn move_bar(bar: &WebviewWindow, core: &Core, next: Placement, area: Area) {
    let mut last = core.placed.lock().unwrap();
    let Some(moved) = moved_to(*last, next, area) else { return };
    *last = Some(moved);
    let (x, y, w, h) = next;
    if std::env::var_os("DASTYOR_TRACE_LAYOUT").is_some() {
        eprintln!("Dastyor layout: place_bar {w}x{h} at {x},{y}");
    }
    let window_scale = bar.scale_factor().map_or(area.scale, desktop_scale);
    if let Some((x, y)) = first_stop(area, window_scale) {
        let _ = bar.set_position(desktop_position(area, x, y));
    }
    let _ = bar.set_size(LogicalSize::new(w, h));
    let _ = bar.set_position(desktop_position(area, x, y));
}

/// Where a window goes for a point of `area`. Tauri turns a logical position into pixels by the scale of the screen the
/// window comes from, so on Windows it gets physical ones.
fn desktop_position(area: Area, x: f64, y: f64) -> tauri::Position {
    let (x, y) = area.on_desktop(x, y);
    if cfg!(windows) {
        PhysicalPosition::new(x, y).into()
    } else {
        LogicalPosition::new(x, y).into()
    }
}

/// The pointer in the desktop's coordinates, where the system tells.
fn pointer(app: &AppHandle) -> Option<(f64, f64)> {
    app.cursor_position().ok().map(|at| (at.x, at.y))
}

#[tauri::command]
fn begin_bar_drag(app: AppHandle, core: tauri::State<'_, Core>) {
    let placed = *core.placed.lock().unwrap();
    let drag = placed.map(|(at, scale)| Drag { from: spot_of(at, scale), pointer: pointer(&app) });
    *core.drag_from.lock().unwrap() = drag;
}

/// Moves the bar by the pointer's offset from where the drag began.
#[tauri::command]
fn drag_bar(app: AppHandle, dx: f64, dy: f64) {
    let Some(bar) = window(&app, BAR) else { return };
    let core = app.state::<Core>();
    // The style can switch to the popover mid-drag; the popover stays under the tray icon.
    if core.store.load().appearance == Appearance::Popover {
        return;
    }
    let drag = *core.drag_from.lock().unwrap();
    let placed = *core.placed.lock().unwrap();
    let (Some(drag), Some(((_, _, w, h), _))) = (drag, placed) else {
        return;
    };
    let areas = work_areas(&bar);
    let (dx, dy) = drag.travelled((dx, dy), pointer(&app), &areas);
    let spot = dragged(drag.from, dx, dy, &areas, w, h);
    *core.spot.lock().unwrap() = Some(spot);
    if let Some(area) = area_of(spot, &areas) {
        let (x, y) = spot_origin(spot, area, w, h);
        move_bar(&bar, &core, (x, y, w, h), area);
    }
}

#[tauri::command]
fn end_bar_drag(core: tauri::State<'_, Core>) {
    if core.drag_from.lock().unwrap().take().is_none() {
        return;
    }
    save_spot(&core.spot_file, &core.spot);
}

/// Sends the bar back to its default place, now and after a restart.
#[tauri::command]
fn reset_bar_spot(app: AppHandle) {
    let core = app.state::<Core>();
    *core.spot.lock().unwrap() = None;
    save_spot(&core.spot_file, &core.spot);
    place_again(&app);
}

/// Places the bar again at its current size, after something other than its size changed where it goes.
fn place_again(app: &AppHandle) {
    let placed = *app.state::<Core>().placed.lock().unwrap();
    if let Some(((_, _, w, h), _)) = placed {
        place_bar(app.clone(), w, h);
    }
}

fn save_spot(file: &SpotFile, spot: &Mutex<Option<Spot>>) {
    let spot = *spot.lock().unwrap();
    if let Err(error) = file.save(spot) {
        eprintln!("Dastyor: could not save where a window was dragged: {error}");
    }
}

fn saved_spot(file: &SpotFile) -> Option<Spot> {
    file.load().unwrap_or_else(|error| {
        eprintln!("Dastyor: ignoring a saved window spot: {error}");
        None
    })
}

/// Only take_focus should activate the bar. A passive update must leave typing in the user's app.
fn show_passively(win: &WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindowAsync, SW_SHOWNOACTIVATE};
        // SAFETY: this is the live Tauri window handle. A closed window makes the call fail.
        unsafe { ShowWindowAsync(hwnd.0 as _, SW_SHOWNOACTIVATE) };
        return;
    }
    let _ = win.show();
}

#[tauri::command]
fn show_bar(app: AppHandle) {
    tell_room(&app); // the screens may have changed while it was hidden
    if let Some(bar) = window(&app, BAR) {
        show_passively(&bar);
    }
}

/// The bar's page listens for other agents' requests: those held for it go now, and the rest as they come. A start
/// held too long is turned down, not sent: its client stopped waiting. One still waited for is checked again, as on
/// its arrival: the app may have become busy, or Private mode been turned on, while it was held.
#[tauri::command]
fn bar_listening(app: AppHandle, core: tauri::State<'_, Core>) {
    show_live_task(&app, &core);
    let now = Instant::now();
    let mut inbox = core.bar_inbox.lock().unwrap();
    let (fresh, old) = inbox.listening(now);
    turn_down(&core, old);
    for held in fresh {
        if let Some(id) = &held.start {
            let settings = core.in_force.get();
            if let Some(line) = remote::rejection(core.agent.is_busy(), settings.shared_app()) {
                if let Some(reply) = core.pending_remote.take(id, now) {
                    reply.send(&line);
                }
                continue;
            }
        }
        let _ = app.emit_to(BAR, "remote", held.request);
    }
    if inbox.open_was_asked() {
        let _ = app.emit_to(BAR, "open-bar", ());
    }
}

/// A page loaded in the middle of a task gets that task, before any event that follows, and Esc is held as that needs:
/// the page before it may have left it held for a task that is over.
fn show_live_task(app: &AppHandle, core: &Core) {
    core.escape_on.store(core.live.lock().unwrap().runs(), Ordering::SeqCst);
    sync_escape(app);
    let handle = app.clone();
    // From its own thread the task joins the queue that the bridge's lines go through. Sent from the main thread it would
    // pass the lines that wait there, and the page would get those steps twice.
    std::thread::spawn(move || {
        let core = handle.state::<Core>();
        let live = core.live.lock().unwrap();
        if let Some(task) = live.picked_up(clock_ms()) {
            let _ = handle.emit_to(BAR, "live-task", task);
        }
    });
}

/// Turns down the starts with these ids that still wait: the overlay will not see them.
fn turn_down(core: &Core, starts: Vec<String>) {
    for id in starts {
        if let Some(reply) = core.pending_remote.take(&id, Instant::now()) {
            reply.send(&remote::rejected(remote::NOT_TAKEN));
        }
    }
}

/// Opens the bar for the person who started the app again, as its shortcut does. An open bar stays open.
fn open_bar(app: &AppHandle) {
    let core = app.state::<Core>();
    // Sent while the lock is held, so the page cannot begin to listen in between.
    let mut inbox = core.bar_inbox.lock().unwrap();
    if inbox.open() {
        let _ = app.emit_to(BAR, "open-bar", ());
    } else {
        show_bar_for_held_request(app);
    }
}

/// A request is held because the bar's page has not run yet. On Linux it runs only once the window is first
/// shown: show it now, as the page itself would for the request (`show_bar`, no focus), so the page runs and takes the
/// request. Elsewhere a hidden window's page runs anyway and shows the bar itself.
fn show_bar_for_held_request(app: &AppHandle) {
    if !cfg!(target_os = "linux") {
        return;
    }
    match window(app, BAR) {
        Some(bar) => {
            if let Err(error) = bar.show() {
                eprintln!("Dastyor: could not show the bar for a request: {error}");
            }
        }
        None => eprintln!("Dastyor: no bar window for a request"),
    }
}

#[tauri::command]
fn hide_bar(app: AppHandle) {
    if let Some(bar) = window(&app, BAR) {
        let _ = bar.hide();
    }
}

#[tauri::command]
fn take_focus(app: AppHandle, core: tauri::State<'_, Core>) {
    catch_up(&app, &core);
    core.focus.lock().unwrap().remember();
    if let Some(bar) = window(&app, BAR) {
        let _ = bar.show();
        let _ = bar.set_focus();
    }
}

#[tauri::command]
fn return_focus(core: tauri::State<'_, Core>) {
    core.focus.lock().unwrap().restore();
}

#[tauri::command]
fn set_escape(app: AppHandle, on: bool) {
    let core = app.state::<Core>();
    core.escape_on.store(on, Ordering::SeqCst);
    if on {
        core.esc.lock().unwrap().reset();
    }
    sync_escape(&app);
}

/// Whether Esc should be held: for an area agreement always, for a running task unless a step presses keys.
fn esc_wanted(core: &Core) -> bool {
    key_hold::esc_wanted(
        core.escape_on.load(Ordering::SeqCst),
        core.hands_esc.load(Ordering::SeqCst),
        core.agent_keys.load(Ordering::SeqCst),
    )
}

/// Holds Esc or lets it go, as the task and the agent's current step need.
fn sync_escape(app: &AppHandle) {
    if esc_wanted(&app.state::<Core>()) {
        register_escape(app);
    } else if let Ok(shortcut) = ESCAPE.parse::<Shortcut>() {
        let _ = app.global_shortcut().unregister(shortcut);
    }
}

/// The bar window and the Esc shortcut, as the area agreement uses them.
struct HandsHost<'a>(&'a AppHandle);

impl hands::Host for HandsHost<'_> {
    fn hold_esc(&mut self) -> Result<(), String> {
        let core = self.0.state::<Core>();
        if core.agent_keys.load(Ordering::SeqCst) {
            return Err("a step is pressing keys".into());
        }
        let shortcut = ESCAPE.parse::<Shortcut>().map_err(|e| e.to_string())?;
        let registry = self.0.global_shortcut();
        if !registry.is_registered(shortcut) {
            registry.register(shortcut).map_err(|e| e.to_string())?;
        }
        core.bound.lock().unwrap().insert(shortcut.id(), "escape".into());
        core.hands_esc.store(true, Ordering::SeqCst);
        Ok(())
    }

    fn release_esc(&mut self) -> Result<(), String> {
        let core = self.0.state::<Core>();
        core.hands_esc.store(false, Ordering::SeqCst);
        if esc_wanted(&core) {
            return Ok(());
        }
        let shortcut = ESCAPE.parse::<Shortcut>().map_err(|e| e.to_string())?;
        let registry = self.0.global_shortcut();
        if registry.is_registered(shortcut) {
            registry.unregister(shortcut).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn show(&mut self, line: &str) -> Result<(), String> {
        self.0.emit_to(BAR, "agent-event", line).map_err(|e| e.to_string())
    }

    // ponytail: Tauri only queues this for the event loop, so an error here means the queue is gone; on Windows and
    // Linux the call has not been tried on a real window. On Linux tao makes the change a moment after this returns, and
    // leaves a corner pixel that takes clicks.
    fn click_through(&mut self, on: bool) -> Result<(), String> {
        let bar = window(self.0, BAR).ok_or("the bar window is missing")?;
        bar.set_ignore_cursor_events(on).map_err(|e| e.to_string())
    }

    fn send(&mut self, line: &str) {
        let core = self.0.state::<Core>();
        if core.live.lock().unwrap().sent(line, clock_ms()) {
            let _ = core.commands.lock().unwrap().send(line.to_string());
        }
    }

    fn log(&mut self, message: &str) {
        eprintln!("Dastyor: {message}");
    }

    fn clock_ms(&mut self) -> u64 {
        clock_ms()
    }

    fn put_back_at(&mut self, at_ms: u64) {
        let handle = self.0.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(at_ms.saturating_sub(clock_ms())));
            on_main_with_hands(&handle, |hands, host| hands.tick(host));
        });
    }
}

/// Runs `act` on the area agreement. Only on the main thread, where window and shortcut changes happen: the
/// shortcut calls wait for the main thread, so holding the lock anywhere else could deadlock.
fn with_hands<T>(app: &AppHandle, act: impl FnOnce(&mut Hands, &mut HandsHost<'_>) -> T) -> T {
    let core = app.state::<Core>();
    let mut hands = core.hands.lock().unwrap();
    act(&mut hands, &mut HandsHost(app))
}

/// `on_main_with_hands` as `hands::OnMain`, for the wiring that lives in `hands`.
fn hands_on_main(app: &AppHandle) -> hands::OnMain {
    let handle = app.clone();
    Arc::new(move |act| on_main_with_hands(&handle, move |hands, host| act(hands, host)))
}

/// Runs `act` on the area agreement on the main thread, from any thread.
fn on_main_with_hands(app: &AppHandle, act: impl FnOnce(&mut Hands, &mut HandsHost<'_>) + Send + 'static) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || with_hands(&handle, act)) {
        eprintln!("Dastyor: could not reach the main thread for the area agreement: {error}");
    }
}

/// Handles the bridge's lines about Esc. True when the line is for the core alone.
fn handle_key_line(app: &AppHandle, line: &str) -> bool {
    let core = app.state::<Core>();
    match key_hold::read(line) {
        KeyLine::Hold(task) => {
            core.agent_keys.store(true, Ordering::SeqCst);
            let handle = app.clone();
            // Shortcuts are changed on the main thread; the bridge is told only once Esc is free. While an area
            // agreement holds, Esc stays the stop key and the bridge is not told it is free.
            let _ = app.run_on_main_thread(move || {
                sync_escape(&handle);
                with_hands(&handle, |hands, host| hands.keys_let_go(&task, host));
            });
            true
        }
        seen @ (KeyLine::Free | KeyLine::Ended) => {
            if core.agent_keys.swap(false, Ordering::SeqCst) {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    handle.state::<Core>().esc.lock().unwrap().reset();
                    sync_escape(&handle);
                });
            }
            seen == KeyLine::Free
        }
        KeyLine::Other => false,
    }
}

fn register_escape(app: &AppHandle) {
    let Ok(shortcut) = ESCAPE.parse::<Shortcut>() else {
        return;
    };
    let _ = app.global_shortcut().register(shortcut);
    app.state::<Core>()
        .bound
        .lock()
        .unwrap()
        .insert(shortcut.id(), "escape".into());
}

#[tauri::command]
fn forward_state(app: AppHandle, state: serde_json::Value) {
    let _ = app.emit_to(INK, "overlay-state", &state);
}

/// The overlay's marks: the edge ring while the agent acts, and the full-screen ink only while a guide shows a mark.
#[tauri::command]
fn set_marks(app: AppHandle, core: tauri::State<'_, Core>, marks: Marks) {
    let mut held = core.marks.lock().unwrap();
    let change = ring::change(*held, marks);
    *held = marks;
    drop(held);
    if let Some(next) = change.ring {
        show_ring(&app, next);
    }
    if let Some(wanted) = change.ink {
        if let Some(ink) = app.get_webview_window(INK) {
            let ink = ink.as_ref().window();
            let _ = if wanted && see_through(&ink) { show_ink(&ink) } else { ink.hide() };
        }
    }
}

#[tauri::command]
fn get_settings(app: AppHandle, core: tauri::State<'_, Core>) -> Settings {
    catch_up(&app, &core)
}

/// Puts an edit of the settings file by hand into effect, for the bar, the windows and the agent at once. Asked as the
/// bar or a window opens.
fn catch_up(app: &AppHandle, core: &Core) -> Settings {
    let settings = core.store.load();
    if core.in_force.is_behind(&settings) {
        put_into_effect(app, core, &settings);
    }
    settings
}

/// `remote::judged` on the main thread, which the thread of another agent's request waits for: the bar hears of an edit
/// by hand before that request.
fn judge_on_main(app: &AppHandle) -> Option<String> {
    let (answer, judged) = mpsc::channel();
    let handle = app.clone();
    let queued = app.run_on_main_thread(move || {
        let core = handle.state::<Core>();
        let shared = || catch_up(&handle, &core).shared_app().map(String::from);
        let _ = answer.send(remote::judged(core.agent.is_busy(), shared));
    });
    if let Err(error) = queued {
        eprintln!("Dastyor: could not judge another agent's task: {error}");
    }
    // Without an answer the app is ending.
    judged.recv().unwrap_or_else(|_| Some(remote::rejected("busy")))
}

/// What the bar has yet to say about a settings file that could not be read; asked when the bar can show it.
#[tauri::command]
fn unread_settings(app: AppHandle, core: tauri::State<'_, Core>) -> Option<String> {
    catch_up(&app, &core);
    core.store.untold_problem().inspect(|problem| eprintln!("Dastyor: {problem}"))
}

#[tauri::command]
fn save_settings(app: AppHandle, core: tauri::State<'_, Core>, settings: Settings) -> Result<(), String> {
    let settings = settings.from_window(&core.store.load());
    keep_settings(app, core, settings)
}

/// Saves the settings and puts what changed into effect.
fn keep_settings(app: AppHandle, core: tauri::State<'_, Core>, settings: Settings) -> Result<(), String> {
    let clashes = shortcuts::find_clashes(&shortcuts::resolve(Platform::current(), &settings.shortcuts));
    if let Some(clash) = clashes.first() {
        return Err(format!("{} is used by {}", clash.keys, clash.actions.join(" and ")));
    }
    core.store.save(&settings).map_err(|e| e.to_string())?;
    put_into_effect(&app, &core, &settings);
    Ok(())
}

/// Brings everything from the settings in force to these, and tells every window.
fn put_into_effect(app: &AppHandle, core: &Core, settings: &Settings) {
    let (before, ended) = core.agent.adopt(&core.in_force, settings);
    if ended {
        // Its steps get no answer any more: whoever sent them heard that the task failed.
        core.pending_steps.lock().unwrap().clear();
    }
    if before.restarts_bridge(settings) {
        start_bridge(app);
    }
    apply_look(app, &before, settings);
    if before.mcp_enabled != settings.mcp_enabled {
        set_remote(app, settings.mcp_enabled);
    }
    if before.ui_language != settings.ui_language {
        change_language(app, settings.ui_language);
    }
    if before.shortcuts != settings.shortcuts {
        bind_shortcuts(app, settings);
    }
    let _ = app.emit("settings-changed", settings);
}

#[tauri::command]
fn get_bindings(core: tauri::State<'_, Core>) -> shortcuts::Bindings {
    shortcuts::resolve(Platform::current(), &core.store.load().shortcuts)
}

#[tauri::command]
fn is_forced_demo() -> bool {
    demo_forced()
}

#[tauri::command]
fn platform() -> &'static str {
    Platform::current().name()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewEntry {
    task: String,
    request: String,
    mode: String,
    outcome: String,
    summary: String,
    steps: u32,
    #[serde(default)]
    duration_ms: Option<u64>,
}

#[tauri::command]
fn record_history(core: tauri::State<'_, Core>, entry: NewEntry) {
    let settings = core.store.load();
    if core.in_force.hides_history(&settings) {
        return;
    }
    let ended = HistoryEntry {
        at_ms: now_ms(),
        request: entry.request,
        mode: entry.mode,
        outcome: entry.outcome,
        summary: entry.summary,
        steps: entry.steps,
        duration_ms: entry.duration_ms,
    };
    let _ = core.history.record(&entry.task, &ended);
}

#[tauri::command]
fn list_history(core: tauri::State<'_, Core>) -> Vec<HistoryEntry> {
    core.history.list(200)
}

#[tauri::command]
fn clear_history(core: tauri::State<'_, Core>) -> Result<(), String> {
    core.history.clear().map_err(|e| e.to_string())
}

/// Keeps the mode the person picked in the overlay, for the next start.
#[tauri::command]
fn keep_mode(app: AppHandle, core: tauri::State<'_, Core>, mode: OverlayMode) -> Result<(), String> {
    let settings = Settings { mode, ..core.store.load() };
    keep_settings(app, core, settings)
}

fn may_check_setup(window: &str) -> bool {
    matches!(window, SETTINGS | WELCOME)
}

/// What `--doctor` reports, for Settings and the welcome window. Async: it starts the helper and the bridge's Python.
#[tauri::command]
async fn check_setup(app: AppHandle, window: WebviewWindow) -> Result<Vec<crate::doctor::Line>, String> {
    if !may_check_setup(window.label()) {
        return Err("Only the settings and the welcome window can check the setup.".into());
    }
    let dir = bridge_dir(app.path().resource_dir().ok());
    tauri::async_runtime::spawn_blocking(move || crate::doctor::inspect(&dir))
        .await
        .map_err(|_| "Setup check failed. Try again.".to_string())
}

/// Whether the system has Dastyor's login item switched on. The system is the only place that holds it.
#[tauri::command]
fn start_at_login(app: AppHandle) -> Result<bool, String> {
    login_item::for_app(&app)?
        .is_enabled()
        .map_err(|error| error.to_string())
}

/// Adds or removes Dastyor's login item. The item passes no argument: a start at login is an ordinary start.
#[tauri::command]
fn set_start_at_login(app: AppHandle, on: bool) -> Result<(), String> {
    let item = login_item::for_app(&app)?;
    let done = if on { item.enable() } else { item.disable() };
    done.map_err(|error| error.to_string())
}

/// Async: listing starts the helper, which takes a moment.
#[tauri::command]
async fn list_running_apps(app: AppHandle) -> Result<Vec<String>, String> {
    running_apps::list(&bridge_dir(app.path().resource_dir().ok()))
}

/// Async: the check starts the helper, which takes a moment.
#[tauri::command]
async fn permission_status(app: AppHandle) -> Result<Permissions, String> {
    permissions::check(&bridge_dir(app.path().resource_dir().ok()))
}

#[tauri::command]
async fn open_permission_guide(app: AppHandle) -> Result<(), String> {
    permissions::request(&bridge_dir(app.path().resource_dir().ok()))
}

#[tauri::command]
async fn reset_permission(permission: permissions::Permission) -> Result<(), String> {
    permissions::reset(permission)
}

#[tauri::command]
fn close_welcome(app: AppHandle, open: Option<bool>) {
    if let Some(welcome) = window(&app, WELCOME) {
        let _ = welcome.close();
    }
    if open == Some(true) {
        open_bar(&app);
    }
}

/// Whether the welcome window should open: the agent is missing a permission, or the person has not seen the window's
/// instructions yet (Windows and Linux).
fn needs_welcome(app: &AppHandle) -> bool {
    let granted = || permissions::check(&bridge_dir(app.path().resource_dir().ok())).is_ok_and(|given| given.all());
    setup_is_needed(app.state::<Core>().store.load().setup_seen, cfg!(target_os = "macos"), granted)
}

fn setup_is_needed(seen: bool, mac: bool, granted: impl FnOnce() -> bool) -> bool {
    (!mac && !seen) || !granted()
}

fn show_welcome(app: &AppHandle) {
    if let Some(existing) = window(app, WELCOME) {
        let _ = existing.show();
        let _ = existing.set_focus();
        return;
    }
    let url = WebviewUrl::App("index.html?view=welcome".into());
    let shown = WebviewWindowBuilder::new(app, WELCOME, url)
        .title(words_in_use(app).welcome_title)
        .browser_accelerator_keys(RELOADS)
        .inner_size(520.0, 590.0)
        .resizable(false)
        .center()
        .build()
        .map(|w| w.set_focus());
    let core = app.state::<Core>();
    if !cfg!(target_os = "macos") && shown.is_ok() && !core.store.load().setup_seen {
        if let Err(error) = core.store.mark_setup_seen() {
            eprintln!("Dastyor: could not note that setup was shown: {error}");
        }
    }
}

/// The permissions a real task still misses.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
struct SetupGaps {
    accessibility: bool,
    screen: bool,
}

/// Only macOS asks for permissions, and the demo clicks nothing, so it needs none.
fn gaps(mac: bool, demo: bool, given: impl FnOnce() -> Permissions) -> SetupGaps {
    if !mac || demo {
        return SetupGaps::default();
    }
    let given = given();
    SetupGaps { accessibility: !given.accessibility, screen: !given.screen }
}

/// A check that could not run reports no gap: `check_setup` says why.
#[tauri::command]
async fn setup_gaps(app: AppHandle) -> SetupGaps {
    let dir = bridge_dir(app.path().resource_dir().ok());
    tauri::async_runtime::spawn_blocking(move || {
        gaps(cfg!(target_os = "macos"), demo_forced(), || permissions::check(&dir).unwrap_or(Permissions::ALL))
    })
    .await
    .unwrap_or_default()
}

/// Async: building a window from a sync command can deadlock on Windows.
#[tauri::command]
async fn open_welcome(app: AppHandle) {
    show_welcome(&app);
}

/// Async: building a window from a sync command can deadlock on Windows.
#[tauri::command]
async fn open_settings(app: AppHandle, pane: Option<String>) {
    show_settings(&app, pane.as_deref().unwrap_or(FIRST_PANE));
}

// ---- windows, tray, shortcuts ---------------------------------------------

/// The settings page shown when none is asked for.
const FIRST_PANE: &str = "appearance";

/// The core's own words, on the tray menu and the window titles.
struct Words {
    open: &'static str,
    settings: &'static str,
    permissions: &'static str,
    quit: &'static str,
    settings_title: &'static str,
    welcome_title: &'static str,
}

fn words(language: UiLanguage) -> Words {
    match language {
        UiLanguage::Uzbek => Words {
            open: "Dastyor'ni ochish",
            settings: "Sozlamalar…",
            permissions: "Ruxsatlar…",
            quit: "Dastyor'dan chiqish",
            settings_title: "Dastyor sozlamalari",
            welcome_title: "Dastyor'ga xush kelibsiz",
        },
        UiLanguage::English => Words {
            open: "Open Dastyor",
            settings: "Settings…",
            permissions: "Permissions…",
            quit: "Quit Dastyor",
            settings_title: "Dastyor Settings",
            welcome_title: "Welcome to Dastyor",
        },
    }
}

fn words_in_use(app: &AppHandle) -> Words {
    words(app.state::<Core>().store.load().ui_language)
}

/// Whether the browser's own keys, F5 and Ctrl+R among them, work in our windows on Windows: only while developing. A
/// page loaded again loses what it shows. `keepPage` (src/ui/keepPage.ts) does the same for the menu, on every system.
const RELOADS: bool = cfg!(debug_assertions);

fn show_settings(app: &AppHandle, pane: &str) {
    if let Some(existing) = window(app, SETTINGS) {
        let _ = existing.emit("show-pane", pane);
        let _ = existing.show();
        let _ = existing.set_focus();
        return;
    }
    let url = WebviewUrl::App(format!("index.html?view=settings&pane={pane}").into());
    let _ = WebviewWindowBuilder::new(app, SETTINGS, url)
        .title(words_in_use(app).settings_title)
        .browser_accelerator_keys(RELOADS)
        .inner_size(860.0, 620.0)
        .min_inner_size(720.0, 520.0)
        .build()
        .map(|w| w.set_focus());
}

/// Native glass behind the bar: vibrancy on macOS. It is square here; `round_corners` clips the whole window,
/// anti-aliased.
#[cfg(target_os = "macos")]
fn glass_effect() -> tauri::utils::config::WindowEffectsConfig {
    use tauri::window::{Effect, EffectState, EffectsBuilder};
    EffectsBuilder::new().effect(Effect::HudWindow).state(EffectState::Active).build()
}

fn build_overlay_windows(app: &AppHandle) -> tauri::Result<()> {
    let bar = WebviewWindowBuilder::new(app, BAR, WebviewUrl::App("index.html?view=bar".into()))
        .title("Dastyor")
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .visible_on_all_workspaces(true)
        // Kept out of screen captures, so the agent never sees the overlay in its screenshots.
        .content_protected(hidden_from_capture())
        .accept_first_mouse(true)
        .browser_accelerator_keys(RELOADS)
        .inner_size(600.0, 92.0);
    #[cfg(target_os = "macos")]
    let bar = bar.effects(glass_effect());
    // On Linux a window that is not resizable stays at least 200 pixels tall (GTK), as the edge ring's strips did:
    // the bar's pill (48 px while a task acts) kept a 200 px window, and its clear lower part lay over the window
    // being worked on. The bar has no frame to drag it larger.
    #[cfg(target_os = "linux")]
    let bar = bar.resizable(true);
    let bar = bar.build()?;
    round_corners(&bar);
    let told = app.clone();
    bar.on_window_event(move |event| {
        use tauri::WindowEvent::{Moved, ScaleFactorChanged};
        if matches!(event, Moved(_) | ScaleFactorChanged { .. }) {
            tell_room(&told);
        }
    });
    let ink = WebviewWindowBuilder::new(app, INK, WebviewUrl::App("index.html?view=ink".into()))
        .title("Dastyor ink")
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .focused(false)
        .focusable(false)
        .visible_on_all_workspaces(true)
        // Kept out of screen captures, so the agent never sees the overlay in its screenshots.
        .content_protected(hidden_from_capture())
        .visible(false)
        .build()?;
    let ink = ink.as_ref().window();
    above_the_dock(&ink);
    keep_click_through(&ink);
    follow_compositor(&ink);
    for side in ring::SIDES {
        let strip = tauri::window::WindowBuilder::new(app, side)
            .title("Dastyor ring")
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .focused(false)
            .focusable(false)
            .visible_on_all_workspaces(true)
            // Kept out of screen captures, so the agent never sees the overlay in its screenshots.
            .content_protected(hidden_from_capture())
            .visible(false);
        // On Linux a strip that is not resizable stays at least 200 pixels thick (GTK), and one built at the default
        // 800 by 600 is pushed inside the screen's edge when placed (ring::BUILT_PX).
        #[cfg(target_os = "linux")]
        let strip = strip.inner_size(ring::BUILT_PX, ring::BUILT_PX).resizable(true);
        let strip = strip.build()?;
        above_the_dock(&strip);
        keep_click_through(&strip);
    }
    Ok(())
}

/// Shows the four edge strips in the ring's colour, or hides them. A strip is a plain window with no web view.
fn show_ring(app: &AppHandle, next: Ring) {
    let strips: Vec<Window> = ring::SIDES.iter().filter_map(|side| app.get_window(side)).collect();
    let Some(color) = next.color() else {
        for strip in &strips {
            let _ = strip.hide();
        }
        return;
    };
    let Some(screen) = strips.first().and_then(|strip| strip.primary_monitor().ok().flatten()) else {
        return;
    };
    let (at, size) = (screen.position(), screen.size());
    let rects = ring::strips(at.x, at.y, size.width, size.height, screen.scale_factor());
    for (strip, rect) in strips.iter().zip(rects) {
        let _ = strip.set_background_color(Some(color.into()));
        if !strip.is_visible().unwrap_or(false) {
            let _ = show_click_through(strip);
        }
        // Placed once it is up: at this level, showing it moves it off the top of the screen.
        let _ = strip.set_position(PhysicalPosition::new(rect.x, rect.y));
        let _ = strip.set_size(PhysicalSize::new(rect.w, rect.h));
        opaque_layer(strip);
    }
}

/// Windows: click-through makes a window layered (WS_EX_LAYERED), and a layered window that was never given its
/// layer's opacity is not drawn at all: the strips were there, took no clicks, and showed nothing. They are solid.
#[cfg(windows)]
fn opaque_layer(win: &Window) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetLayeredWindowAttributes, LWA_ALPHA};
    if let Ok(hwnd) = win.hwnd() {
        // SAFETY: the handle is this live window's; the call only sets its layer's opacity.
        unsafe { SetLayeredWindowAttributes(hwnd.0 as _, 0, 255, LWA_ALPHA) };
    }
}

#[cfg(not(windows))]
fn opaque_layer(_win: &Window) {}

/// Shows a window that never takes the mouse.
fn show_click_through(win: &Window) -> tauri::Result<()> {
    #[cfg(not(target_os = "linux"))]
    win.set_ignore_cursor_events(true)?;
    win.show()?;
    // Shown first on Linux: tao panics on click-through for a window that is not shown yet (tao#1409).
    #[cfg(target_os = "linux")]
    {
        win.set_ignore_cursor_events(true)?;
        pass_every_click(win);
    }
    Ok(())
}

/// On top of tao's click-through, which is set first and stays if this fails: an empty input shape, so the X server
/// sends the window no click at all. tao's leaves the top-left pixel taking clicks (its "empty" shape is 1 by 1 px).
#[cfg(target_os = "linux")]
fn pass_every_click(win: &Window) {
    let again = win.clone();
    let queued = win.run_on_main_thread(move || {
        // At idle priority: after the show and tao's click-through, queued before this on the main loop, so that
        // neither runs after it (tao's would put its 1 by 1 px shape back).
        gtk::glib::idle_add_local_once(move || {
            use gtk::prelude::WidgetExt;
            match again.gtk_window().ok().and_then(|gtk| gtk.window()) {
                Some(window) => window.input_shape_combine_region(&gtk::cairo::Region::create(), 0, 0),
                None => eprintln!("Dastyor: {} has no X window to give an empty input shape", again.label()),
            }
        });
    });
    if let Err(error) = queued {
        eprintln!("Dastyor: could not give {} an empty input shape: {error}", win.label());
    }
}

fn show_ink(ink: &Window) -> tauri::Result<()> {
    show_click_through(ink)?;
    // Placed once it is up: at this level, showing it moves it off the top of the screen.
    cover_screen(ink);
    Ok(())
}

/// Openbox reads a click-through shape only when it changes after the window manager takes the window, which is
/// after `show` returns, so its frame would catch every click: set the shape again on the resize that follows.
#[cfg(target_os = "linux")]
fn keep_click_through(win: &Window) {
    let again = win.clone();
    win.on_window_event(move |event| {
        if let tauri::WindowEvent::Resized(_) = event {
            if again.is_visible().unwrap_or(false) {
                let _ = again.set_ignore_cursor_events(true);
                pass_every_click(&again);
            }
        }
    });
}

#[cfg(not(target_os = "linux"))]
fn keep_click_through(_win: &Window) {}

/// Without a compositor, X draws the see-through ink as a black screen over everything, so it stays hidden there.
#[cfg(target_os = "linux")]
fn see_through(ink: &Window) -> bool {
    use gtk::prelude::WidgetExt;
    ink.gtk_window()
        .is_ok_and(|window| window.screen().is_some_and(|screen| screen.is_composited()))
}

#[cfg(not(target_os = "linux"))]
fn see_through(_ink: &Window) -> bool {
    true
}

/// The compositor can stop or start while the app runs: the ink hides with it and comes back with it, if a guide
/// mark still wants it. The edge strips are solid, so they need no compositor.
#[cfg(target_os = "linux")]
fn follow_compositor(ink: &Window) {
    use gtk::prelude::WidgetExt;
    let Some(screen) = ink.gtk_window().ok().and_then(|window| window.screen()) else {
        return;
    };
    let ink = ink.clone();
    screen.connect_composited_changed(move |screen| {
        if screen.is_composited() && ink.state::<Core>().marks.lock().unwrap().ink {
            let _ = show_ink(&ink);
        } else {
            let _ = ink.hide();
        }
    });
}

#[cfg(not(target_os = "linux"))]
fn follow_compositor(_ink: &Window) {}

/// macOS window levels: the Dock draws at 20, so the ink must sit higher to mark a Dock icon.
const DOCK_LEVEL: isize = 20;
/// NSStatusWindowLevel: above the Dock, below menus and system alerts.
const INK_LEVEL: isize = 25;
/// NSPopUpMenuWindowLevel: menus must still open over the ink.
const POP_UP_MENU_LEVEL: isize = 101;
const _: () = assert!(INK_LEVEL > DOCK_LEVEL && INK_LEVEL < POP_UP_MENU_LEVEL);

/// Raises the ink and the edge strips above the Dock, so a guide circle around a Dock icon is not hidden under it.
#[cfg(target_os = "macos")]
fn above_the_dock(window: &Window) {
    let Ok(ns_window) = window.ns_window() else { return };
    let ns_window = ns_window.cast::<objc2::runtime::AnyObject>();
    if ns_window.is_null() {
        return;
    }
    // SAFETY: Tauri hands back this window's live NSWindow, and setup runs on the main thread.
    unsafe {
        let _: () = objc2::msg_send![ns_window, setLevel: INK_LEVEL];
    }
}

#[cfg(not(target_os = "macos"))]
fn above_the_dock(_window: &Window) {}

/// Matches `--radius` in glass.css, so the window's edge and the CSS border share one curve.
#[cfg(target_os = "macos")]
const BAR_RADIUS: f64 = 24.0;

/// Rounds the bar by clipping its content view's layer, which Core Animation anti-aliases at any scale.
#[cfg(target_os = "macos")]
fn round_corners(window: &WebviewWindow) {
    let Ok(ns_window) = window.ns_window() else { return };
    let ns_window = ns_window.cast::<objc2::runtime::AnyObject>();
    if ns_window.is_null() {
        return;
    }
    // SAFETY: Tauri hands back this window's live NSWindow, setup runs on the main thread, and a
    // window always has a content view.
    unsafe {
        let view: *mut objc2::runtime::AnyObject = objc2::msg_send![ns_window, contentView];
        clip_view(view);
    }
}

/// Makes the view layer-backed and clips it, and everything drawn inside it, to `BAR_RADIUS`.
///
/// # Safety
/// `view` must be a live NSView.
#[cfg(target_os = "macos")]
unsafe fn clip_view(view: *mut objc2::runtime::AnyObject) {
    let _: () = objc2::msg_send![view, setWantsLayer: true];
    let layer: *mut objc2::runtime::AnyObject = objc2::msg_send![view, layer];
    if layer.is_null() {
        return;
    }
    let _: () = objc2::msg_send![layer, setCornerRadius: BAR_RADIUS];
    let _: () = objc2::msg_send![layer, setMasksToBounds: true];
}

#[cfg(not(target_os = "macos"))]
fn round_corners(_window: &WebviewWindow) {}

/// Moves the bar when the new settings put it elsewhere.
fn apply_look(app: &AppHandle, before: &Settings, after: &Settings) {
    if before.moves_bar(after) {
        place_again(app);
    }
}

/// Where the tray icon is now, read from the system; none where it does not say (Linux).
fn tray_icon_area(app: &AppHandle, bar: &WebviewWindow) -> Option<(Area, Area)> {
    let rect = app.tray_by_id(TRAY)?.rect().ok().flatten()?;
    let (work, scale) = if cfg!(windows) {
        let pos = rect.position.to_physical::<f64>(bar.scale_factor().ok()?);
        let monitor = bar.monitor_from_point(pos.x, pos.y).ok().flatten()?;
        (logical_work_area(&monitor), monitor.scale_factor())
    } else {
        work_area(bar)?
    };
    let position = rect.position.to_logical::<f64>(scale);
    let size = rect.size.to_logical::<f64>(scale);
    if size.width <= 0.0 || size.height <= 0.0 {
        return None;
    }
    let icon = Area { x: position.x, y: position.y, w: size.width, h: size.height, scale };
    Some((icon, work))
}

/// The menu bar glyph: one colour, drawn as a template so macOS tints it for light and dark menu bars.
const TRAY_GLYPH: tauri::image::Image<'static> = tauri::include_image!("icons/tray-template.png");
/// The app icon, shown beside the name at the top of the tray menu.
const MENU_ICON: tauri::image::Image<'static> = tauri::include_image!("icons/32x32.png");

const TRAY: &str = "main";

fn tray_menu(app: &AppHandle, words: &Words) -> tauri::Result<Menu<tauri::Wry>> {
    MenuBuilder::new(app)
        .icon("about", "Dastyor", MENU_ICON)
        .separator()
        .text("open", words.open)
        .text("settings", words.settings)
        .text("welcome", words.permissions)
        .separator()
        .text("quit", words.quit)
        .build()
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let tray = TrayIconBuilder::with_id(TRAY)
        .menu(&tray_menu(app, &words_in_use(app))?)
        .tooltip("Dastyor")
        .show_menu_on_left_click(false);
    // macOS menu bars take a template glyph; Windows trays show the full-colour app icon.
    let tray = if cfg!(target_os = "macos") {
        tray.icon_templated(TRAY_GLYPH)
    } else {
        match app.default_window_icon() {
            Some(icon) => tray.icon(icon.clone()),
            None => tray,
        }
    };
    tray.on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = event
        {
            shortcut_fired(tray.app_handle(), "toggle");
        }
    })
    .on_menu_event(|app, event| match event.id.as_ref() {
        "open" | "about" => shortcut_fired(app, "toggle"),
        "settings" => show_settings(app, FIRST_PANE),
        "welcome" => show_welcome(app),
        "quit" => app.exit(0),
        _ => {}
    })
    .build(app)?;
    Ok(())
}

/// Puts the tray menu and the titles of the open windows into `language`.
fn change_language(app: &AppHandle, language: UiLanguage) {
    let handle = app.clone();
    let shown = app.run_on_main_thread(move || {
        let words = words(language);
        for (label, title) in [(SETTINGS, words.settings_title), (WELCOME, words.welcome_title)] {
            if let Some(window) = window(&handle, label) {
                let _ = window.set_title(title);
            }
        }
        match (handle.tray_by_id(TRAY), tray_menu(&handle, &words)) {
            (Some(tray), Ok(menu)) => {
                if let Err(error) = tray.set_menu(Some(menu)) {
                    eprintln!("Dastyor: could not update the tray menu: {error}");
                }
            }
            (None, _) => eprintln!("Dastyor: the tray icon is missing"),
            (_, Err(error)) => eprintln!("Dastyor: could not build the tray menu: {error}"),
        }
    });
    if let Err(error) = shown {
        eprintln!("Dastyor: could not change the language of the tray menu: {error}");
    }
}

/// Sends another agent's request to the bar's page, or holds it until the page listens. `id`: the one its reply waits under.
fn ask_page(app: &AppHandle, action: &RemoteAction, id: Option<String>) {
    let Some(mut request) = action.overlay_request() else { return };
    // The overlay names this id when it starts the task or answers about the mode, or tells the core it could not.
    if let Some(id) = &id {
        request["request"] = id.clone().into();
    }
    let core = app.state::<Core>();
    // Sent while the lock is held, so a request never overtakes the ones handed over when the page listens.
    let mut inbox = core.bar_inbox.lock().unwrap();
    let (now_sent, dropped) = inbox.take(request, id.filter(|_| action.starts_task()), Instant::now());
    turn_down(&core, dropped);
    match now_sent {
        Some(request) => {
            let _ = app.emit_to(BAR, "remote", request);
        }
        None if action.starts_task() => show_bar_for_held_request(app),
        None => {}
    }
}

/// Opens or closes the door for other agents. The token changes every time it opens.
fn set_remote(app: &AppHandle, on: bool) {
    let core = app.state::<Core>();
    let mut remote = core.remote.lock().unwrap();
    *remote = None;
    // A request from before belongs to a door that is closed now; its client is gone with it.
    core.pending_remote.clear();
    core.pending_mode.clear();
    core.bar_inbox.lock().unwrap().clear();
    let _ = std::fs::remove_file(&core.mcp_file);
    if !on {
        return;
    }
    let token = remote::new_token();
    let handle = app.clone();
    let hub = RemoteHub::start(token.clone(), with_callers(app, move |action, reply| {
        let core = handle.state::<Core>();
        if core.remote.lock().unwrap().is_none() {
            return;
        }
        if let Some(line) = action.bridge_line() {
            if let RemoteAction::Step { id, .. } = &action {
                core.pending_steps.lock().unwrap().insert(id.clone(), reply);
            }
            let _ = core.commands.lock().unwrap().send(line);
            return;
        }
        let mut request_id = None;
        if action.starts_task() {
            if let Some(line) = judge_on_main(&handle) {
                return reply.send(&line);
            }
            match core.pending_remote.hold(reply, Instant::now()) {
                Ok(id) => request_id = Some(id),
                Err(reply) => return reply.send(&remote::rejected("busy")),
            }
        } else if let RemoteAction::SetMode(_) = action {
            match core.pending_mode.hold(reply, Instant::now()) {
                Ok(id) => request_id = Some(id),
                Err(reply) => return reply.send(&remote::mode_answer(Some(remote::MODE_WAITS))),
            }
        }
        // New work taken from another agent, or a stop, ends any area agreement; a task turned down leaves it.
        if action.starts_task() || action == RemoteAction::Stop {
            on_main_with_hands(&handle, |hands, host| hands.remote_instruction(host));
        }
        ask_page(&handle, &action, request_id);
    }));
    match hub {
        Ok(hub) => {
            if remote::write_connection_file(&core.mcp_file, hub.port(), &token).is_ok() {
                *remote = Some(hub);
            }
        }
        Err(error) => eprintln!("Dastyor: could not open the MCP socket: {error}"),
    }
}

fn bind_shortcuts(app: &AppHandle, settings: &Settings) {
    let registry = app.global_shortcut();
    let _ = registry.unregister_all();
    let core = app.state::<Core>();
    let mut bound = core.bound.lock().unwrap();
    bound.clear();
    let resolved = shortcuts::resolve(Platform::current(), &settings.shortcuts);
    let second = shortcuts::second_open_key(Platform::current(), &resolved);
    let second = second.map(|keys| ("toggle".to_string(), keys.to_string()));
    for (action, keys) in shortcuts::global_bindings(&resolved).into_iter().chain(second) {
        match keys.parse::<Shortcut>() {
            Ok(shortcut) if registry.register(shortcut).is_ok() => {
                bound.insert(shortcut.id(), action);
            }
            _ => eprintln!("Dastyor: could not bind {keys} for {action}"),
        }
    }
    drop(bound);
    if esc_wanted(&core) {
        register_escape(app);
    }
}

fn shortcut_fired(app: &AppHandle, action: &str) {
    match action {
        "escape" => {
            // While the bar lets clicks through, Esc is the stop key the pill names: one press puts the bar back and
            // stops the bridge from here; the overlay hears it too, to show the stop.
            let handle = app.clone();
            on_main_with_hands(app, move |hands, host| {
                let press_twice = || handle.state::<Core>().esc.lock().unwrap().press(Instant::now());
                if hands.esc_pressed(press_twice, host) {
                    let _ = handle.emit_to(BAR, "shortcut", "stop");
                }
            });
        }
        other => {
            let _ = app.emit_to(BAR, "shortcut", other);
        }
    }
}

/// Runs the MCP server instead of the app when the command line starts with `--mcp`.
fn serve_mcp_if_asked(package: &tauri::PackageInfo) {
    let command_line: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    match crate::mcp_mode::arguments(&command_line) {
        Some(Ok(arguments)) if crate::mcp_mode::print_config_asked(&arguments) => {
            std::process::exit(crate::mcp_mode::print_config());
        }
        Some(Ok(arguments)) if crate::mcp_mode::print_config_with_other_arguments(&arguments) => {
            std::process::exit(crate::mcp_mode::print_config_usage_error());
        }
        Some(Ok(arguments)) => {
            let resources = tauri::utils::platform::resource_dir(package, &tauri::Env::default());
            std::process::exit(crate::mcp_mode::serve(&bridge_dir(resources.ok()), &arguments));
        }
        Some(Err(argument)) => {
            eprintln!("Dastyor --mcp: this argument is not valid Unicode: {argument:?}");
            std::process::exit(2);
        }
        None => {}
    }
}

/// Checks the setup and exits instead of starting the app when the command line starts with `--doctor`.
fn check_setup_if_asked(context: &tauri::Context) {
    let command_line: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    let json = match crate::doctor::wants_json(&command_line) {
        None => return,
        Some(Ok(json)) => json,
        Some(Err(message)) => {
            eprintln!("Dastyor --doctor: {message}");
            std::process::exit(2);
        }
    };
    let resources = tauri::utils::platform::resource_dir(context.package_info(), &tauri::Env::default());
    std::process::exit(crate::doctor::check(&bridge_dir(resources.ok()), json));
}

/// The folder the app's path resolver gives as its config folder, which needs a running app.
fn config_folder(context: &tauri::Context) -> PathBuf {
    let platform = dirs::config_dir().unwrap_or_default().join(&context.config().identifier);
    let home = std::env::var(crate::dev_home::VARIABLE).ok();
    let (config, _) = crate::dev_home::folders(home.as_deref(), platform.clone(), platform);
    config
}

/// How long a copy that does not answer gets to end.
const ENDS_WITHIN: Duration = Duration::from_secs(5);

/// Claims the settings folder for this copy. When another copy runs on it, that one opens its bar and this one ends.
/// None on macOS, which itself opens an installed app once, and when it cannot be told whether another copy runs.
fn only_copy(context: &tauri::Context) -> Option<(Running, Asks)> {
    if cfg!(target_os = "macos") {
        return None;
    }
    let folder = config_folder(context);
    match one_copy::start(&folder, ENDS_WITHIN) {
        Ok(Start::First(running, asks)) => Some((running, asks)),
        Ok(Start::Second) => std::process::exit(one_copy::say_it_runs(&folder)),
        Err(error) => {
            eprintln!("Dastyor: could not tell whether it already runs, so it starts: {error}");
            None
        }
    }
}

/// Opens the bar for each later start of the app. On the main thread: when that hangs, no bar opens and the later start
/// must not end.
fn open_bar_when_asked(app: AppHandle, asks: Option<Asks>) {
    let Some(asks) = asks else { return };
    let take_up = move |ask: Ask| {
        let opening = app.clone();
        let _ = app.run_on_main_thread(move || {
            open_bar(&opening);
            ask.taken_up();
        });
    };
    std::thread::spawn(move || asks.each(take_up));
}

/// Gives up the settings folder as the app ends. A restart starts the next copy right after this event, while this
/// process still runs.
fn give_up_folder(running: Option<&Running>, event: &RunEvent) {
    if let (RunEvent::Exit, Some(running)) = (event, running) {
        if let Err(error) = running.end() {
            eprintln!("Dastyor: could not give up its settings folder: {error}");
        }
    }
}

pub fn run() {
    let context = tauri::generate_context!();
    serve_mcp_if_asked(context.package_info());
    check_setup_if_asked(&context);
    let (running, asks) = only_copy(&context).unzip();
    let shortcut_plugin = tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            let action = app.state::<Core>().bound.lock().unwrap().get(&shortcut.id()).cloned();
            if let Some(action) = action {
                shortcut_fired(app, &action);
            }
        })
        .build();

    tauri::Builder::default()
        .plugin(shortcut_plugin)
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let home = std::env::var(crate::dev_home::VARIABLE).ok();
            let (config, data) = crate::dev_home::folders(
                home.as_deref(),
                app.path().app_config_dir()?,
                app.path().app_data_dir()?,
            );
            let handle = app.handle().clone();
            let sink_handle = handle.clone();
            let sink = Arc::new(move |line: String| {
                if handle_key_line(&sink_handle, &line) {
                    return;
                }
                // A step's answer may carry screenshots: it goes to its sender only, never to the overlay.
                if let Some(id) = remote::reply_id(&line) {
                    let sender = sink_handle.state::<Core>().pending_steps.lock().unwrap().remove(&id);
                    if let Some(reply) = sender {
                        reply.send(&line);
                    }
                    return;
                }
                if let Some(hub) = sink_handle.state::<Core>().remote.lock().unwrap().as_ref() {
                    // Cut down to what remote clients may learn; see remote::for_remote.
                    hub.relay(&line);
                }
                let core = sink_handle.state::<Core>();
                // Held until the line is in the queue: a page loading now gets a step with the task (`show_live_task`) or
                // after it, once.
                let mut live = core.live.lock().unwrap();
                live.received(&line);
                if hands::concerns(&line) {
                    drop(live);
                    // The bar takes clicks again before the overlay shows what ended the agreement. Both this and
                    // a direct emit go through the event loop's one queue, so the order of lines is kept.
                    let shown = sink_handle.clone();
                    on_main_with_hands(&sink_handle, move |hands, host| {
                        if hands.received(&line, now_ms(), host) == Received::Forward {
                            let _ = shown.emit_to(BAR, "agent-event", line);
                        }
                    });
                    return;
                }
                let _ = sink_handle.emit_to(BAR, "agent-event", line);
            });
            let invocation_handle = handle.clone();
            let invocation = move || bridge_invocation(&invocation_handle);
            let agent = Arc::new(hands::new_agent(invocation, sink, hands_on_main(&handle)));
            let (commands, queue) = mpsc::channel::<String>();
            let worker = agent.clone();
            std::thread::spawn(move || queue.iter().for_each(|line| worker.send(&line)));
            let spot_file = SpotFile::new(config.join("bar-spot.json"));
            let store = FileStore::new(config.join("settings.json"));
            let in_force = InForce::new(store.load());
            app.manage(Core {
                agent,
                commands: Mutex::new(commands),
                escape_on: AtomicBool::new(false),
                agent_keys: AtomicBool::new(false),
                hands_esc: AtomicBool::new(false),
                hands: Mutex::new(Hands::new()),
                store,
                live: Mutex::default(),
                in_force,
                history: History::new(data.join("history.jsonl")),
                focus: Mutex::new(system_focus()),
                esc: Mutex::new(EscEsc::new()),
                bound: Mutex::new(HashMap::new()),
                remote: Mutex::new(None),
                pending_remote: remote::Waiting::default(),
                pending_mode: remote::Waiting::default(),
                callers: Mutex::default(),
                bar_inbox: Mutex::new(BarInbox::default()),
                pending_steps: Mutex::new(HashMap::new()),
                placed: Mutex::new(None),
                told_room: Mutex::default(),
                spot: Mutex::new(saved_spot(&spot_file)),
                drag_from: Mutex::new(None),
                spot_file,
                mcp_file: std::env::var_os("DASTYOR_MCP_FILE")
                    .map(PathBuf::from)
                    .unwrap_or(data.join("mcp.json")),
                marks: Mutex::new(Marks::default()),
            });
            build_overlay_windows(&handle)?;
            build_tray(&handle)?;
            let settings = handle.state::<Core>().store.load();
            bind_shortcuts(&handle, &settings);
            set_remote(&handle, settings.mcp_enabled);
            start_bridge(&handle);
            open_bar_when_asked(handle.clone(), asks);
            if !demo_forced() {
                // The check starts the helper: off the main thread.
                let checking = handle.clone();
                std::thread::spawn(move || {
                    if needs_welcome(&checking) {
                        let shown = checking.clone();
                        let _ = checking.run_on_main_thread(move || show_welcome(&shown));
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            send_command,
            remote_declined,
            remote_mode_answered,
            place_bar,
            begin_bar_drag,
            drag_bar,
            end_bar_drag,
            reset_bar_spot,
            show_bar,
            bar_listening,
            hide_bar,
            take_focus,
            return_focus,
            set_escape,
            permission_status,
            list_running_apps,
            start_at_login,
            set_start_at_login,
            open_permission_guide,
            reset_permission,
            close_welcome,
            forward_state,
            set_marks,
            get_settings,
            unread_settings,
            keep_mode,
            save_settings,
            get_bindings,
            platform,
            record_history,
            list_history,
            clear_history,
            check_setup,
            setup_gaps,
            open_welcome,
            open_settings,
            is_forced_demo,
        ])
        .build(context)
        .expect("Dastyor failed to start")
        .run(move |_, event| give_up_folder(running.as_ref(), &event));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn invocation(settings: &Settings, fake: bool) -> Invocation {
        invocation_for(settings, std::path::Path::new("/bridge"), fake, false)
    }

    #[test]
    fn the_demo_runs_only_when_the_start_asks_for_it() {
        let asks = |variable, arguments: &[&str]| asks_for_demo(variable, arguments.iter().map(Into::into));
        assert!(asks(Some("1"), &[]) && asks(None, &["--demo"]));
        assert!(!asks(None, &[]) && !asks(Some("0"), &["demo"]));
    }

    #[test]
    fn only_the_forced_demo_starts_the_bridge_with_fake() {
        let fake = |forced| invocation(&Settings::default(), forced).args.iter().any(|arg| arg == "--fake");
        assert!(fake(true));
        assert!(!fake(false));
    }

    #[test]
    fn the_bridge_is_told_the_safety_settings_and_nothing_else() {
        let env = |settings: &Settings| invocation(settings, false).env;
        let pair = |name: &str, value: &str| (name.to_string(), value.to_string());
        let kept = |pause| [pair("DASTYOR_PAUSE_ON_INPUT", pause), pair("DASTYOR_BAR", "1"), pair("PYTHONUNBUFFERED", "1")];
        assert_eq!(env(&Settings::default()), kept("1"));
        assert_eq!(env(&Settings { pause_on_input: false, ..Settings::default() }), kept("0"));

        let plain = invocation(&Settings::default(), false).args;
        let added = |settings: &Settings| {
            let args = invocation(settings, false).args;
            assert_eq!(args[..plain.len()], plain);
            args[plain.len()..].join(" ")
        };
        assert_eq!(added(&Settings { confirm_risky: false, ..Settings::default() }), "--no-confirm");
        assert_eq!(added(&Settings { confirm_all: true, ..Settings::default() }), "--confirm-all");
        let private = Settings { private_mode: true, private_app: Some("Notes".into()), ..Settings::default() };
        assert_eq!(added(&private), "--private-app Notes");
    }

    #[test]
    fn only_the_settings_and_the_welcome_window_check_the_setup() {
        assert!(may_check_setup(SETTINGS) && may_check_setup(WELCOME));
        assert!(!may_check_setup(BAR) && !may_check_setup(INK));
    }

    #[test]
    fn the_welcome_window_opens_without_a_permission_and_once_off_the_mac() {
        assert!(!setup_is_needed(false, true, || true));
        assert!(setup_is_needed(true, true, || false));
        assert!(setup_is_needed(false, false, || true));
        assert!(!setup_is_needed(true, false, || true));
    }

    #[test]
    fn the_gaps_are_the_missing_macos_permissions_and_none_in_the_demo() {
        let none = || Permissions { accessibility: false, screen: false };
        assert_eq!(gaps(true, false, none), SetupGaps { accessibility: true, screen: true });
        let one = || Permissions { accessibility: true, screen: false };
        let found = serde_json::to_value(gaps(true, false, one)).unwrap();
        assert_eq!(found, serde_json::json!({ "accessibility": false, "screen": true }));
        assert_eq!(gaps(true, false, || Permissions::ALL), SetupGaps::default());
        assert_eq!(gaps(true, true, none), SetupGaps::default());
        assert_eq!(gaps(false, false, none), SetupGaps::default());
    }

    #[test]
    fn the_menu_speaks_the_chosen_language() {
        assert_eq!(words(UiLanguage::default()).permissions, "Ruxsatlar…");
        assert_eq!(words(UiLanguage::English).permissions, "Permissions…");
    }

    /// The highest alpha among the four corner pixels, and whether any pixel is fully drawn.
    fn corner_and_mark(image: &tauri::image::Image<'_>) -> (u8, bool) {
        let (w, h, rgba) = (image.width() as usize, image.height() as usize, image.rgba());
        let alpha = |x: usize, y: usize| rgba[(y * w + x) * 4 + 3];
        let corners = [alpha(0, 0), alpha(w - 1, 0), alpha(0, h - 1), alpha(w - 1, h - 1)];
        (corners.into_iter().max().unwrap(), rgba.chunks(4).any(|pixel| pixel[3] == 255))
    }

    #[test]
    fn the_tray_glyph_is_see_through_around_the_mark() {
        assert_eq!(corner_and_mark(&TRAY_GLYPH), (0, true));
    }

    #[test]
    fn the_app_icons_have_see_through_corners() {
        let large = tauri::include_image!("icons/icon.png");
        assert_eq!(corner_and_mark(&MENU_ICON), (0, true));
        assert_eq!(corner_and_mark(&large), (0, true));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_clipped_view_draws_inside_the_bar_radius() {
        use objc2::runtime::AnyObject;
        // SAFETY: the view is created here, used only here and released at the end. It runs on a test
        // thread, which AppKit does not promise to allow for NSView; it never joins a window or draws.
        unsafe {
            let view: *mut AnyObject = objc2::msg_send![objc2::class!(NSView), new];
            clip_view(view);
            let layer: *mut AnyObject = objc2::msg_send![view, layer];
            let radius: f64 = objc2::msg_send![layer, cornerRadius];
            let clipped: bool = objc2::msg_send![layer, masksToBounds];
            let _: () = objc2::msg_send![view, release];
            assert_eq!((radius, clipped), (BAR_RADIUS, true));
        }
    }
}
