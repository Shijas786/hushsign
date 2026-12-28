use anyhow::{ensure, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::{
    cell::Cell,
    time::{Duration, Instant},
};

pub const MAX_ITEM: usize = 24 * 1024;
/// A withdrawal is one proof and its notes, as hex.
const MAX_RELAY: usize = 16 * 1024;
// selector + the first 22 words of relay(Proof, Params, NoteData[]).
const NULLIFIER: usize = 10 + 22 * 64;
const MAX_WAITING: i64 = 50;
const MAX_PER_ROOM: i64 = 500;
const KEEP_SECS: i64 = 30 * 24 * 3600;
const CLEAN_EVERY: Duration = Duration::from_secs(600);
const MAX_TOTAL: i64 = 400 * 1024 * 1024;
const PAGE_BYTES: usize = 24 * 1024;
/// Our second signer funds a Safe for each visitor, so visits are limited.
const TRIES_PER_HOUR: i64 = 15;
const TRIES_PER_DAY: i64 = 40;

#[derive(Serialize)]
pub struct Item {
    pub seq: i64,
    pub id: String,
    pub data: String,
}

/// The connection, and when expired rooms were last removed.
pub struct Store(Connection, Cell<Option<Instant>>);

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
               fund INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE IF NOT EXISTS pool(
               seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL,
               data TEXT NOT NULL, UNIQUE(kind, id));
             CREATE TABLE IF NOT EXISTS relays(
               id TEXT PRIMARY KEY, data TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'new', tx TEXT,
               raw TEXT, at INTEGER NOT NULL DEFAULT (unixepoch()));",
        )?;
        Ok(Self(db, Cell::new(None)))
    }

    /// Storing the same id twice is a no-op, so clients can safely resend.
    pub fn put(&self, room: &str, id: &str, data: &str) -> Result<()> {
        ensure!(is_hex(room, 64) && is_hex(id, 32), "bad room or id");
        ensure!(!data.is_empty() && data.len() <= MAX_ITEM, "bad size");
        // Rooms expire whole: an old message in an active room can still be needed.
        // This reads every message, so a full mailbox must not repeat it for each one.
        if self.1.get().is_none_or(|last| last.elapsed() > CLEAN_EVERY) {
            self.0.execute(
                "DELETE FROM items WHERE room IN
                   (SELECT room FROM items GROUP BY room HAVING max(at) < unixepoch() - ?1)",
                [KEEP_SECS],
            )?;
            self.1.set(Some(Instant::now()));
        }
        let used: i64 = self.0.query_row(
            "SELECT (page_count - freelist_count) * page_size
             FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size()",
            [],
            |r| r.get(0),
        )?;
        ensure!(used < MAX_TOTAL, "the mailbox is full");
        let n: i64 =
            self.0
                .query_row("SELECT count(*) FROM items WHERE room = ?1", [room], |r| {
                    r.get(0)
                })?;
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
            secret.len() == 43
                && secret
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "bad room link"
        );
        let known: i64 = self.0.query_row(
            "SELECT count(*) FROM tries WHERE secret = ?1",
            [secret],
            |r| r.get(0),
        )?;
        if known > 0 {
            // Coming back to a room wakes our signer again. Its gifts stay spent.
            self.0.execute(
                "UPDATE tries SET at = unixepoch() WHERE secret = ?1",
                [secret],
            )?;
            return Ok(());
        }
        let (day, hour): (i64, i64) = self.0.query_row(
            "SELECT count(*), count(*) FILTER (WHERE at > unixepoch() - 3600) FROM tries WHERE at > unixepoch() - 86400",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        ensure!(
            day < TRIES_PER_DAY && hour < TRIES_PER_HOUR,
            "Our signer is busy. Try again in an hour."
        );
        self.0
            .execute("INSERT INTO tries(secret) VALUES (?1)", [secret])?;
        Ok(())
    }

    pub fn relay_status(&self, id: &str) -> Result<Option<(String, Option<String>)>> {
        ensure!(is_hex(id, 32), "bad id");
        Ok(self
            .0
            .query_row("SELECT state, tx FROM relays WHERE id = ?1", [id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?)
    }

    /// Only canonical single-input withdrawals: proof -> pubSignals -> nullifierHashes[0].
    pub fn check_withdrawal(data: &str) -> Result<()> {
        ensure!(
            data.len() <= MAX_RELAY
                && data.len() >= NULLIFIER + 64
                && data.starts_with("0xace97342")
                && (data.len() - 10) % 64 == 0
                && is_hex(&data[10..], data.len() - 10),
            "bad withdrawal"
        );
        let word = |i: usize| &data[10 + i * 64..10 + (i + 1) * 64];
        for (index, value) in [(0, 0x60), (11, 0x120), (12, 8), (13, 0x100), (21, 1)] {
            ensure!(
                word(index) == format!("{value:064x}"),
                "bad withdrawal layout"
            );
        }
        Ok(())
    }

    /// Queues a verified withdrawal. Serialize admission across concurrent preflights.
    pub fn relay(&self, id: &str, data: &str) -> Result<(String, Option<String>)> {
        let transaction = rusqlite::Transaction::new_unchecked(
            &self.0,
            rusqlite::TransactionBehavior::Immediate,
        )?;
        if let Some(status) = self.relay_status(id)? {
            return Ok(status);
        }
        Self::check_withdrawal(data)?;
        let (waiting, duplicate): (i64, bool) = self.0.query_row(
            "SELECT count(*), count(*) FILTER (WHERE substr(data, ?1, 64) = ?2 COLLATE NOCASE)
             FROM relays WHERE state IN ('new', 'sent')",
            params![NULLIFIER + 1, &data[NULLIFIER..NULLIFIER + 64]],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        ensure!(!duplicate, "This note already has a pending withdrawal.");
        ensure!(
            waiting < MAX_WAITING,
            "Too many withdrawals are waiting. Try again in a minute."
        );
        self.0.execute(
            "INSERT OR IGNORE INTO relays(id, data) VALUES (?1, ?2)",
            params![id, data],
        )?;
        transaction.commit()?;
        Ok(("new".into(), None))
    }

    /// The pool's public records: event logs, approved deposits and the approval service's public key.
    /// Everyone gets the same pages, so asking says nothing about which payment is yours.
    pub fn pool(&self, after: i64) -> Result<(Vec<Item>, bool)> {
        self.page(
            "SELECT seq, kind, data FROM pool WHERE seq > ?1 ORDER BY seq",
            params![after],
        )
    }

    /// Returns a page of items and whether more are waiting.
    pub fn get(&self, room: &str, after: i64) -> Result<(Vec<Item>, bool)> {
        ensure!(is_hex(room, 64), "bad room");
        self.page(
            "SELECT seq, id, data FROM items WHERE room = ?1 AND seq > ?2 ORDER BY seq",
            params![room, after],
        )
    }

    fn page(&self, sql: &str, with: impl rusqlite::Params) -> Result<(Vec<Item>, bool)> {
        let mut q = self.0.prepare(sql)?;
        let mut rows = q.query(with)?;
        let (mut out, mut size) = (Vec::new(), 0);
        while let Some(r) = rows.next()? {
            let item = Item {
                seq: r.get(0)?,
                id: r.get(1)?,
                data: r.get(2)?,
            };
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
            s.put(&a, &format!("{i:032x}"), &"x".repeat(MAX_ITEM / 3))
                .unwrap();
        }
        s.put(&a, &format!("{:032x}", 0), "changed").unwrap();
        let (page, more) = s.get(&a, 0).unwrap();
        assert_eq!((page.len(), more), (3, true));
        assert_eq!(page[0].data.len(), MAX_ITEM / 3);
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
        s.0.execute("UPDATE items SET at = at - 40 * 24 * 3600", [])
            .unwrap();
        s.0.execute(
            "INSERT INTO items(room, id, data) VALUES (?1, 'x', 'new')",
            [&a],
        )
        .unwrap();
        s.put(&a, &"2".repeat(32), "newer").unwrap();
        assert_eq!(s.get(&b, 0).unwrap().0.len(), 1);
        s.1.set(None);
        s.put(&a, &"3".repeat(32), "newest").unwrap();
        assert_eq!(s.get(&a, 0).unwrap().0.len(), 4);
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

        s.0.execute("UPDATE tries SET fund = 1, at = at - 90000", [])
            .unwrap();
        s.invite(&"b".repeat(43)).unwrap();
        s.invite(&"a".repeat(43)).unwrap();
        let paid: i64 =
            s.0.query_row(
                "SELECT fund FROM tries WHERE secret = ?1",
                ["a".repeat(43)],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(paid, 1);
    }

    #[test]
    fn queues_a_withdrawal_once() {
        let s = Store::open(":memory:").unwrap();
        let id = "1".repeat(32);
        let withdrawal = |n: i64| {
            let mut words = [0; 23];
            words[0] = 0x60;
            words[11..14].copy_from_slice(&[0x120, 8, 0x100]);
            words[21..].copy_from_slice(&[1, n]);
            format!("0xace97342{}", words.map(|w| format!("{w:064x}")).concat())
        };
        assert!(s.relay(&id, "0xabcd").is_err());
        assert_eq!(s.relay(&id, &withdrawal(1)).unwrap(), ("new".into(), None));
        assert!(s.relay(&"2".repeat(32), &withdrawal(1)).is_err());
        s.0.execute("UPDATE relays SET state = 'done', tx = '0x1'", [])
            .unwrap();
        for i in 2..MAX_WAITING + 2 {
            s.relay(&format!("{i:032x}"), &withdrawal(i)).unwrap();
        }
        assert!(s.relay(&"f".repeat(32), &withdrawal(99)).is_err());
        assert_eq!(
            s.relay(&id, "0xffff").unwrap(),
            ("done".into(), Some("0x1".into()))
        );
        assert!(s.relay(&"2".repeat(32), "abcd").is_err());
        assert!(s.relay("nope", "0xabcd").is_err());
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
