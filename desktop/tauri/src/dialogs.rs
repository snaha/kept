use std::path::PathBuf;

const FOLDER: &str = "Open Music Folder";
const MODULE: &str = "Choose an enabled Spotify adapter.mjs";

#[cfg(target_os = "linux")]
use gtk::{FileChooserAction, ResponseType, prelude::*};

// Tauri owns GTK's main context. Both startup and synchronous commands
// must run the dialog on that thread, including before app.run().
#[cfg(target_os = "linux")]
pub fn choose(plugin: bool) -> Option<PathBuf> {
    let (title, action) = if plugin {
        (MODULE, FileChooserAction::Open)
    } else {
        (FOLDER, FileChooserAction::SelectFolder)
    };
    let dialog = gtk::FileChooserNative::new(
        Some(title),
        None::<&gtk::Window>,
        action,
        Some("Open"),
        Some("Cancel"),
    );
    dialog.set_modal(true);
    let selected = if dialog.run() == ResponseType::Accept {
        dialog.filename()
    } else {
        None
    };
    dialog.destroy();
    selected
}

#[cfg(target_os = "macos")]
pub fn choose(plugin: bool) -> Option<PathBuf> {
    let dialog = rfd::FileDialog::new();
    if plugin {
        dialog
            .set_title(MODULE)
            .add_filter("Spotify adapter", &["mjs"])
            .pick_file()
    } else {
        dialog.set_title(FOLDER).pick_folder()
    }
}

#[cfg(target_os = "linux")]
pub fn message(title: &str, text: &str, confirm: bool) -> bool {
    if !gtk::is_initialized_main_thread() {
        eprintln!("{title}: {text}");
        return false;
    }
    let (kind, buttons) = if confirm {
        (gtk::MessageType::Question, gtk::ButtonsType::OkCancel)
    } else {
        (gtk::MessageType::Error, gtk::ButtonsType::Close)
    };
    let dialog = gtk::MessageDialog::new(
        None::<&gtk::Window>,
        gtk::DialogFlags::MODAL,
        kind,
        buttons,
        text,
    );
    dialog.set_title(title);
    let accepted = dialog.run() == ResponseType::Ok;
    dialog.close();
    accepted
}

#[cfg(target_os = "macos")]
pub fn message(title: &str, text: &str, confirm: bool) -> bool {
    let dialog = rfd::MessageDialog::new()
        .set_title(title)
        .set_description(text);
    let dialog = if confirm {
        dialog.set_buttons(rfd::MessageButtons::OkCancel)
    } else {
        dialog
    };
    dialog.show() == rfd::MessageDialogResult::Ok
}

#[cfg(all(test, target_os = "linux"))]
#[test]
#[ignore = "requires an isolated GTK display"]
fn cancel_first_launch() {
    gtk::init().unwrap();
    // Before Tauri enters its event loop GTK already owns the main context.
    // The chooser must still become visible and process a cancel response.
    let closed = std::rc::Rc::new(std::cell::Cell::new(false));
    let observed = closed.clone();
    gtk::glib::timeout_add_local(std::time::Duration::from_millis(50), move || {
        for window in gtk::Window::list_toplevels() {
            if let Ok(dialog) = window.downcast::<gtk::Dialog>()
                && dialog.is_visible()
                && dialog.title().as_deref() == Some(FOLDER)
            {
                observed.set(true);
                dialog.response(ResponseType::Cancel);
                return gtk::glib::ControlFlow::Break;
            }
        }
        gtk::glib::ControlFlow::Continue
    });
    assert!(choose(false).is_none());
    assert!(closed.get());
}
