mod network;
mod storage;

use rquickjs::{
    Context, Function, Module, Runtime,
    loader::{BuiltinLoader, BuiltinResolver},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    env, fs,
    io::{self, BufRead},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MAX_REQUESTS: usize = 64;

enum Event {
    Request(String),
    Reply(u32, String),
    Shutdown,
    Done,
}

fn verified(root: &Path) -> Result<Vec<u8>> {
    let dir = root.join("adapters/spotify");
    let bytes = fs::read(dir.join("adapter.mjs"))?;
    if format!("{:x}", Sha256::digest(&bytes))
        != fs::read_to_string(dir.join("enabled.sha256"))?.trim()
    {
        return Err("Spotify checksum mismatch".into());
    }
    Ok(bytes)
}
fn response(result: Result<Value>, error: &str) -> String {
    match result {
        Ok(value) => json!({"value":value}),
        Err(_) => json!({"error":error}),
    }
    .to_string()
}

fn run(data: PathBuf, source: Vec<u8>) -> Result<()> {
    let rt = Runtime::new()?;
    rt.set_memory_limit(64 * 1024 * 1024);
    let mut resolver = BuiltinResolver::default();
    let mut loader = BuiltinLoader::default();
    for (name, code) in [
        ("platform", include_str!("../platform.js")),
        ("runtime", include_str!("../../../adapter-runtime.js")),
        ("node:crypto", include_str!("../crypto.js")),
        ("node:fs/promises", include_str!("../files.js")),
        (
            "node:path",
            "export default {join:(...parts)=>parts.filter(Boolean).join('/'),dirname:path=>path.split('/').slice(0,-1).join('/')}",
        ),
        (
            "node:http",
            "export const createServer=()=>{throw new Error('Use native sign-in')}",
        ),
    ] {
        resolver.add_module(name);
        loader.add_module(name, code);
    }
    resolver.add_module("adapter");
    loader.add_module("adapter", source);
    rt.set_loader(resolver, loader);
    let ctx = Context::full(&rt)?;
    let (tx, rx) = mpsc::channel();
    let reader = tx.clone();
    thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(|line| line.ok()) {
            if reader.send(Event::Request(line)).is_err() {
                return;
            }
        }
        let _ = reader.send(Event::Shutdown);
    });
    let requests = Arc::new(Mutex::new(HashMap::<u32, Arc<AtomicBool>>::new()));
    ctx.with(|ctx| -> Result<()> {
        let global = ctx.globals();
        global.set(
            "output",
            Function::new(ctx.clone(), |message: String| println!("{message}"))?,
        )?;
        global.set(
            "native",
            Function::new(ctx.clone(), move |input: String| {
                response(
                    serde_json::from_str(&input)
                        .map_err(Into::into)
                        .and_then(|req| storage::call(&data, req)),
                    "Spotify storage unavailable",
                )
            })?,
        )?;
        let running = requests.clone();
        let replies = tx.clone();
        global.set(
            "launch",
            Function::new(ctx.clone(), move |id: u32, input: String| {
                let cancel = Arc::new(AtomicBool::new(false));
                let mut active = running.lock().unwrap();
                if active.len() >= MAX_REQUESTS {
                    let _ = replies.send(Event::Reply(
                        id,
                        json!({"error":"Spotify is busy"}).to_string(),
                    ));
                    return;
                }
                active.insert(id, cancel.clone());
                let replies = replies.clone();
                thread::spawn(move || {
                    let req: Value = serde_json::from_str(&input).unwrap_or_default();
                    let error = if req["op"] == "authorize" {
                        "Spotify sign-in cancelled or unavailable. Check port 8888 and retry."
                    } else {
                        "Spotify request failed"
                    };
                    let _ = replies.send(Event::Reply(
                        id,
                        response(network::run(&req, &cancel), error),
                    ));
                });
            })?,
        )?;
        let running = requests.clone();
        global.set(
            "cancel",
            Function::new(ctx.clone(), move |id: u32| {
                if let Some(flag) = running.lock().unwrap().get(&id) {
                    flag.store(true, Ordering::Relaxed)
                }
            })?,
        )?;
        global.set(
            "finish",
            Function::new(ctx.clone(), move || {
                let _ = tx.send(Event::Done);
            })?,
        )?;
        Module::evaluate(ctx.clone(), "host", include_str!("../host.js"))?.finish::<()>()?;
        let dispatch: Function = global.get("dispatch")?;
        let complete: Function = global.get("complete")?;
        let close: Function = global.get("closeHost")?;
        while let Ok(event) = rx.recv() {
            match event {
                Event::Request(line) => dispatch.call::<_, ()>((line,))?,
                Event::Reply(id, reply) => {
                    requests.lock().unwrap().remove(&id);
                    complete.call::<_, ()>((id, reply))?
                }
                Event::Shutdown => close.call::<_, ()>(())?,
                Event::Done => break,
            }
            while ctx.execute_pending_job() {}
        }
        Ok(())
    })
}

fn main() -> Result<()> {
    let exe = env::current_exe()?;

    let data = PathBuf::from(
        env::args_os()
            .nth(1)
            .ok_or("Missing Spotify data directory")?,
    );
    let source = if let Some(hash) = env::args().nth(2) {
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Invalid Spotify digest".into());
        }
        let bytes = fs::read(
            data.parent()
                .ok_or("Missing app directory")?
                .join(format!("{hash}.mjs")),
        )?;
        if format!("{:x}", Sha256::digest(&bytes)) != hash {
            return Err("Spotify checksum mismatch".into());
        }
        bytes
    } else {
        verified(exe.parent().ok_or("Missing plugin directory")?)?
    };
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&data)?;
    run(data, source)
}
