import unittest

from pydantic import ValidationError

from app.schemas import LoginPayload, RegisterPayload, RequestAccessPayload


class PasswordValidationTests(unittest.TestCase):
    def test_accepts_password_with_72_utf8_bytes(self):
        payload = RegisterPayload(email="user@example.com", password="密" * 24, name="用户")

        self.assertEqual(payload.password, "密" * 24)

    def test_rejects_password_over_72_utf8_bytes(self):
        payload_types = (
            lambda: RegisterPayload(email="user@example.com", password="密" * 25, name="用户"),
            lambda: RequestAccessPayload(email="user@example.com", password="密" * 25, name="用户"),
            lambda: LoginPayload(email="user@example.com", password="密" * 25),
        )

        for create_payload in payload_types:
            with self.subTest(create_payload=create_payload):
                with self.assertRaises(ValidationError):
                    create_payload()

    def test_rejects_duplicate_prompt_ids_in_one_sync_request(self):
        from app.schemas import SyncPromptsPayload

        prompt = {
            "id": "same-id",
            "title": "标题",
            "content": "内容",
        }

        with self.assertRaises(ValidationError):
            SyncPromptsPayload(prompts=[prompt, prompt])


if __name__ == "__main__":
    unittest.main()
