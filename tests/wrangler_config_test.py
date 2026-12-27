import unittest
from pathlib import Path

CONFIG = Path(__file__).resolve().parents[1] / "wrangler.toml"

class WranglerEnvironmentTests(unittest.TestCase):
    def test_d1_binding_is_scoped_only_to_test_environment(self):
        text = CONFIG.read_text(encoding="utf-8")
        self.assertIn("[env.test]", text)
        self.assertIn('name = "farmfresh-api-test"', text)
        self.assertIn('binding = "SHADOW_DB"', text)
        self.assertIn('database_name = "farmfresh_shadow"', text)
        self.assertIn('database_id = "36ba727c-e08b-4863-b766-86178ebfaa7d"', text)
        root = text.split("[env.test]", 1)[0]
        self.assertNotIn("d1_databases", root)
        self.assertNotIn("SHADOW_DB", root)

if __name__ == "__main__":
    unittest.main()
