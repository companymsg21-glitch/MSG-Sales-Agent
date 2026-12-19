use log::info;
use rusqlite::Connection;
use std::fs;
use tauri::{AppHandle, Manager};

pub fn init(app_handle: &AppHandle) {
    let app_dir = app_handle
        .path()
        .app_data_dir()
        .expect("Failed to get app data directory");

    if !app_dir.exists() {
        fs::create_dir_all(&app_dir).expect("Failed to create app data directory");
    }

    let db_path = app_dir.join("opencloser.db");
    let conn = Connection::open(&db_path).expect("Failed to open SQLite database");

    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
        ",
    )
    .expect("Failed to set pragmas");

    // Initialize Schema
    create_schema(&conn);

    // Run migrations for existing databases
    run_migrations(&conn);

    // Seed data if empty
    let count: i32 = conn
        .query_row("SELECT COUNT(*) FROM leads", [], |row| row.get(0))
        .unwrap_or(0);

    if count == 0 {
        seed_data(&conn);
    } else {
        info!("Database already seeded with {} leads.", count);
    }
}

pub(crate) fn create_schema(conn: &Connection) {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS leads (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            company TEXT NOT NULL,
            phone TEXT NOT NULL,
            email TEXT DEFAULT '',
            title TEXT DEFAULT '',
            linkedin_url TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            industry TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'Discovery',
            score INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS call_logs (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL,
            provider TEXT DEFAULT 'gemini',
            duration_seconds INTEGER DEFAULT 0,
            transcript TEXT DEFAULT '[]',
            status TEXT NOT NULL DEFAULT 'pending',
            sentiment TEXT DEFAULT 'Neutral',
            objections_handled TEXT DEFAULT '[]',
            emotion_log TEXT DEFAULT '[]',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(lead_id) REFERENCES leads(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS campaigns (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            query TEXT DEFAULT '',
            location TEXT DEFAULT '',
            target_criteria TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            leads_found INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS lead_notes (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(lead_id) REFERENCES leads(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS activities (
            id TEXT PRIMARY KEY,
            lead_id TEXT NOT NULL,
            type TEXT NOT NULL,
            description TEXT DEFAULT '',
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            duration INTEGER DEFAULT 0,
            FOREIGN KEY(lead_id) REFERENCES leads(id) ON DELETE CASCADE
        );
        
        CREATE INDEX IF NOT EXISTS idx_call_logs_lead_id ON call_logs(lead_id);
        CREATE INDEX IF NOT EXISTS idx_call_logs_created_at ON call_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_lead_notes_lead_id ON lead_notes(lead_id);
        CREATE INDEX IF NOT EXISTS idx_activities_lead_id ON activities(lead_id);
        ",
    )
    .expect("Failed to create database schema");
}


