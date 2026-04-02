declare module "@webassemblyjs/wasm-parser" {
  export function decode(bytes: Uint8Array, options?: Record<string, unknown>): unknown;
}
