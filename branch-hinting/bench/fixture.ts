import { likely, unlikely } from "../index";

export function simpleBaseline(n: i32): i32 {
  if (n > 0) return 1;
  return 0;
}

export function simpleHinted(n: i32): i32 {
  if (likely(n > 0)) return 1;
  return 0;
}

export function simpleReverseHinted(n: i32): i32 {
  if (unlikely(n > 0)) return 1;
  return 0;
}

function nextN(n: i32): i32 {
  return (n * 1103515245 + 12345) >> 16;
}

export function runBaseline(iters: i32, seed: i32): i32 {
  let n = seed;
  let acc = 0;

  for (let i = 0; i < iters; i++) {
    n = nextN(n);
    acc += simpleBaseline(n);
  }

  return acc ^ n;
}

export function runHinted(iters: i32, seed: i32): i32 {
  let n = seed;
  let acc = 0;

  for (let i = 0; i < iters; i++) {
    n = nextN(n);
    acc += simpleHinted(n);
  }

  return acc ^ n;
}

export function runReverseHinted(iters: i32, seed: i32): i32 {
  let n = seed;
  let acc = 0;

  for (let i = 0; i < iters; i++) {
    n = nextN(n);
    acc += simpleReverseHinted(n);
  }

  return acc ^ n;
}
