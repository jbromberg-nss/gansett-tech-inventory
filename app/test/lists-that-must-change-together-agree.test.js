// Facts the code keeps in more than one list, compared with each other. Each of these once stayed green when someone added a feature the
// normal way and left one list unedited (round 3 structure review, section 2). A failure names the list and the file to edit.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeApp, publicFunctions } = require('../local/app');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'apps-script', f), 'utf8');
const html = src('Index.html'), auditJs = src('Audit.js'), codeJs = src('Code.js');
const app = () => makeApp({ as: 'sdomenicali@nssk12.org' });
// A `var NAME = {...};` or `[...]` of the page, evaluated on its own.
function pageList(name) {
  const m = new RegExp('  var ' + name + ' = ([\\[{][^;]*?[\\]}]);\\n').exec(html);
  assert.ok(m, 'Index.html no longer has "var ' + name + ' = ...;" on lines of its own');
  return vm.runInNewContext('(' + m[1] + ')');
}
const camel = (col) => col.charAt(0).toLowerCase() + col.slice(1).replace(/_(.)/g, (_, c) => c.toUpperCase());

test('every name in the page\'s LONG_JOBS list is a page function (Index.html LONG_JOBS)', () => {
  const names = publicFunctions(app().ctx);
  Object.keys(pageList('LONG_JOBS')).forEach((fn) => assert.ok(names.includes(fn), 'Index.html LONG_JOBS names ' + fn + ', which is not a page function in Code.js: fix the name or remove it'));
});

test('every change that asks first is a technician call, and the page has no list of its own (Actions.ASKABLE_)', () => {
  const a = app(), asked = Object.keys(a.ctx.Actions.ASKABLE_);
  asked.forEach((fn) => assert.ok(new RegExp("serve_\\('tech', '" + fn + "'").test(codeJs), 'Actions.ASKABLE_ (Actions.js) names ' + fn + ', which is not a technician function of Code.js'));
  assert.ok(!/var ASKABLE = \{\s*\w+:/.test(html), 'Index.html keeps its own ASKABLE list: take the server\'s (BOOT.askable)');
});

test('every column of Devices is a record field a change can save, and Deleted_Devices keeps every one of them (Plan.RECORD_FIELDS, Schema.Deleted_Devices)', () => {
  const { ctx } = app();
  const system = ['serial', 'updated']; // not changed by a person: the key and the time of the last save
  const cols = ctx.Schema.tabs.Devices.map(camel);
  cols.filter((c) => !system.includes(c)).forEach((c) => assert.ok(ctx.Plan.RECORD_FIELDS.includes(c),
    'Devices has a column "' + c + '" that Plan.RECORD_FIELDS (Plan.js) does not list: an edit of it would answer "Nothing to change" and save nothing. Add it there (and to Plan.GOOGLE_FEEDS if Google Admin holds it)'));
  ctx.Plan.RECORD_FIELDS.forEach((f) => assert.ok(cols.includes(f), 'Plan.RECORD_FIELDS lists "' + f + '", which is not a column of Devices (Schema.js)'));
  const deleted = ctx.Schema.tabs.Deleted_Devices.map(camel);
  cols.forEach((c) => assert.ok(deleted.includes(c), 'Devices has a column "' + c + '" that Deleted_Devices (Schema.js) lacks: Undo of a delete would lose its value'));
});

test('every role has words on the page, a Google location without "undefined", and a number prefix the page agrees with (Plan.ROLES)', () => {
  const { ctx } = app();
  const words = pageList('ROLE_WORDS'), numbered = pageList('NUMBERED');
  ctx.Plan.ROLES.forEach((role) => {
    assert.ok(words[role], 'Plan.ROLES has "' + role + '" but the page\'s ROLE_WORDS (Index.html) has no words for it');
    const where = ctx.Core.annotatedLocation({ school: 'NPS', role }, null);
    assert.match(where, /^NPS \([^()]+\)$/, 'the Google location of a spare-less "' + role + '" is "' + where + '" (Core.annotatedLocation, Core.js)');
    assert.ok(!/undefined/.test(where), where);
  });
  Object.keys(words).forEach((role) => assert.ok(ctx.Plan.ROLES.includes(role), 'the page\'s ROLE_WORDS (Index.html) has "' + role + '", which is not in Plan.ROLES (Plan.js)'));
  assert.deepStrictEqual(Object.assign({}, numbered), Object.assign({}, ctx.Plan.NUMBER_PREFIX), 'the page\'s NUMBERED (Index.html) and Plan.NUMBER_PREFIX (Plan.js) are one fact: make them the same');
  Object.keys(ctx.Plan.NUMBER_PREFIX).forEach((r) => assert.ok(ctx.Plan.ROLES.includes(r), 'Plan.NUMBER_PREFIX has "' + r + '", which is not in Plan.ROLES'));
  ctx.Core.ROLE_OU_ROLES.concat(ctx.Core.NUMBER_RANGE_ROLES).forEach((r) => assert.ok(ctx.Plan.ROLES.includes(r), 'Core.ROLE_OU_ROLES / NUMBER_RANGE_ROLES (Core.js) have "' + r + '", which is not in Plan.ROLES'));
  Object.keys(ctx.Audit.ROLE_NAME_WORDS).forEach((r) => assert.ok(ctx.Plan.ROLES.includes(r), 'Audit.ROLE_NAME_WORDS (Audit.js) has "' + r + '", which is not in Plan.ROLES'));
});

test('every finding Audit.list adds has an entry in Audit.CHECKS, and every entry has a finding (Audit.js)', () => {
  const ids = app().ctx.Audit.CHECKS.map((c) => c.id);
  const added = [...new Set([...auditJs.matchAll(/\badd\('([A-Za-z]+)'/g)].map((m) => m[1]))];
  added.forEach((id) => assert.ok(ids.includes(id), 'Audit.list adds a finding "' + id + '" that Audit.CHECKS (top of Audit.js) does not list: it would never show. Add { id: \'' + id + '\', icon, label, level } there'));
  ids.forEach((id) => assert.ok(added.includes(id), 'Audit.CHECKS lists "' + id + '", but nothing in Audit.list adds it: the entry is dead, or its branch is missing'));
});
