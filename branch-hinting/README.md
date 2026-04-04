# branch-hinting

AssemblyScript helpers and transform entrypoint for WebAssembly branch hinting.

## Imports

```ts
import { likely, unlikely } from "as-labs/branch-hinting";
```

## Transform

```sh
asc assembly/index.ts --transform as-labs/branch-hinting -o build/module.wasm
```

The transform emits the `metadata.code.branch_hint` custom section for direct
`likely(...)` and `unlikely(...)` statement conditions.
