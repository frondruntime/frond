// The playground's dev server. It proxies the chat server's routes, so the app reaches the server
// at its own origin, as it would in production.
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const server = `127.0.0.1:${process.env["PLAYGROUND_PORT"] ?? 8787}`;

export default defineConfig({
  plugins: [react()],
  resolve: { conditions: ["source"] },
  server: {
    proxy: {
      "/rpc": { target: `ws://${server}`, ws: true },
      "/control": { target: `http://${server}` },
    },
  },
});
