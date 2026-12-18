// Which senders count as proxies, so their X-Forwarded-For decides req.ip (the login lockout, sign-in
// history, new-device emails and the MCP wrong-key limit all go by it). By default: this machine and
// Docker's networks (172.16.0.0/12, where Nginx Proxy Manager or another container proxy connects
// from). Devices on your LAN or tailnet are never trusted, so they can't make up an address.
// TRUST_PROXY overrides it (a list of addresses/ranges, or "false" for no proxy).
export const trustProxy = (env: Record<string, string | undefined> = process.env) => env.TRUST_PROXY ?? "loopback, 172.16.0.0/12";
