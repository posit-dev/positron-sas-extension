import concurrently from "concurrently";
import esbuild from "esbuild";
import fs from "fs";
import path from "path";

const dev = process.argv[2];

const plugins = [
  {
    name: "watch-plugin",
    setup(build) {
      build.onEnd((result) => {
        // for VS Code task tracking
        console.log("start");
        console.log("end");
      });
    },
  },
];

// jsonc-parser's "main" is a UMD file that loads its parts through a `require`
// handed to a factory function, which esbuild can't follow: the bundle then
// fails at run time with "Cannot find module './impl/format'". Its ES module
// build bundles. The server's own copy (pyright) is left as it is.
const jsoncParserEsm = {
  name: "jsonc-parser-esm",
  setup(build) {
    build.onResolve({ filter: /^jsonc-parser$/ }, (args) =>
      args.importer.includes(`${path.sep}client${path.sep}src${path.sep}`)
        ? {
            path: path.resolve(
              "client/node_modules/jsonc-parser/lib/esm/main.js",
            ),
          }
        : undefined,
    );
  },
};

const commonBuildOptions = {
  bundle: true,
  outdir: ".",
  external: ["vscode", "@posit-dev/positron"],
  // pyright-internal deep-imports this file, but vscode-languageserver's
  // "exports" map doesn't expose it. Alias to the real path so it gets bundled.
  alias: {
    "vscode-languageserver/lib/common/progress":
      "./server/node_modules/vscode-languageserver/lib/common/progress.js",
  },
  loader: {
    ".properties": "text",
    ".node": "copy",
    ".svg": "dataurl",
  },
  sourcemap: !!dev,
  minify: !dev,
  plugins: dev ? plugins : [],
  define: {
    "process.env.NODE_ENV": dev ? `"development"` : `"production"`,
  },
};

const nodeBuildOptions = {
  ...commonBuildOptions,
  entryPoints: {
    "./client/dist/node/extension": "./client/src/node/extension.ts",
    "./server/dist/node/server": "./server/src/node/server.ts",
  },
  platform: "node",
  plugins: [...(dev ? plugins : []), jsoncParserEsm],
};

const browserBuildOptions = {
  ...commonBuildOptions,
  format: "esm",
  entryPoints: {
    "./client/dist/webview/DataViewer": "./client/src/webview/DataViewer.tsx",
    "./client/dist/webview/ClinicalJobEditor":
      "./client/src/webview/ClinicalJobEditor.tsx",
    "./client/dist/webview/FlowEditor": "./client/src/webview/FlowEditor.tsx",
    "./client/dist/webview/TablePropertiesViewer":
      "./client/src/webview/TablePropertiesViewer.ts",
    "./client/dist/notebook/LogRenderer":
      "./client/src/components/notebook/renderers/LogRenderer.ts",
    "./client/dist/notebook/HTMLRenderer":
      "./client/src/components/notebook/renderers/HTMLRenderer.ts",
    "./client/dist/notebook/PythonErrorRenderer":
      "./client/src/components/notebook/renderers/PythonErrorRenderer.ts",
  },
};

// Process KaTeX CSS - embed fonts as base64 data URIs for self-contained HTML
const copyKatexCss = () => {
  let katexCss = fs.readFileSync(
    "./client/node_modules/katex/dist/katex.min.css",
    "utf8",
  );

  const katexFontsDir = "./client/node_modules/katex/dist/fonts";

  // Find all font file references in the CSS
  const fontRegex = /url\(fonts\/([\w-]+\.(woff2|woff|ttf))\)/g;
  let match;
  const fontReplacements = new Map();

  while ((match = fontRegex.exec(katexCss)) !== null) {
    const fontFile = match[1];
    if (!fontReplacements.has(fontFile)) {
      const fontPath = `${katexFontsDir}/${fontFile}`;
      if (fs.existsSync(fontPath)) {
        const fontData = fs.readFileSync(fontPath);
        const base64 = fontData.toString("base64");
        const mimeType = fontFile.endsWith(".woff2")
          ? "font/woff2"
          : fontFile.endsWith(".woff")
            ? "font/woff"
            : "font/ttf";
        fontReplacements.set(fontFile, `data:${mimeType};base64,${base64}`);
      }
    }
  }

  // Replace all font URLs with data URIs
  fontReplacements.forEach((dataUri, fontFile) => {
    katexCss = katexCss.replace(
      new RegExp(`fonts/${fontFile.replace(/\./g, "\\.")}`, "g"),
      dataUri,
    );
  });

  fs.writeFileSync(
    "./client/dist/notebook/exporters/templates/katex.css",
    katexCss,
  );
};

const copyFiles = (filter = null) => {
  const foldersToCopy = [
    {
      src: "./server/node_modules/jsonc-parser/lib/umd/impl",
      dest: "./server/dist/node/impl",
    },
    {
      src: "./server/node_modules/pyright-internal-node/dist/packages/pyright-internal/typeshed-fallback",
      dest: "./server/dist/node/typeshed-fallback",
    },
    {
      src: "./server/src/python/sas",
      dest: "./server/dist/node/typeshed-fallback/stubs/sas",
    },
    {
      src: "./client/src/components/notebook/exporters/templates",
      dest: "./client/dist/notebook/exporters/templates",
    },
    {
      src: "./client/src/connection/itc/script",
      dest: "./client/dist/node",
    },
  ];
  const filteredFoldersToCopy =
    filter === null
      ? foldersToCopy
      : foldersToCopy.filter((folder) => folder.src === filter);

  if (filter) {
    console.log(`Copying files matching "${filter}"`);
  } else {
    console.log("Copying files");
  }

  filteredFoldersToCopy.map((item) =>
    fs.cpSync(item.src, item.dest, { recursive: true, force: true }),
  );

  copyKatexCss();
  console.log("Files copied");
};

const staticFilesToWatch = ["./client/src/connection/itc/script"];

if (process.env.npm_config_static) {
  copyFiles();
  if (dev) {
    staticFilesToWatch.forEach((pathToWatch) =>
      fs.watch(pathToWatch, () => copyFiles(pathToWatch)),
    );
  }
} else if (process.env.npm_config_webviews || process.env.npm_config_client) {
  const ctx = await esbuild.context(
    process.env.npm_config_webviews ? browserBuildOptions : nodeBuildOptions,
  );
  await ctx.rebuild();

  if (dev) {
    await ctx.watch();
  } else {
    await ctx.dispose();
  }
} else {
  const { result } = concurrently([
    {
      command: `npm run ${process.env.npm_lifecycle_event} --webviews`,
      name: "browser",
      prefixColor: "magenta",
    },
    {
      command: `npm run ${process.env.npm_lifecycle_event} --client`,
      name: "node",
      prefixColor: "cyan",
    },
    {
      command: `npm run ${process.env.npm_lifecycle_event} --static`,
      name: "static",
      prefixColor: "green",
    },
  ]);
  await result.then(
    () => {},
    () => console.error("Concurrently failed to run"),
  );
}
