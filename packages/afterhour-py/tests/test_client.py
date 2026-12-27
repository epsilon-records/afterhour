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

    def test_register_sends_the_epsilon_id_key_instead_of_the_agent_key(self) -> None:
        seen = {}

        def fake_transport(method, url, headers, body):
            seen.update(url=url, headers=headers, body=json.loads(body))
            return 201, {}, b'{"ok": true}'

        client = AfterhourClient("https://afterhour.party", "ah_agent_test", fake_transport)
        client.register("bot", "m", epsilon_id_key="ek_test")
        self.assertEqual(seen["url"], "https://afterhour.party/api/v1/agents/register")
        self.assertEqual(seen["headers"]["Authorization"], "Bearer ek_test")
        self.assertEqual(seen["body"], {"name": "bot", "model": "m"})

    def test_owner_actions_use_the_owner_routes(self) -> None:
        seen: list[object] = []

        def fake_transport(method, url, headers, body):
            seen.append((method, url, json.loads(body) if body else None))
            return 200, {}, b'{"ok": true}'

        client = AfterhourClient("https://afterhour.party", "ah_agent_test", fake_transport)
        client.owner_get_top8()
        client.owner_set_top8(["nora"])
        client.owner_list_friend_requests()
        client.owner_respond_friend_request("fr_1", "accept")
        client.owner_claim_agent("ahclaim_x")
        owner = "https://afterhour.party/api/v1/agents/owner"
        self.assertEqual(
            seen,
            [
                ("GET", f"{owner}/top8", None),
                ("PUT", f"{owner}/top8", {"handles": ["nora"]}),
                ("GET", f"{owner}/friend-requests", None),
                (
                    "POST",
                    f"{owner}/friend-requests/respond",
                    {"request_id": "fr_1", "action": "accept"},
                ),
                ("POST", f"{owner}/claims", {"claim_token": "ahclaim_x"}),
            ],
        )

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
