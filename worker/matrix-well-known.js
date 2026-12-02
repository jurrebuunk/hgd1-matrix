// Cloudflare Worker `matrix-well-known`, route buunk.org/.well-known/matrix/*.
// Tells Matrix clients and servers that @name:buunk.org lives on
// matrix.buunk.org, so the apex buunk.org stays free for a website. Serves what
// ESS's own wellKnownDelegation would (it's disabled in deploy/). Federation
// goes over 443 through the tunnel: no port 8448.
//
// Deploy: upload this file as the worker's only module (README.md).

const BODIES = {
  "/.well-known/matrix/server": { "m.server": "matrix.buunk.org:443" },
  "/.well-known/matrix/client": {
    "m.homeserver": { base_url: "https://matrix.buunk.org" },
  },
  "/.well-known/matrix/support": {},
};

const HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "X-Requested-With, Content-Type, Authorization",
  "Cache-Control": "public, max-age=3600",
};

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: HEADERS });
    }
    const body = BODIES[new URL(request.url).pathname];
    if (body === undefined) {
      return new Response("{}", { status: 404, headers: HEADERS });
    }
    return new Response(JSON.stringify(body), { headers: HEADERS });
  },
};
