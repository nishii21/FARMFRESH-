import json
import sqlite3
import unittest
from pathlib import Path

MIGRATIONS = [
    Path(__file__).resolve().parents[1] / "migrations" / "0001_shadow_documents.sql",
    Path(__file__).resolve().parents[1] / "migrations" / "0002_replication_bookkeeping.sql",
    Path(__file__).resolve().parents[1] / "migrations" / "0003_shadow_generation.sql",
 ]

class ShadowSchemaTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.apply_migrations()

    def apply_migrations(self):
        for migration in MIGRATIONS:
            self.db.executescript(migration.read_text(encoding="utf-8"))

    def tearDown(self):
        self.db.close()

    def test_migration_is_idempotent(self):
        self.apply_migrations()
        names = {row[0] for row in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )}
        self.assertIn("firestore_shadow_documents", names)
        self.assertIn("firestore_shadow_collection_state", names)
        self.assertIn("firestore_shadow_replication_runs", names)
        self.assertIn("firestore_shadow_tombstones", names)
        columns = {row[1] for row in self.db.execute("PRAGMA table_info(firestore_shadow_documents)")}
        self.assertIn("last_seen_generation", columns)

    def test_stable_source_document_key_prevents_duplicates(self):
        row = ("orders", "order-123", "2026-12-27T00:00:00Z",
               json.dumps({"status": "delivered"}), "2026-12-27T00:01:00Z", 1)
        self.db.execute(
            """INSERT INTO firestore_shadow_documents
               (source_collection, source_document_id, source_update_time,
                payload_json, replicated_at, schema_version)
               VALUES (?, ?, ?, ?, ?, ?)""", row
        )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                """INSERT INTO firestore_shadow_documents
                   (source_collection, source_document_id, source_update_time,
                    payload_json, replicated_at, schema_version)
                   VALUES (?, ?, ?, ?, ?, ?)""", row
            )

    def test_invalid_json_payload_is_rejected(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                """INSERT INTO firestore_shadow_documents
                   (source_collection, source_document_id, payload_json, replicated_at)
                   VALUES ('orders', 'bad-order', '{not-json', '2026-12-27T00:00:00Z')"""
            )

    def test_indexes_exist(self):
        names = {row[0] for row in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='index'"
        )}
        self.assertIn("idx_shadow_collection_update", names)
        self.assertIn("idx_shadow_replicated_at", names)
        self.assertIn("idx_shadow_runs_collection_started", names)
        self.assertIn("idx_shadow_tombstones_detected", names)
        self.assertIn("idx_shadow_collection_generation", names)


    def test_collection_state_rejects_unknown_status(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                """INSERT INTO firestore_shadow_collection_state
                   (source_collection, scan_status, updated_at)
                   VALUES ('orders', 'fallback_enabled', '2026-12-27T00:00:00Z')"""
            )

    def test_replication_run_and_tombstone_are_idempotently_keyed(self):
        self.db.execute(
            """INSERT INTO firestore_shadow_replication_runs
               (run_id, source_collection, generation, status, started_at)
               VALUES ('run-1', 'orders', 1, 'scanning', '2026-12-27T00:00:00Z')"""
        )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                """INSERT INTO firestore_shadow_replication_runs
                   (run_id, source_collection, generation, status, started_at)
                   VALUES ('run-1', 'orders', 1, 'scanning', '2026-12-27T00:00:00Z')"""
            )
        self.db.execute(
            """INSERT INTO firestore_shadow_tombstones
               (source_collection, source_document_id, deleted_generation, detected_at)
               VALUES ('orders', 'order-1', 1, '2026-12-27T00:00:00Z')"""
        )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                """INSERT INTO firestore_shadow_tombstones
                   (source_collection, source_document_id, deleted_generation, detected_at)
                   VALUES ('orders', 'order-1', 1, '2026-12-27T00:00:01Z')"""
            )

if __name__ == "__main__":
    unittest.main()
