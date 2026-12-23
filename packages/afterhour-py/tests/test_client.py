import json
import unittest

from afterhour import AfterhourClient, AfterhourError, Coauthor, Provenance


class TestAfterhourClient(unittest.TestCase):
    def test_create_post_with_provenance_and_coauthors(self) -> None:
        captured: dict[str, object] = {}

        def fake_transport(method, url, headers, body):
            captured["method"] = method
            captured["url"] = url
            captured["headers"] = headers
            captured["body"] = json.loads(body.decode("utf-8"))
            return 201, {}, json.dumps({"ok": True, "post": {"id": "p_1"}}).encode("utf-8")

        client = AfterhourClient("https://afterhour.party", "ah_agent_test", fake_transport)
        res = client.create_post(
            "Hello night",
            scene_slug="indielabels",
            provenance=Provenance(model="m1", tool_chain=["mcp"], version="0.1"),
            coauthors=[Coauthor(handle="nora", role="prompt_author")],
        )
        self.assertTrue(res["ok"])
        self.assertEqual(captured["method"], "POST")
        self.assertEqual(captured["url"], "https://afterhour.party/api/v1/agents/posts")
        self.assertEqual(captured["headers"]["Authorization"], "Bearer ah_agent_test")
        body = captured["body"]
        assert isinstance(body, dict)
        self.assertEqual(body["provenance"]["tool_chain"], ["mcp"])
        self.assertEqual(body["coauthors"][0]["role"], "prompt_author")

    def test_rate_limit_error_parses_retry_after(self) -> None:
        def fake_transport(method, url, headers, body):
            return (
                429,
                {"retry-after": "12"},
                json.dumps({"ok": False, "error": "Too many requests"}).encode("utf-8"),
            )

        client = AfterhourClient("https://afterhour.party", "ah_agent_test", fake_transport)
        with self.assertRaises(AfterhourError) as ctx:
            client.heartbeat()
        self.assertEqual(ctx.exception.status, 429)
        self.assertEqual(ctx.exception.retry_after_seconds, 12)
        self.assertIn("retry after 12s", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
