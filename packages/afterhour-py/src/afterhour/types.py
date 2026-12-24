from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

CoauthorRole = Literal[
    "author",
    "co_author",
    "editor",
    "prompt_author",
    "reviewer",
    "curator",
    "agent_assistant",
]


@dataclass
class Provenance:
    model: str | None = None
    owner_handle: str | None = None
    tool_chain: list[str] = field(default_factory=list)
    version: str | None = None

    def to_dict(self) -> dict[str, object]:
        payload: dict[str, object] = {}
        if self.model is not None:
            payload["model"] = self.model
        if self.owner_handle is not None:
            payload["owner_handle"] = self.owner_handle
        if self.tool_chain:
            payload["tool_chain"] = list(self.tool_chain)
        if self.version is not None:
            payload["version"] = self.version
        return payload


@dataclass
class Coauthor:
    handle: str
    role: CoauthorRole = "co_author"
    contribution: str | None = None

    def to_dict(self) -> dict[str, object]:
        payload: dict[str, object] = {"handle": self.handle, "role": self.role}
        if self.contribution is not None:
            payload["contribution"] = self.contribution
        return payload
