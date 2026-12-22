# Changelog

## Unreleased

### Changed

* Migrate PR Radar to Paseo 0.8 runtime entries.

## [4.1.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v4.0.1...pr-radar-v4.1.0) (2026-12-22)


### Features

* **pr-radar:** add opt-in Paseo checkout backend ([#853](https://github.com/omercnet/paseo-plugins/issues/853)) ([@djbclark](https://github.com/djbclark)) ([c2180e6](https://github.com/omercnet/paseo-plugins/commit/c2180e68c84dfd73d9bcb5185d4052db391ae3ee))

## [4.0.1](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v4.0.0...pr-radar-v4.0.1) (2026-12-20)


### Bug Fixes

* **deps:** support Paseo 0.22.1 ([#834](https://github.com/omercnet/paseo-plugins/issues/834)) ([5b5c4ec](https://github.com/omercnet/paseo-plugins/commit/5b5c4ecaf49841a5db554daeb524ff015cb5da37))

## [4.0.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.5.2...pr-radar-v4.0.0) (2026-12-11)


### ⚠ BREAKING CHANGES

* **pr-radar:** require Paseo 0.20.3 and add a row badge, notifications, a chat footer and GH_HOST support ([#776](https://github.com/omercnet/paseo-plugins/issues/776))

### Features

* **pr-radar:** require Paseo 0.20.3 and add a row badge, notifications, a chat footer and GH_HOST support ([#776](https://github.com/omercnet/paseo-plugins/issues/776)) ([2fdcd40](https://github.com/omercnet/paseo-plugins/commit/2fdcd40b4f391878fbfd2aa21179aa79e4a0f40d))


### Bug Fixes

* **deps:** support Paseo 0.19.0-beta.1 ([#733](https://github.com/omercnet/paseo-plugins/issues/733)) ([f5b80f2](https://github.com/omercnet/paseo-plugins/commit/f5b80f220951b49f2429bd51e2fd80d74d91c536))
* **pr-radar:** launch Enterprise PRs from their own host and make needs-you notifications opt-in ([#785](https://github.com/omercnet/paseo-plugins/issues/785)) ([4202eb8](https://github.com/omercnet/paseo-plugins/commit/4202eb85f897a39325cb0a95b4041fad3382e380))
* **pr-radar:** support Windows daemon hosts ([#726](https://github.com/omercnet/paseo-plugins/issues/726)) ([@jamesc-bayze](https://github.com/jamesc-bayze)) ([c5b9292](https://github.com/omercnet/paseo-plugins/commit/c5b92922b9f6064a36bfadc45fbd32571ee1f402))

## [3.5.2](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.5.1...pr-radar-v3.5.2) (2026-12-01)


### Bug Fixes

* **deps:** drop the upper bound from requirements.paseo ([#722](https://github.com/omercnet/paseo-plugins/issues/722)) ([cceaf7f](https://github.com/omercnet/paseo-plugins/commit/cceaf7f5e9ea6d5b43df2282d5371c227ca3e324))
* **deps:** raise pr-radar and context-mode to Paseo 0.13 ([#718](https://github.com/omercnet/paseo-plugins/issues/718)) ([990b783](https://github.com/omercnet/paseo-plugins/commit/990b783afa414ae3d11afcf90b5870f0471cfa8d)), refs [#716](https://github.com/omercnet/paseo-plugins/issues/716)
* **deps:** require a minimum Paseo version capped below the next minor ([#715](https://github.com/omercnet/paseo-plugins/issues/715)) ([0e31015](https://github.com/omercnet/paseo-plugins/commit/0e310153025bfc6e7d616fe9a5c64d8845daf4e6))

## [3.5.1](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.5.0...pr-radar-v3.5.1) (2026-11-30)


### Bug Fixes

* **deps:** support Paseo 0.18.1 ([#709](https://github.com/omercnet/paseo-plugins/issues/709)) ([6365fba](https://github.com/omercnet/paseo-plugins/commit/6365fba8dcc7a16ffaa74ec3fa2f042a5d8b02e1))

## [3.5.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.4.0...pr-radar-v3.5.0) (2026-11-23)


### Features

* **pr-radar:** temporary label fallback rules that never drop a downgrade label ([#676](https://github.com/omercnet/paseo-plugins/issues/676)) ([@djbclark](https://github.com/djbclark)) ([02b2052](https://github.com/omercnet/paseo-plugins/commit/02b205294afbea96dac7345e60ebdd81c7a450ca))

## [3.4.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.3.0...pr-radar-v3.4.0) (2026-11-22)


### Features

* **pr-radar:** routing script can return extra agent labels ([#662](https://github.com/omercnet/paseo-plugins/issues/662)) ([@djbclark](https://github.com/djbclark)) ([4901d4f](https://github.com/omercnet/paseo-plugins/commit/4901d4fb213e40c46394ba444f3c80102bc883a3))


### Bug Fixes

* **pr-radar:** follow-ups from the [#618](https://github.com/omercnet/paseo-plugins/issues/618) review ([#669](https://github.com/omercnet/paseo-plugins/issues/669)) ([@djbclark](https://github.com/djbclark)) ([0f7575d](https://github.com/omercnet/paseo-plugins/commit/0f7575d62bef538c4e226582ada8ac3e68b39e96))
* **pr-radar:** follow-ups from the [#669](https://github.com/omercnet/paseo-plugins/issues/669) and [#670](https://github.com/omercnet/paseo-plugins/issues/670) reviews ([#675](https://github.com/omercnet/paseo-plugins/issues/675)) ([@djbclark](https://github.com/djbclark)) ([b54e2a8](https://github.com/omercnet/paseo-plugins/commit/b54e2a89552364be61c5d9d2fc6e0276d3995466))
* **pr-radar:** harden the routing-script runner (process group, symlink hops, queue, fixed PATH) ([#672](https://github.com/omercnet/paseo-plugins/issues/672)) ([@djbclark](https://github.com/djbclark)) ([712bce0](https://github.com/omercnet/paseo-plugins/commit/712bce08f39368326e576ccc6c7b246ab213dbdb))
* **pr-radar:** keep cached issues when an issue search fails ([#670](https://github.com/omercnet/paseo-plugins/issues/670)) ([@djbclark](https://github.com/djbclark)) ([23adcf5](https://github.com/omercnet/paseo-plugins/commit/23adcf56be73fd06736d248eefef5f4690cb3114))
* **pr-radar:** refuse an empty trusted PATH and tighten the routing script tests ([#677](https://github.com/omercnet/paseo-plugins/issues/677)) ([@djbclark](https://github.com/djbclark)) ([be9ced6](https://github.com/omercnet/paseo-plugins/commit/be9ced6caca9381bdc5ebd98c2efe40fd5db8743))

## [3.3.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.2.3...pr-radar-v3.3.0) (2026-11-20)


### Features

* **pr-radar:** add Issues tab, DPRs, workspace launch chooser, and routing settings ([#618](https://github.com/omercnet/paseo-plugins/issues/618)) ([@djbclark](https://github.com/djbclark)) ([9d4c1ea](https://github.com/omercnet/paseo-plugins/commit/9d4c1ea7a23d9297e6eff18251ff8dc0ad1cc680))


### Bug Fixes

* **deps:** support Paseo 0.17.0-beta.1 ([b099c0e](https://github.com/omercnet/paseo-plugins/commit/b099c0ef5e1268127e84e382b8452a83413d8952))

## [3.2.3](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.2.2...pr-radar-v3.2.3) (2026-11-14)


### Bug Fixes

* **pr-radar:** keep helper agents off PR rows ([#603](https://github.com/omercnet/paseo-plugins/issues/603)) ([cbbf7f6](https://github.com/omercnet/paseo-plugins/commit/cbbf7f6eee6398ea98d415694f50eaa1792fbc3e))

## [3.2.2](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.2.1...pr-radar-v3.2.2) (2026-11-10)


### Bug Fixes

* **deps:** support Paseo 0.16 ([#574](https://github.com/omercnet/paseo-plugins/issues/574)) ([e53096c](https://github.com/omercnet/paseo-plugins/commit/e53096cea4c11ed81de3757c9f9710fa0042b723))
* **pr-radar:** pass a profile's provider options when starting an agent ([#576](https://github.com/omercnet/paseo-plugins/issues/576)) ([1707853](https://github.com/omercnet/paseo-plugins/commit/17078535f1972a84d438571c0e28a8cf2fa2b446))

## [3.2.1](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.2.0...pr-radar-v3.2.1) (2026-11-02)


### Bug Fixes

* **deps:** support Paseo 0.15.0-beta.1 ([#479](https://github.com/omercnet/paseo-plugins/issues/479)) ([89f4559](https://github.com/omercnet/paseo-plugins/commit/89f45597a6f634c856def38ed6a5a76782083a8b))

## [3.2.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.1.1...pr-radar-v3.2.0) (2026-10-28)


### Features

* add listing icon to plugin manifests ([#418](https://github.com/omercnet/paseo-plugins/issues/418)) ([2e7aadd](https://github.com/omercnet/paseo-plugins/commit/2e7aaddac381bb2a5c596f95b1f9b7b8aee89cb2))

## [3.1.1](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.1.0...pr-radar-v3.1.1) (2026-10-27)


### Bug Fixes

* **deps:** support Paseo 0.14.0-beta.1 ([0f019e0](https://github.com/omercnet/paseo-plugins/commit/0f019e054992660f589c14894c4382d51325dc31))

## [3.1.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.0.1...pr-radar-v3.1.0) (2026-10-24)


### Features

* **pr-radar:** add copy-link button to PR cards ([#369](https://github.com/omercnet/paseo-plugins/issues/369)) ([@g0rdon](https://github.com/g0rdon)L) ([090dfd2](https://github.com/omercnet/paseo-plugins/commit/090dfd2a7dc529b68830519e8ab9b04d960cc7ea))
* **pr-radar:** add sort options to the radar ([#374](https://github.com/omercnet/paseo-plugins/issues/374)) ([@g0rdon](https://github.com/g0rdon)L) ([188859b](https://github.com/omercnet/paseo-plugins/commit/188859b71b0384e565966ca2fcf4c0deed5d1d25))
* **pr-radar:** collapse flip-flopping PR changes into their net change ([#373](https://github.com/omercnet/paseo-plugins/issues/373)) ([@g0rdon](https://github.com/g0rdon)L) ([d0ce35d](https://github.com/omercnet/paseo-plugins/commit/d0ce35d63abdfb68639807974e98c7f456e66b66))
* **pr-radar:** keep filter chips on one horizontally scrolling line ([#371](https://github.com/omercnet/paseo-plugins/issues/371)) ([@g0rdon](https://github.com/g0rdon)L) ([1b6f357](https://github.com/omercnet/paseo-plugins/commit/1b6f357863077dad2245a15efe4302bd9b83b6d9))
* **pr-radar:** refresh GitHub data in the background, answer from memory ([#375](https://github.com/omercnet/paseo-plugins/issues/375)) ([@g0rdon](https://github.com/g0rdon)L) ([f212e49](https://github.com/omercnet/paseo-plugins/commit/f212e49ce2d619af7480481c013fce1740f30060))
* **pr-radar:** use the compact card layout in narrow panes ([#370](https://github.com/omercnet/paseo-plugins/issues/370)) ([@g0rdon](https://github.com/g0rdon)L) ([169276f](https://github.com/omercnet/paseo-plugins/commit/169276f596a2a923e899fa0d894f75fe974db75e))

## [3.0.1](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v3.0.0...pr-radar-v3.0.1) (2026-10-24)


### Bug Fixes

* **pr-radar:** limit concurrent GitHub searches to reduce rate-limit bursts ([#372](https://github.com/omercnet/paseo-plugins/issues/372)) ([@g0rdon](https://github.com/g0rdon)L) ([c57a8ed](https://github.com/omercnet/paseo-plugins/commit/c57a8edda6659acb5d179fd9664e2185aebdcb89))

## [3.0.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v2.0.0...pr-radar-v3.0.0) (2026-10-19)


### ⚠ BREAKING CHANGES

* **pr-radar:** requires Paseo ^0.12.0. The includeBackground option throws on older hosts.

### Bug Fixes

* **pr-radar:** include background workspaces and page agents stably ([#347](https://github.com/omercnet/paseo-plugins/issues/347)) ([8d8897b](https://github.com/omercnet/paseo-plugins/commit/8d8897ba6de2029bdb96eeb603db6214e41f72ae))

## [2.0.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v1.2.2...pr-radar-v2.0.0) (2026-10-11)


### ⚠ BREAKING CHANGES

* the affected plugins no longer load on Paseo 0.9 or 0.10. Screen and sidebar IDs, params and settings are unchanged.

### Features

* require Paseo 0.11 and drop legacy surface navigation ([#286](https://github.com/omercnet/paseo-plugins/issues/286)) ([a46fe9e](https://github.com/omercnet/paseo-plugins/commit/a46fe9ee910c2cc485043d53c67dacf49bab402b))

## [1.2.2](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v1.2.1...pr-radar-v1.2.2) (2026-10-08)


### Bug Fixes

* **plugins:** ship OVERVIEW.md in published packages ([640f9a4](https://github.com/omercnet/paseo-plugins/commit/640f9a4d7bd6dbad226c4ee1ebaa199abfc62776))

## [1.2.1](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v1.2.0...pr-radar-v1.2.1) (2026-10-07)


### Bug Fixes

* **pr-radar:** honor PASEO_HOME for inbox state ([#283](https://github.com/omercnet/paseo-plugins/issues/283)) ([debe292](https://github.com/omercnet/paseo-plugins/commit/debe2927653212455e5f08d91028b83826867fd9))
* **ui:** raise context-mode eyebrow contrast and fix radar empty-queue copy ([#290](https://github.com/omercnet/paseo-plugins/issues/290)) ([ed16e30](https://github.com/omercnet/paseo-plugins/commit/ed16e30efe09aef0c4ebdee9b6d69d25e0e3cb2e))

## [1.2.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v1.1.0...pr-radar-v1.2.0) (2026-10-03)


### Features

* **plugins:** declare Paseo 0.11 compatibility ([#248](https://github.com/omercnet/paseo-plugins/issues/248)) ([f983a8b](https://github.com/omercnet/paseo-plugins/commit/f983a8bf2025f009c178c15183d6cfac0b2024dd))
* **pr-radar:** needs-you sidebar row, popover and linkable screen on Paseo 0.11 ([#253](https://github.com/omercnet/paseo-plugins/issues/253)) ([aab9f00](https://github.com/omercnet/paseo-plugins/commit/aab9f00d736100881afcf8aed7b01bfef3c1d307))

## [1.1.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v1.0.1...pr-radar-v1.1.0) (2026-10-01)


### Features

* **plugins:** support Paseo 0.10.1 ([#221](https://github.com/omercnet/paseo-plugins/issues/221)) ([9d71ea0](https://github.com/omercnet/paseo-plugins/commit/9d71ea09eaa9ed67429813ed3e2de2567c14c825))

## [1.0.1](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v1.0.0...pr-radar-v1.0.1) (2026-09-28)


### Bug Fixes

* **plugins:** prepare for Paseo 0.10 beta ([#186](https://github.com/omercnet/paseo-plugins/issues/186)) ([0294fd0](https://github.com/omercnet/paseo-plugins/commit/0294fd0fd7ad5101e724d4196a49ac27783b5483))

## [1.0.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v0.4.1...pr-radar-v1.0.0) (2026-09-25)


### ⚠ BREAKING CHANGES

* require Paseo ^0.9.0 for all plugins ([#170](https://github.com/omercnet/paseo-plugins/issues/170))

### Features

* require Paseo ^0.9.0 for all plugins ([#170](https://github.com/omercnet/paseo-plugins/issues/170)) ([04acfca](https://github.com/omercnet/paseo-plugins/commit/04acfcabcf8140edbd3a98681a72cabef7bb74ba))


### Bug Fixes

* **pr-radar:** observe owned directories ([#161](https://github.com/omercnet/paseo-plugins/issues/161)) ([fb52c34](https://github.com/omercnet/paseo-plugins/commit/fb52c34258ab0098126328307c8f82d8a99b32ac))

## [0.4.1](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v0.4.0...pr-radar-v0.4.1) (2026-09-19)


### Bug Fixes

* **pr-radar:** fix version constraint for paseo in JSON ([#104](https://github.com/omercnet/paseo-plugins/issues/104)) ([13f076d](https://github.com/omercnet/paseo-plugins/commit/13f076d6235c33b543193cbe90e7ab0d887a996c))

## [0.4.0](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v0.3.4...pr-radar-v0.4.0) (2026-09-18)


### Features

* **release:** publish plugins to npm ([#80](https://github.com/omercnet/paseo-plugins/issues/80)) ([3c93048](https://github.com/omercnet/paseo-plugins/commit/3c93048cfefda97d8c2bc1631e3428fb64bdad09))


### Bug Fixes

* **pr-radar:** support Paseo 0.9 beta ([#101](https://github.com/omercnet/paseo-plugins/issues/101)) ([99cca96](https://github.com/omercnet/paseo-plugins/commit/99cca96e0869e113bd3b0df69ad46b01617ba50d))

## [0.3.4](https://github.com/omercnet/paseo-plugins/compare/pr-radar-v0.3.3...pr-radar-v0.3.4) (2026-09-10)


### Bug Fixes

* upgrade plugins to Paseo 0.8.0 ([c6b4e40](https://github.com/omercnet/paseo-plugins/commit/c6b4e4081fc9527de0ca6183a3903ff5ec4f93c4))
* upgrade plugins to Paseo 0.8.0 ([d7ad454](https://github.com/omercnet/paseo-plugins/commit/d7ad4540d2e1875bdf4a4d21f76ded25cac2f3dc))

## [0.3.3](https://github.com/omercnet/paseo-pr-radar/compare/v0.3.2...v0.3.3) (2026-09-09)


### Bug Fixes

* move radar logic into the client bundle ([#18](https://github.com/omercnet/paseo-pr-radar/issues/18)) ([fcee598](https://github.com/omercnet/paseo-pr-radar/commit/fcee598bb6c39b61f0294c8cf8656bd31c0e9441))

## [0.3.2](https://github.com/omercnet/paseo-pr-radar/compare/v0.3.1...v0.3.2) (2026-09-08)


### Bug Fixes

* **plugin:** migrate PR Radar to Paseo 0.8 runtime entries ([cfa9ca1](https://github.com/omercnet/paseo-pr-radar/commit/cfa9ca1ecedcbb41b7df05a1ce230a352437106f))

## [0.3.1](https://github.com/omercnet/paseo-pr-radar/compare/v0.3.0...v0.3.1) (2026-09-03)


### Bug Fixes

* package release assets ([#14](https://github.com/omercnet/paseo-pr-radar/issues/14)) ([6a841a1](https://github.com/omercnet/paseo-pr-radar/commit/6a841a1d66585374f26831505dc450c36b076e59))

## [0.3.0](https://github.com/omercnet/paseo-pr-radar/compare/v0.2.0...v0.3.0) (2026-09-03)


### Features

* redesign PR Radar around GitHub inbox ([#12](https://github.com/omercnet/paseo-pr-radar/issues/12)) ([d56a0d8](https://github.com/omercnet/paseo-pr-radar/commit/d56a0d8f662a6a1b926dbe272ea2ccdc68a5792d))

## [0.2.0](https://github.com/omercnet/paseo-pr-radar/compare/v0.1.0...v0.2.0) (2026-08-31)


### Features

* **plugin:** use host navigation for workspace links ([#8](https://github.com/omercnet/paseo-pr-radar/issues/8)) ([ed4d317](https://github.com/omercnet/paseo-pr-radar/commit/ed4d3171d09345a7dc3cfa132fc5cdbce459a235))

## 0.1.0 (2026-08-30)


### Features

* add PR Radar dashboard and agent actions ([#5](https://github.com/omercnet/paseo-pr-radar/issues/5)) ([08b6807](https://github.com/omercnet/paseo-pr-radar/commit/08b6807641570b55298f58ebd64c0fcc52d87700))
* add viewer-aware PR triage ([#3](https://github.com/omercnet/paseo-pr-radar/issues/3)) ([0a81123](https://github.com/omercnet/paseo-pr-radar/commit/0a81123ec45a6041573aba3b6a9ba781ef9c2c0e))
