export const LINEAR_URL_CASES: ReadonlyArray<readonly [url: string, identifier: string | null]> = [
  ['https://linear.app/ohpichamber/issue/ENG-12', 'ENG-12'],
  ['https://linear.app/ohpichamber/issue/eng-12/broken-login', 'ENG-12'],
  ['https://www.linear.app/ohpichamber/issue/OPE-282?foo=1#c', 'OPE-282'],
  ['http://LINEAR.app/ohpichamber/issue/a1-7/', 'A1-7'],
  ['https://linear.app/issue/ENG-12', null],
  ['https://linear.app/ohpichamber/project/ENG-12', null],
  ['https://linear.app/ohpichamber/issue/12', null],
  ['https://linear.app.evil.test/ohpichamber/issue/ENG-12', null],
  ['https://example.com/ohpichamber/issue/ENG-12', null],
  ['linear://ohpichamber/issue/ENG-12', null],
  ['ENG-12', null],
  ['', null],
];
