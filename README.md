# tcg-dashboard

Home of TCG Portal, a desktop app for pricing Pokémon cards at card shows.

## oauth-client.json

TCG Portal signs in to [Pulse](https://pulsetcg.io)'s official connector ("Pulse for AI") with OAuth. Pulse doesn't register apps on the fly; it identifies an app by a public web address that hosts a description of it (an OAuth client ID metadata document). This file is that description, served by GitHub Pages at:

https://ckallum.com/tcg-dashboard/oauth-client.json

- `client_id` must equal the address the file is served from.
- `redirect_uris` is the port on your own Mac that TCG Portal listens on to receive the sign-in.
- There are no secrets in it: TCG Portal is a public client and proves each sign-in with PKCE.
- `market:read` is read-only access to Pulse's market data; `offline_access` lets TCG Portal stay signed in.
