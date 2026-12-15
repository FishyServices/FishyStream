import app from "./index.ts";

const server = Bun.serve({
  port: 4000,
  fetch(request) {
    return app.fetch(request);
  }
});

console.log(`scraper listening on http://localhost:${server.port}`);
