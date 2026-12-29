// Runs a node process as if today were another day, to prove that nothing in the unit suite depends on the real date:
//
//   GTI_PRETEND_TODAY=2027-02-15 node -r ./app/local/pretend-today.js app/test/run.js --jobs 4
//
// Every `new Date()`, `Date.now()` and `Date()` of this process, and of every app context the tests make with the vm module (the app's own
// files run in one, and read the same Date), answers that day at 12:00 UTC plus the time that has really passed since the process
// started, so the clock still ticks. A Date given an argument is left alone. The test workers inherit the flag from run.js. Not used by the
// tests themselves.
'use strict';

const day = process.env.GTI_PRETEND_TODAY;
if (day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isNaN(Date.parse(day))) throw new Error('GTI_PRETEND_TODAY is a day such as 2027-02-15, not "' + day + '"');
  const target = Date.parse(day + 'T12:00:00Z');
  // One function, written as text, so that the same code runs in this process and inside every vm context (each has its own Date).
  const shift = '(function (global, offset) {' +
    'var Real = global.Date; if (Real.pretending_) return;' +
    'var realNow = Real.now.bind(Real);' +
    'function Fake() {' +
    ' if (!new.target) return new Real(realNow() + offset).toString();' +
    ' return Reflect.construct(Real, arguments.length ? arguments : [realNow() + offset], new.target);' +
    '}' +
    'Object.setPrototypeOf(Fake, Real); Fake.prototype = Real.prototype; Fake.now = function () { return realNow() + offset; }; Fake.pretending_ = true;' +
    'Object.defineProperty(global, "Date", { value: Fake, writable: true, configurable: true, enumerable: false });' + // not enumerable: a test that lists a context's globals must not see it
    '})';
  const offset = target - Date.now();
  global.eval(shift)(global, offset);
  const vm = require('vm');
  const make = vm.createContext;
  vm.createContext = function (o, opts) {
    const ctx = make.call(vm, o, opts);
    vm.runInContext(shift + '(this, ' + offset + ')', ctx);
    return ctx;
  };
}
