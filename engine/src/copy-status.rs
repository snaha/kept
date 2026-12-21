// An SSH stream-local forward delivers one probe at a time. Reply from the
// runtime thread, without serializing the queue or waking the audio owner.
use std::{
    io,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::net::UnixListener;

pub fn listen(path: &Path) -> io::Result<Arc<AtomicBool>> {
    let listener = UnixListener::bind(path)?;
    let playing = Arc::new(AtomicBool::new(false));
    let state = Arc::downgrade(&playing);
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            if stream.writable().await.is_err() {
                continue;
            }
            // Only one bulk upload is supported. A disconnected sender frees
            // the slot on EOF, including when rsync is interrupted.
            while stream.readable().await.is_ok() {
                let mut probe = [0];
                match stream.try_read(&mut probe) {
                    Ok(1) if probe == [b'?'] => {}
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => continue,
                    _ => break,
                }
                let Some(status) = state.upgrade() else {
                    return;
                };
                let mode = if status.load(Ordering::Acquire) {
                    b'P'
                } else {
                    b'I'
                };
                if stream.try_write(&[mode]).ok() != Some(1) {
                    break;
                }
            }
        }
    });
    Ok(playing)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::UnixStream;

    async fn probe(stream: &UnixStream) -> u8 {
        stream.writable().await.unwrap();
        assert_eq!(stream.try_write(b"?").unwrap(), 1);
        let mut reply = [0];
        loop {
            stream.readable().await.unwrap();
            match stream.try_read(&mut reply) {
                Ok(1) => return reply[0],
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => continue,
                other => panic!("missing reply: {other:?}"),
            }
        }
    }

    #[tokio::test]
    async fn reports_current_playback_and_accepts_reconnection() {
        let path = std::env::temp_dir().join(format!("kept-status-{}.sock", std::process::id()));
        let status = listen(&path).unwrap();
        let stream = UnixStream::connect(&path).await.unwrap();
        assert_eq!(probe(&stream).await, b'I');
        status.store(true, Ordering::Release);
        assert_eq!(probe(&stream).await, b'P');
        drop(stream);
        let replacement = UnixStream::connect(&path).await.unwrap();
        std::fs::remove_file(path).unwrap();
        assert_eq!(probe(&replacement).await, b'P');
        status.store(false, Ordering::Release);
        assert_eq!(probe(&replacement).await, b'I');
    }
}
