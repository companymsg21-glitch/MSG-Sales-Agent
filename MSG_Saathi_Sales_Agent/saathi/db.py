"""SQLite CRM, adapted from the OpenCloser local CRM concept; no seed leads."""
import sqlite3, json, re, hashlib
from datetime import datetime, timezone
from contextlib import contextmanager

def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")

def clean(value, n=500):
    return " ".join(str(value or "").split())[:n]

def yes(value):
    return str(value).strip().lower() in {"true", "1", "yes", "y"}

def normalized_phone(value):
    raw = str(value or "").strip()
    if not raw.startswith("+"): return ""
    p = re.sub(r"[^\d]", "", raw)
    return "+" + p if 8 <= len(p) <= 15 else ""

def email_ok(s):
    return bool(re.fullmatch(r"[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+", s or ""))

class DB:
    def __init__(self, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(path, timeout=10)
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript("""
        PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS leads(
          id INTEGER PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL,
          company TEXT NOT NULL, city TEXT, category TEXT, website TEXT,
          source_url TEXT, signal TEXT, evidence TEXT, email TEXT, phone TEXT,
          demo INTEGER NOT NULL DEFAULT 0, score INTEGER DEFAULT 0,
          stage TEXT DEFAULT 'discovered', reason TEXT DEFAULT '',
          consent_email TEXT DEFAULT '', consent_wa TEXT DEFAULT '',
          suppression INTEGER DEFAULT 0, budget INTEGER DEFAULT 0,
          authority INTEGER DEFAULT 0, need INTEGER DEFAULT 0, timeline INTEGER DEFAULT 0,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS messages(
          id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id),
          channel TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT, body TEXT,
          status TEXT NOT NULL DEFAULT 'draft', approved INTEGER DEFAULT 0,
          mode TEXT NOT NULL DEFAULT 'manual', created_at TEXT NOT NULL,
          sent_at TEXT, remote_id TEXT DEFAULT '', error TEXT DEFAULT '',
          UNIQUE(lead_id,channel,kind));
        CREATE TABLE IF NOT EXISTS routes(lead_id INTEGER REFERENCES leads(id), channel TEXT, profile TEXT NOT NULL, PRIMARY KEY(lead_id,channel));
        CREATE TABLE IF NOT EXISTS replies(
          id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id),
          channel TEXT, external_id TEXT UNIQUE NOT NULL, body TEXT, intent TEXT, created_at TEXT);
        CREATE TABLE IF NOT EXISTS events(
          id INTEGER PRIMARY KEY, lead_id INTEGER, kind TEXT, detail TEXT, ts TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS website_audits(lead_id INTEGER PRIMARY KEY REFERENCES leads(id), observation TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS insights(lead_id INTEGER PRIMARY KEY REFERENCES leads(id), notes TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS runs(
          id INTEGER PRIMARY KEY, ts TEXT NOT NULL, discovered INTEGER, qualified INTEGER,
          drafted INTEGER, sent INTEGER, errors INTEGER, duration_ms INTEGER);
        CREATE TABLE IF NOT EXISTS suppression(
          contact TEXT PRIMARY KEY, reason TEXT, ts TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS lead_email ON leads(email);
        CREATE INDEX IF NOT EXISTS lead_phone ON leads(phone);
        CREATE INDEX IF NOT EXISTS message_status ON messages(status);
        """)
        cols={r[1] for r in self.conn.execute("PRAGMA table_info(messages)")}
        if "sender_profile" not in cols:
            self.conn.execute("ALTER TABLE messages ADD COLUMN sender_profile TEXT DEFAULT 'primary'")
            self.conn.commit()
    def close(self): self.conn.close()
    def rows(self, sql, params=()):
        return [dict(x) for x in self.conn.execute(sql, params)]
    def one(self, sql, params=()):
        r=self.conn.execute(sql, params).fetchone()
        return dict(r) if r else None
    @contextmanager
    def tx(self):
        with self.conn: yield self.conn
    def audit(self, kind, detail, lead=None):
        self.conn.execute("INSERT INTO events(lead_id,kind,detail,ts) VALUES(?,?,?,?)",
                          (lead,kind,clean(detail,800),now()))
        self.conn.commit()
    def add(self, row, demo=False):
        company=clean(row.get("company"),160)
        if not company: return None, False
        city=clean(row.get("city"),100); category=clean(row.get("category"),100)
        email=clean(row.get("email"),254).lower()
        if not email_ok(email): email=""
        phone=normalized_phone(row.get("phone"))
        website=clean(row.get("website"),500); source=clean(row.get("source_url"),500)
        signal=clean(row.get("signal"),100); evidence=clean(row.get("evidence"),500)
        if demo: email=phone=""
        fp=hashlib.sha256(f"{int(demo)}|{company.casefold()}|{city.casefold()}".encode()).hexdigest()
        with self.tx() as c:
            existing=c.execute("SELECT id FROM leads WHERE fingerprint=?",(fp,)).fetchone()
            if existing:
                existing_id=existing[0]
                # Add missing contact/evidence without replacing stored facts or consent.
                old=c.execute("SELECT * FROM leads WHERE id=?",(existing_id,)).fetchone()
                updates={k:v for k,v in {"email":email,"phone":phone,"website":website,"source_url":source,
                    "signal":signal,"evidence":evidence,"category":category}.items() if v and not old[k]}
                if updates:
                    assignments=",".join(f"{k}=?" for k in updates)
                    c.execute(f"UPDATE leads SET {assignments},updated_at=? WHERE id=?",(*updates.values(),now(),existing_id))
                if (email or phone) and not old["email"] and not old["phone"]:
                    c.execute("UPDATE messages SET status='cancelled' WHERE lead_id=? AND channel='manual' AND status='draft'",(existing_id,))
                return existing_id,False
            # Never merge different companies merely for sharing a contact.
            cur=c.execute("""INSERT INTO leads(fingerprint,company,city,category,website,source_url,
              signal,evidence,email,phone,demo,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
              (fp,company,city,category,website,source,signal,evidence,email,phone,int(demo),now(),now()))
            id=cur.lastrowid
        self.audit("discovered",source or "local import",id)
        return id,True
    def consent(self, id, channel, proof):
        if channel not in ("email","whatsapp"): raise ValueError("Invalid channel")
        proof=clean(proof,500)
        if len(proof)<12: raise ValueError("Record meaningful opt-in evidence (when, how, scope)")
        lead=self.one("SELECT * FROM leads WHERE id=?",(id,))
        if not lead or lead["demo"] or lead["suppression"]: raise ValueError("No eligible lead")
        contact=lead["email" if channel=="email" else "phone"]
        if not contact: raise ValueError("No valid contact")
        if self.one("SELECT contact FROM suppression WHERE contact=?",(contact,)):
            raise ValueError("Contact is suppressed")
        field="consent_email" if channel=="email" else "consent_wa"
        with self.tx() as c:
            c.execute(f"UPDATE leads SET {field}=?,updated_at=? WHERE id=?",(now()+" | "+proof,now(),id))
        self.audit("consent_recorded",channel,id)
    def stop(self,id,reason="Opt-out"):
        lead=self.one("SELECT * FROM leads WHERE id=?",(id,))
        if not lead: raise ValueError("Lead not found")
        with self.tx() as c:
            for contact in [lead["phone"],lead["email"]]:
                if contact: c.execute("INSERT OR IGNORE INTO suppression VALUES(?,?,?)",(contact,reason,now()))
            c.execute("UPDATE leads SET suppression=1, stage='opted_out',updated_at=? WHERE id=?",(now(),id))
            c.execute("UPDATE messages SET status='cancelled' WHERE lead_id=? AND status IN ('draft','approved')",(id,))
        self.audit("opt_out",reason,id)
