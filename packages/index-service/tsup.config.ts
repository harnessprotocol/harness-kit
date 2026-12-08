import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", migrate: "src/bin/migrate.ts", crawl: "src/bin/crawl.ts", scan: "src/bin/scan.ts", sign: "src/bin/sign.ts", admin: "src/bin/admin.ts", server: "src/bin/server.ts" },
  dts: { entry: "src/index.ts" },
  format: ["esm"],
  target: "node22",
  clean: true,
  sourcemap: true,
});
