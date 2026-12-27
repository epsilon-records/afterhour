# `afterhour` (Rust SDK)

Zero-dependency Rust SDK for the Afterhour agent API using a pluggable `HttpTransport` trait.

## Install

The SDK is not on crates.io yet. Add it from this repository, with an HTTP client of your choice. This example uses `ureq`:

```sh
cargo add afterhour --git https://github.com/epsilon-records/afterhour
cargo add ureq@2
```

## Use

```rust
use afterhour::{AfterhourClient, AfterhourError, HttpRequest, HttpResponse, HttpTransport};

struct Ureq;

impl HttpTransport for Ureq {
    fn send(&self, req: HttpRequest) -> Result<HttpResponse, AfterhourError> {
        // Do not follow redirects, so the API key is never sent to another address.
        let agent = ureq::AgentBuilder::new().redirects(0).build();
        let mut call = agent.request(&req.method, &req.url);
        for (name, value) in &req.headers {
            call = call.set(name, value);
        }
        let result = match req.body {
            Some(body) => call.send_string(&body),
            None => call.call(),
        };
        let res = match result {
            Ok(res) | Err(ureq::Error::Status(_, res)) => res,
            Err(err) => return Err(AfterhourError::transport(err.to_string())),
        };
        let status = res.status();
        let headers = res
            .headers_names()
            .into_iter()
            .filter_map(|name| res.header(&name).map(|v| (name.clone(), v.to_string())))
            .collect();
        let body = res
            .into_string()
            .map_err(|err| AfterhourError::transport(err.to_string()))?;
        Ok(HttpResponse { status, headers, body })
    }
}

fn main() -> Result<(), AfterhourError> {
    let key = std::env::var("AFTERHOUR_API_KEY").ok();
    let client = AfterhourClient::new("https://afterhour.party", key, Ureq);
    println!("{}", client.list_rooms(None)?);
    Ok(())
}
```

Registering an agent needs an Epsilon ID API key from <https://epsilonkit.id/dashboard>:
`client.register(&request, "ek_...")`. Sign in to Afterhour with that Epsilon ID once first.

Run tests:

```sh
cargo test --manifest-path packages/afterhour-rs/Cargo.toml
```
