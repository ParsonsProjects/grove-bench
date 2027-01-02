import { describe, it, expect } from 'vitest';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { elicitationFields, elicitationContent, initialElicitationValues } from './elicitation-form.js';

const schema = {
  type: 'object',
  properties: {
    name: { type: 'string', title: 'Your name', minLength: 2 },
    email: { type: 'string', format: 'email' },
    count: { type: 'integer', minimum: 1, maximum: 5, default: 2 },
    confirm: { type: 'boolean', description: 'Go ahead?' },
    color: { type: 'string', enum: ['r', 'g'], enumNames: ['Red', 'Green'] },
    size: { type: 'string', oneOf: [{ const: 's', title: 'Small' }, { const: 'l', title: 'Large' }] },
    tags: { type: 'array', items: { type: 'string', enum: ['a', 'b', 'c'] }, maxItems: 2 },
    nested: { type: 'object', properties: {} },
  },
  required: ['name', 'color'],
};

describe('elicitationFields()', () => {
  it('maps every spec field type and flags the rest', () => {
    const { fields, unsupported } = elicitationFields(schema);
    expect(fields.map((f) => [f.key, f.kind])).toEqual([
      ['name', 'text'], ['email', 'text'], ['count', 'number'], ['confirm', 'boolean'],
      ['color', 'select'], ['size', 'select'], ['tags', 'multiselect'],
    ]);
    expect(unsupported).toEqual(['nested']);
    expect(fields[0]).toMatchObject({ label: 'Your name', required: true });
    expect(fields[1]).toMatchObject({ inputType: 'email', required: false });
    expect(fields.find((f) => f.key === 'color')).toMatchObject({ options: [{ value: 'r', label: 'Red' }, { value: 'g', label: 'Green' }] });
    expect(fields.find((f) => f.key === 'size')).toMatchObject({ options: [{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }] });
  });

  it('handles a missing schema', () => {
    expect(elicitationFields(undefined)).toEqual({ fields: [], unsupported: [] });
  });
});

describe('elicitationContent()', () => {
  const { fields } = elicitationFields(schema);

  it('starts from defaults', () => {
    expect(initialElicitationValues(fields)).toMatchObject({ count: '2', confirm: false, tags: [], name: '' });
  });

  it('builds typed content and drops empty optional fields', () => {
    const values = { ...initialElicitationValues(fields), name: ' Ada ', color: 'g', tags: ['a'] };
    expect(elicitationContent(fields, values)).toEqual({
      content: { name: 'Ada', count: 2, confirm: false, color: 'g', tags: ['a'] },
    });
  });

  it('reports required, range and length problems', () => {
    const values = { ...initialElicitationValues(fields), name: 'A', count: '9', tags: ['a', 'b', 'c'] };
    expect(elicitationContent(fields, values)).toEqual({
      errors: { name: 'At least 2 characters', count: 'Must be at most 5', color: 'Required', tags: 'Pick at most 2' },
    });
  });

  it('accepts the numbers a bound number input holds', () => {
    const base = { ...initialElicitationValues(fields), name: 'Ada', color: 'r' };
    expect(elicitationContent(fields, { ...base, count: 4 })).toMatchObject({ content: { count: 4 } });
    expect(elicitationContent(fields, { ...base, count: 0 })).toEqual({ errors: { count: 'Must be at least 1' } });
    // Cleared input: null, and count is optional
    expect(elicitationContent(fields, { ...base, count: null })).not.toHaveProperty('content.count');
  });

  it('rejects non-integers for integer fields', () => {
    const values = { ...initialElicitationValues(fields), name: 'Ada', color: 'r', count: '1.5' };
    expect(elicitationContent(fields, values)).toEqual({ errors: { count: 'Enter a whole number' } });
  });
});

describe('fields with a format', () => {
  const formats = {
    type: 'object' as const,
    properties: {
      at: { type: 'string', format: 'date-time' },
      day: { type: 'string', format: 'date' },
      email: { type: 'string', format: 'email' },
      link: { type: 'string', format: 'uri' },
    },
  };
  const { fields } = elicitationFields(formats);
  // As an MCP server checks an answer.
  const accepts = new AjvJsonSchemaValidator().getValidator(formats);

  it('sends answers a server accepts, a date and time with its time zone', () => {
    const result = elicitationContent(fields, { at: '2026-01-02T10:00', day: '2026-01-02', email: 'me@work.example', link: 'https://work.example/a?b=c' });
    if (!('content' in result)) throw new Error('refused');
    expect(result.content).toMatchObject({ day: '2026-01-02', email: 'me@work.example', link: 'https://work.example/a?b=c' });
    expect(new Date(result.content.at as string)).toEqual(new Date(2026, 0, 2, 10, 0));
    expect(accepts(result.content).valid).toBe(true);
  });

  it('says which answers a server would turn down', () => {
    for (const link of ['work.example', 'https://work.example/a b', 'https://']) {
      expect(elicitationContent(fields, { link })).toEqual({ errors: { link: 'Enter a full address, such as https://example.com' } });
    }
    for (const email of ['nope', 'me@', 'me @work.example']) {
      expect(elicitationContent(fields, { email })).toEqual({ errors: { email: 'Enter an email address' } });
    }
    expect(elicitationContent(fields, { at: 'soon' })).toEqual({ errors: { at: 'Enter a date and time' } });
  });

  it('sends an address as typed when it is one, else in the form a server takes, opening the same page', () => {
    const sent = (link: string) => {
      const result = elicitationContent(fields, { link });
      if (!('content' in result)) throw new Error(`refused ${link}`);
      expect(accepts(result.content).valid, link).toBe(true);
      return result.content.link as string;
    };
    for (const link of ['https://work.example', 'HTTPS://Work.example/a%20b?q=%7B1%7D#top', 'mailto:me@work.example', 'urn:isbn:0451450523', 'http://[::1]:80/a', 'file:///C:/work/a.txt']) {
      expect(sent(link)).toBe(link);
    }
    expect(sent('https://münchen.de/a')).toBe('https://xn--mnchen-3ya.de/a');
    expect(sent('https://de.wikipedia.org/wiki/Größe')).toBe('https://de.wikipedia.org/wiki/Gr%C3%B6%C3%9Fe');
    expect(sent('https://x.example/a|b[1]/50%?q={a}&r=\\#c#d')).toBe('https://x.example/a%7Cb%5B1%5D/50%25?q=%7Ba%7D&r=%5C#c%23d');
    // The limits are on what is sent.
    const short = elicitationFields({ properties: { link: { type: 'string', format: 'uri', maxLength: 30 } } }).fields;
    expect(elicitationContent(short, { link: 'https://x.example/Größe/Größe' })).toEqual({ errors: { link: 'At most 30 characters' } });
  });

  it('refuses what a server would, rather than have the answer come back', () => {
    for (const link of ['C:\\work', '50%', 'x:']) {
      expect(accepts({ link }).valid, link).toBe(false);
      expect(elicitationContent(fields, { link })).toEqual({ errors: { link: 'Enter a full address, such as https://example.com' } });
    }
    for (const [email, error] of [['a..b@c.example', 'Enter an email address'], ['.a@b.example', 'Enter an email address'], ['a,b@c.example', 'Enter an email address'],
      ['jörg@web.example', 'Enter an email address with only plain letters, without accents'], ['me@münchen.example', 'Enter an email address with only plain letters, without accents']]) {
      expect(accepts({ email }).valid, email).toBe(false);
      expect(elicitationContent(fields, { email })).toEqual({ errors: { email: error } });
    }
    for (const email of ["o'neil+tag@mail.work.example", 'A_b-c@x.example']) {
      expect(accepts({ email }).valid, email).toBe(true);
      expect(elicitationContent(fields, { email })).toEqual({ content: { email } });
    }
    expect(elicitationContent(fields, { day: '12026-01-02', at: '12026-01-02T10:00' })).toEqual({ errors: { day: 'Enter a date', at: 'Enter a date and time' } });
  });

  it('shows a default date and time as the time here, and sends the same moment back', () => {
    for (const given of ['2026-01-02T10:00:00Z', '2026-07-02T10:00:05+02:00']) {
      const field = elicitationFields({ properties: { at: { type: 'string', format: 'date-time', default: given } } }).fields;
      const values = initialElicitationValues(field);
      // The only shape the date and time box shows.
      expect(values.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/);
      expect(new Date(values.at as string)).toEqual(new Date(given));
      const result = elicitationContent(field, values);
      expect('content' in result && new Date(result.content.at as string)).toEqual(new Date(given));
    }
  });

  it("starts empty from a default its box can't show, which would be sent unseen", () => {
    const field = elicitationFields({ properties: { at: { type: 'string', format: 'date-time', default: 'soon' }, day: { type: 'string', format: 'date', default: 'today' } } }).fields;
    expect(initialElicitationValues(field)).toEqual({ at: '', day: '' });
  });
});
