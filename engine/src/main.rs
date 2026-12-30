mod artwork;
mod catalog;
#[cfg(any(target_os = "macos", feature = "desktop"))]
mod desktop;
mod pair;
mod player;
mod sound;
#[path = "sound-sync.rs"]
mod sound_sync;
#[path = "sound-worker.rs"]
mod sound_worker;
mod store;
use axum::{
    Json, Router,
    extract::{Path, Query, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    serve::ListenerExt,
};
use catalog::Catalog;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tower::ServiceExt;
use tower_http::compression::{CompressionLayer, CompressionLevel, predicate::SizeAbove};
use tower_http::services::{ServeDir, ServeFile};

const QUEUE_COMPRESSION_BYTES: u16 = 4096;
const PAGE: usize = 500;
const DEFAULT_PORT: &str = "4546";
#[cfg(target_arch = "arm")]
const THUMB: u16 = 150;
#[cfg(not(target_arch = "arm"))]
const THUMB: u16 = 300;
const JPEG_QUALITY: u8 = 85;
const MAX_DECODE: usize = 32 * 1024 * 1024;
type Params = HashMap<String, String>;
#[derive(Default)]
struct Snapshot {
    catalog: Arc<Catalog>,
    scanning: bool,
    failed: bool,
    completed: Option<String>,
}
struct Engine {
    shared: bool,
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    mixed: bool,
    roots: Vec<PathBuf>,
    database: PathBuf,
    player: Option<player::Player>,
    library: tokio::sync::watch::Sender<Arc<Catalog>>,
    password: String,
    snapshot: Mutex<Snapshot>,
    artwork: tokio::sync::Semaphore,
    sound: Mutex<Option<Arc<sound::Sound>>>,
    link: Option<pair::Link>,
}
impl Engine {
    fn scan(self: &Arc<Self>) {
        if self.shared {
            return;
        }
        let mut state = self.snapshot.lock().unwrap();
        if state.scanning {
            return;
        }
        state.scanning = true;
        let engine = self.clone();
        tokio::spawn(async move {
            let roots = engine.roots.clone();
            let db = engine.database.clone();
            let result = tokio::task::spawn_blocking(move || Catalog::scan(&roots, &db)).await;
            let mut state = engine.snapshot.lock().unwrap();
            state.scanning = false;
            if let Ok(Ok(catalog)) = result {
                state.catalog = Arc::new(catalog);
                engine.library.send_replace(state.catalog.clone());
                state.completed = Some(httpdate::fmt_http_date(std::time::SystemTime::now()));
                state.failed = false;
            } else {
                state.failed = true
            }
        });
    }
}
fn param<'a>(q: &'a Params, name: &str) -> &'a str {
    q.get(name).map(String::as_str).unwrap_or_default()
}
fn number(q: &Params, name: &str, default: usize) -> usize {
    param(q, name).parse().unwrap_or(default)
}
#[derive(Clone)]
struct Sharing {
    listen: String,
    control: String,
}

fn authenticated(q: &Params, password: &str, user: &str) -> bool {
    !password.is_empty()
        && param(q, "u") == user
        && (param(q, "p") == password
            || (!param(q, "s").is_empty()
                && param(q, "t")
                    == format!("{:x}", md5::compute(format!("{password}{}", param(q, "s"))))))
}
fn reply(mut fields: Value) -> Response {
    fields["status"] = json!(if fields.get("error").is_some() {
        "failed"
    } else {
        "ok"
    });
    fields["version"] = json!("1.16.1");
    Json(json!({"subsonic-response":fields})).into_response()
}
fn failed(message: &str) -> Response {
    reply(json!({"error":{"code":0,"message":message}}))
}

// Only the second listener receives this extension. Never accept host credentials there.
#[derive(PartialEq, Debug)]
enum Access {
    Host,
    Listen,
    Control,
}
fn access(q: &Params, host: &str, sharing: Option<&Sharing>) -> Option<Access> {
    match sharing {
        None if authenticated(q, host, "admin") => Some(Access::Host),
        Some(keys) if authenticated(q, &keys.listen, "listen") => Some(Access::Listen),
        Some(keys) if authenticated(q, &keys.control, "remote") => Some(Access::Control),
        _ => None,
    }
}

async fn rest(
    State(engine): State<Arc<Engine>>,
    Path(method): Path<String>,
    sharing: Option<axum::Extension<Sharing>>,
    Query(q): Query<Params>,
    req: Request,
) -> Response {
    let Some(role) = access(&q, &engine.password, sharing.as_ref().map(|s| &s.0)) else {
        return reply(json!({"error":{"code":40,"message":"Invalid credentials"}}));
    };
    let method = method.trim_end_matches(".view");
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    if method == "ping" && engine.mixed {
        return reply(
            json!({"keptSound":engine.sound.lock().unwrap().is_some(),"keptNative":false,"keptMixed":role == Access::Host,"keptShared":true}),
        );
    }
    if method == "startScan" {
        if engine.shared || role != Access::Host {
            return failed("Refresh the shared library on the computer running Kept");
        }
        engine.scan()
    }
    let catalog = {
        let state = engine.snapshot.lock().unwrap();
        if matches!(method, "getScanStatus" | "startScan") {
            let mut status = json!({
                "scanning": state.scanning,
                "count": state.catalog.songs.len(),
                "skipped": state.catalog.skipped, "reused":state.catalog.reused
            });
            if let Some(completed) = &state.completed {
                status["lastScan"] = json!(completed);
            }
            if state.failed {
                status["error"] = json!("Scan failed. Check folder access.")
            }
            return reply(json!({"scanStatus":status}));
        }
        state.catalog.clone()
    };
    let id = param(&q, "id");
    match method {
        "ping" => reply(
            json!({"keptSound":engine.sound.lock().unwrap().is_some(),"keptPair":engine.link.is_some(),"keptNative":engine.player.is_some() && role != Access::Listen, "keptShared":engine.shared}),
        ),
        "getUser" => reply(
            json!({"user":{"username":param(&q,"u"),"adminRole":engine.shared && role == Access::Host,"streamRole":true}}),
        ),
        "getPlaylists" => {
            let lists:Vec<_>=catalog.playlists.iter().map(|list|json!({
                "id":list["id"], "name":list["name"], "songCount":list["ids"].as_array().map_or(0,Vec::len)
            })).collect();
            reply(json!({"playlists":{"playlist":lists}}))
        }
        "getPlaylist" => {
            let Some(list) = catalog.playlists.iter().find(|p| p["id"] == id) else {
                return failed("Unknown playlist");
            };
            let songs: HashMap<_, _> = catalog
                .songs
                .iter()
                .filter_map(|s| Some((s["id"].as_str()?, s)))
                .collect();
            let entries: Vec<_> = list["ids"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| songs.get(v.as_str()?))
                .collect();
            reply(
                json!({"playlist":{"id":id,"name":list["name"],"songCount":entries.len(),"entry":entries}}),
            )
        }
        "getArtist" => {
            let Some(mut artist) = catalog.artists().into_iter().find(|a| a["id"] == id) else {
                return failed("Unknown artist");
            };
            artist["album"] = json!(
                catalog
                    .albums
                    .iter()
                    .filter(|a| a["artist"] == artist["name"])
                    .collect::<Vec<_>>()
            );
            reply(json!({"artist":artist}))
        }
        "getArtists" => {
            let mut groups = std::collections::BTreeMap::new();
            for artist in catalog.artists() {
                let key = artist["name"]
                    .as_str()
                    .unwrap_or_default()
                    .chars()
                    .next()
                    .unwrap_or('#')
                    .to_uppercase()
                    .to_string();
                groups.entry(key).or_insert_with(Vec::new).push(artist);
            }
            let index: Vec<_> = groups
                .into_iter()
                .map(|(name, artist)| json!({"name":name,"artist":artist}))
                .collect();
            reply(json!({"artists":{"index":index}}))
        }
        "getSong" => match catalog.songs.iter().find(|s| s["id"] == id) {
            Some(song) => reply(json!({"song":song})),
            None => failed("Unknown song"),
        },
        "getStarred2" => {
            let albums: Vec<_> = catalog
                .albums
                .iter()
                .filter(|a| a["starred"].is_string())
                .collect();
            reply(json!({"starred2":{"album":albums,"song":[],"artist":[]}}))
        }
        "getAlbumList2" => {
            let mut albums: Vec<_> = catalog.albums.iter().collect();
            if param(&q, "type") == "newest" {
                albums
                    .sort_by_key(|a| std::cmp::Reverse(catalog.modified[a["id"].as_str().unwrap()]))
            }
            let page: Vec<_> = albums
                .into_iter()
                .skip(number(&q, "offset", 0))
                .take(number(&q, "size", PAGE).min(PAGE))
                .collect();
            reply(json!({"albumList2":{"album":page}}))
        }
        "getAlbum" => {
            let Some(mut album) = catalog.albums.iter().find(|a| a["id"] == id).cloned() else {
                return failed("Unknown album");
            };
            album["song"] = json!(
                catalog
                    .songs
                    .iter()
                    .filter(|s| s["albumId"] == id)
                    .collect::<Vec<_>>()
            );
            reply(json!({"album":album}))
        }
        "search3" => {
            let query = param(&q, "query").trim_matches('"').to_lowercase();
            let search = |items: &[Value], kind: &str| {
                items
                    .iter()
                    .filter(|v| {
                        ["name", "artist", "title", "album", "genre"]
                            .iter()
                            .any(|k| {
                                v[*k]
                                    .as_str()
                                    .is_some_and(|s| s.to_lowercase().contains(&query))
                            })
                    })
                    .skip(number(&q, &format!("{kind}Offset"), 0))
                    .take(number(&q, &format!("{kind}Count"), PAGE).min(PAGE))
                    .cloned()
                    .collect::<Vec<_>>()
            };
            let artists = if number(&q, "artistCount", PAGE) > 0 {
                search(&catalog.artists(), "artist")
            } else {
                Vec::new()
            };
            reply(
                json!({"searchResult3":{"album":search(&catalog.albums,"album"),"song":search(&catalog.songs,"song"),"artist":artists}}),
            )
        }
        "stream" | "getCoverArt" => {
            let cover = method == "getCoverArt";
            let map = if cover {
                &catalog.covers
            } else {
                &catalog.files
            };
            let Some(path) = map.get(id) else {
                return StatusCode::NOT_FOUND.into_response();
            };
            if tokio::fs::canonicalize(path).await.as_ref().ok() != Some(path) {
                return StatusCode::NOT_FOUND.into_response();
            }
            #[cfg(any(target_os = "macos", feature = "desktop"))]
            if let Some(expected) = catalog.versions.get(id)
                && !tokio::fs::metadata(path)
                    .await
                    .is_ok_and(|m| desktop::version(&m) == *expected)
            {
                return StatusCode::NOT_FOUND.into_response();
            }
            let sized = cover && number(&q, "size", 0) > 0;
            if sized && let Some(response) = artwork::preview(&engine, path).await {
                return response;
            }
            // Never flood the audio device's shared network bus with an
            // oversized original when a sized request cannot be decoded.
            if sized
                && !engine.shared
                && tokio::fs::metadata(path)
                    .await
                    .is_ok_and(|m| m.len() > artwork::MAX_PREVIEW_BYTES as u64)
            {
                return StatusCode::NOT_FOUND.into_response();
            }
            ServeFile::new(path)
                .oneshot(req)
                .await
                .unwrap()
                .into_response()
        }
        _ => failed("Unsupported by the Rust prototype"),
    }
}

async fn by_sound(
    State(engine): State<Arc<Engine>>,
    sharing: Option<axum::Extension<Sharing>>,
    Query(q): Query<Params>,
    Json(query): Json<sound::Request>,
) -> Response {
    if access(&q, &engine.password, sharing.as_ref().map(|s| &s.0)).is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let mut query = query;
    if query.use_mac {
        let Some(link) = &engine.link else {
            return StatusCode::NOT_FOUND.into_response();
        };
        if query.kind != "search" {
            return StatusCode::BAD_REQUEST.into_response();
        }
        let Some(vector) = link.embed(query.text.trim().to_owned()).await else {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        };
        query.embedding = Some(vector);
    }
    const ATTEMPTS: usize = 3;
    for _ in 0..ATTEMPTS {
        let Some(service) = engine.sound.lock().unwrap().clone() else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let catalog = engine.snapshot.lock().unwrap().catalog.clone();
        let value = service.clone().run(catalog.clone(), query.clone()).await;
        if !engine
            .sound
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|latest| Arc::ptr_eq(latest, &service))
        {
            continue;
        }
        let latest = engine.snapshot.lock().unwrap().catalog.clone();
        if Arc::ptr_eq(&catalog, &latest) || (value.is_ok() && sound::compatible(&catalog, &latest))
        {
            return match value {
                Ok(data) => Json(data).into_response(),
                Err(_) => StatusCode::UNPROCESSABLE_ENTITY.into_response(),
            };
        }
    }
    StatusCode::CONFLICT.into_response()
}

async fn transport(
    State(engine): State<Arc<Engine>>,
    sharing: Option<axum::Extension<Sharing>>,
    Query(q): Query<Params>,
    Json(cmd): Json<Value>,
) -> Response {
    if !matches!(
        access(&q, &engine.password, sharing.as_ref().map(|s| &s.0)),
        Some(Access::Host | Access::Control)
    ) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    if (engine.mixed && sharing.is_some())
        || (!engine.mixed && matches!(cmd["name"].as_str(), Some("run" | "follow" | "resume")))
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(player) = &engine.player else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match player.request(cmd).await {
        Some(state) => Json(state).into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> store::Result<()> {
    #[cfg(feature = "desktop")]
    if env::var_os("KEPT_LITE_PIPE").is_some() && env::var_os("KEPT_CATALOG_STDIN").is_none() {
        std::thread::Builder::new()
            .name("kept-parent".into())
            .spawn(|| {
                let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
                std::process::exit(0);
            })?;
    }
    let desktop = env::var_os("KEPT_DESKTOP_FOLDERS");
    let (roots, namespace) = if let Some(value) = &desktop {
        let mut roots =
            serde_json::from_str::<Vec<PathBuf>>(value.to_str().ok_or("Invalid folder list")?)?
                .into_iter()
                .map(|path| path.canonicalize())
                .collect::<std::io::Result<Vec<_>>>()?;
        roots.sort();
        roots.dedup();
        // Keep a different cache and saved queue if the selected drives change.
        let key = PathBuf::from(serde_json::to_string(&roots)?);
        (roots, key)
    } else {
        let root = PathBuf::from(env::var_os("ND_MUSICFOLDER").ok_or("Set ND_MUSICFOLDER")?)
            .canonicalize()?;
        (vec![root.clone()], root)
    };
    if (roots.is_empty() && env::var_os("KEPT_CATALOG_STDIN").is_none())
        || roots.iter().any(|path| !path.is_dir())
    {
        return Err("Expected a music folder".into());
    }
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    if desktop.is_some() && env::var_os("KEPT_INVENTORY").is_some() {
        return desktop::inventory(&roots, &namespace);
    }
    let password = env::var("ND_DEVAUTOCREATEADMINPASSWORD")?;
    if password.is_empty() {
        return Err("Set a nonempty password".into());
    }
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    let shared = desktop.is_some() && env::var_os("KEPT_CATALOG_STDIN").is_some();
    #[cfg(not(any(target_os = "macos", feature = "desktop")))]
    let shared = false;
    let database = store::database(if shared {
        std::path::Path::new("kept-desktop-v1")
    } else {
        &namespace
    })?;
    let snapshot = Snapshot::default();
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    let snapshot = if shared {
        Snapshot {
            catalog: {
                let mut line = String::new();
                std::io::stdin().read_line(&mut line)?;
                Arc::new(desktop::read(&roots, line.as_bytes())?)
            },
            completed: Some(httpdate::fmt_http_date(std::time::SystemTime::now())),
            ..snapshot
        }
    } else {
        snapshot
    };
    let (library, receiver) = tokio::sync::watch::channel(snapshot.catalog.clone());
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    let mixed = shared && env::var("KEPT_AUDIO").as_deref() == Ok("mixed");
    let player = match env::var("KEPT_AUDIO").as_deref() {
        // The desktop owns the mixed queue. Never restore or overwrite the standalone queue.
        #[cfg(any(target_os = "macos", feature = "desktop"))]
        Ok("mixed") if mixed => Some(player::Player::spawn(
            std::path::Path::new(":memory:"),
            false,
            receiver,
        )?),
        Ok("native") => Some(player::Player::spawn(&database, false, receiver)?),
        Ok("test-clock") => Some(player::Player::spawn(&database, true, receiver)?),
        Err(_) | Ok("browser") => None,
        _ => return Err("Expected native, test-clock or browser".into()),
    };
    let engine = Arc::new(Engine {
        #[cfg(any(target_os = "macos", feature = "desktop"))]
        mixed,
        player,
        library,
        sound: Mutex::new(sound::Sound::open(&database)),
        link: if !shared {
            pair::Link::open(&database)
        } else {
            None
        },
        database,
        roots,
        shared,
        password,
        snapshot: Mutex::new(snapshot),
        artwork: tokio::sync::Semaphore::new(1),
    });
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    if shared {
        desktop::watch(Arc::downgrade(&engine))?;
    }
    let port = env::var("ND_PORT")
        .unwrap_or_else(|_| DEFAULT_PORT.into())
        .parse::<u16>()?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    sound_worker::watch(&engine);
    artwork::warm(&engine);
    engine.scan();
    let mut app = Router::new()
        .route("/rest/{method}", get(rest))
        .route("/sound", axum::routing::post(by_sound))
        .route(
            "/player",
            axum::routing::post(transport).layer(
                CompressionLayer::new()
                    .quality(CompressionLevel::Fastest)
                    .compress_when(SizeAbove::new(QUEUE_COMPRESSION_BYTES)),
            ),
        );
    if engine.link.is_some() {
        app = app
            .route("/sound-pair", axum::routing::post(pair::admin))
            .route(
                "/sound-link",
                axum::routing::post(pair::peer)
                    .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
            );
    }
    let mut app = app.with_state(engine);
    if shared {
        let keys = Sharing {
            listen: env::var("KEPT_LISTEN_KEY")?,
            control: env::var("KEPT_CONTROL_KEY")?,
        };
        let address = if env::var("KEPT_LOOPBACK_ONLY").as_deref() == Ok("1") {
            "127.0.0.1"
        } else {
            "0.0.0.0"
        };
        let web =
            tokio::net::TcpListener::bind((address, env::var("KEPT_WEB_PORT")?.parse::<u16>()?))
                .await?;
        let phone = app
            .clone()
            .layer(axum::Extension(keys))
            .fallback_service(ServeDir::new(env::var("KEPT_WEB")?));
        tokio::spawn(async move {
            if let Err(error) = axum::serve(web, phone).await {
                eprintln!("Phone service stopped: {error}")
            }
        });
    }
    if desktop.is_some() {
        use axum::http::{Method, header::CONTENT_TYPE};
        app = app.layer(
            tower_http::cors::CorsLayer::new()
                .allow_origin("app://music".parse::<axum::http::HeaderValue>()?)
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([CONTENT_TYPE]),
        );
    } else if let Some(web) = env::var_os("KEPT_WEB") {
        app = app.fallback_service(ServeDir::new(web).precompressed_gzip())
    }
    println!("Kept listening on http://{}", listener.local_addr()?);
    // A small range response may send headers before the file read completes.
    // Avoid waiting for a delayed ACK before sending its body.
    let listener = listener.tap_io(|stream| {
        if let Err(error) = stream.set_nodelay(true) {
            eprintln!("Could not disable Nagle: {error}")
        }
    });
    axum::serve(listener, app).await?;
    Ok(())
}

#[test]
fn phone_accounts_are_scoped_to_their_listener() {
    let keys = Sharing {
        listen: "one".into(),
        control: "two".into(),
    };
    let query = |u: &str, p: &str| Params::from([("u".into(), u.into()), ("p".into(), p.into())]);
    assert_eq!(access(&query("admin", "host"), "host", Some(&keys)), None);
    assert_eq!(access(&query("remote", "one"), "host", Some(&keys)), None);
    assert_eq!(
        access(&query("listen", "one"), "host", Some(&keys)),
        Some(Access::Listen)
    );
    assert_eq!(
        access(&query("remote", "two"), "host", Some(&keys)),
        Some(Access::Control)
    );
    assert_eq!(access(&query("remote", "two"), "host", None), None);
}
