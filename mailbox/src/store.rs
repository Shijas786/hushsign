use anyhow::{ensure, Result};
use rusqlite::{params, Connection};
use serde::Serialize;

pub const MAX_ITEM: usize = 8 * 1024;
const MAX_PER_ROOM: i64 = 500;
const KEEP_SECS: i64 = 30 * 24 * 3600;
const MAX_TOTAL: i64 = 400 * 1024 * 1024;
const PAGE_BYTES: usize = 24 * 1024;
/// Our second signer pays the gas for each visitor, so visits are limited.
const TRIES_PER_HOUR: i64 = 15;
const TRIES_PER_DAY: i64 = 40;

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
            "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
             CREATE TABLE IF NOT EXISTS items(
               seq INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, id TEXT NOT NULL,
               data TEXT NOT NULL, at INTEGER NOT NULL DEFAULT (unixepoch()), UNIQUE(room, id));
             CREATE TABLE IF NOT EXISTS tries(
               secret TEXT PRIMARY KEY, at INTEGER NOT NULL DEFAULT (unixepoch()),
               gas INTEGER NOT NULL DEFAULT 0, fund INTEGER NOT NULL DEFAULT 0);",
        )?;
        Ok(Self(db))
    }

    /// Storing the same id twice is a no-op, so clients can safely resend.
    pub fn put(&self, room: &str, id: &str, data: &str) -> Result<()> {
        ensure!(is_hex(room, 64) && is_hex(id, 32), "bad room or id");
        ensure!(!data.is_empty() && data.len() <= MAX_ITEM, "bad size");
        // Rooms expire whole: an old message in an active room can still be needed.
        self.0.execute(
            "DELETE FROM items WHERE room IN
               (SELECT room FROM items GROUP BY room HAVING max(at) < unixepoch() - ?1)",
            [KEEP_SECS],
        )?;
        let used: i64 = self.0.query_row(
            "SELECT (page_count - freelist_count) * page_size
             FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()",
            [],
            |r| r.get(0),
        )?;
        ensure!(used < MAX_TOTAL, "the mailbox is full");
        let n: i64 =
            self.0.query_row("SELECT count(*) FROM items WHERE room = ?1", [room], |r| r.get(0))?;
        ensure!(n < MAX_PER_ROOM, "room is full");
        self.0.execute(
            "INSERT OR IGNORE INTO items(room, id, data) VALUES (?1, ?2, ?3)",
            params![room, id, data],
        )?;
        Ok(())
    }

    /// Hands a visitor's room to our second signer. Asking again for the same room only extends the visit.
    /// Rows are kept for good, so a room reopened later is never paid twice.
    pub fn invite(&self, secret: &str) -> Result<()> {
        ensure!(
            secret.len() == 43 && secret.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "bad room link"
        );
        let known: i64 =
            self.0.query_row("SELECT count(*) FROM tries WHERE secret = ?1", [secret], |r| r.get(0))?;
        if known > 0 {
            // Coming back to a room wakes our signer again. Its gifts stay spent.
            self.0.execute("UPDATE tries SET at = unixepoch() WHERE secret = ?1", [secret])?;
            return Ok(());
        }
        let (day, hour): (i64, i64) = self.0.query_row(
            "SELECT count(*), count(*) FILTER (WHERE at > unixepoch() - 3600) FROM tries WHERE at > unixepoch() - 86400",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        ensure!(day < TRIES_PER_DAY && hour < TRIES_PER_HOUR, "Our signer is busy. Try again in an hour.");
        self.0.execute("INSERT INTO tries(secret) VALUES (?1)", [secret])?;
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
    fn active_rooms_keep_old_messages() {
        let s = Store::open(":memory:").unwrap();
        let (a, b) = ("a".repeat(64), "b".repeat(64));
        s.put(&a, &"1".repeat(32), "safe").unwrap();
        s.put(&b, &"1".repeat(32), "gone").unwrap();
        s.0.execute("UPDATE items SET at = at - 40 * 24 * 3600", []).unwrap();
        s.0.execute("INSERT INTO items(room, id, data) VALUES (?1, 'x', 'new')", [&a]).unwrap();
        s.put(&a, &"2".repeat(32), "newer").unwrap();
        assert_eq!(s.get(&a, 0).unwrap().0.len(), 3);
        assert!(s.get(&b, 0).unwrap().0.is_empty());
    }

    #[test]
    fn limits_visits() {
        let s = Store::open(":memory:").unwrap();
        for i in 0..TRIES_PER_HOUR {
            s.invite(&format!("{i:043}")).unwrap();
        }
        assert!(s.invite(&"a".repeat(43)).is_err());
        s.invite(&format!("{:043}", 0)).unwrap();
        s.0.execute("UPDATE tries SET at = at - 4000", []).unwrap();
        s.invite(&"a".repeat(43)).unwrap();
        assert!(s.invite("short").is_err());

        s.0.execute("UPDATE tries SET gas = 1, at = at - 90000", []).unwrap();
        s.invite(&"b".repeat(43)).unwrap();
        s.invite(&"a".repeat(43)).unwrap();
        let paid: i64 = s.0.query_row("SELECT gas FROM tries WHERE secret = ?1", ["a".repeat(43)], |r| r.get(0)).unwrap();
        assert_eq!(paid, 1);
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
