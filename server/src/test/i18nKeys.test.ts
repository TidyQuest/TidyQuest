import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { LADDERS } from '../utils/achievementStats';
import { LANGUAGES, LOCALES, taskName, tr } from '../utils/i18n';

// A key with no English text shows as the raw key (e.g. "badges.ladder_team_ups", #175)
const APP = join(__dirname, '../../..');
const messages = (lang: string) => JSON.parse(readFileSync(join(APP, 'client/src/i18n', `${lang}.json`), 'utf8'));

/** Every key in a language file as "section.key" (nested ones as "section.group.key"). */
function flatten(o: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(o).flatMap(([k, v]) =>
    v && typeof v === 'object' ? flatten(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`]);
}

/** The app's and server's own code: no tests, language files or guide text. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return ['node_modules', 'i18n', 'docs', 'test'].includes(name) ? [] : sourceFiles(p);
    return /\.tsx?$/.test(name) && !name.includes('.test.') ? [p] : [];
  });
}

describe('Translations', () => {
  it('Russian has the same keys and placeholders as English', () => {
    const en = messages('en');
    const ru = messages('ru');
    const keys = flatten(en);
    expect(flatten(ru).sort()).toEqual(keys.sort());
    for (const key of keys) {
      const placeholders = (data: typeof en) => {
        const text = key.split('.').reduce((value, part) => value[part], data);
        return (text.match(/\{\w+\}/g) ?? []).sort();
      };
      expect(placeholders(ru), key).toEqual(placeholders(en));
    }
  });

  it('uses Russian for server messages and default chores', () => {
    expect(LOCALES.ru).toBe('ru-RU');
    const task = taskName('ru', { name: 'Wash dishes', translationKey: 'kitchen.wash_dishes' });
    expect(task).toBe('Помыть посуду');
    expect(tr('ru', 'notify.taskDue', { task })).toBe('📋 На сегодня: Помыть посуду');
  });

  it('every row of badges on the Achievements page has a heading in all supported languages', () => {
    const missing = LANGUAGES.flatMap((lang) => {
      const badges = messages(lang).ui.badges ?? {};
      return [...LADDERS].filter((m) => typeof badges[`ladder_${m}`] !== 'string').map((m) => `${lang}: badges.ladder_${m}`);
    });
    expect(LADDERS.size).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  });

  it('every fixed key the app or server names has English text', () => {
    const en = messages('en').ui;
    const keys = new Set(flatten(en));
    const sections = new Set(Object.keys(en));
    const missing: string[] = [];
    for (const root of ['client/src', 'server/src']) {
      for (const file of sourceFiles(join(APP, root))) {
        readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
          for (const m of line.matchAll(/(['"`])([a-zA-Z][a-zA-Z0-9]*\.[a-zA-Z0-9_.]+)\1/g)) {
            const key = m[2];
            if (!sections.has(key.split('.')[0]) || key.endsWith('.') || keys.has(key)) continue;
            if ([...keys].some((k) => k.startsWith(`${key}.`))) continue; // a group, like rewardsPreset.chore_pass
            missing.push(`${key} (${relative(APP, file)}:${i + 1})`);
          }
        });
      }
    }
    expect(missing).toEqual([]);
  });
});
