use codeg_core::db::{
    database_file_name, init_database_with, migration::Migrator, service::app_metadata_service,
};
use sea_orm::{ConnectOptions, Database};
use sea_orm_migration::MigratorTrait;

#[tokio::test]
async fn pre_extension_database_survives_upgrade_and_reopen() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join(database_file_name());
    let mut opts = ConnectOptions::new(format!("sqlite:{}?mode=rwc", file.display()));
    opts.max_connections(1);
    let old = Database::connect(opts).await.unwrap();
    let baseline = Migrator::migrations()
        .iter()
        .position(|m| m.name() == "m20261130_000001_model_provider_protocols")
        .unwrap();
    Migrator::up(&old, Some(baseline as u32 + 1)).await.unwrap();
    app_metadata_service::upsert_value(&old, "upgrade-sample", "original")
        .await
        .unwrap();
    assert!(!Migrator::get_pending_migrations(&old)
        .await
        .unwrap()
        .is_empty());
    old.close().await.unwrap();

    for _ in 0..2 {
        let db = init_database_with(tmp.path(), env!("CARGO_PKG_VERSION"), |_| Ok(()))
            .await
            .unwrap();
        assert!(Migrator::get_pending_migrations(&db.conn)
            .await
            .unwrap()
            .is_empty());
        assert_eq!(
            app_metadata_service::get_value(&db.conn, "upgrade-sample")
                .await
                .unwrap()
                .as_deref(),
            Some("original")
        );
        db.conn.close().await.unwrap();
    }
}
