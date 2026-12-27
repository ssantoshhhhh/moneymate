import { describe, expect, it } from 'vitest';
import { parseHourRange } from '../../../src/modules/settings/settings.service.js';

describe('parseHourRange (/hourly)', () => {
  it.each([
    ['9-21', [9, 21]],
    ['9 to 21', [9, 21]],
    ['08:00-22:00', [8, 22]],
    ['9am-9pm', [9, 21]],
    ['12am-11pm', [0, 23]],
    ['10am - 12pm', [10, 12]],
    ['0-23', [0, 23]],
  ] as const)('%s', (input, expected) => {
    expect(parseHourRange(input)).toEqual(expected);
  });

  it.each(['22-8', '9-24', '13pm-2pm', 'on', '', '9', 'nine to five'])('rejects %j', (input) => {
    expect(parseHourRange(input)).toBeNull();
  });
});
