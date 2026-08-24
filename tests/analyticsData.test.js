import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildAnalyticsCsv,
    buildAnalyticsModel,
    normalizeAnalyticsRecords
} from '../src/ui/views/analyticsData.js';

const categories = [
    { id: 'supermarket', name: 'Supermarket' },
    { id: 'bakery', name: 'Bakery' }
];

test('normalizes Firestore-style dates, removes invalid rows, and sorts newest first', () => {
    const records = normalizeAnalyticsRecords([
        { name: 'Bread', categoryId: 'bakery', boughtBy: 'Alex', boughtAt: { seconds: 1_700_000_000 } },
        { name: 'Milk', categoryId: 'supermarket', boughtBy: 'Sam', deviceLabel: 'Android phone', boughtAt: { toDate: () => new Date('2024-01-02T10:00:00Z') } },
        { name: 'Broken', boughtAt: 'not-a-date' }
    ], categories);

    assert.equal(records.length, 2);
    assert.equal(records[0].name, 'Milk');
    assert.equal(records[0].category, 'Supermarket');
    assert.equal(records[0].deviceLabel, 'Android phone');
    assert.equal(records[1].category, 'Bakery');
    assert.equal(records[1].deviceLabel, 'Unknown device');
});

test('builds range-specific KPIs, rankings, weekday activity, and daily trend', () => {
    const records = normalizeAnalyticsRecords([
        { name: 'Milk', categoryId: 'supermarket', boughtBy: 'Sam', boughtAt: '2026-07-14T10:00:00' },
        { name: 'Milk', categoryId: 'supermarket', boughtBy: 'Sam', boughtAt: '2026-07-13T18:00:00' },
        { name: 'Bread', categoryId: 'bakery', boughtBy: 'Alex', boughtAt: '2026-07-12T08:00:00' },
        { name: 'Old item', categoryId: 'supermarket', boughtBy: 'Alex', boughtAt: '2026-05-01T08:00:00' },
        { name: 'Future item', categoryId: 'supermarket', boughtBy: 'Alex', boughtAt: '2026-07-15T08:00:00' }
    ], categories);

    const model = buildAnalyticsModel(records, '30d', new Date('2026-07-14T12:00:00'));

    assert.equal(model.total, 3);
    assert.equal(model.activeBuyers, 2);
    assert.equal(model.activeDays, 3);
    assert.equal(model.longestStreak, 3);
    assert.deepEqual(model.topItem, { label: 'Milk', count: 2 });
    assert.deepEqual(model.topCategory, { label: 'Supermarket', count: 2 });
    assert.equal(model.trend.labels.length, 30);
    assert.equal(model.trend.values.reduce((sum, count) => sum + count, 0), 3);
    assert.equal(model.weekdays.values.reduce((sum, count) => sum + count, 0), 3);
});

test('seven-day view includes today and the previous six calendar days', () => {
    const records = normalizeAnalyticsRecords([
        { name: 'Today', categoryId: 'supermarket', boughtAt: '2026-07-14T10:00:00' },
        { name: 'Six days ago', categoryId: 'bakery', boughtAt: '2026-07-08T00:00:00' },
        { name: 'Seven days ago', categoryId: 'bakery', boughtAt: '2026-07-07T23:59:59' },
        { name: 'Tomorrow', categoryId: 'supermarket', boughtAt: '2026-07-15T08:00:00' }
    ], categories);

    const model = buildAnalyticsModel(records, '7d', new Date('2026-07-14T12:00:00'));

    assert.equal(model.range, '7d');
    assert.equal(model.rangeLabel, '7 days');
    assert.equal(model.durationDays, 7);
    assert.equal(model.total, 2);
    assert.deepEqual(model.records.map(record => record.name), ['Today', 'Six days ago']);
    assert.equal(model.trend.unit, 'day');
    assert.equal(model.trend.labels.length, 7);
    assert.equal(model.trend.values.reduce((sum, count) => sum + count, 0), 2);
});

test('seven-day comparison keeps calendar-day boundaries across daylight-saving time', () => {
    const originalTimezone = process.env.TZ;
    process.env.TZ = 'America/New_York';

    try {
        const records = normalizeAnalyticsRecords([
            { name: 'Current period', categoryId: 'supermarket', boughtAt: '2026-03-08T12:00:00' },
            { name: 'Previous boundary', categoryId: 'bakery', boughtAt: '2026-03-01T00:30:00' }
        ], categories);

        const model = buildAnalyticsModel(records, '7d', new Date('2026-03-14T12:00:00'));

        assert.equal(model.total, 1);
        assert.equal(model.previousTotal, 1);
    } finally {
        if (originalTimezone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimezone;
    }
});

test('all-time view uses monthly trend for a long history', () => {
    const records = normalizeAnalyticsRecords([
        { name: 'Bread', categoryId: 'bakery', boughtBy: 'Alex', boughtAt: '2025-01-10T08:00:00' },
        { name: 'Milk', categoryId: 'supermarket', boughtBy: 'Sam', boughtAt: '2026-07-14T10:00:00' }
    ], categories);

    const model = buildAnalyticsModel(records, 'all', new Date('2026-07-14T12:00:00'));

    assert.equal(model.total, 2);
    assert.equal(model.trend.unit, 'month');
    assert.equal(model.trend.values.reduce((sum, count) => sum + count, 0), 2);
});

test('CSV export safely quotes commas, quotes, and new lines', () => {
    const records = normalizeAnalyticsRecords([
        { name: 'Bread, "large"\nloaf', categoryId: 'bakery', boughtBy: 'Alex', deviceLabel: 'Android phone, personal', boughtAt: '2026-07-14T10:00:00Z' }
    ], categories);
    const csv = buildAnalyticsCsv(records);

    assert.match(csv, /^Item,Category,Purchased by,Device,Purchased at\r\n/);
    assert.match(csv, /"Bread, ""large""\nloaf"/);
    assert.match(csv, /"Android phone, personal"/);
    assert.match(csv, /2026-07-14T10:00:00\.000Z/);
});

test('CSV export identifies legacy purchases with an unknown-device fallback', () => {
    const records = normalizeAnalyticsRecords([
        { name: 'Milk', categoryId: 'supermarket', boughtBy: 'Sam', boughtAt: '2026-07-14T10:00:00Z' }
    ], categories);

    assert.match(buildAnalyticsCsv(records), /Sam,Unknown device,2026-07-14T10:00:00\.000Z/);
});
