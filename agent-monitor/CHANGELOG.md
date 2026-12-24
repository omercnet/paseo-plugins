# Changelog

## Unreleased

### Features

* **plugin:** migrate to Paseo 0.8 runtime entries and host-scoped settings

### Bug Fixes

* **settings:** stop exposing the non-persistent Remember last bucket option

## [5.0.2](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v5.0.1...agent-monitor-v5.0.2) (2026-12-24)


### Bug Fixes

* **agent-monitor:** cancel directory lists that never got a snapshot ([#866](https://github.com/omercnet/paseo-plugins/issues/866)) ([@hteo1337](https://github.com/hteo1337)) ([e193bf8](https://github.com/omercnet/paseo-plugins/commit/e193bf868bb762cd1d4e1825fe2dd378324aa4b9))

## [5.0.1](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v5.0.0...agent-monitor-v5.0.1) (2026-12-20)


### Bug Fixes

* **deps:** support Paseo 0.22.1 ([#834](https://github.com/omercnet/paseo-plugins/issues/834)) ([5b5c4ec](https://github.com/omercnet/paseo-plugins/commit/5b5c4ecaf49841a5db554daeb524ff015cb5da37))

## [5.0.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.4.8...agent-monitor-v5.0.0) (2026-12-11)


### ⚠ BREAKING CHANGES

* **agent-monitor:** adopt Paseo 0.20 notifications, panel mode and attention pill ([#766](https://github.com/omercnet/paseo-plugins/issues/766))

### Features

* **agent-monitor:** adopt Paseo 0.20 notifications, panel mode and attention pill ([#766](https://github.com/omercnet/paseo-plugins/issues/766)) ([6226875](https://github.com/omercnet/paseo-plugins/commit/6226875b17a9ad2bd78a22d8e514a0f50ef4b7fa))


### Bug Fixes

* **deps:** support Paseo 0.19.0-beta.1 ([#733](https://github.com/omercnet/paseo-plugins/issues/733)) ([f5b80f2](https://github.com/omercnet/paseo-plugins/commit/f5b80f220951b49f2429bd51e2fd80d74d91c536))

## [4.4.8](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.4.7...agent-monitor-v4.4.8) (2026-12-01)


### Bug Fixes

* **deps:** drop the upper bound from requirements.paseo ([#722](https://github.com/omercnet/paseo-plugins/issues/722)) ([cceaf7f](https://github.com/omercnet/paseo-plugins/commit/cceaf7f5e9ea6d5b43df2282d5371c227ca3e324))
* **deps:** require a minimum Paseo version capped below the next minor ([#715](https://github.com/omercnet/paseo-plugins/issues/715)) ([0e31015](https://github.com/omercnet/paseo-plugins/commit/0e310153025bfc6e7d616fe9a5c64d8845daf4e6))

## [4.4.7](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.4.6...agent-monitor-v4.4.7) (2026-11-30)


### Bug Fixes

* **deps:** support Paseo 0.18.1 ([#709](https://github.com/omercnet/paseo-plugins/issues/709)) ([6365fba](https://github.com/omercnet/paseo-plugins/commit/6365fba8dcc7a16ffaa74ec3fa2f042a5d8b02e1))

## [4.4.6](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.4.5...agent-monitor-v4.4.6) (2026-11-20)


### Bug Fixes

* **deps:** support Paseo 0.17.0-beta.1 ([b099c0e](https://github.com/omercnet/paseo-plugins/commit/b099c0ef5e1268127e84e382b8452a83413d8952))

## [4.4.5](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.4.4...agent-monitor-v4.4.5) (2026-11-14)


### Bug Fixes

* **agent-monitor:** hide background helpers and count background work as running ([#604](https://github.com/omercnet/paseo-plugins/issues/604)) ([7b52016](https://github.com/omercnet/paseo-plugins/commit/7b520166eccfcbbbdc0020b9785e1d7c48433221))

## [4.4.4](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.4.3...agent-monitor-v4.4.4) (2026-11-11)


### Bug Fixes

* **agent-monitor:** stop importing types from @getpaseo/client in shipped client code ([#585](https://github.com/omercnet/paseo-plugins/issues/585)) ([9903409](https://github.com/omercnet/paseo-plugins/commit/990340905511c43731297dd7ebbb376a684118dd))

## [4.4.3](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.4.2...agent-monitor-v4.4.3) (2026-11-10)


### Bug Fixes

* **deps:** support Paseo 0.16 ([#574](https://github.com/omercnet/paseo-plugins/issues/574)) ([e53096c](https://github.com/omercnet/paseo-plugins/commit/e53096cea4c11ed81de3757c9f9710fa0042b723))

## [4.4.2](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.4.1...agent-monitor-v4.4.2) (2026-11-07)


### Bug Fixes

* **agent-monitor:** let a deep link win over a stale pending focus ([#549](https://github.com/omercnet/paseo-plugins/issues/549)) ([e27b280](https://github.com/omercnet/paseo-plugins/commit/e27b2803201fcb6e1ffa415b979bff9e0e9cc14c))

## [4.4.1](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.4.0...agent-monitor-v4.4.1) (2026-11-02)


### Bug Fixes

* **deps:** support Paseo 0.15.0-beta.1 ([#479](https://github.com/omercnet/paseo-plugins/issues/479)) ([89f4559](https://github.com/omercnet/paseo-plugins/commit/89f45597a6f634c856def38ed6a5a76782083a8b))

## [4.4.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.3.0...agent-monitor-v4.4.0) (2026-10-31)


### Features

* **agent-monitor:** group and sort the roster independently ([#433](https://github.com/omercnet/paseo-plugins/issues/433)) ([@andresantoniuk](https://github.com/andresantoniuk)) ([c92938e](https://github.com/omercnet/paseo-plugins/commit/c92938ef61ea56169af06a8d051756bed365210b))


### Bug Fixes

* **agent-monitor:** do not call addEventListener where window has none ([#430](https://github.com/omercnet/paseo-plugins/issues/430)) ([@andresantoniuk](https://github.com/andresantoniuk)) ([404656f](https://github.com/omercnet/paseo-plugins/commit/404656ff56707e86f3ae7e0b13f879eaf57b58d0))

## [4.3.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.2.0...agent-monitor-v4.3.0) (2026-10-29)


### Features

* **agent-monitor:** multi-host roster, graph and mission control ([#424](https://github.com/omercnet/paseo-plugins/issues/424)) ([@andresantoniuk](https://github.com/andresantoniuk)) ([60f0ab2](https://github.com/omercnet/paseo-plugins/commit/60f0ab221d26d398123f484e344a027544be51cd))

## [4.2.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.1.1...agent-monitor-v4.2.0) (2026-10-28)


### Features

* add listing icon to plugin manifests ([#418](https://github.com/omercnet/paseo-plugins/issues/418)) ([2e7aadd](https://github.com/omercnet/paseo-plugins/commit/2e7aaddac381bb2a5c596f95b1f9b7b8aee89cb2))

## [4.1.1](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.1.0...agent-monitor-v4.1.1) (2026-10-27)


### Bug Fixes

* **deps:** support Paseo 0.14.0-beta.1 ([0f019e0](https://github.com/omercnet/paseo-plugins/commit/0f019e054992660f589c14894c4382d51325dc31))

## [4.1.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v4.0.0...agent-monitor-v4.1.0) (2026-10-24)


### Features

* **agent-monitor:** add an interactive agent graph ([#364](https://github.com/omercnet/paseo-plugins/issues/364)) ([@andresantoniuk](https://github.com/andresantoniuk)) ([4e99d73](https://github.com/omercnet/paseo-plugins/commit/4e99d73da8f874b9385a35fa342ce3daabac8537))

## [4.0.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v3.0.0...agent-monitor-v4.0.0) (2026-10-24)


### ⚠ BREAKING CHANGES

* **agent-monitor:** agent-monitor now requires Paseo 0.13; the manifest range is ^0.13.0 and Paseo 0.12 hosts are no longer supported.

### Features

* **agent-monitor:** require Paseo 0.13 and handle cross-host delegated agents ([#383](https://github.com/omercnet/paseo-plugins/issues/383)) ([3314e99](https://github.com/omercnet/paseo-plugins/commit/3314e99b5ebb2177bea0c20c00a4fee249aab38e))

## [3.0.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v2.0.0...agent-monitor-v3.0.0) (2026-10-19)


### ⚠ BREAKING CHANGES

* **agent-monitor:** requires Paseo ^0.12.0. The includeBackground option throws on older hosts.

### Bug Fixes

* **agent-monitor:** include background workspaces and page agents stably ([#346](https://github.com/omercnet/paseo-plugins/issues/346)) ([731b6f6](https://github.com/omercnet/paseo-plugins/commit/731b6f62626030e18987d690b5549e423cf2d6f7))

## [2.0.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v1.2.2...agent-monitor-v2.0.0) (2026-10-11)


### ⚠ BREAKING CHANGES

* the affected plugins no longer load on Paseo 0.9 or 0.10. Screen and sidebar IDs, params and settings are unchanged.

### Features

* require Paseo 0.11 and drop legacy surface navigation ([#286](https://github.com/omercnet/paseo-plugins/issues/286)) ([a46fe9e](https://github.com/omercnet/paseo-plugins/commit/a46fe9ee910c2cc485043d53c67dacf49bab402b))

## [1.2.2](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v1.2.1...agent-monitor-v1.2.2) (2026-10-08)


### Bug Fixes

* **plugins:** ship OVERVIEW.md in published packages ([640f9a4](https://github.com/omercnet/paseo-plugins/commit/640f9a4d7bd6dbad226c4ee1ebaa199abfc62776))

## [1.2.1](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v1.2.0...agent-monitor-v1.2.1) (2026-10-07)


### Bug Fixes

* **agent-monitor:** prefer first-class parentAgentId with legacy label fallback ([#285](https://github.com/omercnet/paseo-plugins/issues/285)) ([2e3ce7f](https://github.com/omercnet/paseo-plugins/commit/2e3ce7f86e52fd2ffa448977b1e3fab5bd2f59e7))

## [1.2.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v1.1.0...agent-monitor-v1.2.0) (2026-10-03)


### Features

* **agent-monitor:** live sidebar row, attention popover and monitor screen params ([#256](https://github.com/omercnet/paseo-plugins/issues/256)) ([b6b8123](https://github.com/omercnet/paseo-plugins/commit/b6b8123bc985a6b7e1659099d1a8eb2fd7de5b90))
* **plugins:** declare Paseo 0.11 compatibility ([#248](https://github.com/omercnet/paseo-plugins/issues/248)) ([f983a8b](https://github.com/omercnet/paseo-plugins/commit/f983a8bf2025f009c178c15183d6cfac0b2024dd))

## [1.1.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v1.0.1...agent-monitor-v1.1.0) (2026-10-01)


### Features

* **plugins:** support Paseo 0.10.1 ([#221](https://github.com/omercnet/paseo-plugins/issues/221)) ([9d71ea0](https://github.com/omercnet/paseo-plugins/commit/9d71ea09eaa9ed67429813ed3e2de2567c14c825))

## [1.0.1](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v1.0.0...agent-monitor-v1.0.1) (2026-09-28)


### Bug Fixes

* **plugins:** prepare for Paseo 0.10 beta ([#186](https://github.com/omercnet/paseo-plugins/issues/186)) ([0294fd0](https://github.com/omercnet/paseo-plugins/commit/0294fd0fd7ad5101e724d4196a49ac27783b5483))

## [1.0.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v0.5.0...agent-monitor-v1.0.0) (2026-09-25)


### ⚠ BREAKING CHANGES

* require Paseo ^0.9.0 for all plugins ([#170](https://github.com/omercnet/paseo-plugins/issues/170))

### Features

* require Paseo ^0.9.0 for all plugins ([#170](https://github.com/omercnet/paseo-plugins/issues/170)) ([04acfca](https://github.com/omercnet/paseo-plugins/commit/04acfcabcf8140edbd3a98681a72cabef7bb74ba))


### Bug Fixes

* **agent-monitor:** own directory observations ([#162](https://github.com/omercnet/paseo-plugins/issues/162)) ([961906c](https://github.com/omercnet/paseo-plugins/commit/961906c9354a5cbd1ed6d65c4e50be3b523a91f4))

## [0.5.0](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v0.4.2...agent-monitor-v0.5.0) (2026-09-18)


### Features

* **release:** publish plugins to npm ([#80](https://github.com/omercnet/paseo-plugins/issues/80)) ([3c93048](https://github.com/omercnet/paseo-plugins/commit/3c93048cfefda97d8c2bc1631e3428fb64bdad09))


### Bug Fixes

* **agent-monitor:** support Paseo 0.9 beta ([#83](https://github.com/omercnet/paseo-plugins/issues/83)) ([6a52638](https://github.com/omercnet/paseo-plugins/commit/6a52638645d6fc9b5e9b586444af561a84bcd358))

## [0.4.2](https://github.com/omercnet/paseo-plugins/compare/agent-monitor-v0.4.1...agent-monitor-v0.4.2) (2026-09-10)


### Bug Fixes

* upgrade plugins to Paseo 0.8.0 ([c6b4e40](https://github.com/omercnet/paseo-plugins/commit/c6b4e4081fc9527de0ca6183a3903ff5ec4f93c4))
* upgrade plugins to Paseo 0.8.0 ([d7ad454](https://github.com/omercnet/paseo-plugins/commit/d7ad4540d2e1875bdf4a4d21f76ded25cac2f3dc))

## [0.4.1](https://github.com/omercnet/paseo-agent-monitor/compare/v0.4.0...v0.4.1) (2026-09-08)


### Bug Fixes

* derive API types from plugin SDK ([#21](https://github.com/omercnet/paseo-agent-monitor/issues/21)) ([78b5b63](https://github.com/omercnet/paseo-agent-monitor/commit/78b5b63adc1091d529aca7d1e76f66f9392052bd))

## [0.4.0](https://github.com/omercnet/paseo-agent-monitor/compare/v0.3.0...v0.4.0) (2026-09-08)


### Features

* **plugin:** migrate to Paseo 0.8 ([#19](https://github.com/omercnet/paseo-agent-monitor/issues/19)) ([d4c1d95](https://github.com/omercnet/paseo-agent-monitor/commit/d4c1d95d40bab2c4c560565e3a48d5d4df03848e))

## [0.3.0](https://github.com/omercnet/paseo-agent-monitor/compare/v0.2.1...v0.3.0) (2026-09-02)


### Features

* **monitor:** use native host navigation ([#16](https://github.com/omercnet/paseo-agent-monitor/issues/16)) ([f2e98b6](https://github.com/omercnet/paseo-agent-monitor/commit/f2e98b6c8adb2b0e1848202c111230f6f39aad06))

## [0.2.1](https://github.com/omercnet/paseo-agent-monitor/compare/v0.2.0...v0.2.1) (2026-08-28)


### Bug Fixes

* **settings:** stop reading the plugin version from disk ([#14](https://github.com/omercnet/paseo-agent-monitor/issues/14)) ([27904e6](https://github.com/omercnet/paseo-agent-monitor/commit/27904e6259d1811d4858cf38b0c9cd676585687a))

## [0.2.0](https://github.com/omercnet/paseo-agent-monitor/compare/v0.1.0...v0.2.0) (2026-08-28)


### Features

* **monitor:** add collapsible project groups ([#8](https://github.com/omercnet/paseo-agent-monitor/issues/8)) ([b571b02](https://github.com/omercnet/paseo-agent-monitor/commit/b571b02faea76e6efd29258962ad6458db063cb1))
* **monitor:** target the Paseo 0.7 plugin SDK ([#10](https://github.com/omercnet/paseo-agent-monitor/issues/10)) ([c275974](https://github.com/omercnet/paseo-agent-monitor/commit/c275974a97e9b5eabcb542eafae87f41e3ffbd6a))
* **settings:** show plugin build version ([#13](https://github.com/omercnet/paseo-agent-monitor/issues/13)) ([a7f3a84](https://github.com/omercnet/paseo-agent-monitor/commit/a7f3a84fdb7a766ed6da252cc5e1d252f6a7a278))

## 0.1.0 (2026-08-26)


### Features

* add project-first agent monitor ([68a1900](https://github.com/omercnet/paseo-agent-monitor/commit/68a190069507c041bd66d3caab03cb9b7502ed54))
