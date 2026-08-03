import unittest
from types import SimpleNamespace

from app.main import serialize_settings


def make_settings(blacklist: str):
    return SimpleNamespace(
        theme="system",
        sidebar_behavior="fixed",
        hotkey_key="P",
        hotkey_alt=True,
        hotkey_ctrl=False,
        hotkey_shift=True,
        hotkey_meta=False,
        blacklist=blacklist,
        enable_floating_ball=True,
        enable_sync=True,
    )


class SettingsSerializationTests(unittest.TestCase):
    def test_invalid_blacklist_json_falls_back_to_empty_list(self):
        settings = serialize_settings(make_settings("not-json"))

        self.assertEqual(settings.blacklist, [])

    def test_non_string_blacklist_items_are_removed(self):
        settings = serialize_settings(make_settings('["example.com", 1, null]'))

        self.assertEqual(settings.blacklist, ["example.com"])


if __name__ == "__main__":
    unittest.main()
