import { expect, test } from '@playwright/test';
import { resources } from '../src/i18n/resources';

type Messages = string | { [key: string]: Messages };

function placeholders(value: Messages): unknown {
    if (typeof value === 'string') return (value.match(/{{[^}]+}}/g) ?? []).sort();
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, placeholders(item)]));
}

test('English and Chinese translations share keys and placeholders', () => {
    expect(placeholders(resources.en)).toEqual(placeholders(resources.zh));
});
