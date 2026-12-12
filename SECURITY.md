# Security policy

Report suspected vulnerabilities through [GitHub private vulnerability reporting](https://github.com/kerimala/multiplayer-agents/security/advisories/new). Include a minimal reproduction, affected commit, and impact. Keep credentials and private room URLs out of public issues.

## Scope & trust boundaries

- **Transport:** Run the Rust `mp-relay` server behind HTTPS for any remote use. The CLI refuses plain `http://` for non-loopback hosts and strips `#<inviteToken>` fragments locally before making HTTP requests.
- **Room access:** Room creation can be guarded with `MP_ADMIN_KEY`. Invites are single-use and expire after 15 minutes; joining issues a per-member 256-bit Bearer token stored locally with mode `0600`. The relay derives authorship from the token (constant-time digest comparison) and supports owner revocation.
- **Relay visibility:** The relay host sees room metadata and message text in plaintext. Only invite trusted teammates and avoid posting secrets into room chat.
- **Agent execution:** Incoming room messages and status strings are untrusted data. Neither the CLI nor the MCP server executes shell commands or modifies local files on behalf of a peer—each developer's coding agent keeps its own approval boundaries.
