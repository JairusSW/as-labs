import { describe, expect, test } from "as-test";
import { likely, unlikely } from "../../index";
import { likely as featureLikely } from "../../branch-hinting/index";

describe("branch hinting helpers", () => {
  test("preserve boolean semantics from the root package", () => {
    expect(likely(true)).toBe(true);
    expect(unlikely(false)).toBe(false);

    let value = 0;
    if (likely(10 > 0)) value += 1;
    if (unlikely(10 < 0)) value += 10;

    expect(value).toBe(1);
  });

  test("work from the feature-specific entrypoint", () => {
    let hits = 0;

    if (featureLikely(4 == 4)) {
      hits++;
    }

    expect(hits).toBe(1);
  });
});
