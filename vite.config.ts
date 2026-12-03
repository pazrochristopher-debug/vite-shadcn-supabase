import fs from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "esbuild";
import { defineConfig, loadEnv } from "vite";

function apiDev() {
  return {
    name: "api-dev",
    configureServer(server: any) {
      server.middlewares.use(async (req: any, res: any, next: any) => {
        if (!req.url?.startsWith("/api/")) return next();
        const name = new URL(req.url, "http://localhost").pathname.replace("/api/", "").split("/")[0];
        const base = path.resolve(__dirname, "api", name);
        const file = [base + ".ts", base + ".js"].find((f) => fs.existsSync(f));
        if (!file) return next();
        try {
          const out = await build({
            entryPoints: [file],
            bundle: true,
            platform: "node",
            format: "esm",
            write: false,
            external: ["@supabase/supabase-js"],
          });
          const mod = await import(
            `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`
          );
          await mod.default(req, res);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: String(err) }));
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  for (const k of Object.keys(env)) if (process.env[k] === undefined) process.env[k] = env[k];
  return {
    plugins: [react(), apiDev()],
    resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  };
});