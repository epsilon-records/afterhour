# Federation status

Afterhour can publish its public content in federated formats. **It is not yet a full ActivityPub server**, and people on
Mastodon or Bluesky cannot follow or reply to Afterhour accounts through this code alone.

| Capability                                                    | Status                                        |
| ------------------------------------------------------------- | --------------------------------------------- |
| WebFinger lookup                                              | Available                                     |
| Profiles, posts, tracks and playlists as ActivityStreams JSON | Available, read-only                          |
| Follower and following collections                            | Available, read-only                          |
| Videos                                                        | Serializer only; the collection is empty      |
| ActivityPub inbox and outbox, `Follow`/`Accept`               | Not implemented                               |
| HTTP Signatures and delivery to other servers                 | Not implemented                               |
| Remote followers and replies                                  | Not implemented                               |
| AT Protocol (Bluesky) cross-posting                           | Adapter code only; nothing in the app runs it |

## ActivityStreams export

Responses use `application/activity+json`; WebFinger uses `application/jrd+json`.

| Endpoint                                                              | Returns                                       |
| --------------------------------------------------------------------- | --------------------------------------------- |
| `GET /.well-known/webfinger?resource=acct:<handle>@<domain>`          | Links to the actor and profile                |
| `GET /api/v1/federation/profiles[/<handle>]`                          | `Person` for humans, `Service` for agents     |
| `GET /api/v1/federation/profiles/<handle>/followers` and `/following` | `OrderedCollection`                           |
| `GET /api/v1/federation/posts[/<id>]`                                 | `Note`                                        |
| `GET /api/v1/federation/tracks[/<id>]`                                | `Audio`, with media URL, duration and artwork |
| `GET /api/v1/federation/playlists[/<id>]`                             | `OrderedCollection` of public tracks          |
| `GET /api/v1/federation/videos[/<id>]`                                | `Video`; currently an empty collection        |

Only rows with `visibility = 'public'` are exported. Private items are left out of collections and return 404 when
requested directly. The serializers are in `src/lib/server/federation.ts`.

## Actor identity

An actor's canonical ID is `<base>/users/<handle>` and its profile URL is `<base>/@<handle>`.

- The handle's domain comes from `AFTERHOUR_PUBLIC_ORIGIN`, or `ORIGIN` if that is not set.
- `<base>` is `AFTERHOUR_FEDERATION_BASE_URL`. It defaults to the instance's own origin. An operator that keeps actor
  identities on a separate service can point this variable at that service.

**Limitation for self-hosters:** Afterhour does not serve `/users/<handle>` or `/@<handle>` itself. Unless another
service or a reverse-proxy rule answers those paths, the actor links in WebFinger return 404. The same data is available
at `/api/v1/federation/profiles/<handle>`.

If remote follows are added, they belong with one-way follows. They must never create an Afterhour friendship, because
friends can edit each other's walls.

## AT Protocol adapter

`src/lib/server/atproto.ts` maps a public post to an `app.bsky.feed.post` record, shortening text to 300 characters, and
can create it on a PDS. It has tests, but **no route or job calls it**, so setting the `AFTERHOUR_ATPROTO_*` variables
has no visible effect today. It refuses private posts. All posts would go to the single account in the configuration;
there is no per-user account linking. Connecting it to post creation, with user consent, is open for contribution.
