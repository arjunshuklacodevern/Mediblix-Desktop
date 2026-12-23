import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const DEV_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' http://localhost:5173",
  "style-src 'self' 'unsafe-inline' http://localhost:5173",
  "img-src 'self' data: blob: http://localhost:5173",
  "font-src 'self' data: http://localhost:5173",
  "connect-src 'self' http://localhost:5173 ws://localhost:5173 http://localhost:5001 http://127.0.0.1:5001",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function devCspPlugin() {
  return {
    name: 'mediblix-dev-csp',
    transformIndexHtml(html, ctx) {
      if (!ctx || !ctx.server) {
        return html;
      }
      return html.replace(
        /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")[^"]*(")/i,
        `$1${DEV_CSP}$2`
      );
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), devCspPlugin()],
  // Use relative paths for Electron file:// protocol
  base: "./",
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:5001",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
