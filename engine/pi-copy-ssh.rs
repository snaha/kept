// Standalone rsync transport. Build on the sender with rustc, without Cargo dependencies.
use std::{
    env, fs,
    io::{self, Read, Write},
    os::unix::{fs::DirBuilderExt, net::UnixStream},
    path::{Path, PathBuf},
    process::{self, Command, ExitCode, Stdio},
    sync::mpsc::{self, RecvTimeoutError},
    thread,
    time::{Duration, Instant},
};

const CHUNK: usize = 8192;
const DEFAULT_KIB: u32 = 192;
const WINDOW: u64 = 64 * 1024;
const INTERVAL: Duration = Duration::from_millis(250);
const STALE: Duration = Duration::from_millis(1500);
const RETRY: Duration = Duration::from_secs(5);
const REMOTE: &str = "/run/kept-pi/playback.sock";

struct Forward(PathBuf);

impl Forward {
    fn create() -> io::Result<Self> {
        let dir = PathBuf::from(format!("/tmp/kept-copy-{}", process::id()));
        fs::DirBuilder::new().mode(0o700).create(&dir)?;
        Ok(Self(dir.join("status")))
    }
}

impl Drop for Forward {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        let _ = fs::remove_dir(self.0.parent().unwrap());
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mode {
    Unknown,
    Playing,
    Idle,
}

impl Mode {
    fn delay(self, bytes: usize, kib: u32) -> Duration {
        if self == Self::Idle {
            Duration::ZERO
        } else {
            Duration::from_secs_f64(bytes as f64 / (f64::from(kib) * 1024.0))
        }
    }
}

struct Status {
    socket: Option<UnixStream>,
    mode: Mode,
    last: Instant,
    retry: Instant,
    checkpoint: u64,
}

impl Status {
    fn new(now: Instant) -> Self {
        Self {
            socket: None,
            mode: Mode::Unknown,
            last: now,
            retry: now,
            checkpoint: 0,
        }
    }

    // Pipeline one probe with each window through the same SSH connection.
    // The sender cannot queue megabytes at idle speed ahead of a resume.
    fn poll(&mut self, path: &Path, now: Instant, sent: u64) -> Mode {
        if self.socket.is_none() {
            if now < self.retry {
                return Mode::Unknown;
            }
            self.retry = now + INTERVAL;
            let Ok(mut stream) = UnixStream::connect(path) else {
                return Mode::Unknown;
            };
            if stream.set_read_timeout(Some(INTERVAL)).is_err()
                || stream.set_write_timeout(Some(INTERVAL)).is_err()
                || stream.write_all(b"?").is_err()
            {
                return Mode::Unknown;
            }
            self.socket = Some(stream);
            self.last = now;
            self.checkpoint = sent;
            return Mode::Unknown;
        }
        let elapsed = now.duration_since(self.last);
        if sent - self.checkpoint < WINDOW && elapsed < INTERVAL {
            return self.mode;
        }
        let stream = self.socket.as_mut().unwrap();
        let mut reply = [0];
        if stream.read_exact(&mut reply).is_err()
            || !matches!(reply[0], b'I' | b'P')
            || stream.write_all(b"?").is_err()
        {
            self.socket = None;
            self.mode = Mode::Unknown;
            self.retry = now + RETRY;
            return self.mode;
        }
        self.mode = match reply[0] {
            b'I' if elapsed < STALE => Mode::Idle,
            b'P' => Mode::Playing,
            _ => Mode::Unknown,
        };
        self.checkpoint = sent;
        self.last = now;
        self.mode
    }
}

fn read_chunk(input: &mut impl Read, buf: &mut [u8]) -> io::Result<usize> {
    loop {
        // macOS openrsync can pass a nonblocking stdin to its transport.
        match input.read(buf) {
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(5))
            }
            result => return result,
        }
    }
}

fn relay(ssh: &mut process::Child, path: &Path, kib: u32) -> io::Result<process::ExitStatus> {
    let mut output = ssh.stdin.take().unwrap();
    // Only the reader can block on rsync. SSH waits for forwarded sockets
    // to close, and rsync may keep stdin open while waiting for SSH to exit.
    let (tx, rx) = mpsc::sync_channel(0);
    thread::spawn(move || {
        let mut input = io::stdin().lock();
        let mut buf = [0; CHUNK];
        loop {
            let n = read_chunk(&mut input, &mut buf);
            let done = matches!(n, Ok(0) | Err(_));
            if tx.send((buf, n)).is_err() || done {
                return;
            }
        }
    });
    let start = Instant::now();
    let mut status = Status::new(start);
    let mut previous = None;
    let mut sent = 0u64;
    loop {
        let (buf, n) = match rx.recv_timeout(INTERVAL) {
            Ok((buf, n)) => (buf, n?),
            Err(RecvTimeoutError::Disconnected) => {
                return Err(io::Error::other("copy worker stopped"));
            }
            Err(RecvTimeoutError::Timeout) => {
                if let Some(result) = ssh.try_wait()? {
                    return Ok(result);
                }
                status = Status::new(Instant::now());
                continue;
            }
        };
        if n == 0 {
            drop(status);
            drop(output);
            return ssh.wait();
        }
        let now = Instant::now();
        let mode = status.poll(path, now, sent);
        if previous != Some(mode) {
            let label = match mode {
                Mode::Playing => "playing, capped",
                Mode::Idle => "idle, uncapped",
                Mode::Unknown => "unknown, capped",
            };
            eprintln!(
                "+{}ms Kept copy: {label} ({sent} bytes)",
                start.elapsed().as_millis()
            );
            previous = Some(mode);
        }
        output.write_all(&buf[..n])?;
        sent += n as u64;
        if let Some(delay) = mode.delay(n, kib).checked_sub(now.elapsed()) {
            thread::sleep(delay);
        }
    }
}

fn main() -> io::Result<ExitCode> {
    let kib = match env::var("KEPT_COPY_KIB") {
        Err(env::VarError::NotPresent) => DEFAULT_KIB,
        value => value
            .ok()
            .and_then(|v| v.parse().ok())
            .filter(|n| *n > 0)
            .ok_or_else(|| io::Error::other("KEPT_COPY_KIB must be a positive integer"))?,
    };
    let forward = Forward::create()?;
    let mut ssh = Command::new("ssh")
        .args(["-oControlPath=none", "-L"])
        .arg(format!("{}:{REMOTE}", forward.0.display()))
        .args(env::args_os().skip(1))
        .stdin(Stdio::piped())
        .spawn()?;
    let result = relay(&mut ssh, &forward.0, kib).inspect_err(|_| {
        let _ = ssh.kill();
        let _ = ssh.wait();
    })?;
    Ok(ExitCode::from(result.code().unwrap_or(1) as u8))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;

    #[test]
    fn only_fresh_idle_status_lifts_the_cap() {
        let start = Instant::now();
        let mut status = Status::new(start);
        let forward = Forward::create().unwrap();
        let path = forward.0.clone();
        let listener = UnixListener::bind(&path).unwrap();
        assert_eq!(status.poll(&path, start, 0), Mode::Unknown);
        let (mut engine, _) = listener.accept().unwrap();
        let mut probe = [0];
        engine.read_exact(&mut probe).unwrap();
        assert_eq!(&probe, b"?");
        engine.write_all(b"I").unwrap();
        let now = start + INTERVAL;
        assert_eq!(status.poll(&path, now, 0), Mode::Idle);
        engine.write_all(b"P").unwrap();
        assert_eq!(status.poll(&path, now, WINDOW - 1), Mode::Idle);
        assert_eq!(status.poll(&path, now, WINDOW), Mode::Playing);
        engine.write_all(b"I").unwrap();
        let late = now + STALE;
        assert_eq!(status.poll(&path, late, WINDOW), Mode::Unknown);
        engine.write_all(b"I").unwrap();
        assert_eq!(status.poll(&path, late + INTERVAL, WINDOW), Mode::Idle);
        drop(engine);
        assert_eq!(
            status.poll(&path, late + 2 * INTERVAL, WINDOW),
            Mode::Unknown
        );
        let retry = late + 2 * INTERVAL + RETRY;
        assert_eq!(status.poll(&path, retry, WINDOW), Mode::Unknown);
        let (mut next, _) = listener.accept().unwrap();
        next.write_all(b"P").unwrap();
        assert_eq!(status.poll(&path, retry + INTERVAL, WINDOW), Mode::Playing);
        drop(forward);
        assert!(!path.parent().unwrap().exists());
    }

    #[test]
    fn cap_applies_to_playing_and_unknown_only() {
        let delay = Duration::from_secs(1);
        for mode in [Mode::Playing, Mode::Unknown] {
            assert_eq!(mode.delay(CHUNK, 8), delay);
        }
        assert_eq!(Mode::Idle.delay(CHUNK, 8), Duration::ZERO);
    }

    #[test]
    fn retries_nonblocking_read() {
        struct Input(bool);
        impl Read for Input {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                if !self.0 {
                    self.0 = true;
                    return Err(io::ErrorKind::WouldBlock.into());
                }
                buf[0] = 1;
                Ok(1)
            }
        }
        let mut bytes = [0; CHUNK];
        assert_eq!(read_chunk(&mut Input(false), &mut bytes).unwrap(), 1);
        assert_eq!(bytes[0], 1);
    }
}
