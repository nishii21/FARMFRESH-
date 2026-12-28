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


    def test_fenced_snapshot_upsert_rejects_stale_owner_and_token(self):
        expiry = "2099-01-02T00:00:00.000Z"
        self.db.execute("INSERT INTO firestore_shadow_replication_leases VALUES (?, ?, ?, ?, ?)",
                        ("products", "worker-a", 4, expiry, "2099-01-01T00:00:00.000Z"))
        sql = """INSERT INTO firestore_shadow_snapshot_documents
          (source_collection, generation, source_document_id, source_update_time, payload_json, is_deleted)
          SELECT ?, ?, ?, ?, ?, 0
          WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases lease
            WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
              AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          ON CONFLICT(source_collection, generation, source_document_id) DO UPDATE SET
            source_update_time=excluded.source_update_time, payload_json=excluded.payload_json, is_deleted=0
            WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases lease
              WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
                AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))"""
        params = ("products", 1, "p1", "v1", '{"price":1}',
                  "products", "worker-a", 4, expiry,
                  "products", "worker-a", 4, expiry)
        self.db.execute(sql, params)
        self.db.commit()
        self.db.execute("UPDATE firestore_shadow_replication_leases SET lease_owner=?, fencing_token=? WHERE source_collection=?",
                        ("worker-b", 5, "products"))
        stale_params = ("products", 1, "p1", "v2", '{"price":2}',
                        "products", "worker-a", 4, expiry,
                        "products", "worker-a", 4, expiry)
        self.db.execute(sql, stale_params)
        row = self.db.execute("SELECT payload_json FROM firestore_shadow_snapshot_documents WHERE source_collection=? AND generation=1 AND source_document_id=?",
                              ("products", "p1")).fetchone()
        self.assertEqual(row[0], '{"price":1}')

    def test_fenced_promotion_rejects_expired_or_replaced_lease(self):
        expiry = "2099-01-02T00:00:00.000Z"
        self.db.execute("INSERT INTO firestore_shadow_replication_leases VALUES (?, ?, ?, ?, ?)",
                        ("products", "worker-a", 8, expiry, "2099-01-01T00:00:00.000Z"))
        self.db.execute("""INSERT INTO firestore_shadow_snapshot_state
          (source_collection, active_generation, candidate_generation, snapshot_read_time, status, updated_at)
          VALUES ("products", 7, 8, "2099-01-01T00:00:00.000000Z", "ready_to_reconcile", "2099-01-01T00:00:00Z")""")
        promote = """UPDATE firestore_shadow_snapshot_state
          SET active_generation=candidate_generation, candidate_generation=NULL, status='complete'
          WHERE source_collection=? AND candidate_generation=? AND status='ready_to_reconcile'
            AND EXISTS (SELECT 1 FROM firestore_shadow_replication_leases lease
              WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
                AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))"""
        self.db.execute("UPDATE firestore_shadow_replication_leases SET lease_owner=?, fencing_token=? WHERE source_collection=?",
                        ("worker-b", 9, "products"))
        self.db.execute(promote, ("products", 8, "products", "worker-a", 8, expiry))
        self.assertEqual(self.db.execute("SELECT active_generation FROM firestore_shadow_snapshot_state WHERE source_collection=?", ("products",)).fetchone()[0], 7)
        self.db.execute("UPDATE firestore_shadow_replication_leases SET lease_expires_at=? WHERE source_collection=?",
                        ("1970-01-01T00:00:00.000Z", "products"))
        self.db.execute(promote, ("products", 8, "products", "worker-b", 9, "1970-01-01T00:00:00.000Z"))
        self.assertEqual(self.db.execute("SELECT active_generation FROM firestore_shadow_snapshot_state WHERE source_collection=?", ("products",)).fetchone()[0], 7)


    def test_snapshot_page_upsert_rejects_stale_lease_and_replaced_candidate(self):
        expiry = "2099-01-02T00:00:00.000Z"
        read_time = "2099-01-01T00:00:00.123456Z"
        self.db.execute("INSERT INTO firestore_shadow_replication_leases VALUES (?, ?, ?, ?, ?)",
                        ("products", "worker-a", 4, expiry, "2099-01-01T00:00:00.000Z"))
        self.db.execute("""INSERT INTO firestore_shadow_snapshot_state
          (source_collection, active_generation, candidate_generation, snapshot_read_time, snapshot_cursor, status, updated_at)
          VALUES ("products", 1, 2, ?, NULL, "scanning", "2099-01-01T00:00:00Z")""", (read_time,))
        sql = """INSERT INTO firestore_shadow_snapshot_documents
          (source_collection, generation, source_document_id, source_update_time, payload_json, is_deleted)
          SELECT ?, ?, ?, ?, ?, 0
          WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases lease
            WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
              AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
            AND EXISTS (SELECT 1 FROM firestore_shadow_snapshot_state state
              WHERE state.source_collection=? AND state.candidate_generation=? AND state.snapshot_read_time=? AND state.status='scanning')
          ON CONFLICT(source_collection, generation, source_document_id) DO UPDATE SET
            source_update_time=excluded.source_update_time, payload_json=excluded.payload_json, is_deleted=0
          WHERE EXISTS (SELECT 1 FROM firestore_shadow_replication_leases lease
            WHERE lease.source_collection=? AND lease.lease_owner=? AND lease.fencing_token=?
              AND lease.lease_expires_at=? AND lease.lease_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
            AND EXISTS (SELECT 1 FROM firestore_shadow_snapshot_state state
              WHERE state.source_collection=? AND state.candidate_generation=? AND state.snapshot_read_time=? AND state.status='scanning')"""
        params = ("products", 2, "p1", "v1", '{"price":1}',
                  "products", "worker-a", 4, expiry, "products", 2, read_time,
                  "products", "worker-a", 4, expiry, "products", 2, read_time)
        self.db.execute(sql, params)
        self.db.commit()
        self.assertEqual(self.db.execute("SELECT payload_json FROM firestore_shadow_snapshot_documents WHERE source_collection='products' AND generation=2 AND source_document_id='p1'").fetchone()[0], '{"price":1}')
        self.db.execute("UPDATE firestore_shadow_snapshot_state SET candidate_generation=3 WHERE source_collection='products'")
        stale_params = ("products", 2, "p1", "v2", '{"price":2}',
                        "products", "worker-a", 4, expiry, "products", 2, read_time,
                        "products", "worker-a", 4, expiry, "products", 2, read_time)
        self.db.execute(sql, stale_params)
        self.assertEqual(self.db.execute("SELECT payload_json FROM firestore_shadow_snapshot_documents WHERE source_collection='products' AND generation=2 AND source_document_id='p1'").fetchone()[0], '{"price":1}')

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
