// Copyright 2026 Petr Mukhachev | SPDX-License-Identifier: Apache-2.0
// The integration suite's reporter is the spec's console output and the
// JSON's file in one: mocha allows one reporter per run, and the run
// wanted both — the spec's output is what names a failure in the CI
// log, the JSON file is what rides along as the run's artifact. The
// two real reporters ride the same runner: the spec prints, the JSON
// collects quietly and writes its file at the end (its own
// reporterOption.output). Mocha 12's lib files export their class as a
// named export (the CJS shim carries { Spec } and { JSONReporter }).
const Spec = require("mocha/lib/reporters/spec.js").Spec;
const JSONReporter = require("mocha/lib/reporters/json.js").JSONReporter;

module.exports = class SpecAndJson extends Spec {
  constructor(runner, options = {}) {
    super(runner, options);
    // eslint-disable-next-line no-new
    new JSONReporter(runner, options);
  }
};
