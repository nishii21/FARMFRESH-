import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = [
    ROOT / "migrations" / "0001_shadow_documents.sql",
    ROOT / "migrations" / "0002_replication_bookkeeping.sql",
    ROOT / "migrations" / "0002_shadow_replication_leases.sql",
    ROOT / "migrations" / "0003_shadow_generation.sql",
    ROOT / "migrations" / "0004_point_in_time_snapshot_staging.sql",
]

class SnapshotSchemaTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        for path in MIGRATIONS:
            self.db.executescript(path.read_text(encoding="utf-8"))

    def tearDown(self):
        self.db.close()

    def test_generation_tables_and_index_exist(self):
        tables = {r[0] for r in self.db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        self.assertIn("firestore_shadow_snapshot_state", tables)
        self.assertIn("firestore_shadow_snapshot_documents", tables)
        indexes = {r[0] for r in self.db.execute("SELECT name FROM sqlite_master WHERE type='index'")}
        self.assertIn("idx_snapshot_generation_live", indexes)

    def test_snapshot_lease_table_has_monotonic_fencing_columns(self):
        columns = {row[1] for row in self.db.execute("PRAGMA table_info(firestore_shadow_replication_leases)")}
        self.assertEqual(columns, {"source_collection", "lease_owner", "fencing_token", "lease_expires_at", "updated_at"})
        indexes = {row[1] for row in self.db.execute("PRAGMA index_list(firestore_shadow_replication_leases)")}
        self.assertIn("idx_shadow_replication_lease_expiry", indexes)

    def test_create_update_and_delete_reconciliation_is_generation_scoped(self):
        self.db.execute("""INSERT INTO firestore_shadow_snapshot_state
          (source_collection, active_generation, candidate_generation, snapshot_read_time, status, updated_at)
          VALUES ('customers', 1, 2, '2026-12-28T03:00:00.123456Z', 'ready_to_reconcile', '2026-12-28T03:01:00Z')""")
        self.db.executemany("""INSERT INTO firestore_shadow_snapshot_documents
          (source_collection, generation, source_document_id, payload_json, is_deleted)
          VALUES ('customers', 1, ?, ?, 0)""", [("keep", '{"v":1}'), ("delete", '{"v":2}')])
        self.db.executemany("""INSERT INTO firestore_shadow_snapshot_documents
          (source_collection, generation, source_document_id, payload_json, is_deleted)
          VALUES ('customers', 2, ?, ?, 0)""", [("keep", '{"v":3}'), ("create", '{"v":4}')])
        self.db.execute("""INSERT INTO firestore_shadow_snapshot_documents
          (source_collection, generation, source_document_id, source_update_time, payload_json, is_deleted)
          SELECT old.source_collection, 2, old.source_document_id, old.source_update_time, NULL, 1
          FROM firestore_shadow_snapshot_documents old
          WHERE old.source_collection='customers' AND old.generation=1 AND old.is_deleted=0
          AND NOT EXISTS (SELECT 1 FROM firestore_shadow_snapshot_documents fresh
            WHERE fresh.source_collection=old.source_collection AND fresh.generation=2
            AND fresh.source_document_id=old.source_document_id AND fresh.is_deleted=0)""")
        rows = dict((r[0], r[1]) for r in self.db.execute("""SELECT source_document_id, is_deleted
          FROM firestore_shadow_snapshot_documents WHERE source_collection='customers' AND generation=2"""))
        self.assertEqual(rows, {"keep": 0, "create": 0, "delete": 1})

    def test_incomplete_candidate_does_not_change_active_generation(self):
        self.db.execute("""INSERT INTO firestore_shadow_snapshot_state
          (source_collection, active_generation, candidate_generation, snapshot_read_time, status, updated_at)
          VALUES ('customers', 7, 8, '2026-12-28T03:00:00.123456Z', 'scanning', '2026-12-28T03:01:00Z')""")
        self.db.execute("""UPDATE firestore_shadow_snapshot_state
          SET active_generation=candidate_generation, candidate_generation=NULL, status='complete'
          WHERE source_collection='customers' AND status='ready_to_reconcile'""")
        self.assertEqual(self.db.execute("SELECT active_generation FROM firestore_shadow_snapshot_state").fetchone()[0], 7)

if __name__ == "__main__":
    unittest.main()
