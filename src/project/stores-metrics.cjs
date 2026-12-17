/**
 * How a project's apps are doing on both stores (2026-12-17): crashes, freezes, start-up,
 * downloads and reviews. Reads only, under one `keylo run` as stores-read.cjs is.
 *
 *   keylo run --file … -- node stores-metrics.cjs <plan>
 *
 * One JSON line per store app: { store, id, parts: { <part>: { … } | { error, status } } }.
 * Each part is asked on its own, since each needs its own permission (Google's crash data is
 * another API, its downloads a storage bucket), and one refused leaves the others.
 *
 * DOWNLOADS: Apple's and its crashes come from analytics reports, which exist only once an
 * ongoing request was made for the app (stores-act.cjs `analytics`), a day or two later.
 * Google's are monthly CSV files in the bucket `pubsite_prod_<developer>`, read with the
 * developer number from fluxon.yaml's `play.console`.
 */
'use strict';

const { gunzipSync } = require('node:zlib');

const { accessToken, call, describe, Api } = require('./play-release.cjs');
const { apple, findApp, keyOf, openApple } = require('./stores-read.cjs');

const Reporting = 'https://playdeveloperreporting.googleapis.com/v1beta1';
const Days = 28;

/** Each part's answer or its refusal, side by side. */
async function parts(asks) {
  const entries = await Promise.all(
    Object.entries(asks).map(async ([name, ask]) => {
      try {
        return [name, await ask()];
      } catch (error) {
        return [name, { ...(error.status ? { status: error.status } : {}), error: describe(error).slice(0, 300) }];
      }
    }),
  );

  return Object.fromEntries(entries);
}

/** A table's rows as objects by their header: tabs for Apple, commas (quoted or not) for Google. */
function table(text, separator) {
  const cells = (line) => (separator === '\t' ? line.split('\t') : [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((each) => each[1].replace(/^"|"$/g, '').replace(/""/g, '"')));
  const [head, ...lines] = text.replace(/^﻿/, '').split(/\r?\n/).filter((line) => line.trim() !== '');
  const names = head ? cells(head).map((name) => name.trim()) : [];

  return lines.map((line) => Object.fromEntries(cells(line).flatMap((cell, index) => (names[index] ? [[names[index], cell]] : []))));
}

const byDay = (rows) => {
  const days = new Map();

  for (const { day, count } of rows) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(count)) {
      days.set(day, (days.get(day) || 0) + count);
    }
  }

  return [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, count]) => ({ day, count }));
};

// ---------------------------------------------------------------------------------------
// Google Play.

const dateOf = ({ year, month, day }) => ({ year, month, day });

/** One metric set's last 28 days, up to the newest day Google has. */
async function vitals(token, id, set, metrics, dimensions = []) {
  const name = `${Reporting}/apps/${encodeURIComponent(id)}/${set}`;
  const fresh = (((await call(token, name)).freshnessInfo || {}).freshnesses || []).find((each) => each.aggregationPeriod === 'DAILY');

  if (!fresh) {
    return { rows: [] };
  }

  const end = fresh.latestEndTime;
  const start = new Date(Date.UTC(end.year, end.month - 1, end.day - Days));
  const zone = { timeZone: { id: 'America/Los_Angeles' } };
  const body = await call(token, `${name}:query`, {
    method: 'POST',
    json: {
      metrics,
      dimensions,
      timelineSpec: { aggregationPeriod: 'DAILY', startTime: { year: start.getUTCFullYear(), month: start.getUTCMonth() + 1, day: start.getUTCDate(), ...zone }, endTime: { ...dateOf(end), ...zone } },
    },
  });

  return {
    rows: (body.rows || []).map((row) => ({
      day: `${row.startTime.year}-${String(row.startTime.month).padStart(2, '0')}-${String(row.startTime.day).padStart(2, '0')}`,
      ...Object.fromEntries((row.dimensions || []).map((each) => [each.dimension, each.stringValue || each.int64Value])),
      ...Object.fromEntries((row.metrics || []).map((each) => [each.metric, Number((each.decimalValue || {}).value)])),
    })),
  };
}

async function issues(token, id) {
  const now = new Date();
  const then = new Date(now.getTime() - Days * 86_400_000);
  const at = (name, date) => `interval.${name}.year=${date.getUTCFullYear()}&interval.${name}.month=${date.getUTCMonth() + 1}&interval.${name}.day=${date.getUTCDate()}`;
  const body = await call(token, `${Reporting}/apps/${encodeURIComponent(id)}/errorIssues:search?${at('startTime', then)}&${at('endTime', now)}&pageSize=5&orderBy=${encodeURIComponent('errorReportCount desc')}`);

  return {
    issues: (body.errorIssues || []).map((each) => ({ type: each.type, cause: each.cause, location: each.location, reports: Number(each.errorReportCount), users: Number(each.distinctUsers), url: each.issueUri })),
  };
}

async function playReviews(token, id) {
  const body = await call(token, `${Api}/applications/${encodeURIComponent(id)}/reviews?maxResults=20`);

  return {
    reviews: (body.reviews || []).flatMap((each) => {
      const said = ((each.comments || []).find((comment) => comment.userComment) || {}).userComment;
      const answer = ((each.comments || []).find((comment) => comment.developerComment) || {}).developerComment;

      return said ? [{ id: each.reviewId, rating: said.starRating, text: (said.text || '').trim(), version: said.appVersionName, at: new Date(Number(said.lastModified.seconds) * 1000).toISOString(), ...(answer ? { reply: answer.text } : {}) }] : [];
    }),
  };
}

/** This month's and last month's install files: UTF-16, one line a day. */
async function installs(key, id, developer) {
  if (!developer) {
    return { needs: 'console' };
  }

  const token = await accessToken(key, 'https://www.googleapis.com/auth/devstorage.read_only');
  const now = new Date();
  const months = [1, 0].map((back) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7).replace('-', ''));
  const files = await Promise.all(
    months.map(async (month) => {
      const object = encodeURIComponent(`stats/installs/installs_${id}_${month}_overview.csv`);
      const response = await fetch(`https://storage.googleapis.com/storage/v1/b/pubsite_prod_${developer}/o/${object}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });

      // A month with no file yet is a new app's, or a month's first days.
      if (response.status === 404) {
        return [];
      }

      if (!response.ok) {
        const error = new Error(`Google's download reports answered ${response.status}`);

        error.status = response.status;
        throw error;
      }

      return table(Buffer.from(await response.arrayBuffer()).toString('utf16le'), ',');
    }),
  );

  return { days: byDay(files.flat().map((row) => ({ day: row.Date, count: Number(row['Daily User Installs'] ?? row['Daily Device Installs']) }))) };
}

async function play({ env, ids, developers = {} }) {
  let key;
  let token;
  let publisher;

  try {
    key = keyOf(env);
    [token, publisher] = await Promise.all([accessToken(key, 'https://www.googleapis.com/auth/playdeveloperreporting'), accessToken(key)]);
  } catch (error) {
    return ids.map((id) => ({ store: 'play', id, error: describe(error).slice(0, 300), ...(error.status ? { status: error.status } : {}) }));
  }

  return Promise.all(
    ids.map(async (id) => ({
      store: 'play',
      id,
      parts: await parts({
        crashes: () => vitals(token, id, 'crashRateMetricSet', ['userPerceivedCrashRate', 'userPerceivedCrashRate28dUserWeighted', 'distinctUsers']),
        freezes: () => vitals(token, id, 'anrRateMetricSet', ['userPerceivedAnrRate', 'userPerceivedAnrRate28dUserWeighted']),
        starts: () => vitals(token, id, 'slowStartRateMetricSet', ['slowStartRate28dUserWeighted'], ['startType']),
        issues: () => issues(token, id),
        reviews: () => playReviews(publisher, id),
        downloads: () => installs(key, id, developers[id]),
      }),
    })),
  );
}

// ---------------------------------------------------------------------------------------
// App Store Connect.

/** An analytics report's days, or that the app's reports were never asked for. */
async function report(token, request, name, pick) {
  const found = (await apple(token, `/analyticsReportRequests/${encodeURIComponent(request)}/reports?filter[name]=${encodeURIComponent(name)}&limit=5`)).data[0];

  if (!found) {
    return { days: [], waiting: true };
  }

  const instances = (await apple(token, `/analyticsReports/${encodeURIComponent(found.id)}/instances?filter[granularity]=DAILY&limit=${Days + 7}`)).data;
  const rows = [];

  for (let from = 0; from < instances.length; from += 6) {
    const texts = await Promise.all(
      instances.slice(from, from + 6).map(async (instance) => {
        const segments = (await apple(token, `/analyticsReportInstances/${encodeURIComponent(instance.id)}/segments?limit=20`)).data;

        // A segment's address is signed by itself: the key's token is never sent to it.
        return Promise.all(segments.map(async (segment) => gunzipSync(Buffer.from(await (await fetch(segment.attributes.url)).arrayBuffer())).toString('utf8')));
      }),
    );

    rows.push(...texts.flat().flatMap((text) => table(text, '\t')).flatMap(pick));
  }

  return { days: byDay(rows), ...(instances.length === 0 ? { waiting: true } : {}) };
}

async function appleReviews(token, app) {
  const body = await apple(token, `/apps/${encodeURIComponent(app)}/customerReviews?sort=-createdDate&limit=20&include=response`);

  return {
    reviews: body.data.map((each) => {
      const to = ((each.relationships || {}).response || {}).data;
      const answer = to && (body.included || []).find((item) => item.id === to.id);

      return { id: each.id, rating: each.attributes.rating, title: each.attributes.title, text: each.attributes.body, at: each.attributes.createdDate, ...(answer ? { reply: answer.attributes.responseBody } : {}) };
    }),
  };
}

/** The typical phone's newest figure for each: launch time, hangs, memory. */
async function performance(token, app) {
  const body = await apple(token, `/apps/${encodeURIComponent(app)}/perfPowerMetrics?filter[platform]=IOS&filter[metricType]=LAUNCH,HANG,MEMORY`, { accept: 'application/vnd.apple.xcode-metrics+json' });
  const figures = (body.productData || []).flatMap((product) =>
    (product.metricCategories || []).flatMap((category) => {
      const [metric] = category.metrics || [];
      const sets = (metric && metric.datasets) || [];
      const typical = sets.find((each) => (each.filterCriteria || {}).percentile === 'percentile.fifty' && /all/i.test((each.filterCriteria || {}).device || '')) || sets[0];
      const point = typical && (typical.points || []).at(-1);

      return point ? [{ what: category.identifier, value: point.value, unit: (metric.unit || {}).displayName || '', version: point.version }] : [];
    }),
  );

  return { figures };
}

async function appStore(read) {
  let token;

  try {
    token = openApple(read);
  } catch (error) {
    return read.ids.map((id) => ({ store: 'appStore', id, error: error.message }));
  }

  return Promise.all(
    read.ids.map(async (id) => {
      try {
        const app = (await findApp(token, id)).id;
        const request = apple(token, `/apps/${encodeURIComponent(app)}/analyticsReportRequests?filter[accessType]=ONGOING&limit=10`).then((body) => body.data.find((each) => !each.attributes.stoppedDueToInactivity));
        const asked = async (name, pick) => {
          const found = await request;

          return found ? report(token, found.id, name, pick) : { needs: 'analytics' };
        };

        // Both parts await it; a refusal is each part's, never an unhandled one.
        request.catch(() => {});

        return {
          store: 'appStore',
          id,
          parts: await parts({
            downloads: () => asked('App Downloads Standard', (row) => (/download/i.test(row['Download Type'] || '') && !/re-?download|update/i.test(row['Download Type']) ? [{ day: row.Date, count: Number(row.Counts) }] : [])),
            crashes: () => asked('App Crashes', (row) => [{ day: row.Date, count: Number(row.Crashes) }]),
            performance: () => performance(token, app),
            reviews: () => appleReviews(token, app),
          }),
        };
      } catch (error) {
        return { store: 'appStore', id, error: describe(error).slice(0, 300), ...(error.status ? { status: error.status } : {}) };
      }
    }),
  );
}

async function main(encoded) {
  const plan = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  const lines = await Promise.all([...plan.play.map(play), ...plan.apple.map(appStore)]);

  lines.flat().forEach((line) => console.log(JSON.stringify(line)));
}

if (require.main === module) {
  main(process.argv[2] || '').catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { main, table, byDay };
