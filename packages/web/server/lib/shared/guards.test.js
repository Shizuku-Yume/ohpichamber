import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';

import {
  asNonEmptyString,
  errorFieldsOf,
  hasErrorCode,
  hasErrorCodeIn,
  hasErrorMessage,
  hasErrorName,
  hasNumericCode,
  hasStatusCode,
  hasStringCode,
  isBoolean,
  isFiniteNumber,
  isJsonContainer,
  isJsonObject,
  isPlainObject,
  isPlainOrNullPrototypeObject,
  isNonNullObject,
  isRecord,
  isSafeInteger,
  isStrictString,
  isString,
  isTagString,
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

describe('isTagString', () => {
  it('accepts primitive strings and boxed String objects', () => {
    expect(isTagString('s')).toBe(true);
    expect(isTagString('')).toBe(true);
    expect(isTagString(boxedString)).toBe(true);
    expect(isTagString(new String('x'))).toBe(true);
  });

  it('accepts forged string tags (the tag check reads Symbol.toStringTag) and rejects every non-string value', () => {
    expect(isTagString({ [Symbol.toStringTag]: 'String' })).toBe(true);
    for (const value of [42, 0, NaN, true, null, undefined, [], {}, nullPrototype, new Example(), new Date()]) {
      expect(isTagString(value), `isTagString(${label(value)})`).toBe(false);
    }
  });
});

describe('isSafeInteger', () => {
  it('accepts safe integers at the exact boundaries', () => {
    expect(isSafeInteger(0)).toBe(true);
    expect(isSafeInteger(1)).toBe(true);
    expect(isSafeInteger(-1)).toBe(true);
    expect(isSafeInteger(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(isSafeInteger(Number.MIN_SAFE_INTEGER)).toBe(true);
  });

  it('rejects unsafe integers, fractions, infinities and non-numbers', () => {
    for (const value of [Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1, 1.5, 0.1, Infinity, -Infinity, NaN, '1', null, undefined, true, {}, []]) {
      expect(isSafeInteger(value), `isSafeInteger(${label(value)})`).toBe(false);
    }
  });
});

describe('isFiniteNumber', () => {
  it('accepts finite numbers, fractions included', () => {
    expect(isFiniteNumber(0)).toBe(true);
    expect(isFiniteNumber(1.5)).toBe(true);
    expect(isFiniteNumber(-1e10)).toBe(true);
    expect(isFiniteNumber(Number.MAX_SAFE_INTEGER + 1)).toBe(true);
  });

  it('rejects infinities, NaN and non-numbers', () => {
    for (const value of [Infinity, -Infinity, NaN, '1', null, undefined, true, {}, []]) {
      expect(isFiniteNumber(value), `isFiniteNumber(${label(value)})`).toBe(false);
    }
  });
});

describe('hasErrorCode family', () => {
  const functionWithCode = Object.assign(() => { }, { code: 'ENOENT' });
  const nullPrototypeWithCode = Object.assign(Object.create(null), { code: 'ENOENT' });

  it('accepts objects, null-prototype objects and functions carrying a code', () => {
    expect(hasErrorCode({ code: 'ENOENT' })).toBe(true);
    expect(hasErrorCode(nullPrototypeWithCode)).toBe(true);
    expect(hasErrorCode(functionWithCode)).toBe(true);
    expect(hasErrorCode({ code: 1 })).toBe(true);
    expect(hasErrorCode({ code: undefined })).toBe(true);
  });

  it('rejects values without a code property and non-objects', () => {
    for (const value of [{}, null, undefined, 'ENOENT', 42, true, []]) {
      expect(hasErrorCode(value), `hasErrorCode(${label(value)})`).toBe(false);
    }
  });

  it('hasStringCode narrows to string codes only', () => {
    expect(hasStringCode({ code: 'ENOENT' })).toBe(true);
    expect(hasStringCode({ code: '' })).toBe(true);
    expect(hasStringCode({ code: 1 })).toBe(false);
    expect(hasStringCode({ code: undefined })).toBe(false);
    expect(hasStringCode({})).toBe(false);
    expect(hasStringCode(null)).toBe(false);
  });

  it('hasNumericCode narrows to string or number codes', () => {
    expect(hasNumericCode({ code: 'ENOENT' })).toBe(true);
    expect(hasNumericCode({ code: 1 })).toBe(true);
    expect(hasNumericCode({ code: 0 })).toBe(true);
    expect(hasNumericCode({ code: undefined })).toBe(false);
    expect(hasNumericCode({ code: null })).toBe(false);
    expect(hasNumericCode({ code: {} })).toBe(false);
    expect(hasNumericCode(null)).toBe(false);
  });

  it('hasErrorMessage, hasErrorName and hasStatusCode mirror the same membership rule', () => {
    expect(hasErrorMessage({ message: 'x' })).toBe(true);
    expect(hasErrorMessage({ message: undefined })).toBe(true);
    expect(hasErrorMessage({})).toBe(false);
    expect(hasErrorMessage(null)).toBe(false);
    expect(hasErrorName({ name: 'Error' })).toBe(true);
    expect(hasErrorName({})).toBe(false);
    expect(hasStatusCode({ statusCode: 500 })).toBe(true);
    expect(hasStatusCode({})).toBe(false);
    expect(hasStatusCode(Object.assign(() => { }, { statusCode: 404 }))).toBe(true);
  });

  it('hasErrorCodeIn matches only listed codes by identity', () => {
    expect(hasErrorCodeIn({ code: 'ENOENT' }, ['ENOENT', 'EPERM'])).toBe(true);
    expect(hasErrorCodeIn({ code: 'EACCES' }, ['ENOENT', 'EPERM'])).toBe(false);
    expect(hasErrorCodeIn({ code: 1 }, ['1'])).toBe(false);
    expect(hasErrorCodeIn({}, ['ENOENT'])).toBe(false);
    expect(hasErrorCodeIn(null, ['ENOENT'])).toBe(false);
  });
});

describe('isJsonObject / isJsonContainer', () => {
  it('isJsonObject accepts non-array objects, including null-prototype and class instances', () => {
    expect(isJsonObject({})).toBe(true);
    expect(isJsonObject({ a: 1 })).toBe(true);
    expect(isJsonObject(nullPrototype)).toBe(true);
    expect(isJsonObject(new Example())).toBe(true);
  });

  it('isJsonObject rejects arrays, primitives and absent values', () => {
    for (const value of [[], [1], 's', '', 42, true, null, undefined, NaN]) {
      expect(isJsonObject(value), `isJsonObject(${label(value)})`).toBe(false);
    }
  });

  it('isJsonContainer accepts arrays in addition to objects', () => {
    expect(isJsonContainer([])).toBe(true);
    expect(isJsonContainer([1])).toBe(true);
    expect(isJsonContainer({})).toBe(true);
    for (const value of ['s', 42, true, null, undefined]) {
      expect(isJsonContainer(value), `isJsonContainer(${label(value)})`).toBe(false);
    }
  });
});

describe('errorFieldsOf', () => {
  it('returns the value itself for present values so optional chaining can read code fields', () => {
    const error = Object.assign(new Error('x'), { code: 'ENOENT' });
    expect(errorFieldsOf(error)).toBe(error);
    expect(errorFieldsOf(error)?.code).toBe('ENOENT');
    expect(errorFieldsOf('s')?.code).toBeUndefined();
    expect(errorFieldsOf(0)?.code).toBeUndefined();
  });

  it('returns undefined for null and undefined only', () => {
    expect(errorFieldsOf(null)).toBeUndefined();
    expect(errorFieldsOf(undefined)).toBeUndefined();
    expect(errorFieldsOf(false)).toBe(false);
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
