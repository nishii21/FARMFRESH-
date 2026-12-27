import json
import sqlite3
import unittest
from pathlib import Path

MIGRATION = Path(__file__).resolve().parents[1] / "migrations" / "0001_shadow_documents.sql"

class ShadowSchemaTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript(MIGRATION.read_text(encoding="utf-8"))

    def tearDown(self):
        self.db.close()

    def test_migration_is_idempotent(self):
        self.db.executescript(MIGRATION.read_text(encoding="utf-8"))
        names = {row[0] for row in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )}
        self.assertIn("firestore_shadow_documents", names)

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

if __name__ == "__main__":
    unittest.main()
