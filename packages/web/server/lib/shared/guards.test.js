import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';

import {
  asNonEmptyString,
  isBoolean,
  isPlainObject,
  isPlainOrNullPrototypeObject,
  isNonNullObject,
  isRecord,
  isStrictString,
  isString,
} from './guards.js';

class Example {
  constructor() {
    this.value = 1;
  }
}

const nullPrototype = Object.assign(Object.create(null), { value: 1 });
const boxedString = Object('s');
const label = (value) => {
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
};

describe('isString', () => {
  it('accepts primitive strings, including the empty string', () => {
    expect(isString('s')).toBe(true);
    expect(isString('')).toBe(true);
    expect(isString('   ')).toBe(true);
  });

  it('rejects objects that only claim to be strings', () => {
    expect(isString(boxedString)).toBe(false);
    expect(isString({ [Symbol.toStringTag]: 'String' })).toBe(false);
  });

  it('rejects every non-string value', () => {
    for (const value of [42, 0, NaN, true, null, undefined, [], {}, nullPrototype, new Example(), new Date(), new Map()]) {
      expect(isString(value), `isString(${label(value)})`).toBe(false);
    }
  });
});

describe('isPlainObject', () => {
  it('accepts only a plain object literal', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject({ a: 1 })).toBe(true);
  });

  it('rejects arrays, primitives, and absent values', () => {
    for (const value of [[], [1], 42, 0, 's', '', true, null, undefined]) {
      expect(isPlainObject(value), `isPlainObject(${label(value)})`).toBe(false);
    }
  });

  it('rejects values that merely look object-shaped', () => {
    expect(isPlainObject(boxedString)).toBe(false);
    expect(isPlainObject(new Example())).toBe(false);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isPlainObject(new Map())).toBe(false);
    expect(isPlainObject(nullPrototype)).toBe(false);
  });
});

describe('isRecord', () => {
  it('accept every non-null, non-array object', () => {
    for (const value of [{}, { a: 1 }, boxedString, new Example(), new Date(), new Map(), nullPrototype]) {
      expect(isRecord(value), `isRecord(${label(value)})`).toBe(true);
    }
  });

  it('reject arrays, primitives, and absent values', () => {
    for (const value of [[], [1], 42, 0, NaN, 's', '', true, null, undefined]) {
      expect(isRecord(value), `isRecord(${label(value)})`).toBe(false);
    }
  });
});

describe('isBoolean', () => {
  it('accepts only the primitive booleans', () => {
    expect(isBoolean(true)).toBe(true);
    expect(isBoolean(false)).toBe(true);
  });

  it('rejects the string form and every non-boolean value', () => {
    for (const value of ['true', 'false', 1, 0, '', 's', null, undefined, {}, [], NaN, Object(true)]) {
      expect(isBoolean(value), `isBoolean(${label(value)})`).toBe(false);
    }
  });
});

describe('asNonEmptyString', () => {
  it('trims a string and returns the trimmed value', () => {
    expect(asNonEmptyString('s')).toBe('s');
    expect(asNonEmptyString('  s  ')).toBe('s');
    expect(asNonEmptyString('\n\ttab\t\n')).toBe('tab');
  });

  it('returns null for empty, whitespace-only, and non-string values', () => {
    for (const value of ['', '   ', '\n\t', 42, 0, NaN, true, null, undefined, {}, [], boxedString]) {
      expect(asNonEmptyString(value), `asNonEmptyString(${label(value)})`).toBeNull();
    }
  });
});

describe('isStrictString', () => {
  it('accepts primitive strings and rejects boxed strings and other values', () => {
    expect(isStrictString('s')).toBe(true);
    expect(isStrictString('')).toBe(true);
    for (const value of [boxedString, { [Symbol.toStringTag]: 'String' }, 42, true, null, undefined, [], {}, new Example()]) {
      expect(isStrictString(value), `isStrictString(${label(value)})`).toBe(false);
    }
  });

  it('throws on values String() cannot convert, where isString answers false', () => {
    expect(() => isStrictString(nullPrototype)).toThrow(TypeError);
    expect(isString(nullPrototype)).toBe(false);
  });
});

describe('isPlainOrNullPrototypeObject', () => {
  it('accepts plain and null-prototype objects', () => {
    expect(isPlainOrNullPrototypeObject({ a: 1 })).toBe(true);
    expect(isPlainOrNullPrototypeObject(nullPrototype)).toBe(true);
    expect(isPlainObject(nullPrototype)).toBe(false);
  });

  it('rejects arrays, primitives, class instances and built-ins', () => {
    for (const value of [[], 's', 42, true, null, undefined, boxedString, new Example(), new Date(), new Map()]) {
      expect(isPlainOrNullPrototypeObject(value), `isPlainOrNullPrototypeObject(${label(value)})`).toBe(false);
    }
  });
});

describe('isNonNullObject', () => {
  it('accepts any non-null object, arrays and built-ins included', () => {
    for (const value of [{}, [], nullPrototype, boxedString, new Example(), new Date(), new Map()]) {
      expect(isNonNullObject(value), `isNonNullObject(${label(value)})`).toBe(true);
    }
  });

  it('rejects primitives and absent values where isRecord accepts objects only', () => {
    for (const value of ['s', '', 42, true, null, undefined, NaN]) {
      expect(isNonNullObject(value), `isNonNullObject(${label(value)})`).toBe(false);
    }
    expect(isNonNullObject([])).toBe(true);
    expect(isRecord([])).toBe(false);
  });
});

describe('re-exported public APIs', () => {
  it('linear/parse.js re-exports the shared predicates', async () => {
    const parse = await import('../linear/parse.js');
    expect(parse.isString).toBe(isString);
    expect(parse.isPlainObject).toBe(isPlainObject);
  });

  it('gitlab/validation.js re-exports the shared predicates', async () => {
    const validation = await import('../gitlab/validation.js');
    expect(validation.isString).toBe(isString);
    expect(validation.isPlainObject).toBe(isPlainObject);
  });

  it('does not restore the retired OpenCode configuration reader', async () => {
    expect(existsSync(new URL('../opencode/config-v2.js', import.meta.url))).toBe(false);
  });

  it('quota/utils/transformers.js re-exports the shared asNonEmptyString', async () => {
    const transformers = await import('../quota/utils/transformers.js');
    expect(transformers.asNonEmptyString).toBe(asNonEmptyString);
  });
});
