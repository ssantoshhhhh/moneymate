import { describe, expect, it } from 'vitest';
import { toMetaPayload } from '../../../src/modules/whatsapp/meta-cloud.provider.js';
import {
  buildTemplate,
  placeholderCount,
  TEMPLATE_DEFINITIONS,
  TemplateMismatchError,
  toMetaTemplateCreate,
} from '../../../src/modules/notifications/templates.js';

describe('WhatsApp templates', () => {
  it.each(Object.values(TEMPLATE_DEFINITIONS))(
    '$name: example covers every placeholder and fits Meta limits',
    (d) => {
      expect(d.example).toHaveLength(placeholderCount(d.body));
      expect(d.name).toMatch(/^[a-z0-9_]{1,512}$/);
      expect(d.body.length).toBeLessThanOrEqual(1024);
      expect(d.body).not.toMatch(/^\{\{|\}\}$/); // Meta rejects bodies starting/ending with a variable
      for (const b of ('quickReplies' in d ? d.quickReplies : []) ?? [])
        expect(b.length).toBeLessThanOrEqual(25);
    },
  );

  it('refuses wrong parameter or button counts', () => {
    expect(() => buildTemplate('daily_summary', ['a'])).toThrow(TemplateMismatchError);
    expect(() => buildTemplate('recurring_confirm', ['a', 'b', 'c'])).toThrow(/button payloads/);
  });

  it('cleans parameters (no newlines, no 4+ spaces)', () => {
    const t = buildTemplate('recurring_upcoming', ['Rent\nflat', 'x     y', '']);
    expect(t.bodyParameters).toEqual(['Rent flat', 'x   y', '-']);
  });

  it('sends quick-reply payloads as button components', () => {
    const t = buildTemplate(
      'recurring_confirm',
      ['Rent', '₹15,000', '01-01-2027'],
      ['rec:yes:id:2027-01-01', 'rec:skip:id:2027-01-01'],
    );
    expect(toMetaPayload(t)).toEqual({
      type: 'template',
      template: {
        name: 'recurring_confirm',
        language: { code: 'en' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Rent' },
              { type: 'text', text: '₹15,000' },
              { type: 'text', text: '01-01-2027' },
            ],
          },
          {
            type: 'button',
            sub_type: 'quick_reply',
            index: '0',
            parameters: [{ type: 'payload', payload: 'rec:yes:id:2027-01-01' }],
          },
          {
            type: 'button',
            sub_type: 'quick_reply',
            index: '1',
            parameters: [{ type: 'payload', payload: 'rec:skip:id:2027-01-01' }],
          },
        ],
      },
    });
  });

  it('builds the creation payload Meta expects', () => {
    expect(toMetaTemplateCreate(TEMPLATE_DEFINITIONS.recurring_confirm)).toMatchObject({
      name: 'recurring_confirm',
      category: 'UTILITY',
      components: [
        { type: 'BODY', example: { body_text: [['Rent', '₹15,000', '01-01-2027']] } },
        { type: 'BUTTONS' },
      ],
    });
  });
});
