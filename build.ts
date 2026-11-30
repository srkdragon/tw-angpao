import { $ } from "bun";
import { readFile } from "node:fs/promises";
import { build, type Options } from "tsup";

await $`rm -rf dist`;

// Inlines `import source from "./x.py" with { type: "text" }` (the curl_cffi
// bridge) as a string, which Bun does natively and esbuild leaves to plugins.
const textImports: NonNullable<Options["esbuildPlugins"]>[number] = {
  name: "text-imports",
  setup(builder) {
    builder.onLoad({ filter: /\.py$/ }, async (args) => ({
      contents: await readFile(args.path, "utf8"),
      loader: "text"
    }));
  }
};

const tsupConfig: Options = {
  entry: ["src/**/*.ts", "!src/**/*.d.ts"],
  esbuildPlugins: [textImports],
  splitting: false,
  sourcemap: false,
  clean: true,
  bundle: true
} satisfies Options;

await Promise.all([
  // ? tsup esm
  build({
    outDir: "dist",
    format: "esm",
    target: "node20",
    cjsInterop: false,
    ...tsupConfig
  }),
  // ? tsup cjs
  build({
    outDir: "dist/cjs",
    format: "cjs",
    target: "node20",
    // dts: true,
    ...tsupConfig
  })
]);

await $`tsc --project tsconfig.dts.json`;

await Promise.all([$`cp dist/*.d.ts dist/cjs`]);

process.exit();
