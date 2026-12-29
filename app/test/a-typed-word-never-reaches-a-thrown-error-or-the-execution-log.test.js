// A thrown error and every execution-log line may reach Cloud Logging (appsscript.json: exceptionLogging STACKDRIVER), and Claude may read
// that log. What a technician typed (a serial box, a search word, a name in a note) can be a student's name, so no message the tool throws
// and no line it logs may repeat an argument that came from the page, unless it was checked to be a serial the record holds (review 3, B1).
//
// Every public function of the page is called, as a technician, an admin and the tool account, with a word nobody holds in every argument:
// as text, as a list and as an object with the usual keys; and with a real serial or email in one place and the word in another. The
// word is looked for in any case (Actions.serial upper-cases what is typed) and in pieces. F1 data only.
'use strict';

const assert = require('assert');
const { makeApp, runCopies, publicFunctions } = require('../local/app');

const ADMIN = 'sdomenicali@nssk12.org';
const TECH = 'astella@nssk12.org';
const WORDS = ['Vandelay', 'kvandelay77', '906543'];
const KEYS = ['serial', 'serials', 'email', 'person', 'school', 'room', 'number', 'role', 'name', 'note', 'notes', 'text', 'value', 'reason', 'id', 'to', 'from', 'model',
  'mac', 'flag', 'code', 'label', 'step', 'type', 'folder', 'ou', 'grade', 'seen', 'choices', 'opts', 'deletedTo', 'warrantyOk', 'personalOk'];

function says(text, word) {
  const t = String(text).toLowerCase(), w = word.toLowerCase();
  return t.includes(w) || (w.length > 6 && t.includes(w.slice(0, 6)));
}

test('no page function throws or logs a word that was typed into any of its arguments', () => {
  const app = makeApp({ as: ADMIN });
  runCopies(app);
  app.as(ADMIN);
  const owner = app.gas.state.owner;
  const serial = app.rows('Devices').find((d) => d.role === 'assigned' && d.school === 'NPS').serial;
  const email = app.rows('People').find((p) => p.role === 'student').email;
  const fns = publicFunctions(app.ctx).filter((f) => !/^(doGet|setupSheet|jobTick|drainTick|installTriggers)$/.test(f));
  assert.ok(fns.length > 80, 'the public functions were found: ' + fns.length);
  const clear = () => Object.keys(app.gas.state.cache).forEach((k) => { delete app.gas.state.cache[k]; });
  const seenLines = app.captured.lines.length, leaks = [];
  const call = (as, fn, args, word, how) => {
    clear();
    app.as(as);
    const r = app.call(fn, ...args);
    if (r.error && says(r.error, word)) leaks.push(fn + ' (' + how + '): thrown "' + r.error.slice(0, 120) + '"');
  };
  const fnsAll = fns;
  fnsAll.forEach((fn) => {
    const n = Math.max(1, app.ctx[fn].length);
    [[TECH, 'a technician'], [ADMIN, 'an admin'], [owner, 'the tool account']].forEach(([as, who]) => {
      // a different word for each way of giving it, so that every word is tried in every way across the functions
      const word = WORDS[(fns.indexOf(fn) + [TECH, ADMIN, owner].indexOf(as)) % WORDS.length], obj = {};
      KEYS.forEach((k) => { obj[k] = word; });
      call(as, fn, Array.from({ length: n }, () => word), word, 'text, ' + who);
      call(as, fn, Array.from({ length: n }, () => [word, word]), word, 'a list, ' + who);
      call(as, fn, Array.from({ length: n }, () => Object.assign({}, obj)), word, 'an object, ' + who);
    });
    // a real serial or email in one argument and the word in the rest
    [serial, email].forEach((good, g) => {
      const word = WORDS[(fns.indexOf(fn) + g) % WORDS.length];
      for (let at = 0; at < Math.min(n, 2); at++) call(ADMIN, fn, Array.from({ length: n }, (x, i) => (i === at ? good : word)), word, 'a real ' + (g === 0 ? 'serial' : 'email') + ' at ' + at);
    });
  });
  app.as(ADMIN);
  app.captured.lines.slice(seenLines).forEach((l) => WORDS.forEach((w) => { if (says(l, w)) leaks.push('a log line: "' + l.slice(0, 120) + '"'); }));
  assert.deepStrictEqual([...new Set(leaks)].slice(0, 12), [], 'what was typed came back in an error or a log line');
});

test('Search for a word nobody holds is an answer, not a thrown error', () => {
  const app = makeApp({ as: TECH });
  runCopies(app);
  app.as(TECH);
  ['Chilton', 'mchilton33', 'NPS7440-CHILTON', '999850'].forEach((typed) => {
    const r = app.call('devicePage', typed);
    assert.deepStrictEqual(r.value, { notFound: true }, typed);
  });
  assert.ok(!app.call('devicePage', app.rows('Devices')[0].serial).value.notFound, 'a serial the record holds still opens its page');
});
