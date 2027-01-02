//! Test scaffolding: fresh in-memory SQLite database + minimal seed helpers.
//! Used by manager + lifecycle tests that need a real DB without touching the
//! filesystem.

use std::path::Path;
use std::sync::atomic::{AtomicI32, Ordering};

use sea_orm::{ConnectOptions, ConnectionTrait, Database, DatabaseConnection, DbBackend, Statement};
use sea_orm_migration::MigratorTrait;
use tokio::sync::OnceCell;

use crate::db::error::DbError;
use crate::db::migration::Migrator;
use crate::db::service::{conversation_service, folder_service};
use crate::db::AppDatabase;
use crate::models::agent::AgentType;

static SCHEMA_SNAPSHOT: OnceCell<String> = OnceCell::const_new();

fn quote_ident(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

async fn append_table_rows(
    conn: &DatabaseConnection,
    table: &str,
    columns: &[String],
    out: &mut String,
) {
    if columns.is_empty() {
        return;
    }
    let quoted_table = quote_ident(table);
    let col_list = columns
        .iter()
        .map(|c| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ");
    let quoted_vals = columns
        .iter()
        .map(|c| format!("quote({})", quote_ident(c)))
        .collect::<Vec<_>>()
        .join(" || ',' || ");
    let sql_escaped_table = quoted_table.replace('\'', "''");
    let sql_escaped_cols = col_list.replace('\'', "''");
    let query = format!(
        "SELECT 'INSERT INTO {sql_escaped_table} ({sql_escaped_cols}) VALUES (' || {quoted_vals} || ');' AS stmt FROM {quoted_table}"
    );
    let rows = conn
        .query_all_raw(Statement::from_string(DbBackend::Sqlite, query))
        .await
        .expect("dump seed rows");
    for row in rows {
        let stmt: String = row.try_get("", "stmt").expect("seed insert stmt");
        out.push_str(&stmt);
        out.push('\n');
    }
}

/// Runs `Migrator::up` once per test binary and serializes the resulting final
/// DDL and seeded rows (including `seaql_migrations` and `sqlite_sequence`)
/// into a single SQL script, avoiding 100+ migration round-trips per test.
async fn build_schema_snapshot() -> String {
    let mut opts = ConnectOptions::new("sqlite::memory:");
    opts.sqlx_logging(false);
    let conn = Database::connect(opts)
        .await
        .expect("open template in-memory sqlite");
    conn.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "PRAGMA foreign_keys=ON;".to_owned(),
    ))
    .await
    .expect("foreign_keys pragma");
    Migrator::up(&conn, None)
        .await
        .map_err(|e| DbError::Migration(e.to_string()))
        .expect("run migrations on template");

    let mut script = String::from("PRAGMA foreign_keys=OFF;\nBEGIN;\n");

    let tables = conn
        .query_all_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT name, sql FROM sqlite_master \
             WHERE type = 'table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' \
             ORDER BY rowid"
                .to_owned(),
        ))
        .await
        .expect("query sqlite_master tables");

    let mut vtable_prefixes = Vec::new();
    let mut all_tables = Vec::with_capacity(tables.len());
    for row in tables {
        let name: String = row.try_get("", "name").expect("table name");
        let ddl: String = row.try_get("", "sql").expect("table sql");
        let is_virtual = ddl
            .trim_start()
            .to_ascii_uppercase()
            .starts_with("CREATE VIRTUAL TABLE");
        if is_virtual {
            vtable_prefixes.push(format!("{name}_"));
        }
        all_tables.push((name, ddl, is_virtual));
    }

    let mut data_tables = Vec::with_capacity(all_tables.len());
    let mut virtual_tables = Vec::new();
    for (name, ddl, is_virtual) in all_tables {
        // Virtual table modules (e.g. FTS5) create and initialize their own
        // `<vtable>_*` shadow tables when `CREATE VIRTUAL TABLE` executes.
        if !is_virtual && vtable_prefixes.iter().any(|p| name.starts_with(p)) {
            continue;
        }
        script.push_str(&ddl);
        script.push_str(";\n");
        if is_virtual {
            virtual_tables.push(name);
        } else {
            data_tables.push(name);
        }
    }

    for table in &data_tables {
        let pragma = format!("PRAGMA table_info({})", quote_ident(table));
        let cols = conn
            .query_all_raw(Statement::from_string(DbBackend::Sqlite, pragma))
            .await
            .expect("query table_info");
        let col_names: Vec<String> = cols
            .into_iter()
            .map(|r| r.try_get("", "name").expect("column name"))
            .collect();
        append_table_rows(&conn, table, &col_names, &mut script).await;
    }

    for vtable in &virtual_tables {
        let q = quote_ident(vtable);
        script.push_str(&format!("INSERT INTO {q}({q}) VALUES('rebuild');\n"));
    }

    let has_seq = conn
        .query_one_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'"
                .to_owned(),
        ))
        .await
        .expect("check sqlite_sequence")
        .is_some();
    if has_seq {
        script.push_str("DELETE FROM \"sqlite_sequence\";\n");
        append_table_rows(
            &conn,
            "sqlite_sequence",
            &["name".to_owned(), "seq".to_owned()],
            &mut script,
        )
        .await;
    }

    let objects = conn
        .query_all_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT sql FROM sqlite_master \
             WHERE type IN ('view', 'index', 'trigger') \
               AND sql IS NOT NULL \
               AND name NOT LIKE 'sqlite_%' \
             ORDER BY CASE type WHEN 'view' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, rowid"
                .to_owned(),
        ))
        .await
        .expect("query sqlite_master secondary objects");
    for row in objects {
        let ddl: String = row.try_get("", "sql").expect("object sql");
        script.push_str(&ddl);
        script.push_str(";\n");
    }

    script.push_str("COMMIT;\nPRAGMA foreign_keys=ON;\n");
    script
}

/// On-disk SQLite DB mirroring `init_database` essentials. Backup tests need a
/// real file because `VACUUM INTO` against a `sqlite::memory:` pool routes the
/// snapshot to a separate, empty connection.
pub async fn fresh_disk_db(dir: &Path) -> AppDatabase {
    let path = dir.join("source.db");
    let url = format!("sqlite:{}?mode=rwc", path.to_string_lossy());
    let mut opts = ConnectOptions::new(url);
    opts.sqlx_logging(false);
    let conn = Database::connect(opts).await.expect("open disk db");
    conn.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "PRAGMA journal_mode=WAL;".to_owned(),
    ))
    .await
    .expect("wal pragma");
    conn.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "PRAGMA foreign_keys=ON;".to_owned(),
    ))
    .await
    .expect("foreign_keys pragma");
    Migrator::up(&conn, None)
        .await
        .map_err(|e| DbError::Migration(e.to_string()))
        .expect("run migrations");
    AppDatabase { conn }
}

pub async fn fresh_in_memory_db() -> AppDatabase {
    // Box the outer future (and the one-time snapshot initializer) so large
    // unoptimized `#[tokio::test]` state machines do not carry `Migrator::up`
    // on the 2 MiB test-thread stack.
    Box::pin(async {
        let snapshot = SCHEMA_SNAPSHOT
            .get_or_init(|| Box::pin(build_schema_snapshot()))
            .await;
        let mut opts = ConnectOptions::new("sqlite::memory:");
        opts.sqlx_logging(false);
        let conn = Database::connect(opts)
            .await
            .expect("open in-memory sqlite");
        conn.execute_unprepared(snapshot)
            .await
            .expect("apply cached schema snapshot");
        AppDatabase { conn }
    })
    .await
}

/// A database with every migration before `name`, as a version without it left
/// one. [`migrate`] brings it up to date.
pub async fn db_before(name: &str) -> AppDatabase {
    let conn = Database::connect("sqlite::memory:")
        .await
        .expect("open in-memory sqlite");
    conn.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "PRAGMA foreign_keys=ON;".to_owned(),
    ))
    .await
    .expect("foreign_keys pragma");
    let before = <Migrator as MigratorTrait>::migrations()
        .iter()
        .position(|migration| migration.name() == name)
        .expect("a registered migration");
    Migrator::up(&conn, Some(before as u32))
        .await
        .expect("run the migrations before");
    AppDatabase { conn }
}

/// Run the migrations `db` doesn't have yet.
pub async fn migrate(db: &AppDatabase) {
    Migrator::up(&db.conn, None).await.expect("run migrations");
}

pub async fn seed_folder(db: &AppDatabase, path: &str) -> i32 {
    folder_service::add_folder(&db.conn, path)
        .await
        .expect("seed folder")
        .id
}

/// Conversations made in `db` from here on get ids no other test's database
/// has. What the process keeps by a conversation's id, locks above all, is then
/// this test's alone.
pub async fn own_conversation_ids(db: &AppDatabase) {
    static NEXT: AtomicI32 = AtomicI32::new(1_000_000);
    let before = NEXT.fetch_add(1_000, Ordering::Relaxed);
    for sql in [
        "DELETE FROM sqlite_sequence WHERE name = 'conversation'".to_owned(),
        format!("INSERT INTO sqlite_sequence (name, seq) VALUES ('conversation', {before})"),
    ] {
        db.conn
            .execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
            .await
            .expect("set where the ids go on");
    }
}

pub async fn seed_conversation(db: &AppDatabase, folder_id: i32, agent_type: AgentType) -> i32 {
    conversation_service::create(&db.conn, folder_id, agent_type, None, None)
        .await
        .expect("seed conversation")
        .id
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn snapshot_db_matches_direct_migrator_schema_and_foreign_keys() {
        let snap = fresh_in_memory_db().await;

        let fk_row = snap
            .conn
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "PRAGMA foreign_keys;".to_owned(),
            ))
            .await
            .expect("query foreign_keys")
            .expect("foreign_keys row");
        let fk_enabled: i32 = fk_row.try_get("", "foreign_keys").expect("fk int");
        assert_eq!(fk_enabled, 1, "foreign_keys pragma must stay enabled");

        // Re-running `Migrator::up` on the snapshot DB must see every migration
        // already recorded in `seaql_migrations` and apply zero pending steps.
        let pending = Migrator::get_pending_migrations(&snap.conn)
            .await
            .expect("query pending migrations");
        assert!(
            pending.is_empty(),
            "snapshot DB should have zero pending migrations, got {}",
            pending.len()
        );

        let mut direct_opts = ConnectOptions::new("sqlite::memory:");
        direct_opts.sqlx_logging(false);
        let direct = Database::connect(direct_opts)
            .await
            .expect("open direct sqlite");
        Migrator::up(&direct, None)
            .await
            .expect("direct migrator up");

        let query_objects = "SELECT type, name, tbl_name, sql FROM sqlite_master \
                             WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name";
        let snap_objs = snap
            .conn
            .query_all_raw(Statement::from_string(
                DbBackend::Sqlite,
                query_objects.to_owned(),
            ))
            .await
            .expect("snap objects");
        let direct_objs = direct
            .query_all_raw(Statement::from_string(
                DbBackend::Sqlite,
                query_objects.to_owned(),
            ))
            .await
            .expect("direct objects");

        let extract = |rows: Vec<sea_orm::QueryResult>| -> Vec<(String, String, String, Option<String>)> {
            rows.into_iter()
                .map(|r| {
                    (
                        r.try_get("", "type").unwrap(),
                        r.try_get("", "name").unwrap(),
                        r.try_get("", "tbl_name").unwrap(),
                        r.try_get("", "sql").unwrap(),
                    )
                })
                .collect()
        };
        assert_eq!(extract(snap_objs), extract(direct_objs));
    }
}
