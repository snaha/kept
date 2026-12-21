use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub fn database(root: &Path) -> Result<PathBuf> {
    let dir = if let Some(dir) = std::env::var_os("ND_DATAFOLDER") {
        PathBuf::from(dir)
    } else if let Some(dir) = std::env::var_os("XDG_DATA_HOME") {
        PathBuf::from(dir).join("kept-engine")
    } else {
        PathBuf::from(std::env::var_os("HOME").ok_or("Set ND_DATAFOLDER")?)
            .join(".local/share/kept-engine")
    };
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(format!(
        "catalog-{:x}.sqlite",
        md5::compute(root.as_os_str().as_encoded_bytes())
    ));
    let db = Connection::open(&file)?;
    db.execute_batch("PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS tags(id TEXT PRIMARY KEY,stamp TEXT NOT NULL,album TEXT NOT NULL,song TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS player(id INTEGER PRIMARY KEY,state TEXT NOT NULL);")?;
    Ok(file)
}

pub struct Cache(Connection);
impl Cache {
    pub fn begin(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch(
            "PRAGMA temp_store=MEMORY;
            CREATE TEMP TABLE seen(id TEXT PRIMARY KEY);
            BEGIN DEFERRED;",
        )?;
        Ok(Self(db))
    }
    pub fn lookup(&self, id: &str, stamp: &str) -> Result<Option<(Value, Value)>> {
        self.0
            .prepare_cached("INSERT INTO seen VALUES (?)")?
            .execute([id])?;
        let row = self
            .0
            .prepare_cached("SELECT album,song FROM tags WHERE id=? AND stamp=?")?
            .query_row([id, stamp], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .optional()?;
        Ok(row.and_then(|(a, s)| {
            Some((
                serde_json::from_str(&a).ok()?,
                serde_json::from_str(&s).ok()?,
            ))
        }))
    }
    pub fn save(&mut self, rows: Vec<(String, String, Value, Value)>) -> Result<()> {
        // Release the read snapshot before writing. A queue update on the other
        // connection may have committed while the scanner read the files.
        self.0.execute_batch("COMMIT")?;
        let tx = self.0.transaction()?;
        for (id, stamp, album, song) in rows {
            tx.prepare_cached("INSERT OR REPLACE INTO tags VALUES (?,?,?,?)")?
                .execute(params![id, stamp, album.to_string(), song.to_string()])?;
        }
        tx.execute("DELETE FROM tags WHERE id NOT IN (SELECT id FROM seen)", [])?;
        tx.commit()?;
        Ok(())
    }
}

pub fn player_db(path: &Path) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_millis(100))?;
    Ok(db)
}
