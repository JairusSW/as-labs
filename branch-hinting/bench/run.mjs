import { execFileSync } from "node:child_process";
import process from "node:process";
import binaryen from "assemblyscript/lib/binaryen.js";

const ITERATIONS = 25_000_000;
const WARMUP_ROUNDS = 4;
const SAMPLE_ROUNDS = 9;
const HINT_SECTION_NAME = "metadata.code.branch_hint";

function runtimeSupport() {
  const options = execFileSync(process.execPath, ["--v8-options"], {
    encoding: "utf8",
  });
  const hasBranchHintFlag = options.includes("--experimental-wasm-branch-hinting");
  const hasCompilationHintsFlag = options.includes("--experimental-wasm-compilation-hints");
  const branchHintingDisabled = process.execArgv.includes("--no-experimental-wasm-branch-hinting");
  const compilationHintsDisabled = process.execArgv.includes("--no-experimental-wasm-compilation-hints");
  return {
    hasBranchHintFlag,
    hasCompilationHintsFlag,
    branchHintingEnabled: hasBranchHintFlag && !branchHintingDisabled,
    compilationHintsEnabled: hasCompilationHintsFlag && !compilationHintsDisabled,
  };
}

function makeModuleText(annotation = "") {
  const annotationLine = annotation ? `    ${annotation}\n` : "";
  return `(module
  (func $run (export "run") (param $iters i32) (param $seed i32) (result i32)
    (local $i i32)
    (local $x i32)
    (local $acc i32)
    (local.set $x (local.get $seed))
    (loop $loop
      (local.set $x
        (i32.add
          (i32.mul
            (local.get $x)
            (i32.const 1103515245)
          )
          (i32.const 12345)
        )
      )
${annotationLine}      (if
        (i32.eqz
          (i32.and
            (local.get $x)
            (i32.const 63)
          )
        )
        (then
          (local.set $acc
            (i32.add
              (local.get $acc)
              (i32.shr_u
                (local.get $x)
                (i32.const 7)
              )
            )
          )
        )
        (else
          (local.set $acc
            (i32.add
              (local.get $acc)
              (i32.and
                (local.get $x)
                (i32.const 1)
              )
            )
          )
        )
      )
      (local.set $i
        (i32.add
          (local.get $i)
          (i32.const 1)
        )
      )
      (br_if $loop
        (i32.lt_u
          (local.get $i)
          (local.get $iters)
        )
      )
    )
    (i32.xor
      (local.get $acc)
      (local.get $x)
    )
  )
)`;
}

function compileWat(text) {
  const module = binaryen.parseText(text);
  try {
    return module.emitBinary();
  } finally {
    module.dispose();
  }
}

function hasHintSection(wasm) {
  return Buffer.from(wasm).includes(Buffer.from(HINT_SECTION_NAME));
}

async function instantiate(wasm) {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  return instance.exports.run;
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

  const baselineWasm = compileWat(makeModuleText());
  const hintedWasm = compileWat(makeModuleText('(@metadata.code.branch_hint "\\00")'));
  const wrongHintWasm = compileWat(makeModuleText('(@metadata.code.branch_hint "\\01")'));

  if (hasHintSection(baselineWasm)) {
    throw new Error("baseline module unexpectedly contains a branch-hint section");
  }
  if (!hasHintSection(hintedWasm)) {
    throw new Error("hinted module is missing the branch-hint section");
  }
  if (!hasHintSection(wrongHintWasm)) {
    throw new Error("wrong-hint module is missing the branch-hint section");
  }

  const variants = [
    { name: "baseline", run: await instantiate(baselineWasm), samples: [] },
    { name: "hinted-correct", run: await instantiate(hintedWasm), samples: [] },
    { name: "hinted-wrong", run: await instantiate(wrongHintWasm), samples: [] },
  ];

  const referenceSeed = 1;
  const referenceResult = variants[0].run(ITERATIONS, referenceSeed);
  for (const variant of variants.slice(1)) {
    const result = variant.run(ITERATIONS, referenceSeed);
    if (result !== referenceResult) {
      throw new Error(`result mismatch for ${variant.name}: expected ${referenceResult}, got ${result}`);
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
        throw new Error(`result mismatch during ${variant.name}: expected ${expected}, got ${result}`);
      }
      variant.samples.push(elapsedMs);
    }
    rotated.push(rotated.shift());
  }

  const baselineMedian = median(variants[0].samples);
  const summaries = variants.map((variant, index) =>
    summarize(variant.name, variant.samples, index === 0 ? null : baselineMedian),
  );

  console.log(`Node ${process.version}`);
  console.log(`Runtime args: ${process.execArgv.join(" ") || "(none)"}`);
  console.log(`Flags available: branch-hinting=${support.hasBranchHintFlag} compilation-hints=${support.hasCompilationHintsFlag}`);
  console.log(`Flags active: branch-hinting=${support.branchHintingEnabled} compilation-hints=${support.compilationHintsEnabled}`);
  console.log(`Hint section present: baseline=${hasHintSection(baselineWasm)} hinted=${hasHintSection(hintedWasm)} wrong=${hasHintSection(wrongHintWasm)}`);
  console.log(`Iterations per sample: ${ITERATIONS.toLocaleString()}`);
  console.log("");

  for (const summary of summaries) {
    const delta = summary.deltaPct == null ? "" : `  delta vs baseline: ${formatPct(summary.deltaPct)}`;
    console.log(
      `${summary.name.padEnd(15)} median ${formatMs(summary.medianMs)}  min ${formatMs(summary.minMs)}  max ${formatMs(summary.maxMs)}${delta}`,
    );
  }
}

await main();
