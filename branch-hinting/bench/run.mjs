import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const ITERATIONS = 25_000_000;
const WARMUP_ROUNDS = 4;
const SAMPLE_ROUNDS = 9;
const HINT_SECTION_NAME = "metadata.code.branch_hint";
const BENCH_OUT_DIR = "branch-hinting/bench/out";

function runtimeSupport() {
  const options = execFileSync(process.execPath, ["--v8-options"], {
    encoding: "utf8",
  });
  const hasBranchHintFlag = options.includes(
    "--experimental-wasm-branch-hinting",
  );
  const hasCompilationHintsFlag = options.includes(
    "--experimental-wasm-compilation-hints",
  );
  const branchHintingDisabled = process.execArgv.includes(
    "--no-experimental-wasm-branch-hinting",
  );
  const compilationHintsDisabled = process.execArgv.includes(
    "--no-experimental-wasm-compilation-hints",
  );
  return {
    hasBranchHintFlag,
    hasCompilationHintsFlag,
    branchHintingEnabled: hasBranchHintFlag && !branchHintingDisabled,
    compilationHintsEnabled:
      hasCompilationHintsFlag && !compilationHintsDisabled,
  };
}

function compileFixtureVariant(entryExport, variantName, useTransform) {
  const cwd = process.cwd();
  const tempDir = mkdtempSync(
    path.join(os.tmpdir(), "as-labs-branch-hinting-"),
  );
  const entryFile = path.join(tempDir, "entry.ts");
  const outDir = path.join(cwd, BENCH_OUT_DIR);
  const outFile = path.join(outDir, `${variantName}.wasm`);
  const textFile = path.join(outDir, `${variantName}.wat`);
  const ascPath = path.join(
    cwd,
    "node_modules",
    "assemblyscript",
    "bin",
    "asc.js",
  );
  const fixturePath = path.join(cwd, "branch-hinting", "bench", "fixture");
  const transformPath = path.join(
    cwd,
    "dist",
    "branch-hinting",
    "transform",
    "index.js",
  );

  try {
    mkdirSync(outDir, { recursive: true });
    const fixtureImport = path
      .relative(tempDir, fixturePath)
      .split(path.sep)
      .join("/");
    writeFileSync(
      entryFile,
      `export { ${entryExport} as run } from "${fixtureImport}";\n`,
    );

    const args = [
      ascPath,
      entryFile,
      "--outFile",
      outFile,
      "--textFile",
      textFile,
      "--debug",
      "--optimizeLevel",
      "0",
      "--shrinkLevel",
      "0",
    ];

    if (useTransform) {
      args.push("--transform", transformPath);
    }

    execFileSync(process.execPath, args, {
      cwd,
      stdio: "pipe",
    });

    return {
      wasm: readFileSync(outFile),
      wasmPath: outFile,
      watPath: textFile,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function hasHintSection(wasm) {
  return Buffer.from(wasm).includes(Buffer.from(HINT_SECTION_NAME));
}

async function instantiate(wasm) {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  return instance.exports;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[(sorted.length / 2) | 0];
}

function percentDelta(base, value) {
  return ((value - base) / base) * 100;
}

function benchmarkOne(fn, iterations, seed) {
  const start = process.hrtime.bigint();
  const result = fn(iterations, seed);
  const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
  return { elapsedMs, result };
}

function formatMs(value) {
  return `${value.toFixed(2)} ms`;
}

function formatPct(value) {
  const sign = value >= 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

function summarize(name, samples, baseline) {
  const med = median(samples);
  const delta = baseline == null ? null : percentDelta(baseline, med);
  return {
    name,
    medianMs: med,
    minMs: Math.min(...samples),
    maxMs: Math.max(...samples),
    deltaPct: delta,
  };
}

async function main() {
  const support = runtimeSupport();
  const baselineBuild = compileFixtureVariant("runBaseline", "baseline", false);
  const hintedBuild = compileFixtureVariant("runHinted", "hinted", true);
  const reverseHintedBuild = compileFixtureVariant(
    "runReverseHinted",
    "reverse-hinted",
    true,
  );
  const baselineWasm = baselineBuild.wasm;
  const hintedWasm = hintedBuild.wasm;
  const reverseHintedWasm = reverseHintedBuild.wasm;

  if (hasHintSection(baselineWasm)) {
    throw new Error("baseline fixture unexpectedly contains the branch-hint section");
  }
  if (!hasHintSection(hintedWasm)) {
    throw new Error("hinted fixture is missing the branch-hint section");
  }
  if (!hasHintSection(reverseHintedWasm)) {
    throw new Error("reverse-hinted fixture is missing the branch-hint section");
  }

  const baselineExports = await instantiate(baselineWasm);
  const hintedExports = await instantiate(hintedWasm);
  const reverseHintedExports = await instantiate(reverseHintedWasm);
  const baselineRun = baselineExports.run;
  const hintedRun = hintedExports.run;
  const reverseHintedRun = reverseHintedExports.run;

  if (
    typeof baselineRun !== "function" ||
    typeof hintedRun !== "function" ||
    typeof reverseHintedRun !== "function"
  ) {
    throw new Error("compiled fixture is missing benchmark export");
  }

  const variants = [
    { name: "baseline", run: baselineRun, samples: [] },
    { name: "hinted", run: hintedRun, samples: [] },
    { name: "reverse-hinted", run: reverseHintedRun, samples: [] },
  ];

  const referenceSeed = 1;
  const referenceResult = variants[0].run(ITERATIONS, referenceSeed);
  for (const variant of variants.slice(1)) {
    const result = variant.run(ITERATIONS, referenceSeed);
    if (result !== referenceResult) {
      throw new Error(
        `result mismatch for ${variant.name}: expected ${referenceResult}, got ${result}`,
      );
    }
  }

  for (let round = 0; round < WARMUP_ROUNDS; round++) {
    for (const variant of variants) {
      variant.run(ITERATIONS, round + 1);
    }
  }

  const rotated = [...variants];
  for (let round = 0; round < SAMPLE_ROUNDS; round++) {
    const seed = 0x12345678 ^ round;
    const expected = variants[0].run(ITERATIONS, seed);
    for (const variant of rotated) {
      const { elapsedMs, result } = benchmarkOne(variant.run, ITERATIONS, seed);
      if (result !== expected) {
        throw new Error(
          `result mismatch during ${variant.name}: expected ${expected}, got ${result}`,
        );
      }
      variant.samples.push(elapsedMs);
    }
    rotated.push(rotated.shift());
  }

  const baselineMedian = median(variants[0].samples);
  const summaries = variants.map((variant, index) =>
    summarize(
      variant.name,
      variant.samples,
      index === 0 ? null : baselineMedian,
    ),
  );

  console.log(`Node ${process.version}`);
  console.log(`Runtime args: ${process.execArgv.join(" ") || "(none)"}`);
  console.log(
    `Flags available: branch-hinting=${support.hasBranchHintFlag} compilation-hints=${support.hasCompilationHintsFlag}`,
  );
  console.log(
    `Flags active: branch-hinting=${support.branchHintingEnabled} compilation-hints=${support.compilationHintsEnabled}`,
  );
  console.log(
    `Hint section present: baseline=${hasHintSection(baselineWasm)} hinted=${hasHintSection(hintedWasm)} reverse-hinted=${hasHintSection(reverseHintedWasm)}`,
  );
  console.log(`Artifacts: baseline.wasm=${baselineBuild.wasmPath}`);
  console.log(`Artifacts: baseline.wat=${baselineBuild.watPath}`);
  console.log(`Artifacts: hinted.wasm=${hintedBuild.wasmPath}`);
  console.log(`Artifacts: hinted.wat=${hintedBuild.watPath}`);
  console.log(`Artifacts: reverse-hinted.wasm=${reverseHintedBuild.wasmPath}`);
  console.log(`Artifacts: reverse-hinted.wat=${reverseHintedBuild.watPath}`);
  console.log(`Iterations per sample: ${ITERATIONS.toLocaleString()}`);
  console.log("");

  for (const summary of summaries) {
    const delta =
      summary.deltaPct == null
        ? ""
        : `  delta vs baseline: ${formatPct(summary.deltaPct)}`;
    console.log(
      `${summary.name.padEnd(15)} median ${formatMs(summary.medianMs)}  min ${formatMs(summary.minMs)}  max ${formatMs(summary.maxMs)}${delta}`,
    );
  }
}

await main();
