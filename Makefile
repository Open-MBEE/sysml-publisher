# Copyright 2026 Petr Mukhachev
# SPDX-License-Identifier: Apache-2.0

# Every test suite is reachable from here (AGENTS.md §2, §8). Most need a
# sysml-grpc: the helpers find one on PATH or build one from the OpenSysML
# checkout, and a suite with nothing to dial skips naming the reason. The
# parity corpus and the probes also need Chromium; they skip without it
# (SYSML_CHROMIUM names another).

.PHONY: test test-ruby test-unit test-parity test-probes test-integration \
        vscode-build vscode-compile vscode-assets vscode-package vscode-test \
        vscode-test-unit vscode-test-integration
.NOTPARALLEL:

# Everything, cheapest first: the unit tests, the Ruby suite, the parity
# corpus, the probes, the integration suite last (it opens a VS Code
# window).
test: test-unit test-ruby test-parity test-probes test-integration

# The Ruby suite: Minitest over the real stack — the fixtures parsed by a
# real sysml-grpc, rendered by the Ruby Asciidoctor (a sysml-grpc is
# started or found; nothing to obtain, the suite skips naming the reason).
test-ruby:
	bundle exec rake test

# The extension's unit tests: plain node, no service.
test-unit:
	cd editors/vscode && npm run test:unit

# The extension's compiled output (out/src): the probes import the
# serve module from it, and a fresh checkout has no out/ —
# the
# integration suite compiles through its own npm chain, these two
# targets carry the prerequisite themselves. The build is esbuild's:
# it also bundles the browser worker's client-engine.js into ruby/,
# which the worker boots from — without it the worker never boots and
# every parity page answers nothing (the CI run of 2026-12-30).
vscode-compile:
	cd editors/vscode && npx tsc -p ./ && npm run build

# The parity corpus: every documented page of every parsing fixture
# rendered twice — the browser worker and the Ruby driver — and compared
# field by field. The worker boots from ruby/, so the assets must be
# current, and the serve import wants the compiled out/.
test-parity: vscode-compile vscode-assets
	cd editors/vscode && npm run test:parity

# The headless probes: the worker's boot, the shell's wiring, the panel's
# reloads, the user's click flow — each against a service of its own, no
# VS Code window. They skip without Chromium (SYSML_CHROMIUM names
# another), the worker boots from ruby/, so the assets must be current,
# and their serve imports want the compiled out/.
test-probes: vscode-compile vscode-assets
	cd editors/vscode && node scripts/boot-probe.mjs
	cd editors/vscode && node scripts/wiring-probe.mjs
	cd editors/vscode && node scripts/panel-probe.mjs
	cd editors/vscode && node scripts/click-probe.mjs

# The integration suite: the real VS Code window over the real stack.
# SYSML_TEST_WEBVIEW=1 turns the client-renderer test on, and the
# workspace's settings and the stale records go first, so a leaked one
# cannot skew the run. test:integration rebuilds the bundle and the
# assets itself — a stale dist/ or ruby/ is never the problem.
test-integration:
	rm -f editors/vscode/test-workspace/.vscode/settings.json \
	      /tmp/sysml-publisher-records-*.jsonl \
	      editors/vscode/test-results.json
	cd editors/vscode && SYSML_TEST_WEBVIEW=1 npm run test:integration

# The npm-shaped targets, kept: what each wraps, singly.
vscode-build:
	cd editors/vscode && npm run build

vscode-assets:
	cd editors/vscode && npm run assets

vscode-package:
	cd editors/vscode && npm run package

vscode-test:
	cd editors/vscode && npm test

vscode-test-unit:
	cd editors/vscode && npm run test:unit

vscode-test-integration:
	cd editors/vscode && npm run test:integration

# The site's browser assets re-vendored from the versions the root
# package.json records: Dependabot's PRs bump it, and their checks
# fail until this has run and the vendored banners match
# (test/assets_test.rb).
.PHONY: update-assets
update-assets:
	./scripts/update-assets
