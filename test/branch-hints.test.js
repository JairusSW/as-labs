import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import asc from "assemblyscript/dist/asc.js";
import LabsTransform from "../dist/transform/index.js";
import BranchHintTransform from "../dist/branch-hinting/transform/index.js";

async function compile(source, TransformEntry = LabsTransform) {
  const files = {
    "input.ts": source,
    "index.ts": await readFile(
      new URL("../index.ts", import.meta.url),
      "utf8",
    ),
    "branch-hinting/index.ts": await readFile(
      new URL("../branch-hinting/index.ts", import.meta.url),
      "utf8",
    ),
  };
  const output = {};
  const result = await asc.main(["input.ts", "--outFile", "out.wasm"], {
    readFile(name) {
      return Object.prototype.hasOwnProperty.call(files, name) ? files[name] : null;
    },
    writeFile(name, contents) {
      output[name] = contents;
    },
    listFiles() {
      return [];
    },
    transforms: [TransformEntry],
  });

  if (result.error) {
    throw new Error(result.stderr.toString());
  }

  return output["out.wasm"];
}

function readU32(bytes, offset) {
  let value = 0;
  let shift = 0;
  let current = offset;

  while (true) {
    const byte = bytes[current++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: value >>> 0, nextOffset: current };
    }
    shift += 7;
  }
}

function parseSections(bytes) {
  const sections = [];
  let offset = 8;

  while (offset < bytes.length) {
    const start = offset;
    const id = bytes[offset++];
    const size = readU32(bytes, offset);
    offset = size.nextOffset;
    sections.push({
      id,
      start,
      payloadOffset: offset,
      size: size.value,
      end: offset + size.value,
    });
    offset += size.value;
  }

  return sections;
}

function readName(bytes, offset) {
  const length = readU32(bytes, offset);
  const start = length.nextOffset;
  const end = start + length.value;
  return {
    value: Buffer.from(bytes.slice(start, end)).toString("utf8"),
    nextOffset: end,
  };
}

function findBranchHintSection(bytes) {
  for (const section of parseSections(bytes)) {
    if (section.id !== 0) continue;
    const name = readName(bytes, section.payloadOffset);
    if (name.value === "metadata.code.branch_hint") {
      return {
        section,
        payloadOffset: name.nextOffset,
      };
    }
  }
  return null;
}

function decodeBranchHints(bytes) {
  const target = findBranchHintSection(bytes);
  if (!target) return null;

  let offset = target.payloadOffset;
  const functionCount = readU32(bytes, offset);
  offset = functionCount.nextOffset;
  const functions = [];

  for (let i = 0; i < functionCount.value; i++) {
    const functionIndex = readU32(bytes, offset);
    offset = functionIndex.nextOffset;
    const hintCount = readU32(bytes, offset);
    offset = hintCount.nextOffset;
    const hints = [];

    for (let j = 0; j < hintCount.value; j++) {
      const instructionOffset = readU32(bytes, offset);
      offset = instructionOffset.nextOffset;
      const reserved = readU32(bytes, offset);
      offset = reserved.nextOffset;
      const value = readU32(bytes, offset);
      offset = value.nextOffset;
      hints.push({
        instructionOffset: instructionOffset.value,
        reserved: reserved.value,
        value: value.value,
      });
    }

    functions.push({
      functionIndex: functionIndex.value,
      hints,
    });
  }

  return functions;
}

describe("branch hint transform", () => {
  it("inserts the custom section before the code section", async () => {
    const wasm = await compile(`
      import { likely, unlikely } from "./branch-hinting";

      export function test(n: i32): i32 {
        if (likely(n > 0)) return 1;
        if (unlikely(n < -1)) return 2;
        return 0;
      }
    `);

    const sections = parseSections(wasm);
    const customIndex = sections.findIndex((section) => {
      if (section.id !== 0) return false;
      return readName(wasm, section.payloadOffset).value === "metadata.code.branch_hint";
    });
    const codeIndex = sections.findIndex((section) => section.id === 10);
    const decoded = decodeBranchHints(wasm);

    expect(customIndex).toBeGreaterThanOrEqual(0);
    expect(codeIndex).toBeGreaterThan(customIndex);
    expect(decoded).toEqual([
      {
        functionIndex: 0,
        hints: [
          { instructionOffset: 6, reserved: 1, value: 1 },
          { instructionOffset: 17, reserved: 1, value: 0 },
        ],
      },
    ]);
  });

  it("accounts for imported functions when encoding function indices", async () => {
    const wasm = await compile(`
      import { likely } from "./branch-hinting";

      @external("env", "imp")
      declare function imp(n: i32): i32;

      export function test(n: i32): i32 {
        let x = imp(n);
        if (likely(x > 0)) return 1;
        return 0;
      }
    `);

    expect(decodeBranchHints(wasm)).toEqual([
      {
        functionIndex: 1,
        hints: [{ instructionOffset: 14, reserved: 1, value: 1 }],
      },
    ]);
  });

  it("supports the root aggregate entrypoint", async () => {
    const wasm = await compile(`
      import { likely, unlikely } from "./index";

      export function test(n: i32): i32 {
        if (likely(n > 0)) return 1;
        if (unlikely(n < 0)) return -1;
        return 0;
      }
    `);

    expect(decodeBranchHints(wasm)).toEqual([
      {
        functionIndex: 0,
        hints: [
          { instructionOffset: 6, reserved: 1, value: 1 },
          { instructionOffset: 17, reserved: 1, value: 0 },
        ],
      },
    ]);
  });

  it("supports the feature-specific transform entrypoint", async () => {
    const wasm = await compile(`
      import { likely } from "./branch-hinting";

      export function test(n: i32): i32 {
        if (likely(n > 0)) return 1;
        return 0;
      }
    `, BranchHintTransform);

    expect(decodeBranchHints(wasm)).toEqual([
      {
        functionIndex: 0,
        hints: [{ instructionOffset: 6, reserved: 1, value: 1 }],
      },
    ]);
  });
});
