import { build } from "esbuild";
import { copyFile, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";

for (const surface of ["console", "panel"]) {
  const outdir = join("static", surface, "dist");
  await mkdir(outdir, { recursive: true });
  await Promise.all(["index.html", "graphpulse.svg"].map(file => copyFile(join("ui", file), join(outdir, file))));
  const result = await build({
    entryPoints: [`ui/${surface}.js`], outfile: join(outdir, "app.js"),
    bundle: true, platform: "browser", target: "es2022", format: "iife",
    minify: true, legalComments: "inline", metafile: true, charset: "utf8",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (Object.keys(result.metafile.inputs).some(path => path.startsWith("tests/"))) throw new Error("Fixture code in UI");
  const size = (await stat(join(outdir, "app.js"))).size;
  console.log(`${surface} → ${outdir} (${size.toLocaleString("en")} bytes JS)`);
}
