import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import esbuildPluginPino from "esbuild-plugin-pino";
import { readFile, rm, writeFile } from "node:fs/promises";

// Plugins (e.g. 'esbuild-plugin-pino') may use `require` to resolve dependencies
globalThis.require = createRequire(import.meta.url);

const artifactDir = path.dirname(fileURLToPath(import.meta.url));

// Build targets:
//   node build.mjs                    -> dist/index.mjs (standalone HTTP server)
//   node build.mjs --target=firebase  -> dist-firebase/ (Cloud Functions source,
//                                        deployed by firebase.json "functions")
const target =
  process.argv.find((arg) => arg.startsWith("--target="))?.split("=")[1] ??
  "server";
const TARGETS = {
  server: { entry: "src/index.ts", outdir: "dist" },
  firebase: { entry: "src/function.ts", outdir: "dist-firebase" },
};
if (!TARGETS[target]) {
  console.error(`Unknown build target "${target}". Use one of: ${Object.keys(TARGETS).join(", ")}`);
  process.exit(1);
}

// Packages the Cloud Functions runtime installs from npm instead of bundling.
// firebase-functions must be resolvable at deploy time: the Firebase CLI loads
// the source to discover the exported functions.
const FIREBASE_RUNTIME_DEPS = ["firebase-admin", "firebase-functions"];

async function installedVersion(pkg) {
  // Some packages do not export ./package.json, so resolve the entry point
  // and walk up to the package root.
  let dir = path.dirname(
    globalThis.require.resolve(pkg, { paths: [artifactDir] }),
  );
  while (dir !== path.dirname(dir)) {
    try {
      const manifest = JSON.parse(
        await readFile(path.join(dir, "package.json"), "utf8"),
      );
      if (manifest.name === pkg) return manifest.version;
    } catch {
      // no package.json at this level; keep walking up
    }
    dir = path.dirname(dir);
  }
  throw new Error(`Could not determine installed version of ${pkg}`);
}

async function writeFunctionsManifest(distDir) {
  const dependencies = {};
  for (const pkg of FIREBASE_RUNTIME_DEPS) {
    // Exact versions from the pnpm lockfile -> reproducible deploys.
    dependencies[pkg] = await installedVersion(pkg);
  }
  const manifest = {
    name: "dropi-api-functions",
    private: true,
    type: "module",
    main: "index.mjs",
    engines: { node: "22" },
    dependencies,
  };
  await writeFile(
    path.resolve(distDir, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

async function buildAll() {
  const { entry, outdir } = TARGETS[target];
  const distDir = path.resolve(artifactDir, outdir);
  await rm(distDir, { recursive: true, force: true });

  await esbuild({
    entryPoints: { index: path.resolve(artifactDir, entry) },
    platform: "node",
    bundle: true,
    format: "esm",
    outdir: distDir,
    outExtension: { ".js": ".mjs" },
    logLevel: "info",
    // Some packages may not be bundleable, so we externalize them, we can add more here as needed.
    // Some of the packages below may not be imported or installed, but we're adding them in case they are in the future.
    // Examples of unbundleable packages:
    // - uses native modules and loads them dynamically (e.g. sharp)
    // - use path traversal to read files (e.g. @google-cloud/secret-manager loads sibling .proto files)
    external: [
      "*.node",
      "sharp",
      "better-sqlite3",
      "sqlite3",
      "canvas",
      "bcrypt",
      "argon2",
      "fsevents",
      "re2",
      "farmhash",
      "xxhash-addon",
      "bufferutil",
      "utf-8-validate",
      "ssh2",
      "cpu-features",
      "dtrace-provider",
      "isolated-vm",
      "lightningcss",
      "pg-native",
      "oracledb",
      "mongodb-client-encryption",
      "nodemailer",
      "handlebars",
      "knex",
      "typeorm",
      "protobufjs",
      "onnxruntime-node",
      "@tensorflow/*",
      "@prisma/client",
      "@mikro-orm/*",
      "@grpc/*",
      "@swc/*",
      "@aws-sdk/*",
      "@azure/*",
      "@opentelemetry/*",
      "@google-cloud/*",
      "@google/*",
      "googleapis",
      "firebase-admin",
      "firebase-functions",
      "@parcel/watcher",
      "@sentry/profiling-node",
      "@tree-sitter/*",
      "aws-sdk",
      "classic-level",
      "dd-trace",
      "ffi-napi",
      "grpc",
      "hiredis",
      "kerberos",
      "leveldown",
      "miniflare",
      "mysql2",
      "newrelic",
      "odbc",
      "piscina",
      "realm",
      "ref-napi",
      "rocksdb",
      "sass-embedded",
      "sequelize",
      "serialport",
      "snappy",
      "tinypool",
      "usb",
      "workerd",
      "wrangler",
      "zeromq",
      "zeromq-prebuilt",
      "playwright",
      "puppeteer",
      "puppeteer-core",
      "electron",
    ],
    sourcemap: "linked",
    // The Cloud Functions runtime doesn't guarantee NODE_ENV; bake it in so the
    // logger emits JSON (Cloud Logging severity) and Express hides stack traces.
    ...(target === "firebase"
      ? { define: { "process.env.NODE_ENV": JSON.stringify("production") } }
      : {}),
    plugins: [
      // pino relies on workers to handle logging, instead of externalizing it we use a plugin to handle it
      esbuildPluginPino({ transports: ["pino-pretty"] })
    ],
    // Make sure packages that are cjs only (e.g. express) but are bundled continue to work in our esm output file
    banner: {
      js: `import { createRequire as __bannerCrReq } from 'node:module';
import __bannerPath from 'node:path';
import __bannerUrl from 'node:url';

globalThis.require = __bannerCrReq(import.meta.url);
globalThis.__filename = __bannerUrl.fileURLToPath(import.meta.url);
globalThis.__dirname = __bannerPath.dirname(globalThis.__filename);
    `,
    },
  });

  if (target === "firebase") {
    await writeFunctionsManifest(distDir);
  }
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
