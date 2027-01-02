import { describe, expect, it } from 'vitest';
import { projectName } from './project-name.js';

describe('projectName', () => {
  it("is the folder's name, when no other has it", () => {
    expect(projectName('C:\\code\\api')).toBe('api');
    expect(projectName('/code/api/', ['/code/api', '/code/web'])).toBe('api');
    expect(projectName('C:\\code\\api', ['c:\\Code\\API'])).toBe('api');
  });

  it("has the parent folder's with it beside one of the same name, in any letter case", () => {
    const both = ['C:\\work\\api', 'C:\\play\\API'];
    expect(both.map((p) => projectName(p, both))).toEqual(['work/api', 'play/API']);
  });

  it('is the whole path when those match too', () => {
    const all = ['C:\\a\\work\\api', 'D:\\b\\work\\api', 'C:\\play\\api'];
    expect(all.map((p) => projectName(p, all))).toEqual([all[0], all[1], 'play/api']);
  });
});
