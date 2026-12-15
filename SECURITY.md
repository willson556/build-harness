# Security model

build gives whoever can use its page a Claude Code session that runs commands without asking. Treat access to the page
like SSH access to the account it runs as.

## What protects it

- **Network allowlist.** The app answers only loopback, the peers in `DIRECT_ALLOW`, and the proxy in `TRUSTED_PROXY`.
  Through the proxy, only clients whose `X-Forwarded-For` address is in `ALLOW_IPS` get in. This relies on the proxy
  *overwriting* `X-Forwarded-For`: never let your proxy trust a client-supplied value (in Caddy: no `trusted_proxies`).
- **Origin check and CSP.** State-changing requests must come from `PUBLIC_ORIGIN` (or `ORIGINS`), so other web pages on
  an allowed device cannot drive it.
- **Passkey lock (optional).** Settings → Face ID lock: each device needs a passkey, renewed weekly.
- **Container (sandboxed mode).** Chats see only the mounted folders. Host mode deliberately gives them your whole account.

## What does not

- **No danger list.** Destructive commands are not intercepted in this release.
- **Prompt injection.** Anything Claude reads (web pages, files, email via connectors) can try to steer it. Consider
  `"disableClaudeAiConnectors": true` in Claude Code's `settings.json` if your account has connectors you do not want a
  shell session to use.
- **Share links** (off by default) publish a chat read-only at an unguessable URL; anyone with the link can read it.

## Recommendations

- Never publish the port to the internet. Keep build on localhost, your LAN, or a VPN/tailnet.
- Keep `ALLOW_IPS` as narrow as you can (your phone's and laptop's addresses or your tailnet's range).
- Turn on the passkey lock if more than one person can reach the network.
- Run it as a user that does not hold secrets you would not hand to Claude.

## Reporting

Please open a private security advisory on the GitHub repository instead of a public issue.
