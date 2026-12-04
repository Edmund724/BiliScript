"use strict";

const fs = require("fs");
const path = require("path");
const Module = require("module");

const logPath = process.env.BILISCRIPT_META_LOG;

if (logPath) {
  const origLoad = Module._load;
  let wrappedEsbuild = null;

  function recordMetafile(metafile) {
    if (!metafile || !metafile.outputs) return;
    try {
      const record = {
        cwd: process.cwd(),
        outputs: {},
      };
      for (const [outKey, outMeta] of Object.entries(metafile.outputs)) {
        if (!outKey.endsWith(".js") && !outKey.endsWith(".mjs")) continue;
        const inputs = {};
        for (const [inKey, inMeta] of Object.entries(outMeta.inputs || {})) {
          inputs[inKey] = typeof inMeta.bytesInOutput === "number" ? inMeta.bytesInOutput : 0;
        }
        record.outputs[outKey] = {
          bytes: typeof outMeta.bytes === "number" ? outMeta.bytes : 0,
          inputs,
        };
      }
      if (Object.keys(record.outputs).length > 0) {
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.appendFileSync(logPath, JSON.stringify(record) + "\n", "utf8");
      }
    } catch {
    }
  }

  function wrapEsbuild(esbuild) {
    if (wrappedEsbuild) return wrappedEsbuild;
    wrappedEsbuild = {
      ...esbuild,
      async build(options) {
        const result = await esbuild.build(options);
        if (result && result.metafile) {
          recordMetafile(result.metafile);
        }
        return result;
      },
      buildSync(options) {
        const result = esbuild.buildSync(options);
        if (result && result.metafile) {
          recordMetafile(result.metafile);
        }
        return result;
      },
    };
    return wrappedEsbuild;
  }

  Module._load = function patchedLoad(request, parent, isMain) {
    const loaded = origLoad.apply(this, arguments);
    if (request === "esbuild" && loaded && typeof loaded.build === "function") {
      return wrapEsbuild(loaded);
    }
    return loaded;
  };
}
