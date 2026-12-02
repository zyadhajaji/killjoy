# Security policy

KILLJOY enforces rules on a machine you may be tempted to bypass, so security reports matter.

## Reporting a vulnerability

Report privately through GitHub security advisories:
<https://github.com/zyadhajaji/killjoy/security/advisories/new>

Please do not open a public issue for a vulnerability. Include what you found, the version or
commit, steps to reproduce, and what an attacker gains. You will get a reply in the advisory
thread. Fixes are released first, then the advisory is published.

## In scope

- **Agent service** (`software/desktop-agent`): ways to stop it while a lock is active, change the
  rulebook or lock state without the required steps, loosen a rule without the cooling-off, or
  read or alter its encrypted data.
- **Bridge token and local HTTP API** (`127.0.0.1:47600`): any write that works without the token,
  token disclosure, or a web page or other local process that can drive the API (for example by
  CSRF or DNS rebinding).
- **Hosts file and process blocking**: removing the hosts block or reopening a blocked site or app
  without the unlock path, and the agent being tricked into closing or blocking the wrong thing.
- **killjoy-mcp** (`mcp/`): an agent loosening sealed rules, tampering with the rules or journal
  files through the tool interface, and input that crashes the server.

## Out of scope

- An agent or program that ignores `killjoy-mcp` and places orders directly. The MCP server is a
  check the agent agrees to call, as described in `mcp/README.md`.
- Attacks that need an administrator account on the machine. The service is not designed to
  resist its own administrator.
- Physical access to an unlocked machine, and vulnerabilities in third-party software
  (MetaTrader, your broker, your MCP client) that are not caused by KILLJOY.

## Supported versions

Only the latest release receives fixes.
