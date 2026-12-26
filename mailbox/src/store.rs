use anyhow::{ensure, Result};
use rusqlite::{params, Connection};
use serde::Serialize;

pub const MAX_ITEM: usize = 8 * 1024;
const MAX_PER_ROOM: i64 = 500;
const KEEP_SECS: i64 = 30 * 24 * 3600;
const PAGE_BYTES: usize = 24 * 1024;

#[derive(Serialize)]
pub struct Item {
    pub seq: i64,
    pub id: String,
    pub data: String,
}

pub struct Store(Connection);

fn is_hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Store {
    pub fn open(path: &str) -> Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS items(
               seq INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, id TEXT NOT NULL,
               data TEXT NOT NULL, at INTEGER NOT NULL DEFAULT (unixepoch()), UNIQUE(room, id));",
        )?;
        Ok(Self(db))
    }

    /// Storing the same id twice is a no-op, so clients can safely resend.
    pub fn put(&self, room: &str, id: &str, data: &str) -> Result<()> {
        ensure!(is_hex(room, 64) && is_hex(id, 32), "bad room or id");
        ensure!(!data.is_empty() && data.len() <= MAX_ITEM, "bad size");
        self.0.execute("DELETE FROM items WHERE at < unixepoch() - ?1", [KEEP_SECS])?;
        let n: i64 =
            self.0.query_row("SELECT count(*) FROM items WHERE room = ?1", [room], |r| r.get(0))?;
        ensure!(n < MAX_PER_ROOM, "room is full");
        self.0.execute(
            "INSERT OR IGNORE INTO items(room, id, data) VALUES (?1, ?2, ?3)",
            params![room, id, data],
        )?;
        Ok(())
    }

    /// Returns a page of items and whether more are waiting.
    pub fn get(&self, room: &str, after: i64) -> Result<(Vec<Item>, bool)> {
        ensure!(is_hex(room, 64), "bad room");
        let mut q = self
            .0
            .prepare("SELECT seq, id, data FROM items WHERE room = ?1 AND seq > ?2 ORDER BY seq")?;
        let mut rows = q.query(params![room, after])?;
        let (mut out, mut size) = (Vec::new(), 0);
        while let Some(r) = rows.next()? {
            let item = Item { seq: r.get(0)?, id: r.get(1)?, data: r.get(2)? };
            size += item.data.len();
            if size > PAGE_BYTES && !out.is_empty() {
                return Ok((out, true));
            }
            out.push(item);
        }
        Ok((out, false))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_once_and_pages() {
        let s = Store::open(":memory:").unwrap();
        let (a, b) = ("a".repeat(64), "b".repeat(64));
        for i in 0..5 {
            s.put(&a, &format!("{i:032x}"), &"x".repeat(MAX_ITEM)).unwrap();
        }
        s.put(&a, &format!("{:032x}", 0), "changed").unwrap();
        let (page, more) = s.get(&a, 0).unwrap();
        assert_eq!((page.len(), more), (3, true));
        assert_eq!(page[0].data.len(), MAX_ITEM);
        let (rest, more) = s.get(&a, page[2].seq).unwrap();
        assert_eq!((rest.len(), more), (2, false));
        assert!(s.get(&b, 0).unwrap().0.is_empty());
    }

    #[test]
    fn rejects_bad_input() {
        let s = Store::open(":memory:").unwrap();
        let (room, id) = ("a".repeat(64), "1".repeat(32));
        assert!(s.put("nope", &id, "x").is_err());
        assert!(s.put(&room, "nope", "x").is_err());
        assert!(s.put(&room, &id, &"x".repeat(MAX_ITEM + 1)).is_err());
    }
}
