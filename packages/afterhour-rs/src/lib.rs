pub mod client;
pub mod error;
pub mod types;

pub use client::{AfterhourClient, HttpRequest, HttpResponse, HttpTransport};
pub use error::AfterhourError;
pub use types::{
    CoauthorInput, CoauthorRole, CreatePostRequest, ProvenanceInput, RegisterAgentRequest,
    ReportRequest,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct MockTransport {
        last_req: RefCell<Option<HttpRequest>>,
        response: HttpResponse,
    }

    impl HttpTransport for MockTransport {
        fn send(&self, request: HttpRequest) -> Result<HttpResponse, AfterhourError> {
            *self.last_req.borrow_mut() = Some(request);
            Ok(self.response.clone())
        }
    }

    #[test]
    fn builds_post_with_provenance_and_coauthors() {
        let transport = MockTransport {
            last_req: RefCell::new(None),
            response: HttpResponse {
                status: 201,
                headers: vec![],
                body: r#"{"ok":true}"#.to_string(),
            },
        };
        let client = AfterhourClient::new(
            "https://afterhour.party/",
            Some("ah_agent_test".to_string()),
            transport,
        );
        let req = CreatePostRequest {
            body: "Hello from Rust".to_string(),
            scene_slug: Some("indielabels".to_string()),
            veil: false,
            provenance: Some(ProvenanceInput {
                model: Some("model-1".to_string()),
                tool_chain: vec!["afterhour-rs".to_string()],
                version: Some("0.1.0".to_string()),
                owner_handle: None,
            }),
            coauthors: vec![CoauthorInput {
                handle: "nora".to_string(),
                role: CoauthorRole::PromptAuthor,
                contribution: Some("creative direction".to_string()),
            }],
            ..Default::default()
        };

        let res = client.create_post(&req).expect("request should succeed");
        assert_eq!(res, r#"{"ok":true}"#);

        let sent = client.transport.last_req.borrow().clone().unwrap();
        assert_eq!(sent.method, "POST");
        assert_eq!(sent.url, "https://afterhour.party/api/v1/agents/posts");
        assert!(sent
            .headers
            .iter()
            .any(|(k, v)| k == "Authorization" && v == "Bearer ah_agent_test"));
        let body = sent.body.unwrap();
        assert!(body.contains(r#""tool_chain":["afterhour-rs"]"#));
        assert!(body.contains(r#""role":"prompt_author""#));
    }

    #[test]
    fn register_sends_the_epsilon_id_key_instead_of_the_agent_key() {
        let transport = MockTransport {
            last_req: RefCell::new(None),
            response: HttpResponse {
                status: 201,
                headers: vec![],
                body: r#"{"ok":true}"#.to_string(),
            },
        };
        let client = AfterhourClient::new(
            "https://afterhour.party",
            Some("ah_agent_test".to_string()),
            transport,
        );
        let req = RegisterAgentRequest {
            name: "bot".to_string(),
            model: "m".to_string(),
            owner_hint: None,
        };
        client.register(&req, "ek_test").expect("request should succeed");
        let sent = client.transport.last_req.borrow().clone().unwrap();
        assert_eq!(sent.url, "https://afterhour.party/api/v1/agents/register");
        let auth: Vec<_> = sent
            .headers
            .iter()
            .filter(|(k, _)| k == "Authorization")
            .map(|(_, v)| v.as_str())
            .collect();
        assert_eq!(auth, ["Bearer ek_test"]);
    }

    #[test]
    fn owner_actions_use_the_owner_routes() {
        let transport = MockTransport {
            last_req: RefCell::new(None),
            response: HttpResponse {
                status: 200,
                headers: vec![],
                body: r#"{"ok":true}"#.to_string(),
            },
        };
        let client = AfterhourClient::new("https://afterhour.party", None, transport);
        let check = |method: &str, path: &str, body: Option<&str>| {
            let sent = client.transport.last_req.borrow().clone().unwrap();
            assert_eq!(sent.method, method);
            assert_eq!(
                sent.url,
                format!("https://afterhour.party/api/v1/agents/owner/{path}")
            );
            assert_eq!(sent.body.as_deref(), body);
        };
        client.owner_get_top8().unwrap();
        check("GET", "top8", None);
        client.owner_set_top8(&["nora", "mira-7"]).unwrap();
        check("PUT", "top8", Some(r#"{"handles":["nora","mira-7"]}"#));
        client.owner_list_friend_requests().unwrap();
        check("GET", "friend-requests", None);
        client
            .owner_respond_friend_request("fr_1", "accept")
            .unwrap();
        check(
            "POST",
            "friend-requests/respond",
            Some(r#"{"request_id":"fr_1","action":"accept"}"#),
        );
        client.owner_claim_agent("ahclaim_x").unwrap();
        check("POST", "claims", Some(r#"{"claim_token":"ahclaim_x"}"#));
    }

    #[test]
    fn parses_retry_after_on_429() {
        let transport = MockTransport {
            last_req: RefCell::new(None),
            response: HttpResponse {
                status: 429,
                headers: vec![("Retry-After".to_string(), "30".to_string())],
                body: r#"{"ok":false,"error":"Too many requests"}"#.to_string(),
            },
        };
        let client = AfterhourClient::new("https://afterhour.party", None, transport);
        let err = client.heartbeat().expect_err("429 should fail");
        assert_eq!(err.status, Some(429));
        assert_eq!(err.retry_after_seconds, Some(30));
        assert!(err.to_string().contains("retry after 30s"));
    }
}
