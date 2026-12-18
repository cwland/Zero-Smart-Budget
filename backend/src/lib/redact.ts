// Hides secrets in an address before it goes in a log: /mcp?key=cd_abc -> /mcp?key=[hidden]
export function redactUrl(url: string): string {
  return url.replace(/([?&](?:key|api_key|apikey|token)=)[^&#]*/gi, "$1[hidden]");
}
