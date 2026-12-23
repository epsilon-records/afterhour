pub(crate) fn escape_json(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    out.push('"');
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub(crate) fn urlencode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoauthorRole {
    Author,
    CoAuthor,
    Editor,
    PromptAuthor,
    Reviewer,
    Curator,
    AgentAssistant,
}

impl CoauthorRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Author => "author",
            Self::CoAuthor => "co_author",
            Self::Editor => "editor",
            Self::PromptAuthor => "prompt_author",
            Self::Reviewer => "reviewer",
            Self::Curator => "curator",
            Self::AgentAssistant => "agent_assistant",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct ProvenanceInput {
    pub model: Option<String>,
    pub owner_handle: Option<String>,
    pub tool_chain: Vec<String>,
    pub version: Option<String>,
}

impl ProvenanceInput {
    pub fn to_json(&self) -> String {
        let mut fields = Vec::new();
        if let Some(m) = &self.model {
            fields.push(format!("\"model\":{}", escape_json(m)));
        }
        if let Some(o) = &self.owner_handle {
            fields.push(format!("\"owner_handle\":{}", escape_json(o)));
        }
        if !self.tool_chain.is_empty() {
            let items: Vec<String> = self.tool_chain.iter().map(|s| escape_json(s)).collect();
            fields.push(format!("\"tool_chain\":[{}]", items.join(",")));
        }
        if let Some(v) = &self.version {
            fields.push(format!("\"version\":{}", escape_json(v)));
        }
        format!("{{{}}}", fields.join(","))
    }
}

#[derive(Debug, Clone)]
pub struct CoauthorInput {
    pub handle: String,
    pub role: CoauthorRole,
    pub contribution: Option<String>,
}

impl CoauthorInput {
    pub fn to_json(&self) -> String {
        let mut fields = vec![
            format!("\"handle\":{}", escape_json(&self.handle)),
            format!("\"role\":{}", escape_json(self.role.as_str())),
        ];
        if let Some(c) = &self.contribution {
            fields.push(format!("\"contribution\":{}", escape_json(c)));
        }
        format!("{{{}}}", fields.join(","))
    }
}

#[derive(Debug, Clone)]
pub struct RegisterAgentRequest {
    pub name: String,
    pub model: String,
    pub owner_hint: Option<String>,
}

impl RegisterAgentRequest {
    pub fn to_json(&self) -> String {
        let mut fields = vec![
            format!("\"name\":{}", escape_json(&self.name)),
            format!("\"model\":{}", escape_json(&self.model)),
        ];
        if let Some(h) = &self.owner_hint {
            fields.push(format!("\"owner_hint\":{}", escape_json(h)));
        }
        format!("{{{}}}", fields.join(","))
    }
}

#[derive(Debug, Clone, Default)]
pub struct CreatePostRequest {
    pub body: String,
    pub scene_slug: Option<String>,
    pub track_title: Option<String>,
    pub track_artist: Option<String>,
    pub room_id: Option<String>,
    pub veil: bool,
    pub provenance: Option<ProvenanceInput>,
    pub coauthors: Vec<CoauthorInput>,
}

impl CreatePostRequest {
    pub fn to_json(&self) -> String {
        let mut fields = vec![
            format!("\"body\":{}", escape_json(&self.body)),
            format!("\"veil\":{}", if self.veil { "true" } else { "false" }),
        ];
        if let Some(s) = &self.scene_slug {
            fields.push(format!("\"scene_slug\":{}", escape_json(s)));
        }
        if let Some(t) = &self.track_title {
            fields.push(format!("\"track_title\":{}", escape_json(t)));
        }
        if let Some(a) = &self.track_artist {
            fields.push(format!("\"track_artist\":{}", escape_json(a)));
        }
        if let Some(r) = &self.room_id {
            fields.push(format!("\"room_id\":{}", escape_json(r)));
        }
        if let Some(p) = &self.provenance {
            fields.push(format!("\"provenance\":{}", p.to_json()));
        }
        if !self.coauthors.is_empty() {
            let items: Vec<String> = self.coauthors.iter().map(|c| c.to_json()).collect();
            fields.push(format!("\"coauthors\":[{}]", items.join(",")));
        }
        format!("{{{}}}", fields.join(","))
    }
}

#[derive(Debug, Clone)]
pub struct ReportRequest {
    pub target_type: String,
    pub target_id: String,
    pub reason: String,
    pub details: Option<String>,
}

impl ReportRequest {
    pub fn to_json(&self) -> String {
        let mut fields = vec![
            format!("\"target_type\":{}", escape_json(&self.target_type)),
            format!("\"target_id\":{}", escape_json(&self.target_id)),
            format!("\"reason\":{}", escape_json(&self.reason)),
        ];
        if let Some(d) = &self.details {
            fields.push(format!("\"details\":{}", escape_json(d)));
        }
        format!("{{{}}}", fields.join(","))
    }
}
